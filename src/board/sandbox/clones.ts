import type { Template } from "../../config/schema.ts";
import type { Vm } from "./vm.ts";

const SEED = "/tmp/seed.bundle";
const PULL = "/tmp/pull.bundle";
const PUSH = "/tmp/push.bundle";

/**
 * Clones a bundle of the repository into the VM's `/work` on `branch`, and runs the template's setup there. Returns the
 * commit the room starts from: what its changes are measured against.
 */
export async function seedClone(
  vm: Vm,
  name: string,
  bundle: string,
  branch: string,
  template: Template,
): Promise<string> {
  await vm.upload(name, bundle, SEED);
  const output = await vm.run(
    name,
    `git clone -q ${SEED} /work && rm ${SEED} && cd /work && git config user.name Board && git config user.email board@localhost && git checkout -q -b ${branch} && git rev-parse HEAD`,
  );
  if (template.setup) await vm.run(name, `cd /work && ${template.setup}`);
  return output.split("\n").at(-1) ?? "";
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
