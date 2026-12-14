import { generateSiteRebuildPrompt, normalizeTarget } from "../src/lib/bombai.ts";
import assert from "node:assert/strict";

const target = process.argv[2];
if (!target) throw new Error("Usage: npm run test:bombai:live -- https://public-website.example/");
const url = normalizeTarget(target);
const ui = new URL(process.env.BOMBAI_UI_URL || "http://127.0.0.1:3187");
const response = await fetch(new URL("/api/bombai/public-analysis", ui), {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: ui.origin },
  body: JSON.stringify({ url }),
  signal: AbortSignal.timeout(55000),
});
const analysis = await response.json();
assert.equal(response.status, 200, analysis.error || "Public collection failed.");
const prompt = generateSiteRebuildPrompt(url, "Live validation", "Use independent code and synthetic data.", analysis);
assert.ok(analysis.pages.length > 0);
assert.ok(analysis.evidence.length >= analysis.pages.length);
for (const page of analysis.pages) {
  if (page.title) assert.ok(prompt.includes(page.title));
  assert.ok(prompt.includes(page.evidence_id));
}
assert.ok(prompt.includes(analysis.evidence[0].sha256));
assert.ok(prompt.includes("No reference screenshots or JavaScript interactions were collected"));
console.log(
  JSON.stringify(
    {
      passed: true,
      target: analysis.requested_url,
      title: analysis.pages[0].title,
      pages: analysis.pages.length,
      source_records: analysis.evidence.length,
      style_blocks: analysis.styles.length,
      prompt_characters: prompt.length,
      gaps_preserved: analysis.gaps.length,
    },
    null,
    2,
  ),
);
