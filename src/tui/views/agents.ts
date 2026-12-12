import { Markdown, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { MANAGER } from "../../config.ts";
import { type Agent, type ConversationView, type Sandbox, type Session, sessionName } from "../../contract/index.ts";
import { contextWindow, splitModel } from "../../models.ts";
import { theme } from "../../theme.ts";
import { contextTokens, cost, transcript } from "../../transcript.ts";
import type { SessionState } from "../data.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { author, icons, markdownTheme, textStyles } from "../style.ts";
import { ago, field, spread } from "../text.ts";
import { listColumn } from "./list.ts";
import { type TranscriptOptions, transcriptLines } from "./transcript.ts";

/**
 * An agent's sessions: `◆` while running, `◇` idle, in the agent's pastel like the sidebar; its name in your session,
 * the session (`#6`) and its title, then its age.
 * Design: sessions are numbered in your session (`tester-2` in `#6`), as its manager names them; no spinner, the
 * diamond says it works.
 */
export function sessionList(
  sessions: Session[],
  state: (session: Session) => SessionState,
  sandbox: (session: Session) => Sandbox | undefined,
  selected: number,
  focused: boolean,
): Column {
  return listColumn(sessions, selected, focused, "No sessions", (session, width) => {
    const { busy } = state(session);
    const icon = author(session.agent, busy ? icons.working : icons.resting);
    const where = sandbox(session);
    const name = `${author(session.agent, sessionName(session.id).padEnd(12))}${theme.dim(sessionNumber(session).padEnd(4))}${theme.text(where?.title ?? "")}`;
    return spread(`${icon} ${name}`, theme.dim(ago(session.startedAt).padStart(3)), width);
  });
}

/** `#6`: the session an agent's session works in. */
const sessionNumber = (session: Session) => (session.sandbox ? `#${session.sandbox.replace(/^sb-/, "")}` : "");

export interface SessionDetail {
  agent: Agent;
  /** How many sessions the agent has, and how many are running, for its profile. */
  sessions: { all: number; running: number };
  /** The profile, not the session: while the sidebar has focus, or there's no session. */
  profile: boolean;
  session?: Session;
  state?: SessionState;
  view?: ConversationView;
  unavailable: boolean;
  options: TranscriptOptions;
  scroll: Scroll;
  focused: boolean;
}

/**
 * The selected session's transcript, live, under its title; it follows the newest line until scrolled up. The
 * agent's profile while the sidebar has focus, or it has no session.
 * Design: going through agents in the sidebar always shows who they are; their sessions show from the list on.
 */
export function sessionDetail(detail: SessionDetail): Column {
  const { agent, session, state, view, unavailable, options, scroll, focused } = detail;
  return detailColumn(scroll, focused, (width) => {
    if (detail.profile || !session) return { head: [], body: (w) => profile(agent, detail.sessions, w) };
    return {
      head: [title(agent, session, state?.tasks ?? [], view, width), ""],
      body: (w) => [
        // An agent's messages come from its manager; a manager's are yours, unnamed.
        ...(view
          ? transcriptLines(sessionName(session.id), transcript(view), w, options, MANAGER, Boolean(state?.busy))
          : []),
        ...(unavailable ? ["", theme.dim("Transcript disconnected. Reselect the session to retry.")] : []),
      ],
    };
  });
}

/**
 * `frontender-2 · #6 · t-12, t-14      claude-sonnet-5 · medium · 58% · $0.42`. On narrow columns the model gives way,
 * then the thinking level; the name, the context and the cost stay.
 */
function title(agent: Agent, session: Session, tasks: string[], view: ConversationView | undefined, width: number) {
  const where = [sessionNumber(session), ...tasks].filter(Boolean).join(", ");
  const name =
    author(session.agent, sessionName(session.id), true) + (where ? ` ${theme.dim("·")} ${theme.muted(where)}` : "");
  if (!view) return name;
  const sep = theme.dim(" · ");
  const used = contextTokens(view);
  const window = contextWindow(agent.model);
  const share = used !== undefined && window ? Math.round((used / window) * 100) : undefined;
  // Context turns white once it's nearly full.
  // Design: the only emphasis in the title is the 80% context; no red/amber, colors stay for tool outcomes.
  const context = [
    ...(share === undefined ? [] : [(share >= 80 ? theme.text : theme.dim)(`${share}%`)]),
    theme.dim(`$${cost(view).toFixed(2)}`),
  ].join(sep);
  const options = [
    theme.dim(`${splitModel(agent.model)[1]} · ${agent.thinking}`) + sep + context,
    theme.dim(agent.thinking) + sep + context,
    context,
  ];
  const right = options.find((option) => visibleWidth(name) + visibleWidth(option) + 2 <= width);
  return right ? spread(name, right, width) : name;
}

/**
 * Who the agent is: its role, model and access, then its instructions: the pages they come from, or the text written
 * in `board.yaml`. Then how many sessions it has.
 */
function profile(agent: Agent, sessions: SessionDetail["sessions"], width: number): string[] {
  const { instructions } = agent;
  const count = sessions.all
    ? `${sessions.all} session${sessions.all > 1 ? "s" : ""} · ${sessions.running} running. → to see them.`
    : "No sessions yet. A manager starts one when it brings the agent in.";
  return [
    author(agent.name, agent.name, true),
    "",
    // A `role: |` block in board.yaml breaks its lines; they rejoin to fit the column, as markdown would.
    ...wrapTextWithAnsi(agent.role.trim().replace(/(?<!\n)\n(?!\n)/g, " "), width).map(theme.muted),
    "",
    field("model", theme.text(agent.model)),
    field("thinking", theme.text(agent.thinking)),
    field("mcp", theme.text(agent.mcp.join(", ") || "none")),
    field("skills", theme.text(agent.skills.join(", ") || "none")),
    field("writes", theme.text(Object.keys(agent.pages).join(", ") || "no pages")),
    "",
    theme.dim("Instructions"),
    ...(typeof instructions === "string"
      ? instructions.trim()
        ? new Markdown(instructions.trim(), 0, 0, markdownTheme, textStyles.message).render(width)
        : [theme.muted("none")]
      : instructions.length
        ? instructions.map((path) => `${theme.dim(icons.page)} ${theme.text(path)}`)
        : [theme.muted("none")]),
    "",
    theme.dim(count),
  ];
}
