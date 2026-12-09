import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NativeWatch } from "@earendil-works/chord/watch";
import { type ExecHandle, SandboxNotFoundError, Sandbox as Vm } from "microsandbox";
import type { Sandbox, Template } from "../contract/index.ts";

/** A VM with no command for this long stops; the next command starts it again. */
const IDLE_SECONDS = 10 * 60;

/**
 * The board's sandbox VMs, in microsandbox. A VM is named after the board and the sandbox, made from the sandbox's
 * template with its clone mounted at the same path, and started by whatever needs it; microsandbox stops it when it
 * has been idle for a while, and when the server exits.
 */
export class Vms {
  /** Ids of the sandboxes whose VM runs, as this server started them. */
  private readonly running = new Set<string>();
  private readonly watches = new Set<NativeWatch<string[]>>();
  private readonly prefix: string;

  constructor(
    root: string,
    private readonly templates: Template[],
  ) {
    // VM names are global to the machine: tell boards apart by where they live.
    this.prefix = `board-${createHash("sha256").update(root).digest("hex").slice(0, 8)}`;
  }

  /** Ids of the sandboxes whose VM runs, now and after every change. */
  watch(): NativeWatch<string[]> {
    const watch = new NativeWatch(
      [...this.running],
      () => this.watches.delete(watch),
      () => {},
    );
    this.watches.add(watch);
    return watch;
  }

  /** The sandbox's VM, running: created on first use, started again when it stopped. */
  async vm(sandbox: Sandbox): Promise<Vm> {
    const template = this.templates.find((known) => known.name === sandbox.template);
    if (!template) throw new Error(`No sandbox template "${sandbox.template}" in board.yaml.`);
    const vm = await Vm.builder(this.name(sandbox))
      .image(template.image)
      .cpus(template.cpus)
      .memory(template.memory)
      .rootDisk(template.disk)
      // `mirror`: modes set in the VM reach the host, so git sees new files and exec bits as they are.
      .volume(sandbox.path, (mount) => mount.bind(sandbox.path).hostPermissions("mirror"))
      .workdir(sandbox.path)
      .idleTimeoutSeconds(IDLE_SECONDS)
      .connectOrCreate();
    this.follow(sandbox.id, vm);
    return vm;
  }

  /** Stops the sandbox's VM, if it runs. */
  async stop(sandbox: Sandbox): Promise<void> {
    const vm = await this.find(sandbox);
    if (vm && (await vm.status()) === "running") await vm.stop();
    this.mark(sandbox.id, false);
  }

  /** Stops and removes the sandbox's VM and its disk. */
  async remove(sandbox: Sandbox): Promise<void> {
    await this.stop(sandbox);
    if (await this.find(sandbox)) await Vm.remove(this.name(sandbox));
  }

  /** Runs `script` with `sh` in the sandbox's clone; its output, stdout and stderr as they came, and exit code. */
  async shell(sandbox: Sandbox, script: string): Promise<{ code: number; output: string }> {
    const handle = await (await this.vm(sandbox)).execStreamWith("sh", (exec) =>
      exec.args(["-c", script]).cwd(sandbox.path),
    );
    return collect(handle);
  }

  private name(sandbox: Sandbox): string {
    return `${this.prefix}-${sandbox.id}`;
  }

  private async find(sandbox: Sandbox): Promise<Vm | undefined> {
    try {
      return await Vm.get(this.name(sandbox));
    } catch (error) {
      if (error instanceof SandboxNotFoundError) return undefined;
      throw error;
    }
  }

  /** Marks the sandbox running until its VM stops, by idleness or anything else. */
  private follow(id: string, vm: Vm): void {
    if (this.running.has(id)) return;
    this.mark(id, true);
    void vm.waitUntilStopped().finally(() => this.mark(id, false));
  }

  private mark(id: string, running: boolean): void {
    if (this.running.has(id) === running) return;
    if (running) this.running.add(id);
    else this.running.delete(id);
    for (const watch of this.watches) watch.advance([...this.running], BACKGROUND_CONTEXT);
  }
}

/** A finished command's combined output and exit code. */
async function collect(handle: ExecHandle): Promise<{ code: number; output: string }> {
  const decoder = new TextDecoder();
  let output = "";
  for await (const event of handle) {
    if (event.kind === "stdout" || event.kind === "stderr") output += decoder.decode(event.data, { stream: true });
  }
  return { code: (await handle.wait()).code, output: output + decoder.decode() };
}
