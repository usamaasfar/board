import { defineCommand } from "citty";
import answer from "./answer.ts";
import create from "./create.ts";
import remove from "./delete.ts";
import list from "./list.ts";
import resume from "./resume.ts";
import show from "./show.ts";
import stop from "./stop.ts";

export default defineCommand({
  meta: { name: "session", description: "Sessions: running instances of agents, to start, watch and stop" },
  subCommands: { list, create, show, answer, stop, resume, delete: remove },
});
