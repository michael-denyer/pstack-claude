import models from "../models.json" with { type: "json" };

const roles = new Set(models.roles.map(({ role }) => role));

function itemsOf(input) {
  if (Array.isArray(input.tasks)) return input.tasks;
  return [input];
}

export function modelRefusal(input, sheetText) {
  if (!input || typeof input !== "object" || typeof sheetText !== "string") return undefined;
  const roleLines = sheetText.split(/\r?\n/).filter((line) => {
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
    item?.agent === "poteto-agent" || item?.agent === "pstack:poteto-agent"
      ? typeof item.model !== "string" || !item.model.trim()
        ? [item.name || `#${index + 1}`]
        : []
      : [],
  );
  if (!missing.length) return undefined;
  return [
    `pstack model check: poteto-agent item${missing.length === 1 ? "" : "s"} ${missing.join(", ")} dispatched without model.`,
    "Pick the line for the item's role from the user's sheet and pass it unchanged as model.",
    "An agent with a task.agentModelOverrides entry is dispatched without model.",
    "An alias role passes the parent's own exact selector, which omp approves.",
    ...roleLines,
  ].join("\n");
}
