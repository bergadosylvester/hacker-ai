# Porting the ARTEX/BombAI engine to Next.js (Node/TypeScript)

Scope and migration plan for moving the Go engine onto a Node runtime so the whole
product ships as one Next.js project. The `web/` UI is **already** Next.js; this
document covers porting the backend (`server`, `agent`, `db`, `traffic`,
`sandbox`, and the `cmd/*` entry points) and what that costs.

> **Read this first.** This is a **rewrite, not a port**. A large part of ARTEX is
> deliberately in Go because it does Linux process isolation and traffic
> interception that **cannot be reproduced in JavaScript**. Decide the target
> architecture (below) before writing code. The safe default is to keep the Go
> engine and the Next.js UI split as they are today.

## 1. Target architecture

Next.js **serverless/edge cannot run this engine**: it needs long-lived processes,
background workers, SSE streams, raw sockets and child-process spawning. The only
viable shape is:

- **Next.js in standalone / custom-server mode** on a Node host (`node server.js`),
  not Vercel serverless. API routes handle request/response; a **separate
  long-lived worker process** (same repo, `tsx worker.ts` or a Node service) runs
  the planner/worker loops.
- **Execution isolation stays in the container runtime**, driven from Node via
  `dockerode` — never reimplemented in JS.
- **Traffic capture and recon stay as real runtimes** (an interception proxy
  process, shelled-out recon binaries), orchestrated by Node.

```
Next.js app (standalone Node server)
├── app/              UI (unchanged)
├── app/api/*         HTTP API (port of server/ routes)
├── lib/engine/       agent loop, planner, tools (port of agent/)
├── lib/db/           Drizzle schema + queries (port of db/)
├── worker/           long-lived planner/worker loops (background process)
└── services/
    ├── proxy/        mockttp-based recording proxy (port of traffic/)
    └── runner/       dockerode worker orchestration (port of sandbox/ + runner)
```

## 2. Dependency mapping (these port cleanly)

| Go dependency | Role | Node / Next.js replacement |
| --- | --- | --- |
| `Autumn-27/norma` (agentcore) | agent/LLM loop | **Vercel AI SDK (`ai`)** + custom loop, or **LangGraph.js** |
| `jackc/pgx/v5` | PostgreSQL | `pg` or `postgres`, with **Drizzle ORM** for schema + migrations |
| `golang-jwt/jwt/v5` | JWT auth | `jose` (preferred) or `jsonwebtoken` |
| `google/uuid` | IDs | `crypto.randomUUID()` (built-in) |
| `x/crypto` (AES-256-GCM) | secret columns | Node `crypto` (native AES-256-GCM) |
| `aws-sdk-go-v2` + s3/manager | archive store | `@aws-sdk/client-s3` + `@aws-sdk/lib-storage` |
| `gorilla/websocket` | SSE / WebSocket | `ws`, or SSE from a route handler (custom server) |
| `andybalholm/brotli`, `klauspost/compress` | compression | Node `zlib` (brotli native) |
| `modernc.org/sqlite` | embedded SQLite | `better-sqlite3`, or `node:sqlite` (Node 22+) |
| `microcosm-cc/bluemonday` | HTML sanitizer | `sanitize-html` or `DOMPurify` + `jsdom` |
| `tidwall/gjson` | JSON querying | native JSON / `jsonpath-plus` |
| `miekg/dns` (basic) | resolution | `dns/promises` (built-in) |

## 3. Dependencies that do NOT port (the real decision points)

These are the heart of a pentest engine. Plan each explicitly.

### 3.1 Traffic interception — `lqqyt2423/go-mitmproxy`
No equivalent-grade Node library. Closest: **`mockttp`** (httptoolkit — HTTPS
interception with a generated CA, request/response rules) or the older
`http-mitm-proxy`. You must re-build rewrite rules, tamper hooks, HAR export and
replay on top of it. Budget this as a sub-project, not a dependency swap.

### 3.2 Process isolation — `sandbox/`, `execpriv*`, `isolation*`, `killswitch*`
Linux setuid drop, namespaces, seccomp, `prctl`, cgroups. **Node cannot do this
in JS.** ARTEX already runs each worker in a disposable Docker container via the Go
`runner`; in Node you keep that model and drive Docker with **`dockerode`**,
relying on the **container runtime** (`--security-opt no-new-privileges`, dropped
caps, read-only rootfs, internal networks) for isolation. Do **not** try to
reproduce the Go process-isolation self-tests in Node — you can't, and pretending
to weakens the security posture. If true in-process isolation is required, that is
a native addon (C/Rust N-API), i.e. not Node.

### 3.3 Recon + shell grammar — `projectdiscovery/*`, `mvdan.cc/sh`
`dnsx`, `cdncheck`, `retryabledns` and the shell **argv grammar** behind the
approval gate have no faithful JS ports. Options:
- **Shell out** to the real binaries from the runner container (simplest, keeps
  fidelity).
- Parse argv for the approval gate with **`web-tree-sitter` + the bash grammar**.
  `shell-quote` is parse-only and too weak for a security gate — do not rely on it.

## 4. Phased migration plan

Each phase ships independently and keeps the system runnable. Run the new Node
service alongside the Go engine, cutting over one surface at a time.

1. **Database (`db/`).** Model the existing `schema.sql` in **Drizzle**; port the
   query functions. Point it at the *same* PostgreSQL instance the Go engine uses
   so both can run during migration. Port the AES-256-GCM secret columns with Node
   `crypto` (match the key format so existing rows decrypt).
2. **Auth + API skeleton (`server/` routes).** Stand up Next.js route handlers for
   the ~270 routes, JWT via `jose`, and the SSE broadcaster. Keep responses
   wire-compatible so the existing UI needs no changes.
3. **Agent loop (`agent/`).** Re-build planner → worker → retester on the Vercel AI
   SDK or LangGraph.js, preserving the dual-graph write-back (asset graph +
   exploration graph). Keep the LLM provider abstraction (anthropic / openai /
   **ollama** — including the WhiteRabbitNeo profile from `whiterabbitneo.md`).
4. **Execution (`sandbox/` + runner).** Replace the Go runner with a `dockerode`
   service that spawns per-task worker containers with the same security options.
   Keep the egress proxy and audit model.
5. **Traffic (`traffic/`).** Re-build the recording proxy on `mockttp`: capture,
   rewrite rules, tamper hooks, HAR export, replay, evidence linkage.
6. **Cutover + delete Go.** Once each surface is parity-tested, retire `cmd/artex`
   and the Go packages. Re-point `docker-compose.yml` at the Node image.

## 5. What this changes about guarantees

- **Isolation moves from the process to the container.** Acceptable only if every
  worker runs in a locked-down container; a bug in the Node orchestrator is no
  longer backed by in-process privilege drop.
- **Traffic fidelity depends on `mockttp`**, which differs from `go-mitmproxy` in
  edge cases (HTTP/2, websockets, odd TLS). Re-test the evidence pipeline.
- **Recon fidelity depends on shelled-out binaries** being present in the worker
  image.
- **No serverless.** The product requires a managed Node host; it will not run on
  Vercel/edge.

## 6. Recommendation

For a security tool, the current **Go engine + Next.js UI split is the lower-risk
architecture** and already exists. Convert to an all-Node stack only if a single
language/runtime is a hard requirement — and even then, keep execution isolation
in the container runtime and traffic capture in a dedicated proxy process rather
than rewriting those in JavaScript. Treat Section 4 as a multi-month rewrite with
a parity test at every phase, not a dependency migration.
