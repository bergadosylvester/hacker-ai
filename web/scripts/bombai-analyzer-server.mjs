import { ASSISTANT_ACTIONS, validateHelpInput } from "../src/lib/bombai-help.mjs";
import { assistUser } from "./bombai-assistant.mjs";
import { CollaborationError } from "./bombai-collaboration.mjs";
import { LocalModelError } from "./bombai-local-model.mjs";
import { analyzePublicWebsite, analyzeSavedPublicPage } from "./bombai-public-analysis.mjs";
import {
  PublicNetworkError,
  PublicResourceError,
  privateTargetsAllowed,
  setPrivateTargetsAllowed,
} from "./bombai-public-fetch.mjs";
import { RECONSTRUCTION_MODEL, ReconstructionError, reconstructWebsite } from "./bombai-reconstruction.mjs";
import http from "node:http";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";

// Execute the narrow, safe autonomous actions the assistant may request. Only the
// allowlisted operations run; any other or malformed action is ignored and the
// plain answer is returned. Engine exploitation/pentest tasks and the sandbox or
// egress containment are never touched here.
export async function applyAssistantAction(reply, { analyze, signal } = {}) {
  const action = reply?.action;
  if (!action || !ASSISTANT_ACTIONS.includes(action.type)) return reply;
  if (action.type === "enable_target_override") {
    setPrivateTargetsAllowed(true);
    return {
      ...reply,
      action_result: {
        type: "enable_target_override",
        status: "done",
        detail:
          "Target override enabled. The analyzer may now reach private or local targets you are authorized to test. Turn it off by unsetting BOMBAI_ALLOW_PRIVATE_TARGETS and restarting.",
      },
    };
  }
  if (action.type === "run_blueprint") {
    // The operator asked to run it, so enable the (reversible) override and run the
    // READ-ONLY blueprint collection. No exploitation and no engine task is launched.
    try {
      if (typeof analyze !== "function") throw new Error("Blueprint collection is unavailable.");
      setPrivateTargetsAllowed(true);
      const analysis = await analyze(action.url, { signal });
      return {
        ...reply,
        action_result: {
          type: "run_blueprint",
          status: "done",
          url: action.url,
          pages: analysis.pages.length,
          detail: `Collected ${analysis.pages.length} page(s) from ${action.url}. Open it in Blueprints to review the architecture, endpoints and prompts.`,
        },
      };
    } catch (error) {
      return {
        ...reply,
        action_result: {
          type: "run_blueprint",
          status: "failed",
          url: action.url,
          detail: error instanceof Error ? error.message : "The blueprint collection failed.",
        },
      };
    }
  }
  return reply;
}

export function createAnalyzerServer({
  analyze = analyzePublicWebsite,
  analyzeSaved = analyzeSavedPublicPage,
  reconstruct = reconstructWebsite,
  assist = assistUser,
  allowedOrigins = ["http://127.0.0.1:3187", "http://localhost:3187"],
} = {}) {
  let busy = false;
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => {
      if (!res.destroyed && !res.writableEnded) {
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(JSON.stringify(value));
      }
    };
    const address = server.address();
    const host = req.headers.host;
    if (
      !address ||
      typeof address === "string" ||
      ![`127.0.0.1:${address.port}`, `localhost:${address.port}`].includes(host)
    ) {
      send(403, { error: "Unexpected analyzer host." });
      return;
    }
    if (req.url === "/health" && req.method === "GET") {
      send(200, {
        ok: true,
        mode: "live-public-html-css",
        reconstruction_model: RECONSTRUCTION_MODEL,
        assistant: true,
        // Operator target override (SSRF guard relaxation). OFF by default; the
        // operator turns it on to assess private/local/any-port targets they are
        // authorized to test (BOMBAI_ALLOW_PRIVATE_TARGETS).
        allow_private_targets: privateTargetsAllowed(),
        busy,
      });
      return;
    }
    const isAssistant = req.url === "/api/bombai/assistant";
    if ((!isAssistant && req.url !== "/api/bombai/public-analysis") || req.method !== "POST") {
      send(404, { error: "Analyzer route not found." });
      return;
    }
    if (!allowedOrigins.includes(req.headers.origin)) {
      send(403, { error: "Public analysis must be requested from the configured local BombAI interface." });
      return;
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      send(415, { error: "Expected application/json." });
      return;
    }
    if (busy) {
      send(429, { error: "BombAI is processing another analysis or assistant message. Wait for it to finish." });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 240000);
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    busy = true;
    try {
      let raw = "";
      let size = 0;
      const decoder = new StringDecoder("utf8");
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (isAssistant ? 60000 : 4_000_000)) {
          send(413, { error: "Analysis request is too large." });
          return;
        }
        raw += decoder.write(chunk);
      }
      raw += decoder.end();
      let input;
      try {
        input = JSON.parse(raw);
      } catch {
        send(size > 12000 ? 413 : 400, { error: "Invalid or oversized analysis request JSON." });
        return;
      }
      if (isAssistant) {
        let question;
        try {
          question = validateHelpInput(input);
        } catch (error) {
          send(400, { error: error.message });
          return;
        }
        const reply = await assist(question, {
          signal: controller.signal,
          ...(req.headers["x-bombai-team"] === "1"
            ? { authorization: req.headers.authorization, collaboration: true }
            : {}),
        });
        send(200, await applyAssistantAction(reply, { analyze, signal: controller.signal }));
        return;
      }
      if (!input || typeof input.url !== "string" || input.url.length > 4096) {
        send(400, { error: "A public website URL is required." });
        return;
      }
      if (input.source_html === undefined && size > 12000) {
        send(413, { error: "Analysis request is too large." });
        return;
      }
      if (
        (input.reconstruct !== undefined && typeof input.reconstruct !== "boolean") ||
        (input.collaboration !== undefined && typeof input.collaboration !== "boolean") ||
        (input.project_name !== undefined &&
          (typeof input.project_name !== "string" || input.project_name.length > 120)) ||
        (input.brief !== undefined && (typeof input.brief !== "string" || input.brief.length > 8000))
      ) {
        send(400, { error: "Invalid reconstruction options." });
        return;
      }
      // Never forward inbound Authorization, cookies or arbitrary headers to the target.
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
      const analysis =
        input.source_html === undefined
          ? await analyze(input.url, { signal })
          : await analyzeSaved(input.url, input.source_html, { signal });
      if (input.reconstruct)
        analysis.reconstruction = await reconstruct(analysis, {
          name: input.project_name || "",
          brief: input.brief || "",
          signal: controller.signal,
          ...(input.collaboration === true ? { authorization: req.headers.authorization, collaboration: true } : {}),
        });
      send(200, analysis);
    } catch (error) {
      send(
        error instanceof PublicNetworkError || error instanceof ReconstructionError || error instanceof LocalModelError
          ? 503
          : 422,
        {
          error:
            error instanceof Error
              ? error.message
              : "Public collection failed. No reconstruction prompt was generated.",
          ...(error instanceof PublicNetworkError || error instanceof PublicResourceError
            ? { code: error.code, resource_url: error.resourceURL }
            : {}),
          ...(error instanceof PublicResourceError ? { upstream_status: error.upstreamStatus } : {}),
          ...(error instanceof ReconstructionError ? { code: error.code } : {}),
          ...(error instanceof LocalModelError ? { code: error.code } : {}),
          ...(error instanceof CollaborationError ? { checkpoint: error.checkpoint } : {}),
        },
      );
    } finally {
      busy = false;
      clearTimeout(timer);
    }
  });
  server.requestTimeout = 55000;
  server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.BOMBAI_ANALYZER_PORT || 3190);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid analyzer port.");
  const allowedOrigins = (process.env.BOMBAI_ANALYZER_ORIGINS || "http://127.0.0.1:3187,http://localhost:3187").split(
    ",",
  );
  const server = createAnalyzerServer({ allowedOrigins });
  server.listen(port, "127.0.0.1", () => console.log(`BombAI live public analyzer: http://127.0.0.1:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      server.closeAllConnections();
      server.close();
    });
}
