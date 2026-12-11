import { api } from "../src/lib/api.ts";
import { generateSiteRebuildPrompt } from "../src/lib/bombai.ts";
import { selectHelpGuides } from "../src/lib/bombai-help.mjs";
import { assertPublicAnalysis } from "../src/lib/public-site-analysis.ts";
import { createAnalyzerServer } from "./bombai-analyzer-server.mjs";
import { assistUser } from "./bombai-assistant.mjs";
import { backendClient, CollaborationError, collaborate, loadCollaborationTeam } from "./bombai-collaboration.mjs";
import { analyzeSavedPublicPage } from "./bombai-public-analysis.mjs";
import { reconstructWebsite } from "./bombai-reconstruction.mjs";
import { SITE_HTML } from "./fixtures/bombai-public-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const config = { enabled: true, profile_ids: [1, 2, 3, 4], max_parallel: 3, max_calls: 24, timeout_seconds: 5 };
const members = ["DeepSeek", "Claude", "OpenAI", "WhiteRabbitNeo"].map((name, index) => ({
  id: index + 1,
  name,
  model: `${name}-fixture`,
}));
const schema = { type: "object", required: ["summary"], properties: { summary: { type: "string" } } };
const validate = (value) => {
  assert.equal(typeof value?.summary, "string");
};
const ok = (body) => ({
  status: "ok",
  content:
    body.stage === "review"
      ? { issues: [], evidence_ids: ["page-1"] }
      : { summary: `Contribution from ${body.profile_id}` },
});
const run = (request, options = {}) =>
  collaborate({
    team: { config, members, request },
    input: { observation: "fixture", evidence: ["page-1"] },
    schema,
    validate,
    evidenceIDs: ["page-1"],
    ...options,
  });

test("all four providers contribute and review another provider before one synthesis", async () => {
  const calls = [];
  const result = await run(async (_, body) => {
    calls.push(body);
    return ok(body);
  });
  assert.deepEqual(
    result.collaboration.participants.map((p) => p.id),
    [1, 2, 3, 4],
  );
  assert.equal(result.collaboration.degraded, false);
  assert.equal(result.collaboration.independent_review, true);
  assert.equal(calls.filter((c) => c.stage === "analysis").length, 4);
  assert.equal(calls.filter((c) => c.stage === "review").length, 4);
  assert.equal(calls.filter((c) => c.stage === "synthesis").length, 1);
  for (const review of result.collaboration.reviews) assert.notEqual(review.profile.id, review.reviewed_profile_id);
});

test("one unavailable provider is skipped and unfinished assignments move to capable peers", async () => {
  let failedCalls = 0;
  const result = await run(async (_, body) => {
    if (body.profile_id === 2) {
      failedCalls++;
      throw new Error("Provider unavailable: do not echo this private raw error");
    }
    return ok(body);
  });
  assert.equal(failedCalls, 1);
  assert.equal(result.collaboration.contributions.length, 4);
  assert.equal(result.collaboration.participants.length, 3);
  assert.equal(result.collaboration.degraded, true);
  assert.doesNotMatch(JSON.stringify(result), /private raw error/);
});

test("capability decline and invalid output hand off without changing the task", async () => {
  const seen = [];
  const result = await run(async (_, body) => {
    seen.push(body);
    if (body.stage === "analysis" && body.profile_id === 1) return { status: "cannot_supply" };
    if (body.stage === "analysis" && body.profile_id === 2) return { status: "ok", content: { wrong: true } };
    return ok(body);
  });
  assert.ok(result.collaboration.events.some((e) => e.status === "cannot_supply"));
  assert.ok(result.collaboration.events.some((e) => e.status === "invalid_output"));
  for (const body of seen)
    assert.deepEqual(JSON.parse(body.input).task, { observation: "fixture", evidence: ["page-1"] });
});

test("safety or authorization refusal pauses instead of trying another model", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      run(
        async () => {
          calls++;
          return { status: "needs_review" };
        },
        {
          team: {
            members,
            config: { ...config, max_parallel: 1 },
            request: async () => {
              calls++;
              return { status: "needs_review" };
            },
          },
        },
      ),
    (error) => error instanceof CollaborationError && error.code === "COLLABORATION_NEEDS_REVIEW",
  );
  assert.equal(calls, 1);
});

test("gateway 401/403 is a review block, not provider unavailability", async () => {
  for (const status of [401, 403]) {
    await assert.rejects(
      () =>
        run(async () => {
          const error = new Error("Access denied");
          error.status = status;
          throw error;
        }),
      (error) => error.code === "COLLABORATION_NEEDS_REVIEW",
    );
  }
});

test("all providers exhausted returns a checkpoint with already completed contributions", async () => {
  await assert.rejects(
    () => run(async (_, body) => (body.stage === "synthesis" ? { status: "unavailable" } : ok(body))),
    (error) =>
      error.code === "COLLABORATION_EXHAUSTED" &&
      error.checkpoint.contributions.length === 4 &&
      error.checkpoint.reviews.length === 4,
  );
});

test("one surviving model is never reported as independently reviewed", async () => {
  const result = await run(async (_, body) => (body.profile_id === 4 ? ok(body) : { status: "unavailable" }));
  assert.equal(result.collaboration.participants.length, 1);
  assert.equal(result.collaboration.independent_review, false);
  assert.equal(result.collaboration.degraded, true);
});

test("call budget and concurrency bounds hold, including per-profile fallbacks", async () => {
  let active = 0,
    peak = 0;
  const byProfile = new Map();
  const result = await run(async (_, body) => {
    active++;
    peak = Math.max(peak, active);
    byProfile.set(body.profile_id, (byProfile.get(body.profile_id) || 0) + 1);
    assert.equal(byProfile.get(body.profile_id), 1);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active--;
    byProfile.set(body.profile_id, 0);
    return ok(body);
  });
  assert.ok(peak <= config.max_parallel);
  assert.ok(result.collaboration.calls <= config.max_calls);
  let attempts = 0;
  await assert.rejects(() =>
    run(null, {
      team: {
        members,
        config: { ...config, max_calls: 3 },
        request: async () => {
          attempts++;
          return { status: "invalid_output" };
        },
      },
    }),
  );
  assert.ok(attempts <= 3);
});

test("cancellation aborts in-flight requests and does not start fallback", async () => {
  const controller = new AbortController();
  let calls = 0;
  const pending = run(
    async (_, _body, _timeout, signal) => {
      calls++;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
      });
    },
    { signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(
    () => pending,
    (error) => error.code === "COLLABORATION_CANCELLED",
  );
  assert.ok(calls <= config.max_parallel);
});

test("gateway client forwards the session only to the fixed backend and never follows redirects", async () => {
  const request = backendClient({
    authorization: "Bearer fixture-session",
    fetchBackend: async (url, options) => {
      assert.equal(url.hostname, "127.0.0.1");
      assert.equal(options.headers.Authorization, "Bearer fixture-session");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Cookie, undefined);
      return Response.json(config);
    },
  });
  assert.deepEqual(await request("/api/llm/collaboration"), config);
  assert.throws(() => backendClient({ authorization: "" }), /Sign in/);
});

const analysis = await analyzeSavedPublicPage("https://example.org/", SITE_HTML);
const plan = {
  summary: "Recreate the collected catalog.",
  pages: [
    { route: "/", purpose: "Browse the catalog", components: ["Header", "Search", "Cards"], evidence_ids: ["page-1"] },
  ],
  design_notes: [{ recommendation: "Use observed CSS variables.", evidence_ids: ["page-1"] }],
  proposed_backend: "Proposed replacement: local synthetic catalog data.",
  implementation_steps: ["Build the route and components."],
  unknowns: ["Private backend remains unknown."],
};
function backendFixture(content = plan) {
  return async (url, options) => {
    if (url.pathname === "/api/llm/collaboration") return Response.json(config);
    if (url.pathname === "/api/llm/profiles") return Response.json({ profiles: members });
    const body = JSON.parse(options.body);
    return Response.json({
      status: "ok",
      content: body.stage === "review" ? { issues: [], evidence_ids: [] } : content,
    });
  };
}

test("real reconstruction entry point uses saved profiles and exports validated team provenance", async () => {
  const reconstruction = await reconstructWebsite(analysis, {
    collaboration: true,
    authorization: "Bearer fixture-session",
    fetchBackend: backendFixture(),
  });
  assert.equal(reconstruction.model, "bombai-collaboration/v1");
  assert.equal(reconstruction.collaboration.participants.length, 4);
  const report = { ...analysis, reconstruction };
  assertPublicAnalysis(report, "https://example.org/");
  assert.match(
    generateSiteRebuildPrompt("https://example.org/", "Fixture", "", report),
    /LLM team reconstruction analysis/,
  );
});

test("assistant entry point collaborates using maintained guides and validates final source IDs", async () => {
  const input = { question: "How do I create a Blueprint?" };
  const guides = selectHelpGuides({ ...input, page: "/function/blueprints", history: [] });
  const guide = guides.find((g) => g.id !== "help") || guides[0];
  const answer = { answer: "1. Open Blueprints.\n2. Enter a website URL.", source_ids: [guide.id] };
  const result = await assistUser(input, {
    collaboration: true,
    authorization: "Bearer fixture-session",
    fetchBackend: backendFixture(answer),
  });
  assert.equal(result.model, "bombai-collaboration/v1");
  assert.equal(result.collaboration.participants.length, 4);
});

test("disabled collaboration uses no provider calls and invalid team settings fail explicitly", async () => {
  let requests = 0;
  const team = await loadCollaborationTeam({
    authorization: "Bearer fixture-session",
    fetchBackend: async () => {
      requests++;
      return Response.json({ ...config, enabled: false });
    },
  });
  assert.equal(team, null);
  assert.equal(requests, 1);
  await assert.rejects(
    () =>
      loadCollaborationTeam({
        authorization: "Bearer fixture-session",
        fetchBackend: async () => Response.json({ ...config, max_parallel: 1000 }),
      }),
    /invalid/,
  );
});

test("larger teams stay within context, call and parallelism limits without vendor-specific scheduling", async () => {
  const largeMembers = Array.from({ length: 16 }, (_, index) => ({
    id: index + 1,
    name: `Custom ${index}`,
    model: `model-${index}`,
  }));
  const result = await run(null, {
    input: { snapshot: "x".repeat(24000) },
    team: {
      members: largeMembers,
      config: { ...config, profile_ids: largeMembers.map((p) => p.id), max_parallel: 8, max_calls: 33 },
      request: async (_, body) => {
        assert.ok(body.input.length < 59000);
        return {
          status: "ok",
          content:
            body.stage === "review"
              ? { issues: Array.from({ length: 8 }, () => "x".repeat(600)), evidence_ids: ["page-1"] }
              : { summary: "x".repeat(1200) },
        };
      },
    },
  });
  assert.equal(result.collaboration.participants.length, 16);
  assert.equal(result.collaboration.calls, 33);
});

test("analyzer forwards session only for explicit collaboration and returns an exportable checkpoint", async (t) => {
  const checkpoint = { contributions: [{ profile: members[0], content: plan }], events: [] };
  const server = createAnalyzerServer({
    analyze: async (_url, options) => {
      assert.deepEqual(Object.keys(options), ["signal"]);
      return structuredClone(analysis);
    },
    reconstruct: async (_snapshot, options) => {
      assert.equal(options.authorization, "Bearer fixture-session");
      assert.equal(options.collaboration, true);
      assert.equal(options.cookie, undefined);
      throw new CollaborationError("Providers exhausted.", "COLLABORATION_EXHAUSTED", checkpoint);
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/bombai/public-analysis`, {
    method: "POST",
    headers: {
      Origin: "http://127.0.0.1:3187",
      "Content-Type": "application/json",
      Authorization: "Bearer fixture-session",
      Cookie: "must-not-forward",
    },
    body: JSON.stringify({ url: "https://example.org/", reconstruct: true, collaboration: true }),
  });
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.code, "COLLABORATION_EXHAUSTED");
  assert.deepEqual(payload.checkpoint, checkpoint);
});

test("browser API preserves completed work on a failed team request", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const checkpoint = { contributions: [{ profile: members[0], content: plan }] };
  globalThis.fetch = async () => Response.json({ error: "Providers exhausted.", checkpoint }, { status: 503 });
  await assert.rejects(
    () => api.analyzePublicSite("https://example.org/", undefined, undefined, { name: "Fixture", brief: "" }),
    (error) => error.status === 503 && JSON.stringify(error.checkpoint) === JSON.stringify(checkpoint),
  );
});
