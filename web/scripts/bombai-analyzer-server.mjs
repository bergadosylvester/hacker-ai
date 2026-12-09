import { analyzePublicWebsite, analyzeSavedPublicPage } from "./bombai-public-analysis.mjs";
import { PublicNetworkError, PublicResourceError, privateTargetsAllowed } from "./bombai-public-fetch.mjs";
import { RECONSTRUCTION_MODEL, ReconstructionError, reconstructWebsite } from "./bombai-reconstruction.mjs";
import http from "node:http";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";

export function createAnalyzerServer({
  analyze = analyzePublicWebsite,
  analyzeSaved = analyzeSavedPublicPage,
  reconstruct = reconstructWebsite,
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
        // Operator target override (SSRF guard relaxation). OFF by default; the
        // operator turns it on to assess private/local/any-port targets they are
        // authorized to test (BOMBAI_ALLOW_PRIVATE_TARGETS).
        allow_private_targets: privateTargetsAllowed(),
        busy,
      });
      return;
    }
    if (req.url !== "/api/bombai/public-analysis" || req.method !== "POST") {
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
      send(429, { error: "A public analysis is already running. Wait for it to finish." });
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
        if (size > 4_000_000) {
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
        });
      send(200, analysis);
    } catch (error) {
      send(error instanceof PublicNetworkError || error instanceof ReconstructionError ? 503 : 422, {
        error:
          error instanceof Error ? error.message : "Public collection failed. No reconstruction prompt was generated.",
        ...(error instanceof PublicNetworkError || error instanceof PublicResourceError
          ? { code: error.code, resource_url: error.resourceURL }
          : {}),
        ...(error instanceof PublicResourceError ? { upstream_status: error.upstreamStatus } : {}),
        ...(error instanceof ReconstructionError ? { code: error.code } : {}),
      });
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
