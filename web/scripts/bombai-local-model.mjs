export const LOCAL_MODEL = "bombai-whiterabbitneo-v3-7b:tools";

export class LocalModelError extends Error {
  constructor(message, code = "AI_MODEL_UNAVAILABLE") {
    super(message);
    this.code = code;
  }
}

// One fixed local service for both reconstruction and product assistance.
// Inbound cookies/Authorization and model-generated destinations never enter here.
export async function requestLocalModel({ messages, format, signal, fetchModel = fetch, maxOutput = 2500 }) {
  let base;
  try {
    base = new URL(process.env.BOMBAI_OLLAMA_URL || "http://127.0.0.1:11434");
  } catch {
    throw new LocalModelError("BOMBAI_OLLAMA_URL must name the local Ollama service on port 11434.");
  }
  if (
    base.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]", "ollama"].includes(base.hostname) ||
    base.port !== "11434" ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash
  )
    throw new LocalModelError("BOMBAI_OLLAMA_URL must name the local Ollama service on port 11434.");

  const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000);
  try {
    const response = await fetchModel(new URL("/api/chat", base), {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: LOCAL_MODEL,
        stream: false,
        format,
        options: { temperature: 0.1, num_ctx: 16384, num_predict: maxOutput },
        messages,
      }),
    });
    if (!response.ok)
      throw new LocalModelError(
        `Local WhiteRabbitNeo returned HTTP ${response.status}. Check that ${LOCAL_MODEL} is installed and ready.`,
      );
    if (Number(response.headers.get("content-length")) > 200000 || !response.body)
      throw new LocalModelError("WhiteRabbitNeo response was empty or exceeded its size limit.", "AI_RESPONSE_INVALID");
    const reader = response.body.getReader();
    let raw = "",
      bytes = 0;
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 200000) {
          await reader.cancel();
          throw new LocalModelError("WhiteRabbitNeo response exceeded its size limit.", "AI_RESPONSE_INVALID");
        }
        raw += decoder.decode(value, { stream: true });
      }
      raw += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    let result;
    try {
      result = JSON.parse(raw);
    } catch {
      throw new LocalModelError("WhiteRabbitNeo returned invalid JSON.", "AI_RESPONSE_INVALID");
    }
    if (
      result.model !== LOCAL_MODEL ||
      result.done !== true ||
      result.done_reason === "length" ||
      result.message?.tool_calls?.length ||
      typeof result.message?.content !== "string"
    )
      throw new LocalModelError("WhiteRabbitNeo returned an incomplete or unexpected response.", "AI_RESPONSE_INVALID");
    return result.message.content;
  } catch (error) {
    if (error instanceof LocalModelError) throw error;
    throw new LocalModelError(
      requestSignal.aborted
        ? "WhiteRabbitNeo analysis was cancelled or timed out. Try again when the local model is ready."
        : `WhiteRabbitNeo is unavailable. Start local Ollama and ensure ${LOCAL_MODEL} is installed.`,
    );
  }
}
