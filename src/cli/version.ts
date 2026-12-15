import pkg from "../../package.json";

/** This board's version: a release's, which the release job sets from its tag, or `0.0.0` from source. */
export const VERSION = pkg.version;

/** Where releases are listed. */
const RELEASES = "https://api.github.com/repos/usamaasfar/board/releases";

/** The newest published release, pre-releases included while this one is a pre-release. Undefined when GitHub can't be reached. */
export async function latest(): Promise<string | undefined> {
  const response = await fetch(`${RELEASES}?per_page=20`, { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const releases = (await response.json()) as { tag_name: string; draft: boolean; prerelease: boolean }[];
  return releases
    .filter((release) => !release.draft && (VERSION.includes("-") || !release.prerelease))
    .map((release) => release.tag_name.replace(/^v/, ""))
    .sort(Bun.semver.order)
    .at(-1);
}
