# BombAI

BombAI is an ARTEX-derived product for turning authorized website observations
into evidence-backed architecture and independent implementation specifications.

## Use

Installation: [local and cloud deployment manual](deployment.md).

Multiple providers: [LLM collaboration, API keys and fallback](multi-llm.md).

### Get help from the BombAI assistant

After signing in, select **Ask BombAI** in the bottom-right corner of any main
application screen. Ask how to create a Blueprint, interpret outputs, configure
WhiteRabbitNeo, deploy the application, delete a task or troubleshoot an error.
Starter questions and **Built-in guides** help you get started; the guides also
work when the local model is offline. Source chips open the relevant application
screen. The assistant uses the existing local WhiteRabbitNeo model with a
bounded selection of maintained product guides and recent chat turns. Answers
are generated in the selected interface language; built-in guide text currently
uses English fallback.

Chat is kept only in the current page session, without a server-side transcript
store. **Clear chat** also cancels an in-progress reply; **Stop** cancels the
current request. Only the question, up to six recent turns, interface language
and a recognized screen path are sent to local Ollama. Query parameters, page
contents, task records, credentials and website snapshots are not collected by
the help widget. Do not paste secrets. The assistant provides guidance and
navigation only: it cannot inspect websites, execute tools, run or approve tasks,
change configuration, or delete anything. Help and Blueprint requests share one
analysis slot so they do not compete for local model memory. A busy service
returns a clear retry message.

An invalid or incomplete model reply gets one shorter generation attempt using
the same product guides. Both attempts share a three-minute deadline. Cancellation
and model/network outages are not retried; persistent invalid output remains an
explicit error with the built-in guides available.

### Analyze a public website and generate its reconstruction prompt

The Blueprint screen collects public HTML/CSS, then asks the locally installed
`bombai-whiterabbitneo-v3-7b:tools` model to interpret a bounded snapshot. It displays
page purposes, reusable components, design recommendations, proposed replacement
backend choices, implementation steps and unknowns. The downloadable recreation
prompt includes both that analysis and the full collected snapshot. Model output
is interpretation; private server architecture remains unknown.

The analyzer calls local Ollama on port 11434 (optionally configured through
`BOMBAI_OLLAMA_URL`). The model receives no tools, credentials or network access.
Its result must cover every collected route and cite existing evidence IDs.
Unavailable models and invalid results produce visible errors. Allow up to 45
seconds for collection and 180 seconds for model analysis. Restart BombAI after
updating the analyzer. Complete initial administrator setup when using the real
backend. Direct collection clients may omit `reconstruct`; the Blueprint screen
requests model analysis automatically.

From `web/`, run `npm ci` and `npm run dev:bombai`. This starts the UI on
`http://127.0.0.1:3187/function/blueprints` and the live public collector on
`127.0.0.1:3190`. HTML/CSS collection alone does not need Docker or PostgreSQL;
the Blueprint screen also requires local WhiteRabbitNeo to generate its plan.
The separate ARTEX task screens use synthetic demo data unless
`NEXT_PUBLIC_MOCK=0` is supplied with a configured ARTEX backend.

Enter a public HTTP(S) URL and optional project name/rebuild requirements, then
select **Analyze website and generate prompt**. BombAI collects up to four public
HTML pages and four same-origin external CSS files, following ordinary discovered
links. It extracts headings, semantic hierarchy, component counts, navigation,
buttons, form field definitions (never values), image references, asset inventories,
declared CSS tokens/layout rules/fonts/media queries, and technology signals.

The result embeds those **collected details**, source URLs/statuses/content hashes
and collection gaps into a ready-to-use coding-agent prompt. It does not hand off
the entire discovery step to the next agent. Copy/download the prompt or download
the raw collected-details JSON. Editing inputs invalidates the old output.

Each successful analysis also displays a website architecture graphic beside the
prompt. It connects the website to the collected pages and their semantic
components, navigation, forms, images, stylesheet and script reference counts.
The graphic explicitly labels private APIs, authentication internals, databases
and deployment as unknown. Saved-page imports retain their unverified URL
attribution. Use **Download architecture SVG** for a standalone scalable graphic;
it includes no external resources or executable website content.

Successful analyses also show a **Referenced endpoints** table of page URLs,
navigation links, form actions, scripts, stylesheets and images found in the
snapshot. Each row records source IDs, origin relationship, declared form methods
and collection status. A reference is not proof that an endpoint exists, accepts
that method, or has a vulnerability. Reference-only URLs receive no extra requests.
The table/export is capped at 200 distinct URLs with total/omitted counts.

The **Security improvement prompt** embeds this inventory, evidence and passive
HTML observations, such as HTTP asset/form references or a GET form containing a
password field. It provides a defensive implementation/review plan for supplied,
authorized code and local/staging validation. Headers, cookies, authorization,
CORS and other uninspected controls remain verification tasks. Copy/download the
prompt or export the endpoint JSON; neither performs a penetration test.

This mode never executes the target's JavaScript, submits forms, fetches private
source, or retrieves API response schemas. CSS is declared, not computed, and rule
samples are bounded. Screenshots, authenticated workflows and private backend
topology remain unknown. Access challenges and pages with no useful HTML structure
fail explicitly; there is no generic or demo-results fallback for this action.

#### Recover from HTTP 403 or another access denial

A local `EACCES`/`EPERM` connection failure means the collector's process lacks
network permission; the website has not returned an HTTP denial. Grant the
launching environment network access, stop the existing BombAI launcher, and
restart `npm run dev:bombai` from that environment. Granting access to a new
terminal does not change an already-running collector's process permissions.
BombAI reports these failures as `LOCAL_NETWORK_ACCESS_DENIED` (HTTP 503) and
shows restart guidance rather than suggesting saved HTML as the fix.

An HTTP 403 is a refusal from the target website, not a BombAI login error. BombAI
shows the exact failing URL and keeps a recovery message visible. It does not retry
with spoofed identities, rotate proxies or bypass a challenge.

If the public page opens normally in your browser, save it with **Ctrl+S** as an
HTML file. In BombAI, expand **Use a saved public page**, enable **Import saved HTML
instead of requesting the website**, choose that HTML file (up to 2 MB), keep the
original public URL in **Website URL**, and select **Import page and generate
prompt**. Remove personal information before importing.

Import mode parses the supplied HTML and inline styles without contacting the
website, executing scripts, reading local asset folders or fetching linked pages
and external stylesheets. The prompt labels it operator-provided, with an
unverified URL attribution and unknown HTTP status. A saved denial/challenge page
or empty JavaScript shell still cannot produce an invented reconstruction.

The collector is loopback-only and accepts JSON POST requests only from configured
local UI origins. It validates public IPv4 destinations, rejects private/reserved
networks and nonstandard ports, pins each dial to its validated DNS result, rechecks
redirects, limits response sizes/time/concurrency, and never forwards the UI's
Authorization header or cookies. Only apex/www canonical redirects and HTTPS
upgrades are allowed on entry; subsequent collection stays same-origin. IPv6-only
sites are not supported in this initial transport.

`BOMBAI_WEB_PORT` and `BOMBAI_ANALYZER_PORT` configure the launcher ports.
`BOMBAI_ANALYZER_URL` configures the Next.js development proxy;
`BOMBAI_ANALYZER_ORIGINS` configures exact allowed browser origins when running the
collector separately with `npm run start:analyzer`. Static-export/Go deployments
must explicitly proxy `/api/bombai/public-analysis` to this service and configure
their permitted origin; the embedded Go server does not implement this Node route.
Do not expose the collector directly as an unrestricted public proxy.

### Run the engine on a local WhiteRabbitNeo model

To drive tasks with the WhiteRabbitNeo cybersecurity model served locally through
an Ollama sidecar instead of a cloud provider, see
[WhiteRabbitNeo (local Ollama)](whiterabbitneo.md). It adds no provider code: the
model is registered as an ordinary `ollama`-format LLM profile.

To test a private or local target you are authorized to assess (e.g. your own app
at `http://localhost:8100/`), which the analyzer refuses by default, see the
[operator target override](target-override.md).

### Port the engine to Next.js (planning)

Scoping a conversion of the Go engine to an all-Node/Next.js stack? See
[Porting the engine to Next.js](nextjs-port.md): dependency mapping, the parts
that do not port (process isolation, MITM traffic capture, recon), and a phased
migration plan. The `web/` UI is already Next.js.

### Collect blueprint evidence with observation tasks

1. Deploy with the existing ARTEX installation instructions. Configure an LLM
   profile and the required runner/worker/egress sandbox. Configure browser tools
   if browser-based observation is needed. These task controls remain separate
   from the lightweight public collector above.
2. Open **Blueprints** (`/function/blueprints`). Enter a clean HTTP(S) URL, project
   name and observation brief. Confirm your authority to document the target.
3. Expand **Run an observation task** and start observation. The existing task API creates a normal task with the
   `BOMBAI_BLUEPRINT_V1` contract, an exact-host allow rule, target gate enabled,
   coverage enabled, a one-hour deadline and a seed worker intent. The current
   model profile and normal task admission/sandbox checks apply.
4. Open the task for progress, scope approvals, test-account credentials, operator
   questions, pause/resume and failed-work recovery. The brief does not confer
   scope authority. Additional hosts require their own approval.
5. Workers write `tasks/<task-id>/<main|i<intent-id>>/bombai-blueprint.json` through
   their existing confined file tools. The review screen loads only these known
   locations through the authenticated workspace API and polls active tasks.
6. Review every reported evidence reference, confidence label, missing section and
   open question. Confirm review to enable JSON, Markdown, Mermaid and independent
   implementation-brief downloads. Refreshing invalidates that confirmation.

Use the trash button beside a Blueprint task to delete it. The confirmation shows
the task name and ID; deleting also removes its execution records and exploration
graph. Task files can optionally be deleted. Related assets, traffic, findings and
LLM records are retained. A successful deletion removes the row and clears its
selected details; failures remain visible in the dialog for retry.

## What ships

- Product branding, a live public HTML/CSS collector, site-specific reconstruction
  prompt generation, and a separate task launcher/review screen.
- A versioned structured artifact format and worker collection skill.
- Eight architecture sections: pages, components, workflows, API, data,
  authentication, integrations and deployment.
- Observed/inferred/unknown labels, evidence references, dependency diagrams,
  acceptance checks, open questions and ordered reconstruction steps.
- Task/target validation, bounded artifact reads and deterministic fragment merging.
- Namespaced worker IDs preserve independent or conflicting observations rather
  than letting the last worker silently overwrite an earlier assertion.
- Invalid existing artifacts block exports and show their exact source location;
  missing artifacts remain visible as collection gaps.

## Trust and limits

This release produces a blueprint and implementation handoff. It does **not**
generate replacement application source, run visual comparisons, recover private
server code or determine an unseen database/deployment topology. Inferred designs
are proposals. Evidence references are agent-reported; schema validation checks
structure and reference consistency, not whether a screenshot or traffic record
actually proves a claim. The operator reviews that evidence in the existing task,
traffic and workspace interfaces.

Collection is instructed to be observational. This is task guidance layered on
the existing controls, **not a new read-only execution sandbox**. Existing command
approvals, target gates, network policies and operator monitoring remain important.
Do not put secrets in the brief. Use approved test accounts and synthetic data;
credentials belong in the existing encrypted task-credential controls. Exports
are local downloads and must be reviewed for sensitive data before sharing.

The review screen bounds each file to 1 MB and each task to 200 run directories.
It also bounds combined artifact text to 5 MB and aggregate claims/evidence to
2,000 each. Active-task exports include collection status and missing-run counts.
It does not recursively search arbitrary directories, follow paths from an
artifact, execute model-provided code or render model-supplied HTML. Large tasks
can be reviewed through the normal workspace interface. Artifacts persist and
archive with the task's existing workspace files; no database migration is needed.

## Compatibility and attribution

ARTEX's Go module, API routes, environment variables, authentication username,
storage keys and deployment/service names remain compatible. Visible product
branding is BombAI; the inherited engine and its operational documentation retain
ARTEX attribution. The upstream AGPL-3.0 license and notices are preserved.

## Validation

From `web/`:

```sh
npm ci
npm run test:bombai
npm run test:i18n
npx tsc --noEmit
npm run build:static
```

No target website is contacted by these checks. Automated unit/integration tests
use synthetic workspace artifacts and task inputs. An actual model/runner/browser
engagement requires a configured deployment and an authorized target.

`NEXT_PUBLIC_MOCK=1` affects the separate ARTEX task APIs only. Public analysis
always calls the real collector and fails clearly if it is unavailable. Some new
explanatory copy uses English fallback in the existing translated interfaces.

The explicit live check makes real public requests through the UI proxy:

```sh
npm run test:bombai:live -- https://your-public-test-site.example/
```

It checks that collected titles, source IDs and hashes are embedded in the generated
prompt, and that collection limitations are preserved. The offline suite uses
synthetic HTTP/parser fixtures and never contacts a target website.
