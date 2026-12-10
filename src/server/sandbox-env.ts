import { posix } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  type BinaryReader,
  type ExecutionEnv,
  ExecutionError,
  err,
  FileError,
  type FileErrorCode,
  type FileInfo,
  LineScanner,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  StreamDecoder,
} from "@earendil-works/pi-durable/env";
import type { Sandbox as Vm } from "microsandbox";
import type { Sandbox } from "../contract/index.ts";

/** Longest a command may run when the call sets no timeout. */
const MAX_TIMEOUT_SECONDS = 60 * 60;

/** The coding tools' extension: only sessions in a sandbox have it. */
export const CODING_TOOLS = "coding-tools";

/**
 * A sandbox as Pi Durable's execution environment: commands and files in its VM, never on the host. It implements what
 * Pi's coding tools use (bash, read, write, edit); everything else is `not_supported`. Paths are the VM's (POSIX), and
 * the clone is at the same path there as on the host.
 */
export class SandboxEnv implements ExecutionEnv {
  readonly id: string;
  cwd: string;

  constructor(
    sandbox: Sandbox,
    /** The running VM, started when it isn't. */
    private readonly vm: () => Promise<Vm>,
  ) {
    this.id = `sandbox:${sandbox.id}`;
    this.cwd = sandbox.path;
  }

  async absolutePath(path: string, _context: Context): Promise<Result<string, FileError>> {
    return ok(this.resolve(path));
  }

  async joinPath(parts: string[], _context: Context): Promise<Result<string, FileError>> {
    return ok(posix.join(...parts));
  }

  async fileInfo(path: string, context: Context): Promise<Result<FileInfo, FileError>> {
    const resolved = this.resolve(path);
    // lstat: a symbolic link is reported as one, as Node's environment does.
    const found = await this.run(["stat", "-c", "%F|%s|%Y", "--", resolved], context);
    if (!found.ok) return found;
    if (found.value.code !== 0) return err(failure(found.value.stderr, resolved));
    const [type = "", size = "0", mtime = "0"] = found.value.stdout.trim().split("|");
    const kind = type === "directory" ? "directory" : type === "symbolic link" ? "symlink" : "file";
    return ok({
      name: posix.basename(resolved),
      path: resolved,
      kind,
      size: Number(size),
      mtimeMs: Number(mtime) * 1000,
    });
  }

  async exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
    const info = await this.fileInfo(path, context);
    if (info.ok) return ok(true);
    return info.error.code === "not_found" ? ok(false) : err(info.error);
  }

  async readBinaryFile(path: string, context: Context): Promise<Result<Uint8Array, FileError>> {
    const resolved = this.resolve(path);
    return this.fs(resolved, context, async (vm) => vm.fs().read(resolved));
  }

  async readTextFile(path: string, context: Context): Promise<Result<string, FileError>> {
    const bytes = await this.readBinaryFile(path, context);
    return bytes.ok ? ok(new TextDecoder().decode(bytes.value)) : bytes;
  }

  async writeFile(path: string, content: string | Uint8Array, context: Context): Promise<Result<void, FileError>> {
    const resolved = this.resolve(path);
    const made = await this.run(["mkdir", "-p", "--", posix.dirname(resolved)], context);
    if (!made.ok) return made;
    if (made.value.code !== 0) return err(failure(made.value.stderr, resolved));
    return this.fs(resolved, context, (vm) => vm.fs().write(resolved, content));
  }

  /** Reads the whole file once, then serves reads from memory: the tools read files of text and images, not logs. */
  async openBinaryReader(
    path: string,
    _options: { noFollow?: boolean } | undefined,
    context: Context,
  ): Promise<Result<BinaryReader, FileError>> {
    const info = await this.fileInfo(path, context);
    if (!info.ok) return info;
    if (info.value.kind === "directory") return err(new FileError("is_directory", "Is a directory", info.value.path));
    const bytes = await this.readBinaryFile(path, context);
    if (!bytes.ok) return bytes;
    const data = bytes.value;
    const file = { ...info.value, size: data.length };
    return ok({
      info: async () => ok(file),
      read: async (offset, length) => ok(data.subarray(offset, offset + length)),
      scanLines: async ({ startLine, endLine }) => {
        try {
          const scanner = new LineScanner(startLine, endLine);
          scanner.push(data);
          return ok(scanner.finish());
        } catch {
          return err(new FileError("invalid", "Invalid line range", file.path));
        }
      },
      close: async () => {},
    });
  }

  async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const signal = context.abortSignal;
    if (signal?.aborted) return err(new ExecutionError("aborted", "aborted"));
    const timeout = options?.timeout ?? MAX_TIMEOUT_SECONDS;
    if (!Number.isFinite(timeout) || timeout <= 0 || timeout > MAX_TIMEOUT_SECONDS)
      return err(new ExecutionError("timeout", `Invalid timeout: at most ${MAX_TIMEOUT_SECONDS} seconds`));
    const [program, ...args] = typeof command === "string" ? ["bash", "-c", command] : command;
    if (program === undefined) return err(new ExecutionError("spawn_error", "Empty argv: no program to run"));

    let handle: Awaited<ReturnType<Vm["execStreamWith"]>>;
    try {
      const vm = await this.vm();
      handle = await vm.execStreamWith(program, (exec) =>
        exec
          .args(args)
          .cwd(options?.cwd ? this.resolve(options.cwd) : this.cwd)
          .envs(options?.env ?? {}),
      );
    } catch (error) {
      return err(new ExecutionError("spawn_error", message(error)));
    }

    let ended: "aborted" | "timeout" | undefined;
    const kill = (why: "aborted" | "timeout") => {
      ended ??= why;
      void handle.kill().catch(() => {});
    };
    const onAbort = () => kill("aborted");
    signal?.addEventListener("abort", onAbort);
    const timer = setTimeout(() => kill("timeout"), timeout * 1000);
    const decoders = { stdout: new StreamDecoder(), stderr: new StreamDecoder() };
    const emit = (stream: "stdout" | "stderr", text: string) => {
      if (text) options?.onOutput?.(text, context, { stream });
    };
    try {
      for await (const event of handle) {
        if (event.kind === "stdout" || event.kind === "stderr")
          emit(event.kind, decoders[event.kind].decode(event.data));
      }
      emit("stdout", decoders.stdout.decode());
      emit("stderr", decoders.stderr.decode());
      const { code } = await handle.wait();
      if (ended) return err(new ExecutionError(ended, ended === "timeout" ? "timed out" : "aborted"));
      return ok({ exitCode: code });
    } catch (error) {
      if (ended) return err(new ExecutionError(ended, ended === "timeout" ? "timed out" : "aborted"));
      return err(new ExecutionError("spawn_error", message(error)));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async cleanup(_context: Context): Promise<void> {}

  // Not used by the coding tools. Without `canonicalPath`, edits of one file queue by their absolute path.
  canonicalPath = unsupported;
  openTextLineReader = unsupported;
  readTextLines = unsupported;
  appendFile = unsupported;
  truncateFile = unsupported;
  flushFile = unsupported;
  flushDir = unsupported;
  renameFile = unsupported;
  listDir = unsupported;
  openDirReader = unsupported;
  watch = unsupported;
  createDir = unsupported;
  remove = unsupported;
  createTempDir = unsupported;
  createTempFile = unsupported;

  /** `~` is the VM's home; relative paths are under `cwd`. */
  private resolve(path: string): string {
    const home = path === "~" || path.startsWith("~/") ? `/root${path.slice(1)}` : path;
    return posix.resolve(this.cwd, home.startsWith("file://") ? new URL(home).pathname : home);
  }

  /** A program run directly, not through a shell, with its whole output. */
  private async run(
    command: string[],
    context: Context,
  ): Promise<Result<{ code: number; stdout: string; stderr: string }, FileError>> {
    if (context.abortSignal?.aborted) return err(new FileError("aborted", "aborted"));
    try {
      const [program = "", ...args] = command;
      const output = await (await this.vm()).execWith(program, (exec) => exec.args(args));
      return ok({ code: output.code, stdout: output.stdout(), stderr: output.stderr() });
    } catch (error) {
      return err(new FileError("unknown", message(error)));
    }
  }

  /** A microsandbox file operation, its failure as a `FileError`. */
  private async fs<T>(path: string, context: Context, op: (vm: Vm) => Promise<T>): Promise<Result<T, FileError>> {
    if (context.abortSignal?.aborted) return err(new FileError("aborted", "aborted", path));
    try {
      return ok(await op(await this.vm()));
    } catch (error) {
      return err(failure(message(error), path));
    }
  }
}

async function unsupported(): Promise<Result<never, FileError>> {
  return err(new FileError("not_supported", "Not supported in a sandbox"));
}

/** A failure from the VM (`No such file or directory`, `Is a directory`), as a `FileError`. */
function failure(text: string, path: string): FileError {
  const codes: [RegExp, FileErrorCode][] = [
    [/No such file or directory/i, "not_found"],
    [/Permission denied|Operation not permitted/i, "permission_denied"],
    [/Not a directory/i, "not_directory"],
    [/Is a directory/i, "is_directory"],
  ];
  const code = codes.find(([pattern]) => pattern.test(text))?.[1] ?? "unknown";
  return new FileError(code, text.trim() || code, path);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
