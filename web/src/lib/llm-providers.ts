/** Vendor presets are UI defaults; saved profiles use reusable wire protocols.
 * Add a compatible service through Custom without changing the server or schema.
 */
export const LLM_PROVIDER_PRESETS = [
  { id: "openai", label: "OpenAI", format: "openai-responses", baseUrl: "https://api.openai.com/v1", model: "" },
  { id: "claude", label: "Claude / Anthropic", format: "anthropic", baseUrl: "https://api.anthropic.com", model: "" },
  { id: "deepseek", label: "DeepSeek", format: "openai", baseUrl: "https://api.deepseek.com/v1", model: "" },
  {
    id: "whiterabbitneo",
    label: "WhiteRabbitNeo / Ollama",
    format: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "bombai-whiterabbitneo-v3-7b:tools",
  },
  { id: "custom", label: "Custom compatible provider", format: "openai", baseUrl: "", model: "" },
] as const;

export function providerPreset(id: string) {
  return LLM_PROVIDER_PRESETS.find((preset) => preset.id === id);
}

/** Card labels can identify a provider separately from its API wire format. */
export function providerBadgeLabel(profile: { format: string; base_url?: string }): string {
  try {
    if (new URL(profile.base_url ?? "").hostname === "api.deepseek.com") return "Hangzhou";
  } catch {
    // Profiles without a valid provider URL keep their protocol label.
  }
  return profile.format.toUpperCase();
}
