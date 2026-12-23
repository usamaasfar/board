import type { Template } from "../../config/schema.ts";
import { type Identity, RAW_ATTRIBUTES, type RoomBase, type RoomSeed } from "./repository.ts";
import type { Vm } from "./vm.ts";

const SEED = "/tmp/seed.bundle";
const PULL = "/tmp/pull.bundle";
const PUSH = "/tmp/push.bundle";

/**
 * Clones a bundle of the repository into the VM's `/work` on `branch`, sets the author, and runs setup there. Returns
 * the commit the room starts from: what its changes are measured against.
 */
export async function seedClone(
  vm: Vm,
  name: string,
  bundle: string,
  branch: string,
  template: Template,
  author: Identity,
  base: RoomBase | null,
): Promise<string> {
  await vm.upload(name, bundle, SEED);
  const steps = [`git clone -q --no-checkout ${SEED} /work`, `rm ${SEED}`, "cd /work"];
  if (base) {
    const missing = `Pinned commit ${base.commit} is no longer in the bundle from ${base.branch}. Restore the branch history or create a new room.`;
    steps.push(
      `(git cat-file -e ${quote(`${base.commit}^{commit}`)} 2>/dev/null || { echo ${quote(missing)} >&2; exit 1; })`,
    );
  }
  steps.push(`git checkout -q -b ${branch} ${quote(base?.commit ?? "HEAD")}`, "git rev-parse HEAD");
  const output = await vm.run(name, steps.join(" && "));
  await setAuthor(vm, name, author);
  if (template.setup) await vm.run(name, `cd /work && ${template.setup}`);
  return output.split("\n").at(-1) ?? "";
}

/** Imports the private seed without configuring a remote or reading the clone outside the VM. */
export async function seedRoom(
  vm: Vm,
  name: string,
  bundle: string,
  branch: string,
  template: Template,
  author: Identity,
  base: RoomBase,
  seed: RoomSeed,
): Promise<void> {
  await vm.upload(name, bundle, SEED);
  try {
    await vm.run(
      name,
      `set -e
cd /work
git init -q --object-format=${base.commit.length === 64 ? "sha256" : "sha1"}
git fetch --no-tags ${SEED} 'refs/heads/*:refs/board/*'
${
  seed.worktree
    ? `mkdir -p .git/info
printf '%s\\n' ${quote(RAW_ATTRIBUTES)} > .git/info/attributes`
    : ""
}
git checkout -q -b ${branch} ${quote(base.commit)}
git cat-file -e ${quote(`${seed.comparison.commit}^{commit}`)}
${
  seed.worktree
    ? `git restore --source=refs/board/snapshot --worktree -- .
# A file staged despite ignore rules must still show up as uncommitted work.
git ls-files --others --ignored --exclude-standard -z |
  git --literal-pathspecs add -N -f --pathspec-from-file=- --pathspec-file-nul
git update-ref -d refs/board/snapshot
rm -f .git/info/attributes`
    : ""
}
git update-ref -d refs/board/start
rm -f .git/FETCH_HEAD`,
    );
  } finally {
    await vm.run(name, `rm -f ${SEED}`).catch(() => {});
  }
  await setAuthor(vm, name, author);
  if (template.setup) await vm.run(name, `cd /work && ${template.setup}`);
}

/** A value as one shell word. */
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** Makes the room's commits by `author`. */
export async function setAuthor(vm: Vm, name: string, author: Identity): Promise<void> {
  await vm.run(
    name,
    `cd /work && git config user.name ${quote(author.name)} && git config user.email ${quote(author.email)}`,
  );
}

/** Merges `branch`, from a bundle of the repository, into the room's branch. A conflict leaves the clone as it was. */
export async function mergeBundle(vm: Vm, name: string, bundle: string, branch: string): Promise<string> {
  await vm.upload(name, bundle, PULL);
  const output = await vm.run(
    name,
    `cd /work && git fetch ${PULL} ${branch} && (git merge --no-edit FETCH_HEAD || (git merge --abort; exit 1)); rm -f ${PULL}`,
  );
  return output;
}

/** Writes a bundle of the room's `branch` to the host file `bundle`. */
export async function exportBranch(vm: Vm, name: string, branch: string, bundle: string): Promise<void> {
  // Whatever the workers left uncommitted goes on the branch too.
  await vm.run(
    name,
    `cd /work && git add -A && (git diff --cached --quiet || git commit -qm "Work in the room's sandbox") && git bundle create ${PUSH} ${branch}`,
  );
  await vm.download(name, PUSH, bundle);
}
