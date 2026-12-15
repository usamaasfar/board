#!/usr/bin/env bun
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { runCommand, runMain } from "citty";
import board from "./cli/index.ts";

// pi-ai loads each provider's sign-in flow from a path it builds at runtime, which a compiled binary has no files
// for: register them as imports the build bundles in instead.
registerBunOAuthFlows();

// With no command, `board` shows the Board that runs.
const args = process.argv.slice(2);
if (args.length === 0) await (await import("./cli/commands/open.ts")).watch();
else if (args.includes("--help") || args.includes("-h")) await runMain(board);
else {
  // citty would print the whole error, with the source around it: in a compiled binary, a page of minified code.
  await runCommand(board, { rawArgs: args }).catch((error: unknown) => {
    console.error(`board: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
