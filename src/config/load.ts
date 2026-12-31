import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Config, DEFAULT_STATUSES, File } from "./schema.ts";

/** A `board.yaml` that can't be used: every problem, each with where it is. */
class ConfigError extends Error {
  constructor(
    readonly file: string,
    readonly problems: string[],
  ) {
    super(`${file}:\n${problems.join("\n")}`);
  }
}

/** Loads the `.env` next to `board.yaml` into the environment, where workers' API keys can live. Set variables win. */
export function loadEnv({ root }: Pick<Config, "root">): void {
  const file = join(root, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

/** The `board.yaml` of `path`: the file, or the one in the directory. */
function configFile(path: string): string {
  return path.endsWith(".yaml") || path.endsWith(".yml") ? resolve(path) : resolve(path, "board.yaml");
}

/** Reads and checks the `board.yaml` of `path`. */
export async function loadConfig(path: string): Promise<Config> {
  const file = configFile(path);
  const source = Bun.file(file);
  if (!(await source.exists())) throw new ConfigError(file, ["No such file."]);

  let data: unknown;
  try {
    data = Bun.YAML.parse(await source.text());
  } catch (error) {
    throw new ConfigError(file, [error instanceof Error ? error.message : String(error)]);
  }
  const parsed = File.safeParse(data);
  if (!parsed.success) {
    throw new ConfigError(
      file,
      // A bad record key reports its own reason in `issues`.
      parsed.error.issues.map((issue) => {
        const message = issue.code === "invalid_key" ? (issue.issues[0]?.message ?? issue.message) : issue.message;
        return `${issue.path.join(".") || "board.yaml"}: ${message}`;
      }),
    );
  }

  const { name, cwd, manager, workers, statuses, sandbox, mcp } = parsed.data;
  const hires = [{ name: "manager", ...manager }, ...named(workers)];
  const problems = hires.flatMap((hire) =>
    hire.mcp
      .filter((server) => !Object.hasOwn(mcp, server))
      .map((server) => `${hire.name}.mcp: no server "${server}" in mcp`),
  );
  if (Object.hasOwn(workers, "manager")) problems.push("workers.manager: the manager has its own entry, manager:");
  if (problems.length) throw new ConfigError(file, problems);

  const root = dirname(file);
  return {
    name,
    file,
    root,
    cwd: resolve(root, cwd),
    manager: { name: "manager", ...manager },
    workers: named(workers),
    statuses: statuses ? named(statuses) : DEFAULT_STATUSES,
    sandbox,
    mcp: named(mcp),
  };
}

const named = <T>(record: Record<string, T>) => Object.entries(record).map(([name, value]) => ({ name, ...value }));
