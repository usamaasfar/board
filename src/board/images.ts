import type { Api, ImageContent, Model } from "@earendil-works/pi-ai";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { type ImageProcessor, imageLimits } from "@earendil-works/pi-durable/tools";

/**
 * Images between the coding agent, managers and agents. Each image an input carries is labelled `<request>#<n>`: the
 * input's request id, unique in its room, and its place in the input. A participant forwards an image by that
 * reference; Board finds it in the room's conversations, so its data never passes through a model's arguments.
 */
export const labelled = (requestId: string, images: readonly ImageContent[]) =>
  images.map((image, i) => ({ ref: `${requestId}#${i + 1}`, image }));

/** `m-1a2b3c4d#2`: the request and the image's index in it; undefined when it isn't a reference. */
export function parseRef(ref: string): { requestId: string; index: number } | undefined {
  const match = ref.trim().match(/^([\w.:-]+)#(\d+)$/);
  return match ? { requestId: match[1] ?? "", index: Number(match[2]) - 1 } : undefined;
}

/** A new request id for an input that carries no other identity. */
export const newRequestId = () => `m-${crypto.randomUUID().slice(0, 8)}`;

/**
 * `images` fitted to `model`'s limits before they're stored, as Pi Durable fits tool results; each note says what
 * changed or why one was left out. A model without image input still gets them: Pi shows it a placeholder per request,
 * so a later model can see them, and the note says so.
 */
export async function fitImages(
  images: readonly ImageContent[],
  model: Model<Api> | undefined,
  processor: ImageProcessor,
): Promise<{ images: ImageContent[]; notes: string[] }> {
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
}
