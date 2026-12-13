import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type ConversationId,
  type ConversationOwnership,
  configure,
  type Harness,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Agent, Config } from "../../config/config.ts";
import { splitModel } from "../../integrations/models.ts";
import { MANAGER } from "../agents/manager.ts";
import { mcpExtensionName } from "../agents/mcp.ts";
import { SKILLS } from "../agents/skills.ts";
import {
  BoardError,
  copy,
  findSession,
  type Room,
  readState,
  roomConversations,
  type Session,
  type State,
  StateDoc,
} from "../state.ts";
import { findImages } from "./images.ts";
import { Anchor, type Brief, type Reporter } from "./reporter.ts";

const context = BACKGROUND_CONTEXT;

/** A conversation for `agent`, with its model and thinking, and what it's granted (`grants`). */
export async function agentConversation(
  tx: Tx,
  agent: Agent,
  extensions: string[],
  ownership: ConversationOwnership,
): Promise<ConversationId> {
  const [provider, modelId] = splitModel(agent.model);
  const conversation = await tx.createConversation({ ownership });
  await configure(tx, conversation.id, {
    model: { provider, modelId },
    thinkingLevel: agent.thinking,
    ...grants(agent, extensions),
  });
  return conversation.id;
}

/**
 * Gives every room's manager and every session what its agent's definition grants now, in one commit: what changed
 * in `board.yaml` reaches conversations that exist, a revoked grant included. Their model and thinking stay as they
 * started. A session whose agent is gone keeps what it had.
 */
export async function regrant(harness: Harness, config: Config): Promise<void> {
  await harness.commit(async (tx) => {
    const state = await tx.doc(StateDoc);
    for (const room of state.rooms) await configure(tx, room.conversation, grants(config.manager, [MANAGER]));
    for (const session of state.sessions) {
      const agent = config.agents.find((agent) => agent.name === session.agent);
      if (agent) await configure(tx, session.conversation, grants(agent, []));
    }
  }, context);
}

/**
 * The extensions `agent` gets, `extensions` besides: its skills and MCP servers, as names over the Board's base, so a
 * grant `board.yaml` drops is gone. Its instructions are a prompt section, read on every request, never stored.
 */
function grants(agent: Agent, extensions: string[]) {
  const names = [...extensions, ...(agent.skills.length ? [SKILLS] : []), ...agent.mcp.map(mcpExtensionName)];
  return { extensions: { add: names.map((name) => ({ name })) }, instructions: null };
}

/**
 * The sessions a room's manager runs: each is an agent's conversation, owned by an anchor in the manager's tree, and
 * every message the manager sends one goes through a reporter, which brings the answer back.
 */
export class Sessions {
  constructor(
    private readonly harness: Harness,
    private readonly reporter: Reporter,
    private readonly config: () => Config,
  ) {}

  /**
   * Starts a session of `agent` in the room and gives it the manager's first message; the session's answer comes back
   * to the manager. The session and its reporter are one commit.
   */
  async create(room: Room, agent: string, text: string, images: string[]): Promise<Session> {
    const { agents } = this.config();
    const definition = agents.find((known) => known.name === agent);
    if (!definition)
      throw new BoardError(`No agent "${agent}". Agents: ${agents.map((a) => a.name).join(", ") || "none"}.`);
    await this.checkImages(room, images);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const number = Math.max(0, ...state.sessions.filter((s) => s.room === room.id).map((s) => s.number)) + 1;
      // Owned by an anchor, a background task of the manager's conversation, as Pi's background subagents are: the
      // manager's own runs never wait for it, and stopping the room reaches it.
      const anchor = await tx.createTask(Anchor, null, {
        ownership: { kind: "conversation" },
        conversationId: room.conversation,
        background: true,
      });
      const conversation = await agentConversation(tx, definition, [], { kind: "task", taskId: anchor });
      const session: Session = { room: room.id, number, agent, conversation, startedAt: Date.now() };
      state.sessions.push(session);
      await this.brief(tx, state, { room: room.id, session: number, text, images, followUp: false });
      return copy(session);
    }, context);
  }

  /**
   * Sends the manager's message to a session: it steers the session's run, or follows it with `followUp`, or starts
   * one. A durable reporter delivers it and brings the answer back to the manager, once.
   */
  async message(room: Room, session: number, text: string, images: string[], followUp: boolean): Promise<void> {
    await this.checkImages(room, images);
    await this.harness.commit(
      async (tx) => this.brief(tx, await tx.doc(StateDoc), { room: room.id, session, text, images, followUp }),
      context,
    );
  }

  /** Records the brief on the session and starts its reporter: a background task of the manager's conversation. */
  private async brief(tx: Tx, state: State, brief: Brief): Promise<void> {
    const { room, session } = findSession(state, brief.room, brief.session);
    session.brief = { text: brief.text.trim().split("\n")[0] ?? "", at: Date.now() };
    room.activeAt = Date.now();
    await tx.createTask(this.reporter, brief, {
      ownership: { kind: "conversation" },
      conversationId: room.conversation,
      background: true,
    });
  }

  /** Refuses references to images this room doesn't have, before anything is sent. */
  private async checkImages(room: Room, refs: string[]): Promise<void> {
    if (!refs.length) return;
    const conversations = roomConversations(await readState(this.harness), room);
    await this.harness.commit((tx) => findImages(tx, conversations, refs), context);
  }
}
