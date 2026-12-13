import type { Context } from "@earendil-works/chord/context";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  type Conversation,
  type Cursor,
  defineTask,
  type EntryId,
  SubmissionSettled,
} from "@earendil-works/pi-durable";
import { inputContent, MessageEntry, messageOf, sharedImages } from "../transcript.ts";
import type { Board } from "./board.ts";
import { crashPoint } from "./board.ts";
import { labelled } from "./images.ts";
import { StateDoc, sessionLabel } from "./state.ts";

/** A manager's message to one of its sessions: what the reporter delivers, and to whom. */
export type Brief = { room: number; session: number; text: string; images: string[]; followUp: boolean };

type Phase = { phase: "deliver" } | { phase: "report" };

const SETTLED = "settled";

/**
 * Owns a session's conversation, as Pi's background subagents are owned: a background task of the manager's
 * conversation that ends at once and stays `completing` while the session works. The manager's runs don't wait for its
 * sessions, and aborting the manager's tree with `background: true` (stopping or closing the room) reaches them.
 */
export const Anchor = defineTask<null, { phase: "done" }, null>({
  name: "board.session",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: (_task, runtime, context) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context),
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/**
 * Delivers one message from a manager to a session, then brings the session's answer back to the manager, once, even
 * across restarts. A background task of the manager's conversation, as in Pi's background subagent example: the
 * manager's runs don't wait for it, and stopping or closing the room aborts it with the sessions.
 *
 * Delivering admits the message with `notify` and sleeps until it settles, in one commit: no process waits. Several
 * messages steered into one run settle with one answer; the report's request id is that answer's, so the manager gets
 * it once.
 */
export function Reporter(board: () => Board) {
  return defineTask<Brief, Phase, null>({
    name: "board.reporter",
    version: 1,
    initial: () => ({ phase: "deliver" }),
    phases: {
      deliver: async (task, runtime, context) => {
        const { room: roomId, session: number, text, images: refs, followUp } = task.input;
        const b = board();
        const { room, session } = await b.who(roomId, number);
        if (!session) throw new Error("A reporter briefs a session.");
        const requestId = `brief-${task.id}`;
        const images = await b.resolveImages(room, refs).catch(() => []);
        const fitted = await b.fit(images, b.agentOf(session));
        const content = inputContent("manager", text, labelled(requestId, fitted.images));
        const conversation = await runtime.conversation(session.conversation, context);
        if (!conversation) throw new Error(`#${roomId}'s session #${number} has no conversation.`);
        await runtime.commit(async (tx) => {
          await conversation.admit(tx, {
            type: "input",
            content,
            requestId,
            entry: { kind: MessageEntry.kind, data: { from: "manager", at: Date.now() } },
            whenBusy: followUp ? "followUp" : "steer",
            notify: { taskId: runtime.taskId, key: SETTLED },
          });
          return {
            status: "sleeping",
            signals: [SubmissionSettled.key(SETTLED)],
            checkpoint: { phase: "report" },
          } as const;
        }, context);
      },
      report: async (task, runtime, context) => {
        const signal = await runtime.readSignal(SubmissionSettled, SETTLED, context);
        const settled = signal?.kind === "value" ? signal.value : undefined;
        // Withdrawn: the room was stopped or closed. Nothing to report.
        if (!settled || (settled.status === "unanswered" && settled.reason === "aborted"))
          return runtime.commit(
            () => ({ status: "terminal", outcome: { status: "completed", result: null } }),
            context,
          );
        const b = board();
        const { room, session } = await b.who(task.input.room, task.input.session);
        if (!session) throw new Error("A reporter reports a session.");
        const transcript = await b.conversation(session.conversation);
        let text: string;
        let images: ImageContent[] = [];
        let requestId: string;
        if (settled.status === "done" && settled.type === "input") {
          const query = { minEntryId: settled.answer, maxEntryId: settled.answer };
          const answer = (await transcript.entries(query, 1, undefined, context)).items[0];
          text = (answer && messageOf(answer)?.text) || "(an empty answer)";
          images = await sharedBefore(transcript, settled.answer, context);
          requestId = `answer-${session.conversation}-${settled.answer}`;
        } else {
          const detail = "detail" in settled && settled.detail ? `: ${JSON.stringify(settled.detail)}` : "";
          text = `(no answer: ${"reason" in settled ? settled.reason : settled.status}${detail})`;
          requestId = `unanswered-${settled.id}`;
        }
        const from = sessionLabel(session);
        const fitted = await b.fit(images, b.config.manager);
        const content = inputContent(from, text, labelled(requestId, fitted.images));
        const manager = await runtime.conversation(room.conversation, context);
        if (!manager) throw new Error(`#${room.id} has no manager conversation.`);
        crashPoint("report-ready");
        await runtime.commit(async (tx) => {
          await manager.admit(tx, {
            type: "input",
            content,
            requestId,
            entry: { kind: MessageEntry.kind, data: { from, at: Date.now() } },
            whenBusy: "steer",
          });
          const current = (await tx.doc(StateDoc)).rooms.find((known) => known.id === room.id);
          if (current) current.activeAt = Date.now();
          return { status: "terminal", outcome: { status: "completed", result: null } } as const;
        }, context);
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });
}

/** The images the session shared in the run that ended with `answer`: `share_image` results since its last answer. */
async function sharedBefore(
  transcript: Pick<Conversation, "entries">,
  answer: EntryId,
  context: Context,
): Promise<ImageContent[]> {
  const found: ImageContent[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await transcript.entries({ maxEntryId: (answer - 1) as EntryId }, 100, cursor, context);
    for (const entry of page.items) {
      const message = entry.model?.[0];
      if (AssistantEntry.is(entry) && message?.role === "assistant" && message.stopReason !== "toolUse") return found;
      found.unshift(...sharedImages(entry));
    }
    cursor = page.next;
  } while (cursor);
  return found;
}
