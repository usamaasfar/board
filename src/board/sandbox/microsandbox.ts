import { ensureRuntime, MiB, Sandbox, SandboxNotFoundError, SandboxNotRunningError } from "microsandbox";
import type { Vm } from "./vm.ts";

export function createMicrosandbox(): Vm {
  // One handle per VM: dropping a handle closes its connection to the VM.
  const handles = new Map<string, Sandbox>();

  async function running(name: string): Promise<Sandbox | undefined> {
    const known = handles.get(name);
    if (known) return known;
    try {
      const sandbox = await Sandbox.getRunning(name);
      handles.set(name, sandbox);
      return sandbox;
    } catch (error) {
      if (error instanceof SandboxNotRunningError || error instanceof SandboxNotFoundError) return undefined;
      throw error;
    }
  }

  async function open(name: string): Promise<Sandbox> {
    const sandbox = await running(name);
    if (!sandbox) throw new Error(`Sandbox ${name} isn't running.`);
    return sandbox;
  }

  return {
    async start(name, template, clone) {
      if (await running(name)) return;
      handles.set(
        name,
        await Sandbox.builder(name)
          .image(template.image)
          .cpus(template.cpus)
          .memory(MiB(template.memory))
          .volume("/work", (mount) => mount.bind(clone))
          .connectOrCreate(),
      );
    },

    async stop(name) {
      const sandbox = await running(name);
      handles.delete(name);
      await sandbox?.stop();
    },

    async remove(name) {
      handles.delete(name);
      await Sandbox.remove(name).catch((error) => {
        if (!(error instanceof SandboxNotFoundError)) throw error;
      });
    },

    async run(name, script) {
      const output = await (await open(name)).shell(script);
      if (!output.success) throw new Error(output.stderr().trim() || `${script} failed.`);
      return output.stdout().trim();
    },

    async upload(name, hostFile, vmFile) {
      await (await open(name)).fs().copyFromHost(hostFile, vmFile);
    },

    async download(name, vmFile, hostFile) {
      await (await open(name)).fs().copyToHost(vmFile, hostFile);
    },

    // `--stream` carries stdin as plain bytes. Without it `msb exec` drops piped input.
    async command(name, argv) {
      return [(await ensureRuntime()).msbPath, "exec", "--stream", name, "--", ...argv];
    },
  };
}
