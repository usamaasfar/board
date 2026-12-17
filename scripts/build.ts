/**
 * Builds a release of board for one platform: `dist/board-<platform>.tar.gz`, with `board` (this code and Bun in one
 * binary), `runtime/pi-env/` (the pi-env daemon that runs a room's tools inside its Linux VM) and `runtime-version`
 * (the microsandbox version embedded in board); and `dist/runtime-<platform>.tar.gz`, microsandbox's native addon,
 * `bin/msb` and `lib/libkrunfw`, as its platform package lays them out. The installer reuses a matching runtime
 * instead of downloading it. `bun scripts/build.ts [darwin-arm64|linux-x64|linux-arm64]`, this machine's by default.
 * The version is `package.json`'s: the release job sets it from the tag first.
 */
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $, type BunPlugin } from "bun";

// A VM has its host's architecture: `daemon` is the pi-env build it runs.
const PLATFORMS = {
  "darwin-arm64": { bun: "bun-darwin-arm64", microsandbox: "darwin-arm64", daemon: "pi-env-linux-arm64" },
  "linux-x64": { bun: "bun-linux-x64", microsandbox: "linux-x64-gnu", daemon: "pi-env-linux-x64" },
  "linux-arm64": { bun: "bun-linux-arm64", microsandbox: "linux-arm64-gnu", daemon: "pi-env-linux-arm64" },
} as const;
type Platform = keyof typeof PLATFORMS;

const platform = (process.argv[2] ?? `${process.platform}-${process.arch}`) as Platform;
const target = PLATFORMS[platform];
if (!target) throw new Error(`No release for ${platform}. Platforms: ${Object.keys(PLATFORMS).join(", ")}.`);

const root = join(import.meta.dir, "..");
const out = join(root, "dist", platform);
await rm(out, { recursive: true, force: true });
await mkdir(join(out, "runtime"), { recursive: true });

// microsandbox's platform package: this machine's is installed; others come from npm, at the version installed.
const pkg = `@superradcompany/microsandbox-${target.microsandbox}`;
const version = (await Bun.file(join(root, "node_modules/microsandbox/package.json")).json()).version as string;
const runtime = join(out, "runtime");
const installed = join(root, "node_modules", pkg);
if (await Bun.file(join(installed, "package.json")).exists()) await cp(installed, runtime, { recursive: true });
else {
  const name = pkg.split("/")[1];
  const tarball = await fetch(`https://registry.npmjs.org/${pkg}/-/${name}-${version}.tgz`);
  if (!tarball.ok) throw new Error(`Can't download ${pkg}@${version}: ${tarball.status}.`);
  await Bun.write(join(out, "runtime.tgz"), tarball);
  await $`tar xzf ${join(out, "runtime.tgz")} -C ${runtime} --strip-components 1`;
  await rm(join(out, "runtime.tgz"));
}

const runtimeVersion = (await Bun.file(join(runtime, "package.json")).json()).version as string | undefined;
if (runtimeVersion !== version) throw new Error(`${pkg}@${version} has version ${runtimeVersion}.`);

// pi-env ships its daemons in its package; a compiled binary has no package, so the VM's goes beside it.
const daemon = join("bin", target.daemon, "pi-env");
await cp(join(root, "node_modules/@earendil-works/pi-env", daemon), join(runtime, "pi-env", daemon));
await Bun.write(join(out, "runtime-version"), `${version}\n`);

/**
 * Three places find files in `node_modules`, which a compiled binary has none of: microsandbox's SDK version, read
 * from its `package.json`, and its native addon and `msb`, found in its platform package; and pi-env's daemons, found
 * in its package. All point at `runtime/` beside the binary instead.
 */
const runtimeBeside: BunPlugin = {
  name: "microsandbox-runtime",
  setup(build) {
    const patch = (file: RegExp, from: string, to: string) =>
      build.onLoad({ filter: file }, async (args) => {
        const text = await Bun.file(args.path).text();
        if (!text.includes(from)) throw new Error(`${args.path} changed: can't find ${from}`);
        return { contents: text.replace(from, to), loader: "js" };
      });
    patch(
      /@microsandbox\/core\/dist\/internal\/provider\.js$/,
      'createRequire(import.meta.url)("../../package.json").version',
      JSON.stringify(version),
    );
    patch(
      /microsandbox\/dist\/index\.js$/,
      "const native = require('../native/index.cjs');\n  const path = msbPath();",
      `const runtime = require("node:path").join(require("node:path").dirname(process.execPath), "runtime");
  const native = require(require("node:path").join(runtime, ${JSON.stringify(`microsandbox.${target.microsandbox}.node`)}));
  const path = require("node:path").join(runtime, "bin", "msb");`,
    );
    patch(
      /@earendil-works\/pi-env\/dist\/ssh\.js$/,
      'const packageRoot = fileURLToPath(new URL("..", import.meta.url));',
      'const packageRoot = join(dirname(process.execPath), "runtime", "pi-env");',
    );
  },
};

const result = await Bun.build({
  entrypoints: [join(root, "src/main.ts")],
  compile: { target: target.bun, outfile: join(out, "board") },
  minify: true,
  plugins: [runtimeBeside],
});
if (!result.success) throw new AggregateError(result.logs, "Build failed.");

const nodeFile = `microsandbox.${target.microsandbox}.node`;
const archive = join(root, "dist", `board-${platform}.tar.gz`);
await $`tar czf ${archive} -C ${out} board runtime/pi-env runtime-version`;
const runtimeArchive = join(root, "dist", `runtime-${platform}.tar.gz`);
await $`tar czf ${runtimeArchive} -C ${out} runtime/bin runtime/lib runtime/${nodeFile} runtime/package.json`;
console.log(archive);
console.log(runtimeArchive);
