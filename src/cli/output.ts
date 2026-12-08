/** The `--json` flag of commands that print something. */
export const json = { json: { type: "boolean", description: "Print JSON" } } as const;

export function print(value: unknown, text: string, asJson = false): void {
  console.log(asJson ? JSON.stringify(value, null, 2) : text);
}

/** `a b,c`: `[a, b, c]`. */
export function names(values: string[]): string[] {
  return values
    .flatMap((value) => value.split(","))
    .map((name) => name.trim())
    .filter(Boolean);
}

/** The argument, or stdin when it's `-`. */
export async function textOf(value: string): Promise<string> {
  return value === "-" ? (await Bun.stdin.text()).trim() : value;
}
