#!/usr/bin/env bun
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { runMain } from "citty";
import board, { commands } from "./cli/index.ts";

// pi-ai loads each provider's sign-in flow from a path it builds at runtime, which a compiled binary has no files
// for: register them as imports the build bundles in instead.
registerBunOAuthFlows();

// A command with verbs but nothing of its own to run prints its verbs: `board`, `board thread`.
const args = process.argv.slice(2);
const command = commands[args[0] as keyof typeof commands];
const verbsOnly = command && "subCommands" in command && !("default" in command);
await runMain(board, { rawArgs: args.length === 0 || (args.length === 1 && verbsOnly) ? [...args, "--help"] : args });
