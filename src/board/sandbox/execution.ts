import { Connection, packagedDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { Vm } from "./vm.ts";

const DAEMON = "/usr/local/bin/pi-env";

/** Pi's execution environment for one VM: its files and commands, run by a pi-env daemon inside it. */
export async function connectExecution(vm: Vm, name: string) {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  await vm.upload(name, packagedDaemon({ platform: "linux", arch }), DAEMON);
  await vm.run(name, `chmod +x ${DAEMON}`);

  const connection = new Connection({ command: () => vm.command(name, [DAEMON]) });
  return {
    env: new RemoteExecutionEnv({ connection, id: `board:${name}`, cwd: "/work" }),
    close: () => connection.close(),
  };
}
