import {
  AssistantEntry,
  ConversationBusy,
  type ConversationId,
  defineExtension,
  defineTask,
  type SettledSubmissionRecord,
  SubmissionSettled,
  type Tx,
} from "@earendil-works/pi-durable";
import { ABORTED, COMPLETED } from "../outcomes.ts";
import { input, workerLabel } from "./inputs.ts";

const SETTLED = "settled";

export type WorkerRef = { id: string; conversationId: ConversationId };

/** Without `text`, the worker continues from where it is. */
type Brief = { worker: WorkerRef; text?: string };

/**
 * Owns a worker's conversation. A background task of the manager's conversation, so the manager never waits for the
 * worker, and `abort(context, { background: true })` on the manager still reaches it.
 */
export const Anchor = defineTask<null, { phase: "done" }, null>({
  name: "board.anchor",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: { done: (_task, runtime, context) => runtime.commit(() => COMPLETED, context) },
  abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
});

/**
 * Delivers a brief to a worker and brings the answer back to the manager, across restarts. A background task of the
 * manager's conversation, so it runs in the manager's conversation and stopping the room aborts it.
 */
export const Reporter = defineTask<Brief, { phase: "deliver" | "report" }, null>({
  name: "board.reporter",
  version: 1,
  initial: () => ({ phase: "deliver" }),
  phases: {
    deliver: async (task, runtime, context) => {
      const worker = await runtime.conversation(task.input.worker.conversationId, context);
      if (!worker) throw new Error(`Worker ${task.input.worker.id} has no conversation.`);
      const notify = { taskId: runtime.taskId, key: SETTLED };
      const { text } = task.input;
      await runtime.commit(async (tx) => {
        try {
          await worker.admit(
            tx,
            // A busy worker takes a message at its next step; an idle one starts on it.
            text === undefined ? { type: "continue", notify } : input("manager", text, { notify }),
          );
        } catch (error) {
          // Only a continue is refused: the worker started a run since, and that run's reporter brings its answer.
          if (error instanceof ConversationBusy) return COMPLETED;
          throw error;
        }
        return { status: "sleeping", signals: [SubmissionSettled.key(SETTLED)], checkpoint: { phase: "report" } };
      }, context);
    },
    report: async (task, runtime, context) => {
      const signal = await runtime.readSignal(SubmissionSettled, SETTLED, context);
      const settled = signal?.kind === "value" ? signal.value : undefined;
      // Stopped: there is nothing to report.
      if (!settled || (settled.status === "unanswered" && settled.reason === "aborted"))
        return runtime.commit(() => COMPLETED, context);

      const manager = await runtime.conversation(runtime.conversationId, context);
      if (!manager) throw new Error(`Manager ${runtime.conversationId} has no conversation.`);
      await runtime.commit(async (tx) => {
        await manager.admit(tx, await managerInput(tx, task.input.worker, settled));
        return COMPLETED;
      }, context);
    },
  },
  abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
});

/** Installs the tasks, so unfinished ones resume after a restart. */
export const reporterTasks = defineExtension({ name: "board-reporter", tasks: [Anchor, Reporter] });

/** What the manager reads when a worker's submission settles, with the request ID that delivers it once. */
async function managerInput(tx: Tx, worker: WorkerRef, settled: SettledSubmissionRecord) {
  let text = `(no answer: ${settled.status === "unanswered" ? settled.reason : settled.status})`;
  let requestId = `unanswered-${settled.id}`;
  if (settled.status === "done" && settled.type !== "write") {
    const message = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0];
    if (message?.role === "assistant")
      text =
        message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") || "(an empty answer)";
    // Messages steered into one run share its answer.
    requestId = `answer-${worker.id}-${settled.answer}`;
  }
  return input(workerLabel(worker.id), text, { requestId });
}
