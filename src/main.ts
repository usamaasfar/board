#!/usr/bin/env bun
import { runMain } from "citty";
import board, { commands } from "./cli/index.ts";

// `board path/to/board.yaml` opens that board: a first argument that is no command is a path for `open`.
const args = process.argv.slice(2);
const [first] = args;
const isPath = first !== undefined && !first.startsWith("-") && !(first in commands);
await runMain(board, { rawArgs: isPath ? ["open", ...args] : args });
