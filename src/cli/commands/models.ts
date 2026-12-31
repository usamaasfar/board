import { dirname } from "node:path";
import { defineCommand } from "citty";
import { loadEnv } from "../../config/load.ts";
import { boardPaths } from "../../config/paths.ts";
import { THINKING, type Worker } from "../../config/schema.ts";
import { Auth } from "../../integrations/auth.ts";
import { loadModels, modelCatalog } from "../../integrations/models.ts";
import { find } from "../boards.ts";

const tokens = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

function thinkingLabel(levels: Worker["thinking"][]): string {
  const first = levels[0];
  const last = levels.at(-1);
  if (first && last && THINKING.indexOf(last) - THINKING.indexOf(first) + 1 === levels.length && levels.length > 1)
    return `${first}…${last}`;
  return levels.join(", ") || "none";
}

export default defineCommand({
  meta: { name: "models", description: "List model providers, exact model IDs and supported thinking levels" },
  args: {
    filter: { type: "positional", required: false, description: "A provider ID or a search term" },
    board: { type: "string", valueHint: "name", description: "Include this Board's sign-ins" },
  },
  run: async ({ args }) => {
    const reg = args.board === undefined ? undefined : await find(args.board);
    // The Board's model keys can live in the .env beside its board.yaml, as they do when it runs. The config file
    // itself need not exist or be valid to list models.
    if (reg) loadEnv({ root: dirname(reg.file) });
    const models = loadModels(reg && new Auth(boardPaths(reg.name).auth));
    const catalog = await modelCatalog(models, args.filter);
    if (!catalog.length)
      throw new Error(`No listed models match "${args.filter}". Run board models to list providers.`);
    console.log(`Sign-ins: ${reg ? `${reg.name} and the environment` : "environment only"}.`);

    if (!args.filter) {
      const width = Math.max(...catalog.map(({ provider }) => provider.length));
      for (const { provider, signedIn, models: matches, problem } of catalog) {
        const status = signedIn ? "✓ signed in" : signedIn === false ? "–" : "?";
        console.log(
          `${provider.padEnd(width)}  ${status.padEnd(11)}  ${matches.length} models${problem ? ` (${problem})` : ""}`,
        );
      }
      console.log(`${catalog.length} providers. board models <provider> lists one; board login signs in.`);
      return;
    }

    for (const { provider, signedIn, models: matches, problem } of catalog) {
      const status = signedIn ? "✓ signed in" : signedIn === false ? "–" : "?";
      console.log(`${provider}  ${status}${problem ? ` (${problem})` : ""}`);
      if (!matches.length) {
        console.log("  No models listed.");
        continue;
      }
      const width = Math.max(...matches.map(({ id }) => id.length));
      const rows = matches.map(({ id, contextWindow, thinking, cost }) => ({
        id,
        context: tokens.format(contextWindow),
        thinking: thinkingLabel(thinking),
        price: `$${cost.input} / $${cost.output}`,
      }));
      const thinkingWidth = Math.max(...rows.map(({ thinking }) => thinking.length));
      for (const { id, context, thinking, price } of rows)
        console.log(
          `  ${id.padEnd(width)}   ${context.padStart(5)} ctx   thinking: ${thinking.padEnd(thinkingWidth)}   ${price}`,
        );
    }
  },
});
