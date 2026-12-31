import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  err,
  ExecutionError,
  type FileChange,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type WatchTarget,
} from "@earendil-works/pi-durable/env";
import {
  Connection,
  packagedDaemon,
  RemoteExecutionEnv,
  RemoteWatcher,
  type RemoteWatchOptions,
} from "@earendil-works/pi-env";
import type { Vm } from "./vm.ts";

const DAEMON = "/usr/local/bin/pi-env";
/** Sandbox commands stop after ten minutes unless the call passes its own timeout in seconds. */
const DEFAULT_TIMEOUT_SECONDS = 10 * 60;

/**
 * A defaulted timeout's error for Pi's bash tool. Board's 600 s default isn't the call's own timeout, which bash
 * formats into its timeout message, so this keeps `unknown` to report the real limit in its message while carrying the
 * spill file, an early shell exit and the cause from the timeout error.
 */
export function defaultTimeoutFailure(error: ExecutionError): ExecutionError {
  const timedOut = `Command timed out after ${DEFAULT_TIMEOUT_SECONDS} seconds`;
  const exited = error.exited;
  const message =
    exited === undefined
      ? timedOut
      : `${timedOut}. The shell exited with code ${exited.exitCode} after ${Math.round(exited.afterMs / 100) / 10} seconds, but background processes it started kept writing output until the timeout.`;
  const failure = new ExecutionError("unknown", message, error.cause instanceof Error ? error.cause : undefined);
  if (error.spillPath !== undefined) failure.spillPath = error.spillPath;
  if (exited !== undefined) failure.exited = exited;
  return failure;
}

/**
 * Pi's execution environment for one sandbox, with a default timeout for commands. A call that passes its own
 * timeout keeps it.
 */
class SandboxExecutionEnv extends RemoteExecutionEnv {
  override async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const result = await super.exec(
      command,
      { ...options, timeout: options?.timeout ?? DEFAULT_TIMEOUT_SECONDS },
      context,
    );
    if (options?.timeout !== undefined || result.ok || result.error.code !== "timeout") return result;
    return err(defaultTimeoutFailure(result.error));
  }
}

/** Pi's execution environment for one VM: its files and commands, run by a pi-env daemon inside it. */
export async function connectExecution(vm: Vm, name: string) {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  await vm.upload(name, packagedDaemon({ platform: "linux", arch }), DAEMON);
  await vm.run(name, `chmod +x ${DAEMON}`);

  const connection = new Connection({ command: () => vm.command(name, [DAEMON]) });
  return {
    env: new SandboxExecutionEnv({ connection, id: `board:${name}`, cwd: "/work" }),
    close: () => connection.close(),
    /** Watches targets inside the VM over the same pi-env connection; stopping cancels the guest watcher. */
    watch: async (
      targets: readonly WatchTarget[],
      onChange: (change: FileChange) => void,
      options?: RemoteWatchOptions,
    ) => {
      const watcher = await RemoteWatcher.open(connection, targets, onChange, options);
      return { stop: () => watcher.stop(BACKGROUND_CONTEXT) };
    },
  };
}
