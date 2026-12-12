/** A tool's result: one text part. */
export const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });
