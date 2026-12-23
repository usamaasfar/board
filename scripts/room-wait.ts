#!/usr/bin/env bun
// One read-only observation. Results are private because room answers can be large or sensitive.
// Usage: bun /absolute/path/room-wait.ts http://127.0.0.1:PORT/mcp SECONDS ROOM [ROOM ...]
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [url, seconds, ...ids] = process.argv.slice(2);
const timeout = Number(seconds);
const rooms = ids.map(Number);
if (
  !url ||
  !/^http:\/\/127\.0\.0\.1:[0-9]+\/mcp$/.test(url) ||
  !seconds ||
  !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(seconds) ||
  !(timeout > 0 && timeout <= 900) ||
  !ids.length ||
  !ids.every((id, i) => /^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(rooms[i]))
) {
  console.error("Usage: room-wait http://127.0.0.1:PORT/mcp SECONDS ROOM [ROOM ...] (seconds > 0 and <= 900)");
  process.exit(1);
}

// Titles (up to 80 UTF-16 units) and answers are unframed. Every real header is a
// candidate; forged headings or status delimiters must make the result ambiguous.
function classify(text: string): string {
  const unique = [...new Set(rooms)];
  const headers = [...text.matchAll(/(?:^|\n\n)#([1-9]\d*) {2}/g)]
    .map((header) => ({
      id: Number(header[1]),
      start: header.index + (header[0].startsWith("\n\n") ? 2 : 0),
      titleStart: header.index + header[0].length,
    }))
    .filter((header) => unique.includes(header.id));
  if (headers.length !== unique.length || headers[0]?.start !== 0 || headers.some((h, i) => h.id !== unique[i]))
    return "result: read file";
  const statuses: string[] = [];
  for (const [i, header] of headers.entries()) {
    // The next unambiguous requested header cannot be inside this record's title.
    const end = Math.min(header.titleStart + 80 + "  settled: ".length, headers[i + 1]?.start ?? text.length);
    const markers = [...text.slice(header.titleStart, end).matchAll(/(?= {2}(pending|settled): )/g)].filter(
      (marker) => marker.index <= 80,
    );
    if (markers.length !== 1) return "result: read file";
    statuses.push(markers[0]?.[1] ?? "");
  }
  return statuses.includes("pending") ? "pending" : "settled outcome";
}

const abort = new AbortController();
const timer = setTimeout(() => abort.abort(), Math.ceil(timeout * 1000) + 30_000);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    abort.abort();
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}

async function store(text: string) {
  const dir = await mkdtemp(join(resolve(tmpdir()), "board-room-wait-"));
  const path = join(dir, "result.txt");
  await writeFile(path, text, { flag: "wx", mode: 0o600 });
  return path;
}

let failure = "observation error";
try {
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "room_wait", arguments: { rooms, timeout } },
    }),
    signal: abort.signal,
  });
  const body = await response.text();
  if (!response.ok) {
    failure = "HTTP error";
    throw new Error(`HTTP ${response.status}\n${body}`);
  }
  failure = "JSON-RPC error";
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const envelope:
    { jsonrpc?: string; id?: number; error?: unknown; result?: { content?: unknown; isError?: boolean } } | undefined =
    type === "application/json"
      ? JSON.parse(body)
      : type === "text/event-stream"
        ? body
            .split(/\r?\n\r?\n/)
            .flatMap((frame) => {
              const data = frame
                .split(/\r?\n/)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).replace(/^ /, ""))
                .join("\n");
              return data ? [JSON.parse(data)] : [];
            })
            .find((message) => message?.id === 1)
        : undefined;
  if (envelope?.jsonrpc !== "2.0" || envelope.id !== 1) throw new Error(`Invalid MCP response\n${body}`);
  if (envelope.error) throw new Error(`JSON-RPC error\n${JSON.stringify(envelope.error)}`);
  failure = "MCP error";
  const result = envelope.result;
  if (
    !Array.isArray(result?.content) ||
    result.content.length !== 1 ||
    result.content[0]?.type !== "text" ||
    typeof result.content[0].text !== "string" ||
    (result.isError !== undefined && typeof result.isError !== "boolean")
  )
    throw new Error(`Invalid MCP result\n${body}`);
  const text: string = result.content[0].text;
  const path = await store(text);
  if (result.isError === true) {
    console.log(`MCP error: ${path}`);
    process.exitCode = 1;
  } else {
    console.log(`${classify(text)}: ${path}`);
  }
} catch (error) {
  try {
    console.log(`${failure}: ${await store(String(error))}`);
  } catch {
    console.error("Observation failed; could not write private diagnostic.");
  }
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
}
