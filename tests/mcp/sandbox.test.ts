import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChangesState } from "../../src/shared/sandbox.ts";
import { sameFileChange } from "../../src/shared/sandbox.ts";
import { ANSWER, createFixture, shell, untilMcp } from "./support.ts";

type Fixture = Awaited<ReturnType<typeof createFixture>>;
type Opened = Awaited<ReturnType<Fixture["open"]>>;

async function waitForAnswer(opened: Opened) {
  await untilMcp(opened.board, "initial manager answer through room_read", async () =>
    (await opened.call("room_read", { room: 1 })).text.includes(ANSWER),
  );
}

async function waitForTransferReport(opened: Opened, expected: string, description: string) {
  await untilMcp(opened.board, description, async () => {
    const exchange = await opened.call("room_read", { room: 1, limit: 50 });
    if (!exchange.text.includes(expected)) return false;
    return (await opened.call("room_read", { room: 1 })).text.includes("(open, idle)");
  });
  return opened.call("room_read", { room: 1, limit: 50 });
}

describe("sandboxes over MCP", () => {
  setDefaultTimeout(30_000);

  test("passive reads leave an idle VM stopped while an explicit diff starts it", async () => {
    // Arrange
    await using fixture = await createFixture();
    const first = await fixture.open();
    await first.call("room_create", { message: "Review the changes" });
    await waitForAnswer(first);
    await fixture.wait(first.close(), "first Board close");
    const board = await fixture.open();
    const starts = fixture.vm.counts.starts;

    // Act: reads that only report room state and history must not start the stopped VM.
    const view = await board.call("view");
    const room = await board.call("room_read", { room: 1 });
    const history = await board.call("room_read", { room: 1, limit: 20 });

    // Assert: the VM stays stopped and the room is still readable.
    expect(fixture.vm.counts.starts).toBe(starts);
    expect(view.text).toContain("sandbox idle");
    expect(room.text).toContain("sandbox idle");
    expect(room.text).toContain(ANSWER);
    expect(history.text).toContain("input: Review the changes");

    // Act: an explicit diff asks the VM directly and starts it.
    const diff = await board.call("sandbox_diff", { room: 1 });

    // Assert: only the diff started the VM, and it returned the room's clean changes.
    expect(fixture.vm.counts.starts).toBe(starts + 1);
    expect(diff.isError).toBe(false);
    expect(diff.text).toContain("No changes.");
    expect((await board.call("view")).text).toContain("sandbox running");
  });

  test("a fresh diff stays pinned to the base and includes committed and uncommitted work", async () => {
    // Arrange
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Review my work" });
    await waitForAnswer(board);
    const initial = await board.call("room_read", { room: 1 });
    const base = initial.text.match(/base ([0-9a-f]{7}) \(main\)/)?.[1];
    expect(base).toBeDefined();
    const clone = fixture.vm.clone;

    // The repository advances after the room pinned its base; the room's diff must stay against its own base.
    await writeFile(join(fixture.repo, "repo-later.txt"), "later repository work\n");
    shell(
      fixture.repo,
      `git add repo-later.txt && git commit -q -m "Repository work after room creation"`,
      fixture.repo,
    );
    expect((await board.call("room_read", { room: 1 })).text).toContain(`base ${base} (main)`);

    // Committed work in the room and fresh uncommitted work, including a new file.
    await writeFile(join(clone, "committed.txt"), "committed in the room\n");
    shell(clone, `git add committed.txt && git commit -q -m "Room commit"`, clone);
    await writeFile(join(clone, "README.md"), "# Fixture\nuncommitted line\n");
    await writeFile(join(clone, "draft.md"), "fresh uncommitted file\n");

    // Act
    const diff = await board.call("sandbox_diff", { room: 1 });
    const patch = await board.call("sandbox_diff", { room: 1, path: "README.md" });

    // Assert: committed, uncommitted and new files are all measured against the pinned base.
    expect(diff.isError).toBe(false);
    expect(diff.text).toContain(`#1 · base ${base}`);
    expect(diff.text).toContain("Changes  +3 −0");
    expect(diff.text).toContain("committed.txt");
    expect(diff.text).toContain("draft.md");
    expect(diff.text).toContain("README.md");
    expect(diff.text).not.toContain("repo-later.txt");
    expect(patch.isError).toBe(false);
    expect(patch.text).toContain("+uncommitted line");

    // Act: change the room again and read again; nothing is cached.
    await writeFile(join(clone, "README.md"), "# Fixture\nuncommitted line\nlater line\n");
    const fresh = await board.call("sandbox_diff", { room: 1 });
    const freshPatch = await board.call("sandbox_diff", { room: 1, path: "README.md" });

    // Assert: the fresh diff includes the later work as well.
    expect(fresh.isError).toBe(false);
    expect(fresh.text).toContain(`#1 · base ${base}`);
    expect(fresh.text).toContain("Changes  +4 −0");
    expect(freshPatch.text).toContain("+later line");
  });

  test("a clean read is not an error while a failed VM read is reported and can recover", async () => {
    // Arrange
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Inspect an empty change set" });
    await waitForAnswer(board);

    // Act: read a clean sandbox.
    const clean = await board.call("sandbox_diff", { room: 1 });

    // Assert: a clean sandbox is a successful read with no changes, and an absent path is named.
    expect(clean.isError).toBe(false);
    expect(clean.text).toMatch(/#1 · base [0-9a-f]{7}\nNo changes\.$/);
    const missing = await board.call("sandbox_diff", { room: 1, path: "missing.txt" });
    expect(missing.isError).toBe(false);
    expect(missing.text).toContain('Path "missing.txt" is not in #1\'s changes.');

    // Act: fail the VM read.
    fixture.vm.handlers.onRun = () => {
      throw new Error("sandbox read failed: git is unavailable");
    };
    const failed = await board.call("sandbox_diff", { room: 1 });

    // Assert: the failure is an error, not an empty/clean result, and the room stays readable.
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("sandbox read failed: git is unavailable");
    expect(failed.text).not.toContain("No changes.");
    expect((await board.call("room_read", { room: 1 })).text).toContain("(open, idle)");

    // Act: clear the failure and read again.
    fixture.vm.handlers.onRun = undefined;
    const recovered = await board.call("sandbox_diff", { room: 1 });

    // Assert: the next read succeeds cleanly.
    expect(recovered.isError).toBe(false);
    expect(recovered.text).toContain("No changes.");
  });

  test("export refuses a checked-out repository branch with room work already committed without changing either side", async () => {
    // Arrange
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Land the room change" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;

    // Commit room work first so a refused export leaves both sides unchanged; the repository has an uncommitted change.
    await writeFile(join(clone, "room.txt"), "room work\n");
    shell(clone, `git add room.txt && git commit -q -m "Room work"`, clone);
    await writeFile(join(fixture.repo, "README.md"), "# Fixture\nrepository working change\n");
    const repoHead = shell(fixture.repo, "git rev-parse HEAD", fixture.repo);
    const repoStatus = shell(fixture.repo, "git status --porcelain", fixture.repo);
    const repoReadme = await readFile(join(fixture.repo, "README.md"), "utf8");
    const roomHead = shell(clone, "git rev-parse HEAD", clone);
    const roomStatus = shell(clone, "git status --porcelain", clone);

    // Act: export onto main, which is checked out in the repository.
    const queued = await board.call("sandbox_export", { room: 1, branch: "main" });
    expect(queued.isError).toBe(false);
    expect(queued.text).toContain("Exporting #1's work to main.");

    // Assert: the repository and the room are both unchanged, and the manager sees Git's refusal.
    const report = await waitForTransferReport(board, "refusing to fetch into branch", "checked-out export refusal");
    expect(report.text).toContain("[sandbox] push failed:");
    expect(report.text).toContain("refs/heads/main");
    expect(shell(fixture.repo, "git rev-parse HEAD", fixture.repo)).toBe(repoHead);
    expect(shell(fixture.repo, "git status --porcelain", fixture.repo)).toBe(repoStatus);
    expect(await readFile(join(fixture.repo, "README.md"), "utf8")).toBe(repoReadme);
    expect(existsSync(join(fixture.repo, "room.txt"))).toBe(false);
    expect(shell(clone, "git rev-parse HEAD", clone)).toBe(roomHead);
    expect(shell(clone, "git status --porcelain", clone)).toBe(roomStatus);
    expect(await readFile(join(clone, "room.txt"), "utf8")).toBe("room work\n");
    expect((await board.call("sandbox_diff", { room: 1 })).text).toContain("room.txt");
  });

  test("export refuses a diverged repository branch with room work already committed without changing either side", async () => {
    // Arrange
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Land the room change" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;

    // The repository branch has a commit the room does not, and is not checked out.
    shell(
      fixture.repo,
      `git checkout -q -b review/diverged && echo "repository work" > repo.txt && git add repo.txt && git commit -q -m "Repository work" && git checkout -q main`,
      fixture.repo,
    );
    // Commit room work first so a refused export leaves both sides unchanged.
    await writeFile(join(clone, "room.txt"), "room work\n");
    shell(clone, `git add room.txt && git commit -q -m "Room work"`, clone);

    const mainHead = shell(fixture.repo, "git rev-parse HEAD", fixture.repo);
    const divergedHead = shell(fixture.repo, "git rev-parse review/diverged", fixture.repo);
    const repoStatus = shell(fixture.repo, "git status --porcelain", fixture.repo);
    const roomHead = shell(clone, "git rev-parse HEAD", clone);
    const roomStatus = shell(clone, "git status --porcelain", clone);

    // Act
    const queued = await board.call("sandbox_export", { room: 1, branch: "review/diverged" });
    expect(queued.isError).toBe(false);
    expect(queued.text).toContain("Exporting #1's work to review/diverged.");

    // Assert: Git's non-fast-forward refusal is reported and neither branch moved.
    const report = await waitForTransferReport(board, "non-fast-forward", "diverged export refusal");
    expect(report.text).toContain("[sandbox] push failed:");
    expect(report.text).toContain("review/diverged");
    expect(shell(fixture.repo, "git rev-parse review/diverged", fixture.repo)).toBe(divergedHead);
    expect(shell(fixture.repo, "git rev-parse HEAD", fixture.repo)).toBe(mainHead);
    expect(shell(fixture.repo, "git status --porcelain", fixture.repo)).toBe(repoStatus);
    expect(shell(fixture.repo, "git show review/diverged:repo.txt", fixture.repo)).toBe("repository work");
    expect(existsSync(join(fixture.repo, "room.txt"))).toBe(false);
    expect(shell(clone, "git rev-parse HEAD", clone)).toBe(roomHead);
    expect(shell(clone, "git status --porcelain", clone)).toBe(roomStatus);
    expect(await readFile(join(clone, "room.txt"), "utf8")).toBe("room work\n");
    expect(existsSync(join(clone, "repo.txt"))).toBe(false);
    expect((await board.call("sandbox_diff", { room: 1 })).text).toContain("room.txt");
  });

  test("a conflicting import reports the conflict and preserves the room's edits", async () => {
    // Arrange
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Bring in the branch" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;

    shell(
      fixture.repo,
      `git checkout -q -b feature/conflict && printf '# Fixture\\nbranch change\\n' > README.md && git add README.md && git commit -q -m "Branch change" && git checkout -q main`,
      fixture.repo,
    );
    await writeFile(join(clone, "README.md"), "# Fixture\nroom change\n");
    shell(clone, `git add README.md && git commit -q -m "Room change"`, clone);
    await writeFile(join(clone, "keep.txt"), "room uncommitted\n");

    const mainHead = shell(fixture.repo, "git rev-parse HEAD", fixture.repo);
    const branchHead = shell(fixture.repo, "git rev-parse feature/conflict", fixture.repo);
    const repoStatus = shell(fixture.repo, "git status --porcelain", fixture.repo);
    const roomHead = shell(clone, "git rev-parse HEAD", clone);
    const roomStatus = shell(clone, "git status --porcelain", clone);

    // Act
    const queued = await board.call("sandbox_import", { room: 1, branch: "feature/conflict" });
    expect(queued.isError).toBe(false);
    expect(queued.text).toContain("Importing feature/conflict into #1.");

    // Assert: the conflict itself is reported to the manager through the room's history.
    const report = await waitForTransferReport(board, "CONFLICT", "conflicting import report");
    expect(report.text).toContain("input: [sandbox]");
    expect(report.text).toContain("Automatic merge failed");

    // Assert: Git's abort left both the repository and the room's committed and uncommitted work untouched.
    expect(shell(fixture.repo, "git rev-parse feature/conflict", fixture.repo)).toBe(branchHead);
    expect(shell(fixture.repo, "git rev-parse HEAD", fixture.repo)).toBe(mainHead);
    expect(shell(fixture.repo, "git status --porcelain", fixture.repo)).toBe(repoStatus);
    expect(await readFile(join(clone, "README.md"), "utf8")).toBe("# Fixture\nroom change\n");
    expect(await readFile(join(clone, "keep.txt"), "utf8")).toBe("room uncommitted\n");
    expect(existsSync(join(clone, ".git", "MERGE_HEAD"))).toBe(false);
    expect(shell(clone, "git rev-parse HEAD", clone)).toBe(roomHead);
    expect(shell(clone, "git status --porcelain", clone)).toBe(roomStatus);
    const diff = await board.call("sandbox_diff", { room: 1 });
    expect(diff.isError).toBe(false);
    expect(diff.text).toContain("README.md");
    expect(diff.text).toContain("keep.txt");
  });
});

async function bounded<T>(promise: Promise<T>, description: string, ms = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}.`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function nextState(
  watch: AsyncGenerator<ChangesState>,
  description = "next changes state",
): Promise<ChangesState> {
  const result = await bounded(watch.next(), description);
  if (result.done) throw new Error(`Changes stream ended while waiting for ${description}.`);
  return result.value;
}

async function waitState(
  watch: AsyncGenerator<ChangesState>,
  description: string,
  predicate: (state: ChangesState) => boolean,
): Promise<ChangesState> {
  for (;;) {
    const state = await nextState(watch, description);
    if (predicate(state)) return state;
  }
}

function changedFile(state: ChangesState, path: string): ChangesState["diff"]["files"][number] {
  const file = state.diff.files.find((entry) => entry.path === path);
  if (!file) throw new Error(`Expected ${path} in the changes state.`);
  return file;
}

async function untilLocal(check: () => boolean | Promise<boolean>, description: string, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    await Bun.sleep(20);
  }
}

/** Captures the five-minute idle timer that releasing the last scoped VM hold schedules. */
function captureIdleTimers() {
  const original = globalThis.setTimeout as unknown as (
    handler: (...values: unknown[]) => unknown,
    timeout?: number,
    ...args: unknown[]
  ) => unknown;
  const callbacks: (() => unknown)[] = [];
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
    handler: (...values: unknown[]) => unknown,
    timeout?: number,
    ...args: unknown[]
  ) => {
    if (timeout === 5 * 60_000 && typeof handler === "function") {
      callbacks.push(() => handler(...args));
      return 0;
    }
    return original(handler, timeout, ...args);
  }) as unknown as typeof setTimeout);
  return { callbacks, restore: () => spy.mockRestore() };
}

describe("live room changes and lazy patches", () => {
  setDefaultTimeout(30_000);

  test("live changes track edits, commits, resets and same-count edits with fresh revisions", async () => {
    // Arrange
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Watch the changes" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;
    const abort = new AbortController();
    const watch = board.board.sandboxes.watchChanges(1, abort.signal);

    // Act/Assert: the initial fresh state is empty.
    const initial = await nextState(watch, "initial changes state");
    expect(initial.base).toMatch(/^[0-9a-f]{7,}$/);
    expect(initial.diff.files).toHaveLength(0);

    // Tracked edit and a new untracked file.
    await writeFile(join(clone, "README.md"), "# Fixture\nedited line\n");
    await writeFile(join(clone, "new.txt"), "new file line\n");
    const edited = await waitState(watch, "edited files state", (state) => state.diff.files.length === 2);
    expect(edited.revision).not.toBe(initial.revision);
    expect(edited.diff.files.map((file) => file.path).sort()).toEqual(["README.md", "new.txt"]);
    expect(edited.diff.added).toBe(2);

    // A commit touches Git metadata and emits a new revision even though the summary is identical.
    shell(clone, `git add -A && git commit -q -m "Room work"`, clone);
    const committed = await waitState(watch, "commit revision", (state) => state.revision !== edited.revision);
    expect(committed.diff.added).toBe(edited.diff.added);
    expect(committed.diff.files.map((file) => file.path).sort()).toEqual(["README.md", "new.txt"]);

    // A hard reset returns to the pinned base.
    shell(clone, `git reset --hard HEAD~1`, clone);
    const resettled = await waitState(watch, "reset to clean state", (state) => state.diff.files.length === 0);
    expect(resettled.revision).not.toBe(committed.revision);

    // Untracked file appears and disappears.
    await writeFile(join(clone, "draft.txt"), "draft line\n");
    const drafted = await waitState(watch, "draft file state", (state) =>
      state.diff.files.some((file) => file.path === "draft.txt"),
    );
    await rm(join(clone, "draft.txt"));
    const deleted = await waitState(watch, "draft removed state", (state) =>
      state.diff.files.every((file) => file.path !== "draft.txt"),
    );
    expect(deleted.revision).not.toBe(drafted.revision);

    // Same line counts, different content: a new revision and a fresh lazy patch.
    await writeFile(join(clone, "same.txt"), "alpha\nbeta\n");
    const beforeEdit = await waitState(watch, "same file state", (state) =>
      state.diff.files.some((file) => file.path === "same.txt"),
    );
    const beforeEntry = changedFile(beforeEdit, "same.txt");
    expect(beforeEntry).toMatchObject({ added: 2, removed: 0 });
    await writeFile(join(clone, "same.txt"), "gamma\ndelta\n");
    const sameCount = await waitState(watch, "same-count revision", (state) => state.revision !== beforeEdit.revision);
    const afterEntry = changedFile(sameCount, "same.txt");
    expect(sameFileChange(beforeEntry, afterEntry)).toBe(true);

    const patch = await board.board.sandboxes.readFilePatch(1, "same.txt");
    expect(patch.status).toBe("ok");
    if (patch.status !== "ok") throw new Error("expected a patch");
    expect(patch.change).toEqual(afterEntry);
    expect(patch.file.patch).toContain("+gamma");
    expect(patch.file.patch).toContain("+delta");
    expect(patch.revision).toBe(sameCount.revision);

    // Aborting the last subscriber ends the stream and drops the shared observation; a new viewer gets a fresh one.
    const pending = watch.next();
    abort.abort();
    expect((await bounded(pending, "aborted watch end")).done).toBe(true);

    const abortAgain = new AbortController();
    const freshWatch = board.board.sandboxes.watchChanges(1, abortAgain.signal);
    const fresh = await nextState(freshWatch, "fresh observation state");
    expect(fresh.revision).not.toBe(sameCount.revision);
    expect(fresh.diff.files.some((file) => file.path === "same.txt")).toBe(true);
    const freshPending = freshWatch.next();
    abortAgain.abort();
    expect((await bounded(freshPending, "fresh watch abort")).done).toBe(true);
  });

  test("lazy patches reject a racing summary mismatch and accept unrelated-file revision churn", async () => {
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Check patch coherency" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;
    const abort = new AbortController();
    const watch = board.board.sandboxes.watchChanges(1, abort.signal);
    await nextState(watch, "initial state");

    await writeFile(join(clone, "target.txt"), "one\n");
    const first = await waitState(watch, "target file", (state) =>
      state.diff.files.some((file) => file.path === "target.txt"),
    );
    const targetEntry = changedFile(first, "target.txt");

    // Unrelated file churn creates a new revision; a matching selected-file entry is still accepted.
    await writeFile(join(clone, "other.txt"), "other\n");
    const churned = await waitState(watch, "unrelated churn", (state) =>
      state.diff.files.some((file) => file.path === "other.txt"),
    );
    const churnEntry = changedFile(churned, "target.txt");
    expect(sameFileChange(targetEntry, churnEntry)).toBe(true);
    const matching = await board.board.sandboxes.readFilePatch(1, "target.txt");
    expect(matching.status).toBe("ok");
    if (matching.status !== "ok") throw new Error("expected a patch");
    expect(sameFileChange(matching.change, churnEntry)).toBe(true);
    expect(matching.revision).toBe(churned.revision);

    // Edit that changes the file's counts; read its patch before the watcher folds the edit in.
    await writeFile(join(clone, "target.txt"), "one\ntwo\n");
    const racing = await board.board.sandboxes.readFilePatch(1, "target.txt");
    expect(racing.status).toBe("stale");
    const updated = await waitState(watch, "target count update", (state) =>
      state.diff.files.some((file) => file.path === "target.txt" && file.added === 2),
    );
    const refreshed = await board.board.sandboxes.readFilePatch(1, "target.txt");
    expect(refreshed.status).toBe("ok");
    if (refreshed.status !== "ok") throw new Error("expected a patch");
    expect(refreshed.change).toMatchObject({ path: "target.txt", added: 2, removed: 0 });
    expect(refreshed.file.patch).toContain("+two");
    expect(refreshed.revision).toBe(updated.revision);

    // A path with spaces is read and validated without quoting drift.
    await mkdir(join(clone, "space dir"));
    await writeFile(join(clone, "space dir", "a file.txt"), "spaced line\n");
    await waitState(watch, "spaced path state", (state) =>
      state.diff.files.some((file) => file.path === "space dir/a file.txt"),
    );
    const spaced = await board.board.sandboxes.readFilePatch(1, "space dir/a file.txt");
    expect(spaced.status).toBe("ok");
    if (spaced.status !== "ok") throw new Error("expected a spaced patch");
    expect(spaced.change).toMatchObject({ path: "space dir/a file.txt", added: 1, removed: 0 });
    expect(spaced.file.patch).toContain("+spaced line");

    const pending = watch.next();
    abort.abort();
    await bounded(pending, "watch cleanup");
  });

  test("an edit racing the first summary read triggers a follow-up revision", async () => {
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Race the first read" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;
    let raced = false;
    fixture.vm.handlers.onRun = async () => {
      fixture.vm.handlers.onRun = undefined;
      // The summary script already ran; the watcher is attached, so this edit must cause a fresh revision.
      await writeFile(join(clone, "race.txt"), "raced edit\n");
      raced = true;
    };
    const abort = new AbortController();
    const watch = board.board.sandboxes.watchChanges(1, abort.signal);
    const initial = await nextState(watch, "initial summary that raced an edit");
    expect(raced).toBe(true);
    const racedState = await waitState(watch, "follow-up raced revision", (state) =>
      state.diff.files.some((file) => file.path === "race.txt"),
    );
    expect(racedState.revision).not.toBe(initial.revision);

    const pending = watch.next();
    abort.abort();
    await bounded(pending, "raced watch cleanup");
  });

  test("burst edits coalesce, and aborting the last viewer releases its VM hold to idle policy", async () => {
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Watch a burst" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;
    const abort = new AbortController();
    const watch = board.board.sandboxes.watchChanges(1, abort.signal);
    await nextState(watch, "initial state");

    await Promise.all(
      Array.from({ length: 4 }, (_, index) => writeFile(join(clone, `burst-${index + 1}.txt`), `burst ${index + 1}\n`)),
    );
    const emitted: ChangesState[] = [];
    const converged = await waitState(watch, "burst convergence", (state) => {
      emitted.push(state);
      return state.diff.files.filter((file) => file.path.startsWith("burst-")).length === 4;
    });
    expect(converged.diff.files.filter((file) => file.path.startsWith("burst-"))).toHaveLength(4);
    expect(emitted.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < emitted.length; i++) {
      const previous = emitted[i - 1];
      const current = emitted[i];
      if (!previous || !current) throw new Error("expected consecutive burst states");
      expect(current.revision).not.toBe(previous.revision);
    }

    // Abort the last subscriber while capturing the normal idle policy timer that release schedules.
    const idle = captureIdleTimers();
    const pending = watch.next();
    abort.abort();
    expect((await bounded(pending, "aborted last viewer")).done).toBe(true);
    idle.restore();

    expect(idle.callbacks).toHaveLength(1);
    const stopsBefore = fixture.vm.counts.stops;
    const stopIdle = idle.callbacks[0];
    if (!stopIdle) throw new Error("expected an idle timer callback");
    await stopIdle();
    expect(fixture.vm.counts.stops).toBe(stopsBefore + 1);
  });

  test("an abandoned startup still returns to normal idle policy", async () => {
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Abandoned watch" });
    await waitForAnswer(board);
    await board.board.sandboxes.stop(1);
    const start = fixture.pauseStart();
    const abort = new AbortController();
    const watch = board.board.sandboxes.watchChanges(1, abort.signal);
    const next = watch.next();
    await fixture.wait(start.entered.promise, "VM start entered by observation");

    const idle = captureIdleTimers();
    abort.abort();
    expect((await bounded(next, "aborted startup watch")).done).toBe(true);
    expect(idle.callbacks).toHaveLength(0);
    start.release.resolve();
    await untilLocal(() => board.board.sandboxes.state(1).sandbox === "running", "startup to finish after abort");
    idle.restore();
    expect(idle.callbacks).toHaveLength(1);
    const stopsBefore = fixture.vm.counts.stops;
    const stopIdle = idle.callbacks[0];
    if (!stopIdle) throw new Error("expected an idle timer callback");
    await stopIdle();
    expect(fixture.vm.counts.stops).toBe(stopsBefore + 1);
  });

  test("a closed retained room yields one fresh snapshot and lazy patches without a watcher", async () => {
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Inspect after close" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;
    await writeFile(join(clone, "closed.txt"), "closed change\n");
    await board.call("room_close", { room: 1 });
    await untilLocal(async () => {
      const state = await board.board.rooms.state(1);
      return state.state === "closed" && !state.closing;
    }, "room close task");

    const abort = new AbortController();
    const watch = board.board.sandboxes.watchChanges(1, abort.signal);
    const snapshot = await nextState(watch, "closed one-shot snapshot");
    expect(snapshot.diff.files.some((file) => file.path === "closed.txt")).toBe(true);
    expect((await bounded(watch.next(), "closed one-shot end")).done).toBe(true);
    const entry = changedFile(snapshot, "closed.txt");

    const patch = await board.board.sandboxes.readFilePatch(1, "closed.txt");
    expect(patch.status).toBe("ok");
    if (patch.status !== "ok") throw new Error("expected a closed patch");
    expect(patch.change).toEqual(entry);
    expect(patch.file.patch).toContain("+closed change");

    // A lazy watcherless patch is fresh each time: a file made and removed outside the snapshot becomes stale.
    await writeFile(join(clone, "temporary.txt"), "temporary\n");
    const temporary = await board.board.sandboxes.readFilePatch(1, "temporary.txt");
    expect(temporary.status).toBe("ok");
    await rm(join(clone, "temporary.txt"));
    const gone = await board.board.sandboxes.readFilePatch(1, "temporary.txt");
    expect(gone.status).toBe("stale");
  });

  test("two viewers share one VM and observation hub, with independent subscriptions", async () => {
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Watch together" });
    await waitForAnswer(board);
    const clone = fixture.vm.clone;
    const startsBefore = fixture.vm.counts.starts;
    const stopsBefore = fixture.vm.counts.stops;

    const firstAbort = new AbortController();
    const firstWatch = board.board.sandboxes.watchChanges(1, firstAbort.signal);
    const firstInitial = await nextState(firstWatch, "first viewer initial state");
    expect(fixture.vm.counts.starts).toBe(startsBefore);

    // The second viewer joins the existing running VM and forces a fresh revision for both.
    const secondAbort = new AbortController();
    const secondWatch = board.board.sandboxes.watchChanges(1, secondAbort.signal);
    const secondInitial = await nextState(secondWatch, "second viewer fresh initial state");
    expect(fixture.vm.counts.starts).toBe(startsBefore);
    expect(secondInitial.revision).not.toBe(firstInitial.revision);
    expect(secondInitial.revision.split(":")[0]).toBe(firstInitial.revision.split(":")[0]);
    const firstShared = await nextState(firstWatch, "first viewer receives shared fresh revision");
    expect(firstShared.revision).toBe(secondInitial.revision);

    // A later edit reaches both viewers at the same new revision.
    await writeFile(join(clone, "shared.txt"), "shared edit\n");
    const firstEdit = await waitState(firstWatch, "first viewer sees edit", (state) =>
      state.diff.files.some((file) => file.path === "shared.txt"),
    );
    const secondEdit = await waitState(secondWatch, "second viewer sees edit", (state) =>
      state.diff.files.some((file) => file.path === "shared.txt"),
    );
    expect(secondEdit.revision).toBe(firstEdit.revision);
    expect(fixture.vm.counts.starts).toBe(startsBefore);
    expect(fixture.vm.counts.stops).toBe(stopsBefore);

    // Closing one viewer leaves the other watching the same room without stopping its VM.
    const firstPending = firstWatch.next();
    firstAbort.abort();
    expect((await bounded(firstPending, "first viewer abort")).done).toBe(true);
    await writeFile(join(clone, "still-watched.txt"), "still watched\n");
    const afterFirstLeft = await waitState(secondWatch, "second viewer still watches", (state) =>
      state.diff.files.some((file) => file.path === "still-watched.txt"),
    );
    expect(afterFirstLeft.revision).not.toBe(secondEdit.revision);
    expect(fixture.vm.counts.stops).toBe(stopsBefore);

    // Closing the last viewer releases the hold back to idle policy without stopping the VM immediately.
    const secondPending = secondWatch.next();
    secondAbort.abort();
    expect((await bounded(secondPending, "second viewer abort")).done).toBe(true);
    expect(fixture.vm.counts.stops).toBe(stopsBefore);
    expect(fixture.vm.counts.starts).toBe(startsBefore);
  });

  test("stopping a room ends live observation with an error and a recompute failure ends it too", async () => {
    await using fixture = await createFixture();
    const board = await fixture.open();
    await board.call("room_create", { message: "Stop while watching" });
    await waitForAnswer(board);

    const abort = new AbortController();
    const watch = board.board.sandboxes.watchChanges(1, abort.signal);
    await nextState(watch, "initial live state");
    const pending = watch.next();
    let failure: Error | undefined;
    const settled = pending.then(
      () => {
        throw new Error("Expected the stopped room's observation to error.");
      },
      (error) => {
        failure = error instanceof Error ? error : new Error(String(error));
      },
    );
    await board.board.sandboxes.stop(1);
    await bounded(settled, "stopped room error");
    expect(failure?.message).toContain("sandbox stopped");

    // A failing summary recompute also ends the observation with an error instead of stale state.
    fixture.vm.handlers.onRun = () => {
      throw new Error("sandbox read failed: git missing");
    };
    const failingAbort = new AbortController();
    const failing = board.board.sandboxes.watchChanges(1, failingAbort.signal);
    await expect(bounded(failing.next(), "failing initial state")).rejects.toThrow(/git missing/);
    fixture.vm.handlers.onRun = undefined;
  });
});
