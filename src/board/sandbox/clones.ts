import type { Template } from "../../config/schema.ts";
import type { Identity, RoomBase } from "./repository.ts";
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
