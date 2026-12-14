import { generateSiteRebuildPrompt } from "../src/lib/bombai.ts";
import { assertReconstructionPlan } from "../src/lib/reconstruction-contract.mjs";
import { createAnalyzerServer } from "./bombai-analyzer-server.mjs";
import { analyzeSavedPublicPage } from "./bombai-public-analysis.mjs";
import {
  RECONSTRUCTION_MODEL,
  ReconstructionError,
  reconstructionInput,
  reconstructWebsite,
} from "./bombai-reconstruction.mjs";
import { SITE_HTML } from "./fixtures/bombai-public-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const analysis = await analyzeSavedPublicPage("https://example.org/", SITE_HTML);
const plan = {
  summary: "Recreate the Fixture Store catalog and search interface.",
  pages: [
    {
      route: "/",
      purpose: "Catalog browsing",
      components: ["Site header", "Product cards", "Search form"],
      evidence_ids: ["page-1"],
    },
  ],
  design_notes: [
    { recommendation: "Reuse the collected brand variable and responsive card layout.", evidence_ids: ["page-1"] },
  ],
  proposed_backend:
    "Proposed replacement only: a small local catalog API with synthetic products. Original persistence is unknown.",
  implementation_steps: [
    "Build the catalog route and shared navigation.",
    "Apply the observed CSS tokens.",
    "Add a local mock search handler.",
  ],
  unknowns: ["Private backend and unobserved JavaScript behavior were not collected."],
};
const response = (value = plan, extra = {}) =>
  new Response(
    JSON.stringify({
      model: RECONSTRUCTION_MODEL,
      done: true,
      done_reason: "stop",
      message: { content: JSON.stringify(value) },
      ...extra,
    }),
    { headers: { "content-type": "application/json" } },
  );

test("WhiteRabbitNeo receives bounded collected evidence without tools and its plan is embedded in the recreation prompt", async () => {
  let requests = 0;
  const reconstruction = await reconstructWebsite(analysis, {
    name: "Local recreation",
    brief: "Keep the search interface.",
    fetchModel: async (url, options) => {
      requests++;
      assert.equal(url.href, "http://127.0.0.1:11434/api/chat");
      assert.equal(options.redirect, "error");
      assert.deepEqual(Object.keys(options.headers), ["Content-Type"]);
      const request = JSON.parse(options.body);
      assert.equal(request.model, RECONSTRUCTION_MODEL);
      assert.equal(request.stream, false);
      assert.equal(request.tools, undefined);
      assert.ok(request.format.properties.pages);
      assert.match(request.messages[0].content, /no tools, browser or network access/);
      assert.match(request.messages[1].content, /Fixture Store|#2463eb|page-1/);
      assert.doesNotMatch(request.messages[1].content, /DO_NOT_EXPORT/);
      return response();
    },
  });
  assert.equal(requests, 1);
  assert.equal(reconstruction.input_scope, "bounded-public-snapshot");
  assert.match(reconstruction.input_sha256, /^[a-f0-9]{64}$/);
  const prompt = generateSiteRebuildPrompt("https://example.org/", "Local recreation", "", {
    ...analysis,
    reconstruction,
  });
  assert.match(prompt, /WhiteRabbitNeo reconstruction analysis/);
  assert.ok(prompt.includes(plan.pages[0].purpose));
  assert.ok(prompt.includes(plan.proposed_backend));
  assert.match(prompt, /implementation recommendations, not additional observations/);
  assert.match(prompt, /operator-provided saved HTML/);
});

test("model plans cannot introduce uncollected routes, fabricated source IDs, missing pages or extra fields", () => {
  for (const mutate of [
    (p) => {
      p.pages[0].route = "/unvisited";
    },
    (p) => {
      p.pages[0].evidence_ids = ["invented-traffic"];
    },
    (p) => {
      p.design_notes[0].evidence_ids = ["invented-css"];
    },
    (p) => {
      p.pages = [];
    },
    (p) => {
      p.extra = "untrusted";
    },
  ]) {
    const invalid = structuredClone(plan);
    mutate(invalid);
    assert.throws(() => assertReconstructionPlan(invalid, analysis));
  }
});

test("missing, wrong-model, truncated and invalid model outputs fail without a generic AI fallback", async () => {
  for (const fetchModel of [
    async () => {
      throw new Error("ECONNREFUSED");
    },
    async () => new Response("missing", { status: 404 }),
    async () => response(plan, { model: "different-model" }),
    async () => response(plan, { done_reason: "length" }),
    async () => response(plan, { done: false }),
    async () => response({ ...plan, pages: [] }),
    async () => new Response("x".repeat(200001)),
  ])
    await assert.rejects(() => reconstructWebsite(analysis, { fetchModel }));
});

test("model input preserves all collected route IDs while bounding repeated CSS context", () => {
  const large = structuredClone(analysis);
  large.styles = Array.from({ length: 12 }, () => ({
    reference: "page-1",
    variables: Array.from({ length: 20 }, () => ({ name: "--brand", value: "x".repeat(1000) })),
    rules: Array.from({ length: 10 }, () => ({
      selector: "x".repeat(1000),
      media: "",
      declarations: Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["property" + i, "x".repeat(1000)])),
    })),
    media_queries: [],
  }));
  const input = reconstructionInput(large);
  assert.ok(JSON.stringify(input).length <= 24000);
  assert.equal(input.pages[0].evidence_id, "page-1");
  assert.equal(input.pages[0].route, "/");
  assert.ok(input.context_note.includes("Bounded"));
});

test("the analyzer wires collection into WhiteRabbitNeo and returns model failures as service errors", async (t) => {
  let calls = 0;
  const server = createAnalyzerServer({
    analyzeSaved: async () => structuredClone(analysis),
    reconstruct: async (collected, options) => {
      calls++;
      if (calls > 1) throw new ReconstructionError("Local model unavailable", "AI_MODEL_UNAVAILABLE");
      assert.equal(collected.pages[0].title, "Fixture Store");
      assert.equal(options.name, "Store");
      return reconstructWebsite(collected, { fetchModel: async () => response() });
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const result = await fetch(`http://127.0.0.1:${server.address().port}/api/bombai/public-analysis`, {
    method: "POST",
    headers: { Origin: "http://127.0.0.1:3187", "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "https://example.org/",
      source_html: SITE_HTML,
      reconstruct: true,
      project_name: "Store",
    }),
  });
  assert.equal(result.status, 200);
  assert.equal(calls, 1);
  assert.deepEqual((await result.json()).reconstruction.plan, plan);
  const unavailable = await fetch(`http://127.0.0.1:${server.address().port}/api/bombai/public-analysis`, {
    method: "POST",
    headers: { Origin: "http://127.0.0.1:3187", "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.org/", source_html: SITE_HTML, reconstruct: true }),
  });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, "AI_MODEL_UNAVAILABLE");
});
