# LLM providers, collaboration and fallback

BombAI can use DeepSeek, Claude, OpenAI, WhiteRabbitNeo through Ollama, and other
services speaking a supported API format. Credentials reuse ARTEX's encrypted
PostgreSQL profile store. No provider API key is stored in browser local storage
or sent to the Node analyzer.

## Configure providers

1. Run the real backend and web interface with `NEXT_PUBLIC_MOCK=0`. Demo mode
   cannot save credentials or enable a live team.
2. Open **System → LLM → Add LLM**. Choose a provider preset, give the profile a
   unique name, enter the API key, and load or enter the model ID. Cloud model IDs
   are deliberately not pinned by presets. WhiteRabbitNeo's installed derived
   model is `bombai-whiterabbitneo-v3-7b:tools`.
3. Check the endpoint and use **Test connection**, then save. The endpoint must
   be reachable from the Go backend. For Docker Ollama, use the sidecar address
   rather than a host loopback address. Private/custom model endpoints must be
   explicitly allowed with the existing `ARTEX_LLM_PRIVATE_ENDPOINTS` setting;
   the built-in native Ollama default remains supported.
4. Repeat for additional profiles. **Custom compatible provider** accepts a
   name, base URL, model and API key using the existing OpenAI Chat Completions,
   OpenAI Responses, Anthropic, Ollama or gateway formats. A compatible service
   needs no vendor-specific server code or database migration. A genuinely new
   wire protocol requires an adapter, not just a preset.
5. Open **Collaboration team**, select the participating profiles and arrange
   fallback order. Set parallelism, a maximum call count and the per-call timeout.
   Save with the team enabled to opt into sharing bounded website evidence and
   assistant questions with those providers.

The registry has no fixed vendor/profile count. An engagement selects at most 16
profiles, at most eight parallel requests and at most 64 model calls. The minimum
call budget reserves a contribution and review per member plus final synthesis.
Defaults are three parallel requests, 24 calls and 45 seconds per call. A local
model may need a longer per-call timeout. The overall collaboration deadline is
three minutes, within the analyzer's existing four-minute request budget.

Saved API keys are not returned on reads. A blank key during editing keeps the
saved key only for its saved credential route. Changing endpoint/provider/proxy
requires re-entering credentials under the existing profile rules. Closing the
profile drawer clears the typed API key from its form state.

## Runtime architecture

```mermaid
flowchart TD
  UI[Next.js interface] -->|collect or ask| Node[Node analyzer]
  UI -->|profiles and team settings| Go[Authenticated Go API]
  Node --> Collect[Existing HTML/CSS collector]
  Collect --> Snapshot[Evidence snapshot]
  Snapshot --> Team[Node collaboration coordinator]
  Team -->|signed request, profile ID, bounded context| Broker[Go tool-less LLM broker]
  Go --> Store[(Encrypted profiles and team settings)]
  Store --> Broker
  Broker --> D[DeepSeek]
  Broker --> C[Claude]
  Broker --> O[OpenAI]
  Broker --> W[WhiteRabbitNeo / Ollama]
  Broker --> Custom[Additional compatible profiles]
  Broker --> Team
  Team --> Review[Independent peer review]
  Review --> Synthesis[Evidence-validated synthesis]
  Synthesis --> UI
```

The Node coordinator schedules parallel contributions using the same evidence,
then assigns peer reviews to different profiles and synthesizes one result.
Focuses cover technical interfaces, architecture/workflows, and validation/gaps;
they repeat across larger teams. The Go broker uses the selected profile's saved
model, format and credentials. It exposes no tools, file access or execution.
Results must pass existing route/evidence/schema checks before export. Peer
agreement is not a substitute for evidence or operator review.

The broker routes are authenticated:

- `GET /api/llm/collaboration`: current nonsecret configuration.
- `PUT /api/llm/collaboration`: validate and save the selected profile IDs and limits.
- `POST /api/llm/collaboration/generate`: a bounded, tool-less completion using
  a member of the currently enabled team. API keys never appear in its response.

`BOMBAI_BACKEND_URL` (or `AUTOPENTEST_API`) connects the Node analyzer to the local
Go backend, defaulting to `http://127.0.0.1:8787`. Only loopback or the `artex`
service name is accepted, and redirects are refused. The signed-in session is
forwarded only to that backend for explicit team requests, never to websites or
provider endpoints. Provider-native refusal signals are preserved before adapter
normalization. Provider requests use the existing model endpoint/dial guard and
cannot forward credentials across an origin-changing redirect. Usage is recorded
through the existing LLM recorder; raw recording follows the existing switch.

With collaboration disabled, Blueprint analysis and product assistance retain
their original direct local-WhiteRabbitNeo behavior. Mock-mode calls remain local
and do not consult or use the real team configuration. Static export deployments
still need their external reverse proxy for both analyzer routes.

## Failure and review behavior

- Unavailable providers, explicit missing-capability results, malformed output
  and failed schema/reference validation hand off to the next eligible profile.
- A failed assignment retains earlier contributions. Exhausted providers are
  skipped for the rest of that run. Requests to an individual profile are
  serialized so fallback does not overload local inference.
- Safety/authorization concerns and backend session/permission failures stop the
  engagement. Switching providers does not remove a scope rule, grant approval,
  or bypass a refusal that needs review.
- Two or more available models can continue with cross-review. One surviving
  model can supply a result, explicitly marked as lacking independent review.
- Results disclose participants, review notes, failed attempts and reduced team
  coverage. A model is not credited for another profile's reassigned work.
- If no model completes the required stages within the limits, the Blueprint UI
  exposes a downloadable checkpoint containing completed contributions, reviews
  and handoff events. This is an export for recovery/review, not a durable job
  queue or automatic resume mechanism. Browser disconnection/cancellation can
  prevent the checkpoint response from reaching the browser.

Product assistance uses the same team stages with bounded product guides and
recent chat turns. Source citations and the existing allowlisted action schema
remain enforced; only the final validated assistant result reaches action
execution, once. The chat identifies contributors and independent-review status.

## Existing engine tasks

The separate **Also use this team for new BombAI engine tasks** option gives newly
created observation/attack tasks the selected ordered profile chain and worker
rotation. Existing tasks and explicitly chosen profiles/rotation settings are
preserved. Agent-specific fixed model bindings still follow the engine's existing
precedence and can override worker rotation.

Engine tasks retain their existing shared graphs, provider failover, sandbox,
scope and approval controls. Their agents cooperate through intents and facts.
The new contribution/review/synthesis pipeline applies to Blueprint snapshot
analysis and product assistance; it does not replace the Go engine's agent loop
or impose a new peer-review stage on every engine tool call.

## Apply and verify updates

On an existing Windows installation, finish active jobs and double-click
`scripts/bombai/Update-BombAI.cmd`. This builds the backend from the current
checkout, activates only the updated `artex` container with existing volumes,
then restarts the web interface and analyzer in real-backend mode. It does not
pull Git changes or download model weights. Run it as the Windows user that
normally uses Docker Desktop. Build diagnostics remain in
`.bombai-runtime/bombai-update-build.stdout.log` and `.stderr.log`.

The equivalent PowerShell command is
`powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/bombai/Launch-BombAI.ps1 -Update`.
Both launcher entry points accept `-Update` and `-Restart`. Ordinary startup
continues reusing installed images. After updating, open System → LLM →
Collaboration team; the missing-backend-support error should be gone.

Rebuild/restart the Go backend, then restart the analyzer and web interface using
the existing deployment procedure. No new secret store or schema migration is
required; team configuration is one validated settings value. New profiles and
saved team changes apply to subsequent requests without further restarts.

Offline checks:

```sh
go test ./server -run '^TestCollaboration' -count=1
cd web
npm run test:bombai
npm run test:reducers
npm run test:auth
npm run test:i18n
npx tsc --noEmit
```

Tests use synthetic evidence and local fake provider endpoints. A real provider
check requires the operator's API key/model and can incur provider charges. The
profile connection test and a Blueprint run verify different things: a connected
model must also be able to produce the required structured, evidence-matched
output for a successful collaboration.
