import type { Template } from "../../config/schema.ts";

/** What a room's sandbox needs from a virtual machine. `microsandbox.ts` is the real one. */
export interface Vm {
  /** Starts the named VM, creating it from `template` with the host directory `clone` at `/work`. */
  start(name: string, template: Template, clone: string): Promise<void>;
  /** Stops it. Its files stay. */
  stop(name: string): Promise<void>;
  /** Deletes it. */
  remove(name: string): Promise<void>;
  /** Runs a shell script in it and returns what it printed. A failing script throws. */
  run(name: string, script: string): Promise<string>;
  /** Copies a host file into it. */
  upload(name: string, hostFile: string, vmFile: string): Promise<void>;
  /** Copies a file out of it to the host. */
  download(name: string, vmFile: string, hostFile: string): Promise<void>;
  /** The host command that runs `argv` in it, with stdin and stdout piped through. */
  command(name: string, argv: string[]): Promise<string[]>;
}
