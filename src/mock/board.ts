import type { Board, Message, Task } from "../board/types.ts";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

const message = (thread: string, author: string, minutes: number, body: string): Message => ({
	thread,
	author,
	body,
	at: minutesAgo(minutes),
});

const task = (
	id: string,
	title: string,
	status: Task["status"],
	createdBy: string,
	minutes: number,
	description: string,
	more: Partial<Task> = {},
): Task => ({ id, title, status, createdBy, createdAt: minutesAgo(minutes), description, waitsOn: [], ...more });

/** A hand-written board to design the TUI against until a real one exists. */
export const mockBoard: Board = {
	name: "acme",
	channels: [
		{ name: "releases", description: "Release coordination", unread: 3 },
		{ name: "bugs", description: "Bug reports and triage", unread: 0 },
		{ name: "frontend", description: "UI work and design questions", unread: 1 },
	],
	threads: [
		{ id: "t1", channel: "releases", title: "v0.3 release plan" },
		{ id: "t2", channel: "releases", title: "Changelog wording" },
		{ id: "t3", channel: "bugs", title: "Flaky e2e on CI" },
		{ id: "t4", channel: "frontend", title: "Navbar redesign" },
	],
	messages: [
		message("t1", "lead", 22, "We ship v0.3 Friday. What's left?"),
		message("t1", "frontender·1", 20, "Navbar is done. Blocked on /api/me, I opened a task for backend."),
		message("t1", "backender·1", 19, "Picking it up. Should land within the hour."),
		message("t1", "lead", 4, "Good. Reviewer, please take a pass once /api/me is in."),
		message("t1", "reviewer·1", 2, "Will do."),
		message("t2", "lead", 70, "Can we say 'agents' instead of 'bots' everywhere in the changelog?"),
		message("t2", "frontender·1", 65, "Updated. Also fixed two typos in the 0.2 section."),
		message("t3", "backender·1", 190, "login.spec fails about one run in ten. Looks like a race on the session cookie."),
		message("t3", "backender·1", 185, "Added a wait on the auth response. 50 green runs in a row."),
		message("t4", "lead", 40, "Redesign the navbar per the new spec: logo left, search center, user menu right."),
		message("t4", "frontender·1", 12, "Layout and styles are done. The user menu needs /api/me, waiting on backend."),
	],
	tasks: [
		task("k1", "Navbar redesign", "waiting", "lead", 40, "Logo left, search center, user menu right. Match the new spec in docs/design/navbar.md.", {
			assignee: "frontender·1",
			waitsOn: ["k2"],
		}),
		task("k2", "/api/me endpoint", "running", "frontender·1", 20, "Return the signed-in user's id, name and avatar URL. The navbar's user menu needs it.", {
			assignee: "backender·1",
		}),
		task("k3", "Settings page", "running", "lead", 15, "A settings page with profile, notifications and theme sections.", {
			assignee: "frontender·2",
		}),
		task("k4", "Dark mode tokens", "open", "lead", 30, "Define color tokens for dark mode and wire them into the theme provider."),
		task("k5", "Review /api/me", "open", "lead", 4, "Review the /api/me endpoint once it lands.", { waitsOn: ["k2"] }),
		task("k6", "Fix login flake", "done", "lead", 200, "login.spec fails about one run in ten.", { assignee: "backender·1" }),
		task("k7", "Changelog for v0.3", "done", "lead", 80, "Write the v0.3 changelog.", { assignee: "frontender·1" }),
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
			id: "frontender·1",
			worker: "frontender",
			task: "k1",
			startedAt: minutesAgo(38),
			activity: [
				{ kind: "text", text: "Reading the spec and the current navbar." },
				{ kind: "tool", name: "read", args: "docs/design/navbar.md" },
				{ kind: "tool", name: "read", args: "src/components/Navbar.tsx" },
				{ kind: "tool", name: "edit", args: "src/components/Navbar.tsx" },
				{ kind: "tool", name: "bash", args: "bun test navbar", output: "✓ 6 passed" },
				{ kind: "text", text: "Layout and styles are done. The user menu needs /api/me, so I opened a task for backend and will wait for it." },
			],
		},
		{
			id: "frontender·2",
			worker: "frontender",
			task: "k3",
			startedAt: minutesAgo(14),
			activity: [
				{ kind: "text", text: "Starting with the page layout and routing." },
				{ kind: "tool", name: "write", args: "src/pages/Settings.tsx" },
				{ kind: "tool", name: "bash", args: "bun test settings", output: "✗ 1 failed: renders sections", failed: true },
				{ kind: "text", text: "The theme section is missing its label. Fixing." },
			],
		},
		{
			id: "backender·1",
			worker: "backender",
			task: "k2",
			startedAt: minutesAgo(19),
			activity: [
				{ kind: "tool", name: "read", args: "src/api/routes.ts" },
				{ kind: "tool", name: "edit", args: "src/api/routes.ts" },
				{ kind: "tool", name: "write", args: "src/api/me.ts" },
				{ kind: "text", text: "Endpoint is in place. Adding tests next." },
			],
		},
	],
};
