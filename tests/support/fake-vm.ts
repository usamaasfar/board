import { realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { packagedDaemon } from "@earendil-works/pi-env";
import type { Vm } from "../../src/board/sandbox/vm.ts";

const SHELL_TIMEOUT = 5000;

/** Runs the real pi-env daemon on the host scratch clone, translating `/work` paths across the fake VM boundary. */
const DAEMON_PROXY = String.raw`
import { spawn } from "node:child_process";
const daemon = process.argv[1];
const clone = process.argv[2];
const args = process.argv.slice(3);
const toHost = (value) => {
  if (typeof value === "string")
    return value.replace(/(^|[^A-Za-z0-9_.-])\/work(?=$|\/)/g, (_, prefix) => prefix + clone);
  if (Array.isArray(value)) return value.map(toHost);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toHost(item)]));
  return value;
};
const toWork = (value) => {
  if (typeof value === "string") return value.split(clone).join("/work");
  if (Array.isArray(value)) return value.map(toWork);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toWork(item)]));
  return value;
};
const encode = (type, id, json, payload) => {
  const body = Buffer.from(JSON.stringify(json), "utf8");
  const header = Buffer.alloc(13);
  header.writeUInt32BE(9 + body.length + payload.length, 0);
  header.writeUInt8(type, 4);
  header.writeUInt32BE(id, 5);
  header.writeUInt32BE(body.length, 9);
  return Buffer.concat([header, body, payload]);
};
const split = (buffer, onFrame) => {
  let offset = 0;
  while (buffer.length - offset >= 4) {
    const length = buffer.readUInt32BE(offset);
    if (buffer.length - offset < 4 + length) break;
    const body = buffer.subarray(offset + 4, offset + 4 + length);
    const jsonLength = body.readUInt32BE(5);
    onFrame(
      body.readUInt8(0),
      body.readUInt32BE(1),
      JSON.parse(body.subarray(9, 9 + jsonLength).toString("utf8")),
      body.subarray(9 + jsonLength),
    );
    offset += 4 + length;
  }
  return buffer.subarray(offset);
};
const child = spawn(daemon, args, { cwd: clone, stdio: ["pipe", "pipe", "pipe"] });
child.stderr.on("data", (chunk) => process.stderr.write(chunk));
let input = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  input = split(Buffer.concat([input, chunk]), (type, id, json, payload) => {
    child.stdin.write(encode(type, id, type === 1 ? toHost(json) : json, payload));
  });
});
process.stdin.on("end", () => child.stdin.end());
let output = Buffer.alloc(0);
let synced = false;
child.stdout.on("data", (chunk) => {
  output = Buffer.concat([output, chunk]);
  if (!synced) {
    const newline = output.indexOf(0x0a);
    if (newline < 0) return;
    process.stdout.write(output.subarray(0, newline + 1));
    output = output.subarray(newline + 1);
    synced = true;
  }
  output = split(output, (type, id, json, payload) => {
    process.stdout.write(encode(type, id, toWork(json), payload));
  });
});
child.on("exit", (code) => process.exit(code ?? 1));
child.on("error", () => process.exit(1));
process.on("SIGTERM", () => {
  child.kill();
  process.exit(0);
});
`;

/** A value as one shell word. */
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export function shell(cwd: string, command: string, home: string): string {
  const child = Bun.spawnSync(["bash", "-c", command], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    timeout: SHELL_TIMEOUT,
    killSignal: "SIGKILL",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new TextDecoder().decode(child.stderr).trim();
  if (child.exitCode !== 0) {
    throw new Error(stderr || `shell command failed (bound ${SHELL_TIMEOUT}ms, exit ${child.exitCode}).`);
  }
  return new TextDecoder().decode(child.stdout).trim();
}

export function createFakeVm(stageRoot: string) {
  type FakeMachine = { name: string; clone: string; root: string; paths: Map<string, string> };
  const machines = new Map<string, FakeMachine>();
  let current: FakeMachine | undefined;
  const counts = { starts: 0, stops: 0 };
  const handlers: {
    onStart?: (call: number) => void | Promise<void>;
    onRun?: () => void | Promise<void>;
    onStop?: () => void | Promise<void>;
  } = {};
  const machine = () => {
    if (!current) throw new Error("The room's sandbox isn't running.");
    return current;
  };
  const hostPath = (m: FakeMachine, vmPath: string) => {
    const known = m.paths.get(vmPath);
    if (known !== undefined) return known;
    if (vmPath === m.root || vmPath.startsWith(`${m.root}/`)) return vmPath;
    if (vmPath === "/work") return m.clone;
    if (vmPath.startsWith("/work/")) return join(m.clone, vmPath.slice("/work/".length));
    if (vmPath === "/var/lib/board") return join(m.root, "board");
    if (vmPath.startsWith("/var/lib/board/")) return join(m.root, "board", vmPath.slice("/var/lib/board/".length));
    if (vmPath.startsWith("/tmp/")) return join(m.root, "tmp", vmPath.slice("/tmp/".length));
    return join(m.root, vmPath.replace(/^\/+/, ""));
  };
  /**
   * The host's native daemon, copied to scratch: the fake VM runs on the host, while the real Board uploads the Linux
   * guest daemon for its VM.
   */
  const hostDaemon = async (m: { root: string }) => {
    const target = join(m.root, "bin", "pi-env");
    const source = packagedDaemon({
      platform: process.platform === "darwin" ? "darwin" : "linux",
      arch: process.arch === "arm64" ? "arm64" : "x64",
    });
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
    await chmod(target, 0o755);
    return target;
  };
  const vm: Vm = {
    async start(name, _template, clone) {
      counts.starts++;
      await handlers.onStart?.(counts.starts);
      let known = machines.get(name);
      if (!known) {
        const base = join(stageRoot, name);
        await mkdir(join(base, "tmp"), { recursive: true });
        known = { name, clone, root: realpathSync(base), paths: new Map() };
        machines.set(name, known);
      } else {
        await mkdir(join(known.root, "tmp"), { recursive: true });
      }
      known.clone = realpathSync(clone);
      current = known;
    },
    async stop() {
      counts.stops++;
      await handlers.onStop?.();
      current = undefined;
    },
    async run(_name, script) {
      const m = machine();
      let command = script;
      const replacements = [...m.paths.entries()].sort(([a], [b]) => b.length - a.length);
      for (const [vmPath, host] of replacements) command = command.replaceAll(vmPath, quote(host));
      command = command.replaceAll("/tmp/push.bundle", quote(join(m.root, "tmp", "push.bundle")));
      command = command.replaceAll("/var/lib/board", quote(join(m.root, "board")));
      command = command.replaceAll("/work", quote(m.clone));
      const stdout = shell(m.clone, command, m.root);
      await handlers.onRun?.();
      return stdout.split(join(m.root, "board")).join("/var/lib/board").split(m.clone).join("/work");
    },
    async upload(_name, hostFile, vmFile) {
      const m = machine();
      const target = hostPath(m, vmFile);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(hostFile, target);
      m.paths.set(vmFile, target);
    },
    async download(_name, vmFile, hostFile) {
      const m = machine();
      const source = hostPath(m, vmFile);
      await mkdir(dirname(hostFile), { recursive: true });
      await copyFile(source, hostFile);
    },
    async command(_name, argv) {
      const m = machine();
      if (argv.length === 0) throw new Error("Unexpected fake VM command without a program.");
      return [process.execPath, "-e", DAEMON_PROXY, await hostDaemon(m), m.clone, ...argv.slice(1)];
    },
    async remove(name) {
      const known = machines.get(name);
      if (known) {
        await rm(known.root, { recursive: true, force: true });
        machines.delete(name);
      }
      if (current?.name === name) current = undefined;
    },
  };
  return {
    vm,
    counts,
    handlers,
    get clone() {
      return machine().clone;
    },
    get root() {
      return machine().root;
    },
  };
}
