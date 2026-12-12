/**
 * A session's transcript, in the shape of factory's dashboard: inputs behind a `┃` bar, one `◆ agent` header per
 * reply, tool calls as one row each, answers as markdown.
 */
import { Markdown, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { theme } from "../../theme.ts";
import type { Item, ToolCall, Transcript } from "../../transcript.ts";
import { author, markdownTheme, spinner, textStyles } from "../style.ts";
import { clock, duration, fit, spread } from "../text.ts";

export interface TranscriptOptions {
  /** Show the answers a manager's agents sent it; the desk leaves them to the manager. */
  replies?: boolean;
  /** Show all output of tool calls, not only the tail of running and failed ones. */
  expanded: boolean;
  /** Show what the model thinks. */
  thinking: boolean;
}

/** Lines of a running or failed tool's output kept in view. */
const OUTPUT_TAIL = 5;

/**
 * `name` is the agent's, never the session's: `◆ tester`, not `tester-6`. `from` is who the inputs come from: the
 * manager, for its agents; none for a manager, whose inputs are yours. While `busy`, the newest reply says so.
 */
export function transcriptLines(
  name: string,
  { items, compacting }: Transcript,
  width: number,
  options: TranscriptOptions,
  from?: string,
  busy = false,
): string[] {
  const lines: string[] = [];
  // Design: one header per reply, `◆ manager` and its time; its steps sit under it with no thought labels between
  // them (`t` shows the thinking itself), and `working…` on the header while it runs.
  const header = (at: number, working: boolean) => {
    const status = working ? ` ${spinner()} ${theme.dim(`working… ${duration(Date.now() - at)}`)}` : "";
    return spread(author(name, `◆ ${name}`, true) + status, theme.dim(clock(at)), width);
  };
  let reply: { at: number; line: number } | undefined;
  let prev: Item["kind"] | undefined;

  for (const item of items) {
    // Design: your chat is you and the manager; its agents' answers are its to read, and a reply's work runs on
    // under one header until the manager writes to you.
    if (item.kind === "input" && item.from && !options.replies) continue;
    if (item.kind === "input" || item.kind === "compacted") {
      lines.push("", ...(item.kind === "input" ? input(item, width, from) : [theme.dim("  · context compacted")]));
      reply = undefined;
    } else {
      if (!reply) {
        reply = { at: item.at, line: lines.length + 1 };
        lines.push("", header(item.at, false));
        prev = undefined;
      }
      const shown = render(item, width, options);
      // Text after a row starts a paragraph, and so does a row after text; rows sit together.
      if (shown.length && prev && (item.kind === "text") !== (prev === "text")) lines.push("");
      lines.push(...shown);
    }
    if (item.kind !== "thinking" || options.thinking) prev = item.kind;
  }
  if (busy && reply) lines[reply.line] = header(reply.at, true);
  else if (busy) lines.push("", header(Date.now(), true));
  // Design: compacting is one spinner line while it runs and one dim line after; no summary, no box.
  if (compacting) lines.push(`  ${spinner()} ${theme.dim("compacting context")}`);

  if (lines[0] === "") lines.shift();
  return lines.length ? lines : [theme.dim("  No messages yet")];
}

/** A reply's step: thinking only when shown. */
function render(
  item: Exclude<Item, { kind: "input" | "compacted" }>,
  width: number,
  options: TranscriptOptions,
): string[] {
  switch (item.kind) {
    case "thinking":
      return options.thinking ? markdown(item, "thinking", width) : [];
    case "text":
      return markdown(item, "answer", width);
    case "tool":
      return tool(item, width, options);
    case "error":
      return wrapTextWithAnsi(item.text, width - 4).map(
        (line, i) => `  ${i ? "  " : `${theme.red("✗")} `}${theme.red(line)}`,
      );
  }
}

/**
 * `┃ manager    14:02`, then the message behind the bar.
 * Design: no name on your messages: the `┃` bar is what tells them from the agents'.
 */
function input(item: Extract<Item, { kind: "input" }>, width: number, sender?: string): string[] {
  const { text, at } = item;
  const from = item.from ?? sender;
  const bar = theme.dim("┃ ");
  const head = from ? [spread(`${bar}${author(from, from, true)}`, theme.dim(clock(at)), width)] : [];
  return [...head, ...wrapTextWithAnsi(text, width - 2).map((line) => bar + theme.text(line))];
}

/**
 * `✓ edit  src/auth/callback.ts  +3 −1`, then the tail of a running or failed call's output (red when failed), or all
 * of it when expanded.
 */
function tool(call: ToolCall, width: number, options: TranscriptOptions): string[] {
  const icon = call.status === "running" ? spinner() : call.status === "ok" ? theme.green("✓") : theme.red("✗");
  const stats = call.stats ? `  ${theme.green(`+${call.stats[0]}`)} ${theme.red(`−${call.stats[1]}`)}` : "";
  const lines = [fit(`  ${icon} ${theme.strong(call.name)}  ${theme.dim(call.summary)}`, stats, width)];

  const failed = call.status === "error";
  const output = call.output.trimEnd().split("\n").filter(Boolean);
  if (!(call.status === "running" || failed || options.expanded) || !output.length) return lines;
  const shown = options.expanded ? output : output.slice(-OUTPUT_TAIL);
  const bar = theme.dim("    │ ");
  const hidden = output.length - shown.length;
  if (hidden > 0) lines.push(bar + theme.dim(`… ${hidden} earlier lines`));
  return [...lines, ...shown.map((line) => truncateToWidth(bar + (failed ? theme.red : theme.muted)(line), width))];
}

/** Text parses once per item; the spinner redraws the transcript several times a second. */
const parsed = new WeakMap<Item, Markdown>();

function markdown(item: Extract<Item, { text: string }>, style: "answer" | "thinking", width: number): string[] {
  let md = parsed.get(item);
  if (!md) {
    md = new Markdown(item.text, 2, 0, markdownTheme, textStyles[style]);
    parsed.set(item, md);
  }
  return [...md.render(width)];
}
