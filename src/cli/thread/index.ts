import { defineCommand } from "citty";
import list from "./list.ts";
import show from "./show.ts";
import { subscribe, unsubscribe } from "./subscribe.ts";

export default defineCommand({
  meta: { name: "thread", description: "List and read threads; subscribe sessions to them" },
  subCommands: { ls: list, show, sub: subscribe, unsub: unsubscribe },
});
