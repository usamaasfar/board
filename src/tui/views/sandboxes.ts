import type { Sandbox, Session, Template } from "../../contract/index.ts";
import { theme } from "../../theme.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { author, spinner } from "../style.ts";
import { ago, field, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";

/** What the sandbox views need besides the sandbox: whether its VM runs, and the sessions in it. */
export interface SandboxState {
  running: boolean;
  /** A session in it is working. */
  busy: boolean;
  sessions: Session[];
}

/** Every sandbox: the id, running or stopped, then its template and age. A placeholder until the user's design. */
export function sandboxList(
  sandboxes: Sandbox[],
  state: (sandbox: Sandbox) => SandboxState,
  selected: number,
  focused: boolean,
): Column {
  return listColumn(sandboxes, selected, focused, "No sandboxes", (sandbox, width) => {
    const { running, busy } = state(sandbox);
    const status = busy
      ? `${spinner()} ${theme.text("Running")}`
      : running
        ? theme.text("· Running")
        : theme.dim("· Stopped");
    const right = theme.dim(`${sandbox.template}  ${ago(sandbox.createdAt).padStart(3)}`);
    return spread(`${rowText(sandbox.id.padEnd(8))}${status}`, right, width);
  });
}

/** The selected sandbox: its branch, path, template and sessions. */
export function sandboxDetail(
  sandbox: Sandbox | undefined,
  template: Template | undefined,
  state: SandboxState | undefined,
  scroll: Scroll,
  focused: boolean,
): Column {
  return detailColumn(scroll, focused, (width) => {
    if (!sandbox || !state) return undefined;
    const sessions = state.sessions.map((session) => author(session.id)).join(theme.dim(", "));
    const size = template && `${template.cpus} CPUs · ${template.memory / 1024} GiB · ${template.disk / 1024} GiB disk`;
    return {
      head: [spread(theme.strong(sandbox.id), theme.dim(state.running ? "running" : "stopped"), width), ""],
      body: () => [
        field("branch", theme.text(sandbox.branch)),
        field("template", theme.text(sandbox.template)),
        ...(template ? [field("image", theme.text(template.image)), field("resources", theme.text(size ?? ""))] : []),
        field("path", theme.muted(sandbox.path)),
        field("base", theme.muted(sandbox.base.slice(0, 7))),
        field("created", theme.muted(ago(sandbox.createdAt))),
        "",
        field("sessions", sessions || theme.dim("none")),
      ],
    };
  });
}
