import { truncateToWidth } from "@earendil-works/pi-tui";
import { theme } from "./theme.ts";

export interface Column {
	render(width: number): string[];
	/** Interior width. Ignored for the last column, which fills the rest. */
	width: number;
	/** The line to keep in view when the content is taller than the column. */
	scrollTo?: number | "end";
}

/** Renders columns side by side inside one box. Columns that don't fit are dropped from the right. */
export function renderFrame(all: Column[], width: number, height: number): string[] {
	const columns = fitting(all, width);
	const widths = columns.map((column) => column.width);
	widths[widths.length - 1] = width - (columns.length + 1) - sum(widths.slice(0, -1));

	const rows = Math.max(0, height - 2);
	const contents = columns.map((column, i) => visibleLines(column, widths[i]!, rows));
	const bar = theme.border("│");
	const rule = (left: string, join: string, right: string) =>
		theme.border(left + widths.map((w) => "─".repeat(w)).join(join) + right);

	const body = Array.from({ length: rows }, (_, row) =>
		bar + contents.map((lines, i) => cell(lines[row] ?? "", widths[i]!)).join(bar) + bar,
	);

	return [rule("┌", "┬", "┐"), ...body, rule("└", "┴", "┘")].map((line) => truncateToWidth(line, width, ""));
}

function fitting(columns: Column[], width: number): Column[] {
	let count = columns.length;
	while (count > 1 && sum(columns.slice(0, count).map((column) => column.width)) + count + 1 > width) count--;
	return columns.slice(0, count);
}

function visibleLines(column: Column, width: number, rows: number): string[] {
	const lines = column.render(Math.max(0, width - 2));
	const target = column.scrollTo === "end" ? lines.length - 1 : (column.scrollTo ?? 0);
	const start = Math.max(0, Math.min(target - rows + 1, lines.length - rows));
	return lines.slice(start, start + rows);
}

function cell(line: string, width: number): string {
	return ` ${truncateToWidth(line, width - 2, "…", true)} `;
}

function sum(values: number[]): number {
	return values.reduce((total, value) => total + value, 0);
}
