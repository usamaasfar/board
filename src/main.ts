#!/usr/bin/env bun
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { runMain } from "citty";
import board from "./cli/index.ts";

// pi-ai loads each provider's sign-in flow from a path it builds at runtime, which a compiled binary has no files
// for: register them as imports the build bundles in instead.
registerBunOAuthFlows();

const args = process.argv.slice(2);
if (args.length) await runMain(board, { rawArgs: args });
else await (await import("./cli/commands/open.ts")).watch();
