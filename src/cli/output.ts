/** The `--json` flag of commands that print something. */
export const json = { json: { type: "boolean", description: "Print JSON" } } as const;

export function print(value: unknown, text: string, asJson = false): void {
  console.log(asJson ? JSON.stringify(value, null, 2) : text);
}
