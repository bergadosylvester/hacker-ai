import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const port = Number(process.env.BOMBAI_WEB_PORT || 3187);
const analyzerPort = Number(process.env.BOMBAI_ANALYZER_PORT || 3190);
if (![port, analyzerPort].every((p) => Number.isInteger(p) && p >= 1024 && p <= 65535) || port === analyzerPort)
  throw new Error("Choose distinct valid BombAI UI and analyzer ports.");
const real = process.argv.includes("--real") || process.env.BOMBAI_REAL === "1";
const env = {
  ...process.env,
  NEXT_PUBLIC_MOCK: process.env.NEXT_PUBLIC_MOCK ?? (real ? "0" : "1"),
  BOMBAI_ANALYZER_PORT: String(analyzerPort),
  BOMBAI_ANALYZER_URL: `http://127.0.0.1:${analyzerPort}`,
  BOMBAI_ANALYZER_ORIGINS: `http://127.0.0.1:${port},http://localhost:${port}`,
};
if (real && !env.AUTOPENTEST_API) env.AUTOPENTEST_API = "http://127.0.0.1:8787";
delete env.NEXT_EXPORT;
const children = [
  spawn(process.execPath, ["scripts/bombai-analyzer-server.mjs"], {
    cwd: root,
    env,
    stdio: "inherit",
    windowsHide: true,
  }),
  spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: root, env, stdio: "inherit", windowsHide: true },
  ),
];
let closing = false;
function close(code = 0) {
  if (closing) return;
  closing = true;
  for (const child of children) if (!child.killed) child.kill();
  process.exitCode = code;
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => close());
for (const child of children) {
  child.on("error", (error) => {
    console.error(error.message);
    close(1);
  });
  child.on("exit", (code) => close(code ?? 1));
}
console.log(
  `Open http://127.0.0.1:${port}/function/blueprints — public analysis is live; other ARTEX tasks use ${env.NEXT_PUBLIC_MOCK === "1" ? "demo data" : "the configured backend"}.`,
);
