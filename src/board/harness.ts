import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, type HarnessOptions } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export async function openHarness(path: string, options: HarnessOptions): Promise<Harness> {
  const storage = await openNodeSqliteStorage(path, { prefix: "pi_" });

  try {
    const harness = await Harness.open(storage, options, BACKGROUND_CONTEXT);
    // The Board's own durable tasks belong to this conversation, outside every room.
    await harness.root(BACKGROUND_CONTEXT);
    return harness;
  } catch (error) {
    await storage.close(BACKGROUND_CONTEXT).catch(() => {});
    throw error;
  }
}
