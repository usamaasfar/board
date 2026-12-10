import { createHash } from "node:crypto";
import type { NativeWatch } from "@earendil-works/chord/watch";
import { SandboxNotFoundError, Sandbox as Vm } from "microsandbox";
import type { Exec, Sandbox, Template } from "../contract/index.ts";
import { BoardError } from "./errors.ts";
import { Live } from "./live.ts";

/** A VM with no command for this long stops; the next command starts it again. */
const IDLE_SECONDS = 10 * 60;

/**
 * The board's sandbox VMs, in microsandbox. A VM is named after the board and the sandbox, made from the sandbox's
 * template with its clone mounted at the same path, and started by whatever needs it; microsandbox stops it when it
 * has been idle for a while, and when the server exits.
 */
export class Vms {
  /** Ids of the sandboxes whose VM runs, as this server started them. */
  private readonly running = new Live<string[]>([]);
  private readonly prefix: string;

  /** `templates` is read at each start, so a VM starts from the template as `board.yaml` has it now. */
  constructor(
    /** The board's data folder: it tells boards apart, in any home. */
    data: string,
    private readonly templates: () => Template[],
  ) {
    // VM names are global to the machine: tell boards apart by where their data lives.
    this.prefix = `board-${createHash("sha256").update(data).digest("hex").slice(0, 8)}`;
  }

  /** Ids of the sandboxes whose VM runs, now and after every change. */
  watch(): NativeWatch<string[]> {
    return this.running.watch();
  }

  /** The sandbox's VM, running: created on first use, started again when it stopped. */
  async vm(sandbox: Sandbox): Promise<Vm> {
    const template = this.templates().find((known) => known.name === sandbox.template);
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

  /**
   * Runs `script` with `sh` in the sandbox's clone: its output as it comes, stdout and stderr together, then its exit
   * code. `signal` kills it.
   */
  async *run(sandbox: Sandbox, script: string, signal?: AbortSignal): AsyncGenerator<Exec> {
    const handle = await (await this.vm(sandbox)).execStreamWith("sh", (exec) =>
      exec.args(["-c", script]).cwd(sandbox.path),
    );
    const kill = () => void handle.kill().catch(() => {});
    signal?.addEventListener("abort", kill);
    try {
      const decoder = new TextDecoder();
      for await (const event of handle)
        if (event.kind === "stdout" || event.kind === "stderr")
          yield { output: decoder.decode(event.data, { stream: true }) };
      yield { code: (await handle.wait()).code };
    } finally {
      signal?.removeEventListener("abort", kill);
    }
  }

  /**
   * Runs git in the sandbox's clone, in its VM: its output; a failure throws git's message. Git that writes in the clone
   * runs here, never on the host: the VM keeps reading what it cached, and its git would see a broken repo.
   */
  async git(sandbox: Sandbox, ...args: string[]): Promise<string> {
    const result = await (await this.vm(sandbox)).execWith("git", (exec) => exec.args(args).cwd(sandbox.path));
    if (result.code !== 0) throw new BoardError(result.stderr().trim() || `git ${args.join(" ")} failed.`);
    return result.stdout();
  }

  /** Writes a file in the sandbox's VM, outside its clone. */
  async write(sandbox: Sandbox, path: string, data: Uint8Array): Promise<void> {
    await (await this.vm(sandbox)).fs().write(path, data);
  }

  /** Runs `script` like `run`, to its end: its whole output and exit code. */
  async shell(sandbox: Sandbox, script: string): Promise<{ code: number; output: string }> {
    let output = "";
    let code = 0;
    for await (const part of this.run(sandbox, script)) {
      if ("output" in part) output += part.output;
      else code = part.code;
    }
    return { code, output };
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
    if (this.running.value.includes(id)) return;
    this.mark(id, true);
    void vm.waitUntilStopped().finally(() => this.mark(id, false));
  }

  private mark(id: string, running: boolean): void {
    const ids = this.running.value;
    if (ids.includes(id) === running) return;
    this.running.set(running ? [...ids, id] : ids.filter((known) => known !== id));
  }
}
