import type { Activity, Board, Message, Task } from "../contract/index.ts";

const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

let messages = 0;
const message = (thread: string, author: string, minutes: number, body: string): Message => ({
  id: `m${++messages}`,
  thread,
  author,
  body,
  at: minutesAgo(minutes),
});

const task = (
  id: string,
  title: string,
  status: Task["status"],
  worker: string,
  createdBy: string,
  minutes: number,
  description: string,
  more: Partial<Task> = {},
): Task => ({
  id,
  title,
  description,
  status,
  worker,
  waitsOn: [],
  createdBy,
  createdAt: minutesAgo(minutes),
  ...more,
});

/** `Omit` that keeps a union's members apart. */
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

/** Numbers activity entries, which need ids unique within their session. */
const activity = (entries: WithoutId<Activity>[]): Activity[] =>
  entries.map((entry, i) => ({ ...entry, id: `a${i + 1}` }));

/** A hand-written board to design the TUI against until a real one exists. */
export const mockBoard: Board = {
  name: "acme",
  channels: [
    { name: "releases", description: "Release coordination" },
    { name: "bugs", description: "Bug reports and triage" },
    { name: "frontend", description: "UI work and design questions" },
  ],
  threads: [
    { id: "t1", channel: "releases", title: "v0.3 release plan" },
    { id: "t2", channel: "releases", title: "Changelog wording" },
    { id: "t3", channel: "bugs", title: "Flaky e2e on CI" },
    { id: "t4", channel: "frontend", title: "Navbar redesign", task: "k1" },
  ],
  messages: [
    message("t1", "lead", 22, "We ship v0.3 Friday. What's left?"),
    message("t1", "frontender·2", 20, "Navbar is done. Blocked on /api/me, I opened a task for backend."),
    message("t1", "backender·2", 19, "Picking it up. Should land within the hour."),
    message("t1", "lead", 4, "Good. Reviewer, please take a pass once /api/me is in."),
    message("t2", "lead", 70, "Can we say 'agents' instead of 'bots' everywhere in the changelog?"),
    message("t2", "frontender·1", 65, "Updated. Also fixed two typos in the 0.2 section."),
    message(
      "t3",
      "backender·1",
      190,
      "login.spec fails about one run in ten. Looks like a race on the session cookie.",
    ),
    message("t3", "backender·1", 185, "Added a wait on the auth response. 50 green runs in a row."),
    message("t4", "lead", 40, "Redesign the navbar per the new spec: logo left, search center, user menu right."),
    message("t4", "frontender·2", 12, "Layout and styles are done. The user menu needs /api/me, waiting on backend."),
  ],
  tasks: [
    task(
      "k1",
      "Navbar redesign",
      "waiting",
      "frontender",
      "lead",
      40,
      "Logo left, search center, user menu right. Match the new spec in docs/design/navbar.md.",
      {
        session: "frontender·2",
        waitsOn: ["k2"],
      },
    ),
    task(
      "k2",
      "/api/me endpoint",
      "running",
      "backender",
      "frontender·2",
      20,
      "Return the signed-in user's id, name and avatar URL. The navbar's user menu needs it.",
      {
        session: "backender·2",
      },
    ),
    task(
      "k3",
      "Settings page",
      "running",
      "frontender",
      "lead",
      15,
      "A settings page with profile, notifications and theme sections.",
      {
        session: "frontender·3",
      },
    ),
    task(
      "k4",
      "Dark mode tokens",
      "open",
      "frontender",
      "lead",
      30,
      "Define color tokens for dark mode and wire them into the theme provider.",
    ),
    task("k5", "Review /api/me", "open", "reviewer", "lead", 4, "Review the /api/me endpoint once it lands.", {
      waitsOn: ["k2"],
    }),
    task("k6", "Fix login flake", "done", "backender", "lead", 200, "login.spec fails about one run in ten.", {
      session: "backender·1",
      result: "Added a wait on the auth response. 50 green runs in a row.",
    }),
    task("k7", "Changelog for v0.3", "done", "frontender", "lead", 80, "Write the v0.3 changelog.", {
      session: "frontender·1",
      result: "Written, and two typos fixed in the 0.2 section.",
    }),
    task("k8", "Legacy navbar fixes", "cancelled", "frontender", "lead", 50, "Fix spacing bugs in the old navbar.", {
      result: "Replaced by the navbar redesign.",
    }),
  ],
  workers: [
    {
      name: "frontender",
      role: "Front-end developer. Builds and fixes UI in React: components, styling, accessibility, and client-side state.",
      model: "anthropic/claude-opus-5-5",
      thinking: "low",
    },
    {
      name: "backender",
      role: "Back-end developer. Designs and builds APIs, data models and background jobs.",
      model: "anthropic/claude-opus-5-5",
      thinking: "medium",
    },
    {
      name: "reviewer",
      role: "Reviews changes for correctness, clarity and test coverage before they merge.",
      model: "anthropic/claude-opus-5-5",
      thinking: "high",
    },
  ],
  sessions: [
    {
      id: "backender·1",
      worker: "backender",
      task: "k6",
      startedAt: minutesAgo(195),
      endedAt: minutesAgo(185),
      activity: activity([
        { kind: "tool", name: "bash", args: "bun test login --repeat 50", output: "✗ 5 failed" },
        { kind: "tool", name: "edit", args: "e2e/login.spec.ts" },
        { kind: "tool", name: "bash", args: "bun test login --repeat 50", output: "✓ 50 passed" },
        { kind: "text", text: "Added a wait on the auth response. 50 green runs in a row." },
      ]),
    },
    {
      id: "frontender·1",
      worker: "frontender",
      task: "k7",
      startedAt: minutesAgo(75),
      endedAt: minutesAgo(65),
      activity: activity([
        { kind: "tool", name: "edit", args: "CHANGELOG.md" },
        { kind: "text", text: "Written, and two typos fixed in the 0.2 section." },
      ]),
    },
    {
      id: "frontender·2",
      worker: "frontender",
      task: "k1",
      startedAt: minutesAgo(38),
      activity: activity([
        { kind: "text", text: "Reading the spec and the current navbar." },
        { kind: "tool", name: "read", args: "docs/design/navbar.md" },
        { kind: "tool", name: "read", args: "src/components/Navbar.tsx" },
        { kind: "tool", name: "edit", args: "src/components/Navbar.tsx" },
        { kind: "tool", name: "bash", args: "bun test navbar", output: "✓ 6 passed" },
        {
          kind: "text",
          text: "Layout and styles are done. The user menu needs /api/me, so I opened a task for backend and will wait for it.",
        },
      ]),
    },
    {
      id: "frontender·3",
      worker: "frontender",
      task: "k3",
      startedAt: minutesAgo(14),
      activity: activity([
        { kind: "text", text: "Starting with the page layout and routing." },
        { kind: "tool", name: "write", args: "src/pages/Settings.tsx" },
        { kind: "tool", name: "bash", args: "bun test settings", output: "✗ 1 failed: renders sections", failed: true },
        { kind: "text", text: "The theme section is missing its label. Fixing." },
      ]),
    },
    {
      id: "backender·2",
      worker: "backender",
      task: "k2",
      startedAt: minutesAgo(19),
      activity: activity([
        { kind: "tool", name: "read", args: "src/api/routes.ts" },
        { kind: "tool", name: "edit", args: "src/api/routes.ts" },
        { kind: "tool", name: "write", args: "src/api/me.ts" },
        { kind: "text", text: "Endpoint is in place. Adding tests next." },
      ]),
    },
  ],
};
