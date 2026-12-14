export const RECONSTRUCTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "pages", "design_notes", "proposed_backend", "implementation_steps", "unknowns"],
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 1200 },
    pages: {
      type: "array",
      minItems: 1,
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["route", "purpose", "components", "evidence_ids"],
        properties: {
          route: { type: "string", minLength: 1, maxLength: 4096 },
          purpose: { type: "string", minLength: 1, maxLength: 800 },
          components: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: { type: "string", minLength: 1, maxLength: 240 },
          },
          evidence_ids: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: { type: "string", minLength: 1, maxLength: 120 },
          },
        },
      },
    },
    design_notes: {
      type: "array",
      minItems: 1,
      maxItems: 6,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["recommendation", "evidence_ids"],
        properties: {
          recommendation: { type: "string", minLength: 1, maxLength: 800 },
          evidence_ids: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: { type: "string", minLength: 1, maxLength: 120 },
          },
        },
      },
    },
    proposed_backend: { type: "string", minLength: 1, maxLength: 1600 },
    implementation_steps: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      items: { type: "string", minLength: 1, maxLength: 600 },
    },
    unknowns: { type: "array", minItems: 1, maxItems: 8, items: { type: "string", minLength: 1, maxLength: 600 } },
  },
};

function check(value, schema) {
  if (schema.type === "string")
    return typeof value === "string" && value.trim().length > 0 && value.length <= schema.maxLength;
  if (schema.type === "array")
    return (
      Array.isArray(value) &&
      value.length >= schema.minItems &&
      value.length <= schema.maxItems &&
      value.every((item) => check(item, schema.items))
    );
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => Object.hasOwn(schema.properties, key)) &&
    schema.required.every((key) => check(value[key], schema.properties[key]))
  );
}

/** Reference consistency is checked; the model's interpretations still require review. */
export function assertReconstructionPlan(plan, analysis) {
  if (!check(plan, RECONSTRUCTION_SCHEMA)) throw new Error("WhiteRabbitNeo returned an invalid reconstruction plan.");
  const evidence = new Set(analysis.evidence.map((entry) => entry.id));
  const seen = new Set();
  for (const page of plan.pages) {
    const source = analysis.pages.find((entry) => entry.route === page.route);
    if (!source || seen.has(page.route) || !page.evidence_ids.includes(source.evidence_id))
      throw new Error("WhiteRabbitNeo's page plan does not match the collected routes and sources.");
    seen.add(page.route);
  }
  if (seen.size !== new Set(analysis.pages.map((page) => page.route)).size)
    throw new Error("WhiteRabbitNeo omitted a collected route.");
  for (const entry of [...plan.pages, ...plan.design_notes]) {
    if (entry.evidence_ids.some((id) => !evidence.has(id)))
      throw new Error("WhiteRabbitNeo cited an unknown source ID.");
  }
}
