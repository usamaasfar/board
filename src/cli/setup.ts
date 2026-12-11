import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import type { AuthInteraction, AuthType, Models } from "@earendil-works/pi-ai";
import { type Config, ConfigError, loadConfig, loadEnv, type McpServer } from "../config.ts";
import { isPulled, pull } from "../images.ts";
import { connectMcp, McpSignInRequired, signInMcp } from "../mcp.ts";
import { loadModels, providersOf, splitModel } from "../models.ts";
import { home, nameTakenBy, taken } from "../paths.ts";
import { cancelled, Screen } from "./screen.ts";
import { launch, runningBoard, stop } from "./server-process.ts";

/**
 * The board a command means: the path given, else the running board, else `BOARD_FILE` (`bun board` sets it to
 * `board-dev.yaml`), else the `board.yaml` here.
 */
export async function boardPath(path: string | undefined): Promise<string> {
  return path ?? (await runningBoard())?.file ?? process.env.BOARD_FILE ?? ".";
}

/**
 * Starts the board of `path` (a `board.yaml`, or a directory with one): checks `board.yaml`, signs in to every model
 * provider and MCP server its agents use, asking where something is missing, then starts the server. A board already
 * running for the same file is left as it is; another one is stopped first. False when it didn't start.
 */
export async function startBoard(path: string, { restart = false } = {}): Promise<boolean> {
  const screen = new Screen();
  try {
    const config = await check(screen, path);
    if (!config) return false;
    const running = (await runningBoard())?.file;
    if (running === config.file && !restart) {
      screen.ok("Already running");
      return true;
    }
    if (!(await signIn(screen, config))) return false;
    if (!(await pullImages(screen, config))) return false;
    screen.section("Server");
    if (running) await stop();
    if (running && running !== config.file) screen.ok("Stopped", shortPath(running));
    await launch(config.file);
    screen.ok(running === config.file ? "Restarted" : "Started", shortPath(home.log));
    return true;
  } catch (error) {
    if (error === cancelled || screen.signal.aborted) screen.note("Cancelled.");
    else screen.fail(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await screen.close();
  }
}

/** `board.yaml` of `path`, checked, with its counts on the screen; undefined, with its problems shown, when it's wrong. */
export async function check(screen: Screen, path: string): Promise<Config | undefined> {
  try {
    const config = await loadConfig(path);
    loadEnv(config);
    screen.title(`board · ${config.name}`, shortPath(config.file));
    screen.section("board.yaml");
    const counts = [
      count(config.agents.length, "agent"),
      count(config.channels.length, "channel"),
      count(config.statuses.length, "status", "statuses"),
      count(config.labels.length, "label"),
      count(config.mcp.length, "MCP server"),
      count(config.templates.length, "sandbox template"),
    ];
    screen.ok(counts.join(" · "));
    const owner = nameTakenBy(config.name, config.file);
    if (!owner) return config;
    screen.fail(taken(config.name, shortPath(owner)));
    return undefined;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    screen.title("board", shortPath(error.file));
    screen.section("board.yaml");
    for (const problem of error.problems) screen.fail(problem);
    return undefined;
  }
}

/** Every provider and MCP server the agents use, signed in. False when one couldn't be. */
async function signIn(screen: Screen, config: Config): Promise<boolean> {
  let ok = true;
  const models = loadModels();
  screen.section("Models");
  for (const agent of config.agents) {
    if (!models.getModel(...splitModel(agent.model))) {
      screen.fail(agent.model, `${agent.name} · unknown model`);
      ok = false;
    }
  }
  for (const [provider, agents] of providersOf(config.agents)) {
    const auth = (await models.checkAuth(provider)) ?? (await login(screen, models, provider));
    if (auth) screen.ok(provider, `${agents.join(", ")} · ${auth.source ?? auth.type}`);
    else {
      screen.fail(provider, `${agents.join(", ")} · not signed in`);
      ok = false;
    }
  }

  if (config.mcp.length) screen.section("MCP");
  for (const server of config.mcp) {
    const users = config.agents.filter((agent) => agent.mcp.includes(server.name)).map((agent) => agent.name);
    try {
      await connect(screen, server).then((client) => client.close());
      screen.ok(server.name, users.join(", ") || "no agent uses it");
    } catch (error) {
      if (error === cancelled) throw error;
      screen.fail(server.name, error instanceof Error ? error.message : String(error));
      ok = false;
    }
  }
  return ok;
}

/** Every template's image, pulled, which also shows that sandboxes run here. False when one couldn't be. */
async function pullImages(screen: Screen, config: Config): Promise<boolean> {
  screen.section("Sandboxes");
  let ok = true;
  for (const image of new Set(config.templates.map((template) => template.image))) {
    const users = config.templates.filter((template) => template.image === image).map((template) => template.name);
    try {
      if (!(await isPulled(image))) {
        screen.note(`Pulling ${image}…`);
        await pull(image);
      }
      screen.ok(image, users.join(", "));
    } catch (error) {
      screen.fail(image, error instanceof Error ? error.message : String(error));
      ok = false;
    }
  }
  return ok;
}

/** Signs in to `provider`, asking how when it offers more than one way. Undefined when it can't here. */
export async function login(screen: Screen, models: Models, provider: string) {
  const { auth, name } = models.getProvider(provider) ?? {};
  const methods: { value: AuthType; label: string }[] = [];
  if (auth?.oauth) methods.push({ value: "oauth", label: auth.oauth.loginLabel ?? auth.oauth.name });
  if (auth?.apiKey?.login) methods.push({ value: "api_key", label: auth.apiKey.name });
  if (!screen.interactive || !methods[0]) return undefined;

  const choice = methods.length === 1 ? methods[0].value : await screen.select(`${name} · sign in with`, methods);
  const method = methods.find((known) => known.value === choice)?.value ?? methods[0].value;
  const links: (() => void)[] = [];
  try {
    await models.login(provider, method, interaction(screen, links), { agentName: "board", getDeviceId: deviceId });
  } finally {
    for (const hide of links) hide();
  }
  return models.checkAuth(provider);
}

/** pi-ai's sign-in prompts on the screen; the links it shows go in `links`, for the caller to hide. */
function interaction(screen: Screen, links: (() => void)[]): AuthInteraction {
  return {
    signal: screen.signal,
    prompt: (prompt) => {
      const signal = prompt.signal ? AbortSignal.any([screen.signal, prompt.signal]) : screen.signal;
      if (prompt.type === "select")
        return screen.select(
          prompt.message,
          prompt.options.map(({ id, label, description }) => ({ value: id, label, description })),
        );
      return screen.input(prompt.message, { secret: prompt.type !== "text", optional: prompt.type === "text", signal });
    },
    notify: (event) => {
      if (event.type === "auth_url")
        links.push(screen.link(event.instructions ?? "Sign in in your browser", event.url));
      else if (event.type === "device_code")
        links.push(screen.link(`Enter code ${event.userCode}`, event.verificationUri));
      else screen.note(event.message);
    },
  };
}

/** A client of `server`, signing in through the browser when it asks. */
async function connect(screen: Screen, server: McpServer) {
  try {
    return await connectMcp(server);
  } catch (error) {
    if (!(error instanceof McpSignInRequired) || !screen.interactive) throw error;
    await browserSignIn(screen, error);
    return connectMcp(server);
  }
}

/** The browser sign-in `required` asks for, its link on the screen until it's done. */
export async function browserSignIn(screen: Screen, required: McpSignInRequired): Promise<void> {
  let hide = () => {};
  try {
    await signInMcp(
      required,
      (url) => {
        hide = screen.link(`Sign in to ${required.server.name}`, url);
      },
      (signal) => screen.input("Or paste the URL the browser ended on", { optional: true, signal }),
      screen.signal,
    );
  } finally {
    hide();
  }
}

/** This installation's ID: made once, then the same every time. pi-ai asks for it synchronously. */
function deviceId(): string {
  try {
    return readFileSync(home.device, "utf8").trim();
  } catch {
    const id = randomUUID();
    mkdirSync(home.dir, { recursive: true, mode: 0o700 });
    writeFileSync(home.device, id, { mode: 0o600 });
    return id;
  }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shortPath = (path: string) => path.replace(homedir(), "~");
