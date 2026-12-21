import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CompactionEntry, type LiveState } from "@earendil-works/pi-durable";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { callLine, type Message, messageOf, type Transcript } from "../../shared/transcript.ts";
import { spinner } from "../style.ts";
import { clock, duration } from "../text.ts";
import { paint, palette, theme } from "../theme.ts";

/** What a run did before it answered: its thinking, what it said along the way, and the tools it called. */
export type Activity = { steps: Step[]; start: number; end?: number; live: boolean };

type Step = { kind: "thinking" | "text"; text: string } | { kind: "call"; line: string; state: CallState };

type CallState = "running" | "done" | "failed" | "stopped";

/** Where the context was summarized, a compaction under way, or the newest one that failed. */
export type Compaction = { compacted: number } | { compacting: true } | { compactionFailed: string };

/** The steps a working run shows; the rest fold into a line above them. */
const LIVE_STEPS = 5;

const thinking = paint({ fg: palette.dim, italic: true });

/** Entries never change, so each becomes a message once. */
const messages = new WeakMap<object, Message | undefined>();

/**
 * A conversation in order: the messages before the window, then the window's, each run's activity before its answer.
 * The run under way streams into the last activity, from Pi's live state.
 */
export function timeline({ view, earlier }: Transcript, answerer: string): (Message | Activity | Compaction)[] {
  const live = view.docs["pi.live"] as LiveState | undefined;
  const running = new Set(live?.tools?.filter((slot) => slot.status !== "done").map((slot) => slot.callId));
  const results = new Map<string, boolean>();
  for (const entry of view.entries) {
    const model = entry.model?.[0];
    if (model?.role === "toolResult") results.set(model.toolCallId, model.isError);
  }
  const stateOf = (id: string): CallState => {
    const failed = results.get(id);
    if (failed !== undefined) return failed ? "failed" : "done";
    return running.has(id) ? "running" : "stopped";
  };

  const items: (Message | Activity | Compaction)[] = [...earlier];
  let activity: Activity | undefined;
  const add = (content: AssistantMessage["content"], answered: boolean, at: number, state = stateOf) => {
    const steps = stepsOf(content, answered, state);
    if (!steps.length) return;
    if (!activity) {
      // It started with the message it answers, which may be before the window.
      const answered = items.at(-1);
      activity = { steps: [], start: answered && "at" in answered ? answered.at : at, live: false };
      items.push(activity);
    }
    activity.steps.push(...steps);
  };
  for (const entry of view.entries) {
    const model = entry.model?.[0];
    if (CompactionEntry.is(entry)) {
      activity = undefined;
      items.push({ compacted: model?.timestamp ?? Date.now() });
      continue;
    }
    if (model?.role === "assistant") add(model.content, model.stopReason === "stop", model.timestamp);
    if (!messages.has(entry)) messages.set(entry, messageOf(entry, answerer));
    const message = messages.get(entry);
    if (!message) continue;
    if (activity && model?.role === "assistant") activity.end = message.at;
    activity = undefined;
    items.push(message);
  }
  // Its calls run once the answer streaming now is complete.
  const partial = live?.generation?.message;
  if (partial) add(partial.content as AssistantMessage["content"], false, partial.timestamp, () => "running");
  if (activity && live?.run) activity.live = true;
  if (live?.compactions?.length) items.push({ compacting: true });
  else if (live?.compactionFailure) items.push({ compactionFailed: live.compactionFailure.error });
  return items;
}

function stepsOf(content: AssistantMessage["content"], answered: boolean, stateOf: (id: string) => CallState): Step[] {
  return content.flatMap((part): Step[] => {
    if (part.type === "thinking") return part.thinking.trim() ? [{ kind: "thinking", text: part.thinking }] : [];
    // An answer's text is the answer itself; text before a tool call is a step.
    if (part.type === "text") return answered || !part.text.trim() ? [] : [{ kind: "text", text: part.text }];
    return [{ kind: "call", line: callLine(part), state: stateOf(part.id) }];
  });
}

/**
 * A run's activity: while it works, its newest steps; once done, one line, unless `expanded` shows them all.
 * Expanded, each thought shows its full text, wrapped with line breaks kept; calls and interim text stay compact.
 * Design: steps sit dim between the message a run answers and its answer, so the conversation still reads first.
 */
export function activityLines(activity: Activity, width: number, expanded: boolean): string[] {
  const { steps, start, end, live } = activity;
  const calls = steps.filter((step) => step.kind === "call").length;
  const thoughts = steps.filter((step) => step.kind === "thinking").length;
  // A run that only spoke along the way counts its steps.
  const parts = [calls && plural(calls, "command"), thoughts && plural(thoughts, "thought")].filter(Boolean);
  const count = [
    ...(parts.length ? parts : [plural(steps.length, "step")]),
    ...(end ? [duration(end - start)] : []),
  ].join(" · ");
  if (!live && !expanded) return [`  ${theme.dim(`▸ ${count}`)}`];
  const shown = expanded ? steps : steps.slice(-LIVE_STEPS);
  const hidden = steps.length - shown.length;
  return [
    ...(live ? [] : [`  ${theme.dim(`▾ ${count}`)}`]),
    ...(hidden ? [`  ${theme.dim(`▸ ${plural(hidden, "earlier step")}`)}`] : []),
    ...shown.flatMap((step, i) => stepLines(step, width, live && i === shown.length - 1, expanded)),
  ];
}

/** A compaction: a divider where the summary begins, a spinner while one runs, or why the newest failed. */
export function compactionLines(compaction: Compaction, width: number): string[] {
  if ("compacting" in compaction) return [`  ${spinner()} ${theme.muted("compacting context…")}`];
  if ("compactionFailed" in compaction)
    return [
      truncateToWidth(
        `  ${theme.red("✗")} ${theme.dim(`compaction failed: ${compaction.compactionFailed}`)}`,
        width,
        "…",
      ),
    ];
  const label = ` context compacted · ${clock(compaction.compacted)} `;
  const side = theme.line("─".repeat(Math.max(2, Math.floor((width - label.length) / 2))));
  return [side + theme.dim(label) + side];
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const MARKS: Record<CallState, () => string> = {
  running: spinner,
  done: () => theme.green("✓"),
  failed: () => theme.red("✗"),
  stopped: () => theme.dim("·"),
};

/** A call as one line; thinking and text as wrapped lines: expanded thoughts in full, else streaming lines or the start. */
function stepLines(step: Step, width: number, streaming: boolean, expanded: boolean): string[] {
  if (step.kind === "call") return [truncateToWidth(`  ${MARKS[step.state]()} ${theme.muted(step.line)}`, width, "…")];
  if (expanded && step.kind === "thinking") {
    return step.text
      .trim()
      .split(/\r\n|\r|\n/)
      .flatMap((physical) => {
        if (!physical.trim()) return [""];
        return wrapTextWithAnsi(physical, width - 4).map((line) => `    ${thinking(line)}`);
      });
  }
  const lines = wrapTextWithAnsi(step.text.replace(/\s+/g, " ").trim(), width - 4);
  const kept = streaming ? lines.slice(-3) : lines.slice(0, 2);
  if (!streaming && lines.length > kept.length) kept[kept.length - 1] = `${kept.at(-1)}…`;
  const style = step.kind === "thinking" ? thinking : theme.dim;
  return kept.map((line) => `    ${style(line)}`);
}
