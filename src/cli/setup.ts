import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import type { AuthInteraction, AuthType, Models } from "@earendil-works/pi-ai";
import { type Config, ConfigError, loadConfig, loadEnv, type McpServer } from "../config.ts";
import type { Auth } from "../integrations/auth.ts";
import { connectMcp, McpSignInRequired, signInMcp } from "../integrations/mcp.ts";
import { loadModels, providersOf, splitModel } from "../integrations/models.ts";
import { deviceIdFile, home } from "../paths.ts";
import { cancelled, type Screen } from "../tui/screen.ts";
import { isPulled, pull } from "./images.ts";

/**
 * Gets the Board of `config` ready to start: signs it in to every model provider and MCP server its agents use,
 * asking where something is missing, and pulls the sandbox image. Shows every step; false when something isn't ready.
 */
export async function prepare(screen: Screen, config: Config, auth: Auth): Promise<boolean> {
  return (await signIn(screen, config, auth)) && (await pullImage(screen, config));
}

/** `board.yaml` of `path`, checked, with its counts on the screen; undefined, with its problems shown, when it's wrong. */
export async function check(screen: Screen, path: string): Promise<Config | undefined> {
  try {
    const config = await loadConfig(path);
    loadEnv(config);
    screen.title(`board · ${config.name}`, shortPath(config.file));
    screen.section("board.yaml");
    screen.ok([count(config.agents.length, "agent"), count(config.mcp.length, "MCP server")].join(" · "));
    return config;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    screen.title("board", shortPath(error.file));
    screen.section("board.yaml");
    for (const problem of error.problems) screen.fail(problem);
    return undefined;
  }
}

/** Every provider and MCP server the agents use, signed in. False when one couldn't be. */
async function signIn(screen: Screen, config: Config, auth: Auth): Promise<boolean> {
  let ok = true;
  const models = loadModels(auth);
  screen.section("Models");
  const hires = [config.manager, ...config.agents];
  for (const agent of hires) {
    if (!models.getModel(...splitModel(agent.model))) {
      screen.fail(agent.model, `${agent.name} · unknown model`);
      ok = false;
    }
  }
  for (const [provider, agents] of providersOf(hires)) {
    const auth = (await models.checkAuth(provider)) ?? (await login(screen, models, provider));
    if (auth) screen.ok(provider, `${agents.join(", ")} · ${auth.source ?? auth.type}`);
    else {
      screen.fail(provider, `${agents.join(", ")} · not signed in`);
      ok = false;
    }
  }

  if (config.mcp.length) screen.section("MCP");
  for (const server of config.mcp) {
    const users = hires.filter((agent) => agent.mcp.includes(server.name)).map((agent) => agent.name);
    try {
      await connect(screen, server, auth).then((client) => client.close());
      screen.ok(server.name, users.join(", ") || "no agent uses it");
    } catch (error) {
      if (error === cancelled) throw error;
      screen.fail(server.name, error instanceof Error ? error.message : String(error));
      ok = false;
    }
  }
  return ok;
}

/** The sandbox image, pulled, which also shows that sandboxes run here. False when it couldn't be. */
async function pullImage(screen: Screen, { sandbox }: Config): Promise<boolean> {
  screen.section("Sandbox");
  try {
    if (!(await isPulled(sandbox.image))) {
      screen.note(`Pulling ${sandbox.image}…`);
      await pull(sandbox.image);
    }
    screen.ok(sandbox.image);
    return true;
  } catch (error) {
    screen.fail(sandbox.image, error instanceof Error ? error.message : String(error));
    return false;
  }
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
async function connect(screen: Screen, server: McpServer, auth: Auth) {
  try {
    return await connectMcp(server, auth);
  } catch (error) {
    if (!(error instanceof McpSignInRequired) || !screen.interactive) throw error;
    await browserSignIn(screen, error, auth);
    return connectMcp(server, auth);
  }
}

/** The browser sign-in `required` asks for, its link on the screen until it's done. */
export async function browserSignIn(screen: Screen, required: McpSignInRequired, auth: Auth): Promise<void> {
  let hide = () => {};
  try {
    await signInMcp(
      required,
      auth,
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
    return readFileSync(deviceIdFile, "utf8").trim();
  } catch {
    const id = randomUUID();
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(deviceIdFile, id, { mode: 0o600 });
    return id;
  }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shortPath = (path: string) => path.replace(homedir(), "~");
