import { LLM_PROVIDER_PRESETS, providerPreset } from "./llm-providers.ts";
import { assertTeamMetadata } from "./llm-team-contract.mjs";
import assert from "node:assert/strict";
import test from "node:test";

test("provider presets use existing protocols and leave cloud model IDs discoverable", () => {
  assert.equal(new Set(LLM_PROVIDER_PRESETS.map((p) => p.id)).size, LLM_PROVIDER_PRESETS.length);
  for (const preset of LLM_PROVIDER_PRESETS) {
    assert.ok(["openai", "openai-responses", "anthropic", "ollama"].includes(preset.format));
    assert.equal(Object.hasOwn(preset, "apiKey"), false);
    if (["openai", "deepseek", "claude"].includes(preset.id)) assert.equal(preset.model, "");
  }
  assert.equal(providerPreset("whiterabbitneo").model, "bombai-whiterabbitneo-v3-7b:tools");
  assert.equal(providerPreset("custom").baseUrl, "");
  assert.equal(providerPreset("not-a-preset"), undefined);
});

test("forged collaboration participation and self-review cannot pass provenance checks", () => {
  const profile = { id: 1, name: "Fixture", model: "fixture" };
  const valid = {
    schema_version: "bombai.collaboration/v1",
    requested_profiles: [profile],
    participants: [profile],
    calls: 1,
    events: [{ sequence: 1, stage: "synthesis", profile_id: 1, profile_name: "Fixture", status: "completed" }],
    review_issues: [],
    independent_review: false,
    degraded: true,
  };
  assertTeamMetadata(valid);
  assert.throws(() => assertTeamMetadata({ ...valid, participants: [{ ...profile, id: 2 }] }));
  assert.throws(() =>
    assertTeamMetadata({ ...valid, independent_review: true, reviews: [{ profile, reviewed_profile_id: 1 }] }),
  );
  assert.throws(() => assertTeamMetadata({ ...valid, events: [{ ...valid.events[0], status: "approve_scope" }] }));
});
