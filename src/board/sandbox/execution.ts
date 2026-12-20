import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  ExecutionError,
  err,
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
 * Pi's execution environment for one sandbox, with a default timeout for commands. A call that passes its own
 * timeout keeps it. Pi's bash names the timeout it was given, which is absent when the call passed none, so a
 * defaulted timeout is reported with the real limit instead of `undefined`.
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
    const failure = new ExecutionError("unknown", `Command timed out after ${DEFAULT_TIMEOUT_SECONDS} seconds`);
    if (result.error.spillPath !== undefined) failure.spillPath = result.error.spillPath;
    return err(failure);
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
      return { mode: watcher.mode, stop: () => watcher.stop(BACKGROUND_CONTEXT) };
    },
  };
}
