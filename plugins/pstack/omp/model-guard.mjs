import { splitSheetLines } from "../lib/model-sheet.mjs";
import models from "../models.json" with { type: "json" };

const roles = new Set(models.roles.map(({ role }) => role));
const agents = ["poteto-agent", "pstack:poteto-agent"];

function itemsOf(input) {
  if (Array.isArray(input.tasks)) return input.tasks;
  return [input];
}

// `task` holds omp's effective `perCallModel` (true only when on for the operator and the session)
// and `agentModelOverrides`. Where omp would refuse a per-call model, refusing its omission too
// would leave poteto-agent with no way to run, so anything else passes.
function acceptsModel(task) {
  const overrides = task?.agentModelOverrides;
  if (task?.perCallModel !== true || !overrides || typeof overrides !== "object") return false;
  return !agents.some((agent) => Object.hasOwn(overrides, agent));
}

export function modelRefusal(input, sheetText, task) {
  if (!input || typeof input !== "object" || typeof sheetText !== "string" || !acceptsModel(task)) return undefined;
  const roleLines = splitSheetLines(sheetText).filter((line) => {
    const match = /^(.*?):\s*(.*?)\s*$/.exec(line);
    return match && match[2].length > 0 && roles.has(match[1]);
  });
  if (!roleLines.length) return undefined;
  for (const line of roleLines) {
    const values = line.slice(line.indexOf(":") + 1).split(",").map((value) => value.trim().replace(/\s+@\w+$/, ""));
    if (values.some((value) => value === "inherit-parent" || value === "auto")) return undefined;
  }
  const items = itemsOf(input);
  const missing = items.flatMap((item, index) =>
    agents.includes(item?.agent)
      ? typeof item.model !== "string" || !item.model.trim()
        ? [item.name || `#${index + 1}`]
        : []
      : [],
  );
  if (!missing.length) return undefined;
  return [
    `pstack model check: poteto-agent item${missing.length === 1 ? "" : "s"} ${missing.join(", ")} dispatched without model.`,
    "Set each item's model to the selector after the colon on its role's line below, one entry of a list.",
    "For a role with no line below, set model to this session's own model, which omp approves.",
    ...roleLines,
  ].join("\n");
}
