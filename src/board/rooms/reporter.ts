import type { ImageContent } from "@earendil-works/pi-ai";
import { defineTask, SubmissionSettled } from "@earendil-works/pi-durable";
import type { Config } from "../../config/config.ts";
import { findSession, readState, roomConversations, StateDoc, sessionLabel, workerOf } from "../state.ts";
import type { History } from "./history.ts";
import { type Fit, findImages, labelled } from "./images.ts";
import { input, inputContent } from "./inputs.ts";

/** A manager's message to one of its sessions: what the reporter delivers, and to whom. */
export type Brief = { room: number; session: number; text: string; images: string[]; followUp: boolean };

const SETTLED = "settled";
const COMPLETED = { status: "terminal", outcome: { status: "completed", result: null } } as const;
const ABORTED = { status: "terminal", outcome: { status: "aborted" } } as const;

/**
 * Owns a session's conversation, as Pi's background subagents are owned: a background task of the manager's
 * conversation that ends at once and stays `completing` while the session works. The manager's runs don't wait for its
 * sessions, and aborting the manager's tree with `background: true` (stopping or closing the room) reaches them.
 */
export const Anchor = defineTask<null, { phase: "done" }, null>({
  name: "board.session",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: { done: (_task, runtime, context) => runtime.commit(() => COMPLETED, context) },
  abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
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
export function reporter(history: History, fit: Fit, config: () => Config) {
  return defineTask<Brief, { phase: "deliver" | "report" }, null>({
    name: "board.reporter",
    version: 1,
    initial: () => ({ phase: "deliver" }),
    phases: {
      deliver: async (task, runtime, context) => {
        const { room: roomId, session: number, text, images: refs, followUp } = task.input;
        const state = await readState(runtime);
        const { room, session } = findSession(state, roomId, number);
        const requestId = `brief-${task.id}`;
        // A task's commit returns its next state: the images, read in it, are kept here. The refs were found when the
        // manager sent them; the brief is delivered even if one can't be found again.
        let images: ImageContent[] = [];
        if (refs.length)
          await runtime
            .commit(async (tx) => {
              images = await findImages(tx, roomConversations(state, room), refs);
            }, context)
            .catch(() => undefined);
        const fitted = await fit(images, workerOf(config(), { room, session })?.model);
        const content = inputContent("manager", text, labelled(requestId, fitted.images));
        const conversation = await runtime.conversation(session.conversation, context);
        if (!conversation) throw new Error(`#${roomId}'s session #${number} has no conversation.`);
        await runtime.commit(async (tx) => {
          await conversation.admit(
            tx,
            input("manager", content, requestId, {
              whenBusy: followUp ? "followUp" : "steer",
              notify: { taskId: runtime.taskId, key: SETTLED },
            }),
          );
          return { status: "sleeping", signals: [SubmissionSettled.key(SETTLED)], checkpoint: { phase: "report" } };
        }, context);
      },
      report: async (task, runtime, context) => {
        const signal = await runtime.readSignal(SubmissionSettled, SETTLED, context);
        const settled = signal?.kind === "value" ? signal.value : undefined;
        // Withdrawn: the room was stopped or closed. Nothing to report.
        if (!settled || (settled.status === "unanswered" && settled.reason === "aborted"))
          return runtime.commit(() => COMPLETED, context);
        const { room, session } = findSession(await readState(runtime), task.input.room, task.input.session);
        let text: string;
        let images: ImageContent[] = [];
        let requestId: string;
        if (settled.status === "done" && settled.type === "input") {
          const answer = await history.answer(session.conversation, settled.answer, context);
          text = answer.text || "(an empty answer)";
          images = answer.images;
          requestId = `answer-${session.conversation}-${settled.answer}`;
        } else {
          const detail = "detail" in settled && settled.detail ? `: ${JSON.stringify(settled.detail)}` : "";
          text = `(no answer: ${"reason" in settled ? settled.reason : settled.status}${detail})`;
          requestId = `unanswered-${settled.id}`;
        }
        const from = sessionLabel(session);
        const fitted = await fit(images, config().manager.model);
        const content = inputContent(from, text, labelled(requestId, fitted.images));
        const manager = await runtime.conversation(room.conversation, context);
        if (!manager) throw new Error(`#${room.id} has no manager conversation.`);
        await runtime.commit(async (tx) => {
          await manager.admit(tx, input(from, content, requestId));
          const current = (await tx.doc(StateDoc)).rooms.find((known) => known.id === room.id);
          if (current) current.activeAt = Date.now();
          return COMPLETED;
        }, context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
  });
}

export type Reporter = ReturnType<typeof reporter>;
