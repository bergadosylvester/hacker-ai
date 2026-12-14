import { BLUEPRINT_FILE, BOMBAI_MARKER, blueprintTemplate } from "../bombai";
import type { Task } from "../types";

export function isBombaiTask(task: Pick<Task, "description">): boolean {
  return task.description.startsWith(`${BOMBAI_MARKER}\n`);
}

/** Explicitly synthetic demo data; this module never contacts the entered target. */
export function mockBombaiWorkspace(path: string, tasks: Task[], read: boolean): unknown | undefined {
  const match = /^tasks\/([1-9]\d*)(?:\/i1(?:\/bombai-blueprint\.json)?)?$/.exec(path);
  if (!match) return undefined;
  const task = tasks.find((item) => item.id === match[1] && isBombaiTask(item));
  if (!task) return undefined;
  const target = task.description.match(/^Target: (https?:\/\/[^\r\n]+)$/m)?.[1];
  if (!target) return undefined;
  const name = task.description.match(/^Product: ([^\r\n]+)$/m)?.[1] ?? "Demo";
  const b = blueprintTemplate(task.id, target, name);
  b.summary =
    "DEMO — synthetic blueprint fixture. No website was visited, no request was sent to the target, and these claims do not describe the entered website.";
  b.evidence = [
    {
      id: "fixture",
      kind: "operator",
      reference: "bombai-mock-fixture",
      description: "Synthetic example supplied by the demo, not collected from the website.",
    },
  ];
  b.sections.pages.push({
    id: "page",
    title: "Example landing page",
    specification:
      "Demo route / with a heading and navigation. Replace this fixture with actual observations in a configured deployment.",
    confidence: "observed",
    evidence_ids: ["fixture"],
    depends_on: ["data"],
    validation: "Compare the real authorized website's desktop and mobile states before adopting this example.",
  });
  b.sections.data.push({
    id: "data",
    title: "Proposed independent data model",
    specification: "Synthetic proposal only. Original storage technology is unknown.",
    confidence: "inferred",
    evidence_ids: [],
    depends_on: [],
    validation: "Ask the operator to approve a replacement data model.",
  });
  b.sections.deployment.push({
    id: "deployment",
    title: "Private hosting architecture",
    specification: "Unknown. Browser-visible behavior does not recover private deployment topology.",
    confidence: "unknown",
    evidence_ids: [],
    depends_on: [],
    validation: "Obtain operator-supplied infrastructure requirements.",
  });
  b.open_questions = ["All observations are synthetic; run a configured task to collect real evidence."];
  b.reconstruction_steps = [
    "Review real evidence and resolve unknowns before implementation.",
    "Implement routes and API mocks using synthetic fixtures, then run the documented acceptance checks.",
  ];
  const content = JSON.stringify(b, null, 2);
  if (read)
    return path.endsWith(`/${BLUEPRINT_FILE}`) ? { path, size: content.length, binary: false, content } : undefined;
  const entry = path === `tasks/${task.id}` ? { name: "i1", dir: true } : { name: BLUEPRINT_FILE, dir: false };
  return {
    path,
    entries: [{ ...entry, path: `${path}/${entry.name}`, size: entry.dir ? 0 : content.length, mtime: 0 }],
  };
}
