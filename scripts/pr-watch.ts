#!/usr/bin/env bun
import { setTimeout as delay } from "node:timers/promises";

const usage = `Usage: bun /absolute/path/scripts/pr-watch.ts <PR-URL | [HOST/]OWNER/REPO NUMBER> [--timeout SECONDS]
Poll immediately and every 10 seconds (default deadline: 300 seconds).
Requires an authenticated gh. Exit: 0 merged, 1 closed without merge, 2 pending at deadline,
3 gh/response/deadline error, 130/143 interrupted. Compare headRefOid with the published head before acting.`;

type Identity = { host: string; owner: string; repo: string; number: number };
type Snapshot = Identity & { url: string; state: "OPEN" | "CLOSED" | "MERGED"; headRefOid: string };
const part = /^[A-Za-z0-9_.-]+$/;
function identity(host: string, owner: string, repo: string, number: string): Identity {
  const n = Number(number);
  if (
    !part.test(host) ||
    !part.test(owner) ||
    !part.test(repo) ||
    !/^[1-9]\d*$/.test(number) ||
    !Number.isSafeInteger(n)
  )
    throw new Error("Invalid repository or PR number");
  return { host: host.toLowerCase(), owner, repo, number: n };
}
function fromUrl(value: string): Identity {
  if (Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
    throw new Error("Invalid PR URL");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid PR URL");
  }
  const match = /^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)$/.exec(url.pathname);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash || !match)
    throw new Error("Invalid PR URL");
  return identity(url.hostname, match[1] ?? "", match[2] ?? "", match[3] ?? "");
}
function same(a: Identity, b: Identity): boolean {
  return (
    a.host === b.host &&
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.repo.toLowerCase() === b.repo.toLowerCase() &&
    a.number === b.number
  );
}
function snapshot(text: string, target: Identity): Snapshot {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Invalid response JSON");
  }
  if (!data || typeof data !== "object") throw new Error("Invalid response");
  const d = data as Record<string, unknown>;
  if (
    typeof d.url !== "string" ||
    typeof d.number !== "number" ||
    !Number.isSafeInteger(d.number) ||
    (d.state !== "OPEN" && d.state !== "CLOSED" && d.state !== "MERGED") ||
    typeof d.headRefOid !== "string" ||
    !/^[a-fA-F0-9]{40}$/.test(d.headRefOid)
  )
    throw new Error("Invalid response fields");
  const id = fromUrl(d.url);
  if (id.number !== d.number || !same(id, target)) throw new Error("Response identity does not match target");
  return {
    ...id,
    url: `https://${id.host}/${id.owner}/${id.repo}/pull/${id.number}`,
    state: d.state,
    headRefOid: d.headRefOid,
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return 0;
  }
  let seconds = 300;
  if (args.length >= 2 && args.at(-2) === "--timeout") {
    const value = args.pop() ?? "";
    args.pop();
    seconds = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86400)
      throw new Error("Timeout must be 1–86400 seconds");
  }
  let target: Identity;
  if (args.length === 1) target = fromUrl(args[0] ?? "");
  else if (args.length === 2) {
    const parts = (args[0] ?? "").split("/");
    if (parts.length === 2) parts.unshift("github.com");
    if (parts.length !== 3) throw new Error("Expected [HOST/]OWNER/REPO NUMBER");
    target = identity(parts[0] ?? "", parts[1] ?? "", parts[2] ?? "", args[1] ?? "");
  } else throw new Error("Expected a PR URL or repository and number");

  const controller = new AbortController();
  let reason: "deadline" | "SIGINT" | "SIGTERM" = "deadline";
  const deadline = setTimeout(() => controller.abort(), seconds * 1000);
  const interrupt = (signal: "SIGINT" | "SIGTERM") => {
    reason = signal;
    controller.abort();
  };
  const onInt = () => interrupt("SIGINT");
  const onTerm = () => interrupt("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  let last: Snapshot | undefined;
  let checking = false;
  const details = () =>
    `${last ? ` url=${last.url} headRefOid=${last.headRefOid}` : ""} target=${target.host}/${target.owner}/${target.repo}#${target.number}`;
  try {
    while (!controller.signal.aborted) {
      checking = true;
      const child = (() => {
        try {
          return Bun.spawn(
            [
              "gh",
              "pr",
              "view",
              String(target.number),
              "--repo",
              `${target.host}/${target.owner}/${target.repo}`,
              "--json",
              "url,number,state,headRefOid",
            ],
            {
              stdin: "ignore",
              stdout: "pipe",
              stderr: "ignore",
              env: { ...process.env, GH_PROMPT_DISABLED: "1" },
              signal: controller.signal,
              killSignal: "SIGKILL",
              maxBuffer: 65536,
            },
          );
        } catch {
          throw new Error("Unable to start gh");
        }
      })();
      const decoder = new TextDecoder();
      let text = "";
      let size = 0;
      const output = child.stdout.pipeTo(
        new WritableStream({
          write(chunk) {
            size += chunk.byteLength;
            if (size > 65536) {
              child.kill("SIGKILL");
              throw new Error("Response too large");
            }
            text += decoder.decode(chunk, { stream: true });
          },
          close() {
            text += decoder.decode();
          },
        }),
        { signal: controller.signal },
      );
      const [, code] = await Promise.all([output, child.exited]);
      if (controller.signal.aborted) throw new Error("cancelled");
      if (code !== 0) throw new Error(`gh failed (${code})`);
      last = snapshot(text, target);
      checking = false;
      if (last.state === "MERGED") {
        console.log(`MERGED${details()}`);
        return 0;
      }
      if (last.state === "CLOSED") {
        console.log(`CLOSED${details()}`);
        return 1;
      }
      try {
        await delay(10000, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
    if (reason === "deadline") {
      console.log(`PENDING${details()}`);
      return 2;
    }
    console.error(`CANCELLED ${reason}${details()}`);
    return reason === "SIGINT" ? 130 : 143;
  } catch (error) {
    if (controller.signal.aborted && reason !== "deadline") {
      console.error(`CANCELLED ${reason}${details()}`);
      return reason === "SIGINT" ? 130 : 143;
    }
    console.error(
      `ERROR ${controller.signal.aborted && checking ? "deadline while checking gh" : String(error)}${details()}`,
    );
    return 3;
  } finally {
    clearTimeout(deadline);
    process.removeListener("SIGINT", onInt);
    process.removeListener("SIGTERM", onTerm);
  }
}
try {
  process.exitCode = await main();
} catch (error) {
  console.error(`ERROR ${String(error)}\n${usage}`);
  process.exitCode = 3;
}
