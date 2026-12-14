import type { ImageContent, Models } from "@earendil-works/pi-ai";
import type { ConversationId, EntryRecord, Tx } from "@earendil-works/pi-durable";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { type ImageProcessor, imageLimits } from "@earendil-works/pi-durable/tools";
import { splitModel } from "../../integrations/models.ts";
import { BoardError } from "../state.ts";

/*
 * Images between the coding agent, managers and workers. Each image an input carries is labelled `<request>#<n>`: the
 * input's request id, unique in its room, and its place in the input. A participant forwards an image by that
 * reference; Board finds it in the room's conversations, so its data never passes through a model's arguments.
 */

/** The tool that attaches an image to its caller's next answer. */
export const SHARE_IMAGE = "share_image";

export const labelled = (requestId: string, images: readonly ImageContent[]) =>
  images.map((image, i) => ({ ref: `${requestId}#${i + 1}`, image }));

/** A new request id for an input that carries no other identity. */
export const newRequestId = () => `m-${crypto.randomUUID().slice(0, 8)}`;

/** The images an input or a tool result carries, in order. */
export function imagesOf(entry: EntryRecord): ImageContent[] {
  const message = entry.model?.[0];
  if ((message?.role !== "user" && message?.role !== "toolResult") || typeof message.content === "string") return [];
  return message.content.filter((part): part is ImageContent => part.type === "image");
}

/** The images a `share_image` call returned: what its caller's next answer carries. */
export function sharedImages(entry: EntryRecord): ImageContent[] {
  const message = entry.model?.[0];
  if (message?.role !== "toolResult" || message.toolName !== SHARE_IMAGE || message.isError) return [];
  return imagesOf(entry);
}

/**
 * The image `ref` names, found in `conversations`, a room's, read in the caller's commit. A reference to anything else,
 * another room's included, is refused.
 */
export async function findImage(tx: Tx, conversations: readonly ConversationId[], ref: string): Promise<ImageContent> {
  const match = ref.trim().match(/^([\w.:-]+)#(\d+)$/);
  if (!match?.[1]) throw new BoardError(`"${ref}" isn't an image reference: they look like m-1a2b3c4d#1.`);
  const [requestId, index] = [match[1], Number(match[2]) - 1];
  for (const conversation of conversations) {
    const record = await tx.submissionByRequest(conversation, requestId);
    const entry = record?.entry && (await tx.entry(record.entry));
    const image = entry && imagesOf(entry)[index];
    if (image) return image;
  }
  throw new BoardError(`No image ${ref} in this room.`);
}

export async function findImages(
  tx: Tx,
  conversations: readonly ConversationId[],
  refs: readonly string[],
): Promise<ImageContent[]> {
  const found: ImageContent[] = [];
  for (const ref of refs) found.push(await findImage(tx, conversations, ref));
  return found;
}

/** Images fitted to a model (`provider/model`), and a note for each change made or image left out. */
export type Fit = (
  images: readonly ImageContent[],
  model: string | undefined,
) => Promise<{ images: ImageContent[]; notes: string[] }>;

/**
 * Fits images to a worker's model before they're stored, as Pi Durable fits tool results. A model without image input
 * still gets them: Pi shows it a placeholder per request, so a later model can see them, and the note says so.
 */
export function imageFitter(models: Models, processor: ImageProcessor): Fit {
  return async (images, name) => {
    const model = name ? models.getModel(...splitModel(name)) : undefined;
    const fitted: ImageContent[] = [];
    const notes: string[] = [];
    for (const [i, image] of images.entries()) {
      let bytes: Uint8Array;
      try {
        bytes = Uint8Array.fromBase64(image.data);
      } catch {
        notes.push(`Image ${i + 1} isn't valid base64 and was left out.`);
        continue;
      }
      const result = await fitImage(bytes, image.mimeType, imageLimits(model), processor);
      if (result.kind === "omitted") notes.push(`Image ${i + 1} was left out: ${result.note}`);
      else {
        fitted.push(result.image);
        notes.push(...result.notes.map((note) => `Image ${i + 1}: ${note}`));
      }
    }
    if (fitted.length && model && !model.input.includes("image"))
      notes.push(`${model.provider}/${model.id} doesn't take images: it sees a placeholder for each.`);
    return { images: fitted, notes };
  };
}
