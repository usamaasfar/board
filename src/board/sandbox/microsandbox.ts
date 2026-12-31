import * as microsandbox from "microsandbox";
import type { Vm } from "./vm.ts";

/** The parts of microsandbox this adapter uses, injectable so tests can exercise it without a real VM. */
export type MicrosandboxBackend = {
  ensureRuntime(): Promise<{ msbPath: string }>;
  MiB(n: number): unknown;
  Sandbox: {
    /** Looks up an existing sandbox without starting it. */
    get(name: string): Promise<MicrosandboxSandbox>;
    builder(name: string): MicrosandboxBuilder;
    remove(name: string): Promise<void>;
  };
  SandboxNotFoundError: new (...args: never[]) => Error;
  SandboxNotRunningError: new (...args: never[]) => Error;
  SandboxStillRunningError: new (...args: never[]) => Error;
};

type MicrosandboxSandbox = {
  status(): Promise<string>;
  stop(): Promise<void>;
  shell(script: string): Promise<{ success: boolean; stdout(): string; stderr(): string }>;
  fs(): {
    copyFromHost(hostPath: string, guestPath: string): Promise<void>;
    copyToHost(guestPath: string, hostPath: string): Promise<void>;
  };
};

type MicrosandboxBuilder = {
  image(image: string): MicrosandboxBuilder;
  cpus(cpus: number): MicrosandboxBuilder;
  memory(mib: unknown): MicrosandboxBuilder;
  volume(guest: string, configure: (mount: { bind(host: string): unknown }) => unknown): MicrosandboxBuilder;
  connectOrCreate(): Promise<MicrosandboxSandbox>;
};

export function createMicrosandbox(backend = microsandbox as unknown as MicrosandboxBackend): Vm {
  const api = backend;
  // One handle per VM: dropping a handle closes its connection to the VM.
  const handles = new Map<string, MicrosandboxSandbox>();
  const absent = (error: unknown) =>
    error instanceof api.SandboxNotFoundError ||
    error instanceof api.SandboxNotRunningError ||
    error instanceof api.SandboxStillRunningError;

  /** Looks up an existing sandbox without starting it. */
  async function existing(name: string): Promise<MicrosandboxSandbox | undefined> {
    const known = handles.get(name);
    if (known) return known;
    try {
      const sandbox = await api.Sandbox.get(name);
      handles.set(name, sandbox);
      return sandbox;
    } catch (error) {
      if (absent(error)) return undefined;
      throw error;
    }
  }

  /** Reads a handle's status without preparing its runtime; a vanished sandbox is dropped. */
  async function statusOf(name: string, sandbox: MicrosandboxSandbox): Promise<string | undefined> {
    try {
      return await sandbox.status();
    } catch (error) {
      if (absent(error)) {
        handles.delete(name);
        return undefined;
      }
      throw error;
    }
  }

  async function stop(name: string): Promise<void> {
    const sandbox = await existing(name);
    handles.delete(name);
    if (!sandbox) return;
    const status = await statusOf(name, sandbox);
    if (status === undefined || status === "stopped" || status === "created" || status === "crashed") return;
    try {
      await sandbox.stop();
    } catch (error) {
      if (!absent(error)) throw error;
    }
  }

  /** The room VM's handle only while it is actually running; never starts a stopped sandbox. */
  async function open(name: string): Promise<MicrosandboxSandbox> {
    const sandbox = await existing(name);
    if (!sandbox) throw new Error(`Sandbox ${name} isn't running.`);
    const status = await statusOf(name, sandbox);
    if (status !== "running") throw new Error(`Sandbox ${name} isn't running.`);
    return sandbox;
  }

  return {
    async start(name, template, clone) {
      const known = handles.get(name);
      if (known && (await statusOf(name, known)) === "running") return;
      handles.delete(name);
      // connectOrCreate resumes an existing stopped sandbox (its persisted configuration wins) or creates one.
      const sandbox = await api.Sandbox.builder(name)
        .image(template.image)
        .cpus(template.cpus)
        .memory(api.MiB(template.memory))
        .volume("/work", (mount) => mount.bind(clone))
        .connectOrCreate();
      handles.set(name, sandbox);
    },

    stop,

    async remove(name) {
      handles.delete(name);
      // Stop a running sandbox without booting a stopped one; then remove once still-running settles.
      await stop(name);
      for (let attempt = 0; ; attempt++) {
        try {
          return await api.Sandbox.remove(name);
        } catch (error) {
          if (error instanceof api.SandboxNotFoundError) return;
          if (!(error instanceof api.SandboxStillRunningError) || attempt >= 50) throw error;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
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
      return [(await api.ensureRuntime()).msbPath, "exec", "--stream", name, "--", ...argv];
    },
  };
}
