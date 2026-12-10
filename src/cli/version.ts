import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import pkg from "../../package.json";
import { home } from "../paths.ts";

/** Set by `scripts/build.ts` from the release's tag. */
declare const BOARD_VERSION: string | undefined;

/** This board's version: a release's, from its tag (`0.1.0-alpha.1`), or `0.0.0` when it runs from source. */
export const VERSION = typeof BOARD_VERSION === "string" ? BOARD_VERSION : pkg.version;

/** Where releases are listed; tests point it at a local server. */
const RELEASES = process.env.BOARD_RELEASES_API ?? "https://api.github.com/repos/usamaasfar/board/releases";
/** How long a release check stays good: one a day is enough for a notice. */
const DAY = 24 * 60 * 60 * 1000;

/**
 * The newest release on GitHub, pre-releases included while this one is a pre-release: an alpha hears of the next
 * alpha, a release only of releases. Undefined when GitHub can't be reached.
 */
export async function latest(signal?: AbortSignal): Promise<string | undefined> {
  const response = await fetch(`${RELEASES}?per_page=20`, { signal }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const releases = (await response.json()) as { tag_name: string; draft: boolean; prerelease: boolean }[];
  const versions = releases
    .filter((release) => !release.draft && (prerelease(VERSION) || !release.prerelease))
    .map((release) => release.tag_name.replace(/^v/, ""));
  return versions.sort(Bun.semver.order).at(-1);
}

/**
 * A newer version than this one, checked at most once a day and stored in the home; quiet when offline, and when
 * running from source, which updates with git.
 */
export async function newer(): Promise<string | undefined> {
  if (VERSION === pkg.version) return undefined;
  const file = join(home.dir, "latest.json");
  const saved = await readFile(file, "utf8")
    .then((text) => JSON.parse(text) as { version?: string; at: number })
    .catch(() => undefined);
  let version = saved?.version;
  if (!saved || Date.now() - saved.at > DAY) {
    // Offline keeps the last answer, and waits a day too: status stays quick.
    version = (await latest(AbortSignal.timeout(2000))) ?? version;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ version, at: Date.now() }));
  }
  return version && Bun.semver.order(version, VERSION) > 0 ? version : undefined;
}

const prerelease = (version: string) => version.includes("-");
