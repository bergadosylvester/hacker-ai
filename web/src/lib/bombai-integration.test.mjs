import { createBlueprintTask } from "./bombai.ts";
import { loadBlueprintArtifacts } from "./bombai-artifacts.ts";
import assert from "node:assert/strict";
import test from "node:test";

process.env.NEXT_PUBLIC_MOCK = "1";
const { api } = await import("./api.ts");

test("launcher, existing task API and workspace review round-trip in the synthetic demo", async () => {
  const task = await api.createTask(
    createBlueprintTask("https://example.test/", "Demo store", "Observe listing pages."),
  );
  assert.match(task.id, /^[1-9]\d*$/);
  assert.equal(task.target_gate, true);
  assert.equal(task.status, "done");
  const listing = await api.tasks();
  assert.ok(listing.tasks.some((item) => item.id === task.id));
  const review = await loadBlueprintArtifacts(api, task.id, "https://example.test/");
  assert.equal(review.errors.length, 0);
  assert.equal(review.artifacts.length, 1);
  assert.equal(review.blueprint.task_id, task.id);
  assert.equal(review.blueprint.target_url, "https://example.test/");
  assert.match(review.blueprint.summary, /DEMO/);
  assert.match(review.blueprint.summary, /No website was visited/);
  assert.equal(review.blueprint.sections.data[0].confidence, "inferred");
  assert.equal(review.blueprint.sections.deployment[0].confidence, "unknown");
});

test("deleting a Blueprint task removes only that task and applies optional file cleanup", async () => {
  const first = await api.createTask(createBlueprintTask("https://example.test/", "Delete fixture", ""));
  const survivor = await api.createTask(createBlueprintTask("https://example.test/", "Keep fixture", ""));
  const before = (await api.tasks()).tasks.map((task) => task.id).sort();
  const options = {
    delete_assets: false,
    delete_traffic: false,
    delete_files: false,
    delete_findings: false,
    delete_llm_records: false,
  };
  const result = await api.deleteTask(first.id, options);
  assert.equal(result.deleted, first.id);
  assert.equal(result.files_deleted, false);
  assert.equal(result.assets_deleted, 0);
  assert.equal(result.traffic_deleted, 0);
  assert.equal(result.findings_deleted, 0);
  assert.equal(result.llm_records_deleted, 0);
  assert.deepEqual(
    (await api.tasks()).tasks.map((task) => task.id).sort(),
    before.filter((id) => id !== first.id),
  );
  const review = await loadBlueprintArtifacts(api, survivor.id, "https://example.test/");
  assert.equal(review.blueprint.task_id, survivor.id);
  const cleanup = await api.deleteTask(survivor.id, { ...options, delete_files: true });
  assert.equal(cleanup.files_deleted, true);
  assert.ok(!(await api.tasks()).tasks.some((task) => task.id === survivor.id));
});
