/**
 * A session's transcript, in the shape of factory's dashboard: inputs behind a `┃` bar, one `◆ session` header per
 * reply, tool calls as one row each, answers as markdown.
 */
import { Markdown, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { inputOrigin } from "../../format.ts";
import { theme } from "../../theme.ts";
import type { Item, ToolCall, Transcript } from "../../transcript.ts";
import { author, markdownTheme, spinner, textStyles } from "../style.ts";
import { clock, duration, fit, spread } from "../text.ts";

export interface TranscriptOptions {
  /** Show all output of tool calls, not only the tail of running and failed ones. */
  expanded: boolean;
  /** Show what the model thinks, not only that it thought. */
  thinking: boolean;
}

/** Lines of a running or failed tool's output kept in view. */
const OUTPUT_TAIL = 5;

export function transcriptLines(
  session: string,
  { items, compacting }: Transcript,
  width: number,
  options: TranscriptOptions,
): string[] {
  const lines: string[] = [];
  const header = author(session, `◆ ${session}`, true);
  let inReply = false;

  for (const item of items) {
    const reply = item.kind !== "input";
    // A reply's first thought shares its header; anything else starts under it.
    if (reply && !inReply) {
      lines.push("", item.kind === "thinking" ? `${header} ${thoughtLabel(item)}` : header);
      if (item.kind === "thinking") lines.push(...(options.thinking ? markdown(item, "thinking", width) : []));
      else lines.push(...render(item, width, options));
    } else {
      // Text starts a paragraph; rows sit directly under what came before.
      if (item.kind === "input" || item.kind === "text" || (item.kind === "thinking" && options.thinking))
        lines.push("");
      lines.push(...render(item, width, options));
    }
    inReply = reply;
  }
  if (compacting) lines.push(`  ${spinner()} ${theme.dim("compacting context")}`);

  if (lines[0] === "") lines.shift();
  return lines.length ? lines : [theme.dim("  No messages yet")];
}

function render(item: Item, width: number, options: TranscriptOptions): string[] {
  switch (item.kind) {
    case "input":
      return input(item.text, item.at, width);
    case "thinking":
      return [`  ${thoughtLabel(item)}`, ...(options.thinking ? markdown(item, "thinking", width) : [])];
    case "text":
      return markdown(item, "answer", width);
    case "tool":
      return tool(item, width, options);
    case "error":
      return wrapTextWithAnsi(item.text, width - 4).map(
        (line, i) => `  ${i ? "  " : `${theme.red("✗")} `}${theme.red(line)}`,
      );
    case "compacted":
      // Design: compacting is one spinner line while it runs and this one dim line after; no summary, no box.
      return [theme.dim("  · context compacted")];
  }
}

/** `┃ captain · general/3    14:02`, then the message behind the bar. */
function input(text: string, at: number, width: number): string[] {
  const origin = inputOrigin(text);
  const bar = theme.dim("┃ ");
  const from = `${bar}${author(origin.author, origin.author, true)}${origin.where ? ` ${theme.dim("·")} ${theme.muted(origin.where)}` : ""}`;
  return [
    spread(from, theme.dim(clock(at)), width),
    ...wrapTextWithAnsi(origin.text, width - 2).map((line) => bar + theme.text(line)),
  ];
}

/** `| thinking… 2s` while the model thinks, then `· Thought`. */
function thoughtLabel(item: Extract<Item, { kind: "thinking" }>): string {
  if (item.since === undefined) return theme.dim("· Thought");
  return `${spinner()} ${theme.dim(`thinking… ${duration(Date.now() - item.since)}`)}`;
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
