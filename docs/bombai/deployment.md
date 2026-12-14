# BombAI deployment: local Windows and private cloud VM

Deploy the `main` branch of
[`bergadosylvester/hacker-ai`](https://github.com/bergadosylvester/hacker-ai).
This manual describes the complete Blueprint workflow, including its live
collector and WhiteRabbitNeo reconstruction plan. Use authorized targets for
active engine tasks. Public collection stops at access denials; private backend
architecture remains unknown.

## Components and ports

| Component | Address | Purpose |
| --- | --- | --- |
| Next.js web interface | `127.0.0.1:3187` | Main UI and API reverse proxy |
| Node public analyzer | `127.0.0.1:3190` | Public HTML/CSS collection and local model analysis |
| ARTEX backend | `127.0.0.1:8787` | Authentication, tasks and stored artifacts |
| Recording proxy | `127.0.0.1:8788` | Engine traffic capture |
| Ollama | `127.0.0.1:11434` or Docker `ollama:11434` | WhiteRabbitNeo inference |
| PostgreSQL and runner | Docker networks only | Database and isolated execution |

The same analyzer service also serves the in-app **Ask BombAI** help assistant;
no additional model or provider key is required. Built-in usage guides remain
available if Ollama is offline. Restart the analyzer and web interface after
installing assistant updates; a static-only deployment does not proxy its API.

Open the complete application at
`http://127.0.0.1:3187/function/blueprints`. The embedded static UI at port 8787
does not provide the Node analyzer reverse proxy by itself. Static-only hosts
and serverless functions do not run this complete stack.

The Blueprint screen always uses the live collector and local model. The
separate task API uses demo data when `NEXT_PUBLIC_MOCK=1`; use `0` with the
real backend. Set that variable before both building and starting Next.js.
The analyzer accepts one job at a time. Collection can take 45 seconds and model
analysis another 180 seconds; preserve the configured 240-second proxy timeout.

## Requirements

- Git, Node.js 22 or newer compatible with this checkout, and npm.
- Docker Engine/Desktop with Compose 2.24.4 or newer. The Windows volume overlay
  uses `!override`; GPU support also requires a sufficiently recent Compose.
- Internet access for source, container images, npm packages and the model pull.
- WhiteRabbitNeo V3 7B is approximately 15 GB of F16 weights. Plan for at least
  32 GB system RAM and substantial additional disk for images, builds and task
  data. A GPU is strongly recommended. The local test used 16 GB VRAM with some
  CPU offload; 24 GB VRAM gives more headroom. These are planning estimates,
  not minimum guarantees. CPU inference may exceed the model timeout.
- Windows: Docker Desktop using Linux containers and a working WSL 2 backend,
  plus native [Ollama for Windows](https://docs.ollama.com/windows).
- Cloud: a Linux VM with an NVIDIA GPU, working GPU drivers and
  [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html).
  The supplied cloud overlay requests a GPU. Pick the VM size and provider
  yourself; the commands below do not provision or purchase cloud resources.

Go and Python on the host are optional for this Docker deployment: backend
builds and tool dependencies are inside the supplied Dockerfiles. They are
needed separately only for relevant native development workflows.

## Local Windows installation

### 1. Clone and prepare configuration

In PowerShell, use your preferred parent directory:

```powershell
git clone https://github.com/bergadosylvester/hacker-ai.git BombAI
Set-Location BombAI
Copy-Item .env.example .env
```

For an existing checkout, preserve its `.env`, keys and data. Edit `.env` with
unique random values for `POSTGRES_PASSWORD` and `ARTEX_RUNNER_TOKEN`. To
generate each value locally without storing a reusable example secret:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set these additional entries in `.env` (replace existing entries rather than
adding duplicates):

```dotenv
COMPOSE_PROJECT_NAME=bombai
ARTEX_BIND_ADDR=127.0.0.1
ARTEX_SANDBOX=required
ARTEX_LLM_PROVIDER=ollama
ARTEX_LLM_MODEL=bombai-whiterabbitneo-v3-7b:tools
ARTEX_LLM_BASE_URL=http://ollama:11434/v1
ARTEX_LLM_PRIVATE_ENDPOINTS=ollama:11434
ARTEX_NOISE_PROFILE=quiet
OLLAMA_CONTEXT_LENGTH=32768
OLLAMA_KEEP_ALIVE=5m
```

The Windows overlay expects the exact Compose project name `bombai` and the
standard Docker volume location. Do not rename that project without updating
its runner workspace and audit roots. Keep `.env`, `keys/`, task data and logs
out of Git. The repository ignores the runtime credentials and data paths.

### 2. Install the host model and start the backend

Start native Ollama, then run from the repository root:

```powershell
ollama pull WhiteRabbitNeo/WhiteRabbitNeo-V3-7B
ollama create bombai-whiterabbitneo-v3-7b:tools -f docs/bombai/WhiteRabbitNeo.Modelfile
ollama list

$bombaiCompose = @('--project-name', 'bombai', '-f', 'docker-compose.yml', '-f', 'docker-compose.desktop.yml', '-f', 'docker-compose.ollama.yml', '-f', 'docker-compose.bombai-local.yml')
docker compose @bombaiCompose config --quiet
docker compose @bombaiCompose build artex artex-runner
docker compose @bombaiCompose --profile build-only build artex-worker artex-egress-proxy
docker compose @bombaiCompose up -d --wait --wait-timeout 180 postgres ollama
docker compose @bombaiCompose exec -T ollama ollama pull WhiteRabbitNeo/WhiteRabbitNeo-V3-7B
docker compose @bombaiCompose cp docs/bombai/WhiteRabbitNeo.Modelfile ollama:/tmp/BombAI.Modelfile
docker compose @bombaiCompose exec -T ollama ollama create bombai-whiterabbitneo-v3-7b:tools -f /tmp/BombAI.Modelfile
docker compose @bombaiCompose up -d --wait --wait-timeout 180
docker compose @bombaiCompose ps
```

This portable procedure installs model weights in both native Ollama and the
Docker sidecar: the host analyzer uses the first, the task engine uses the
second. Budget disk accordingly and avoid simultaneous heavy inference on the
same GPU. The Docker model endpoint is not published on the host by this local
overlay. On a machine without NVIDIA GPU support, omit only `gpus: all` from a
private copy of the local overlay and expect much slower inference; retain the
shared volume mapping and isolation settings.

Docker commands must run as a Windows user already allowed to use Docker
Desktop. If the WSL backend fails, start WSL/Docker and follow their restart or
reboot guidance. Do not disable the application's isolation self-test.

### 3. Run the complete web interface

From the repository root:

```powershell
Set-Location web
npm ci
$env:NEXT_PUBLIC_MOCK = '0'
$env:AUTOPENTEST_API = 'http://127.0.0.1:8787'
npm run dev:bombai
```

Keep this terminal running. Open
`http://127.0.0.1:3187/function/blueprints`. To restart, press Ctrl+C and run
`npm run dev:bombai` again with the same environment. For a Windows quick launch
without an open terminal, from the repository root use:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/bombai/Launch-BombAI.ps1
```

The launcher shows startup progress, starts Docker Desktop when needed, waits
for its Linux engine, and starts the existing `bombai` Compose stack (backend,
runner, database and model sidecar). It checks backend health and the sidecar
model, starts native Ollama for Blueprints and the assistant, and checks the
installed host model. It then starts the web interface and analyzer, verifies
both, and opens the browser. Allow a few minutes after a reboot.

The first deployment must already be complete: ordinary shortcut startup does
not build/pull images, download model weights, reset configuration or
recreate/delete volumes. Every launch checks the required services, including
when the web interface is already running. Repeat clicks during startup return
immediately without queuing another launch. A later click reuses the healthy
application. A partial web failure restarts only the recorded BombAI Node
process tree; unrelated processes are never terminated.

For an installed checkout with new backend code, finish active jobs and
double-click `scripts/bombai/Update-BombAI.cmd`. The update builds `artex` from
the current checkout, ensures the existing dependencies are running, recreates
only the backend container, and restarts the web interface and analyzer. Existing
database, API-key, JWT-key and model volumes are retained. A failed build leaves
the running backend in place; an activation failure is reported with its logs.
The build may use the network for dependencies and can take up to 30 minutes.
This command does not fetch Git changes, install npm dependencies on the host,
rebuild runner/worker images, or download model weights. Use the full deployment
procedure when those components also need updates.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/bombai/Launch-BombAI.ps1 -Update
# Optional: add a separate desktop icon for this explicit update operation.
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/bombai/Install-Shortcut.ps1 -Update
```

Both launchers share the same startup lock, process ownership checks and
`bombai-launch.pid` record. They also recognize `bombai-web.pid` from the former
Full launcher when restarting an existing installation. `-Restart` restarts the
web/analyzer processes; `-Update` also rebuilds and activates the backend. Build
logs are kept separately in `bombai-update-build.stdout.log` and
`bombai-update-build.stderr.log` under the runtime directory.

Create or update the current user's desktop shortcut from the repository root:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/bombai/Install-Shortcut.ps1
```

The installer creates `BombAI.lnk` on the user's desktop, targeting the checkout's
launcher directly. Runtime logs/PID files default to `.bombai-runtime/`.
When updating an installation that already uses a different runtime folder,
pass its absolute path with `-RuntimeDirectory` to the installer and diagnostic
commands. Keep that same path for subsequent launches.

#### One-click launch (double-click)

Double-click `scripts/bombai/Launch-BombAI-Full.cmd` to bring up the complete
BombAI stack in one step. It starts the Docker engine (port 8787) **and** the
Node web interface with the public-site analyzer (ports 3187/3190), then opens
the analyzer-capable UI at `http://127.0.0.1:3187/function/blueprints`. The engine
admin UI stays available on port 8787.

The `.cmd` runs `Launch-BombAI-Full.ps1`, which forwards to the common launcher and reuses `Start-BombAIBackend`
(Docker Desktop start, `docker compose ... up -d --wait`, model and health
checks) for the engine, then starts `bombai-dev.mjs` for the analyzer and waits
for it. It shows a startup progress dialog, takes one launch at a time, reuses
whatever is already running, and keeps its window open only on failure so the
error and the `.bombai-runtime/` log paths stay readable. Prerequisites: the
Docker deployment must already be complete and `npm ci` run once in `web/`. Pass
`-NoBrowser` or `-NoDialog` through the `.cmd` if needed.

For a desktop icon, add `-Full` to the shortcut installer:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/bombai/Install-Shortcut.ps1 -Full
```

It creates `BombAI (Full).lnk` on the desktop, alongside (not replacing) the
default `BombAI.lnk`.

Inspect `bombai-launch-status.json` for timestamped starting/ready/failed status,
`bombai-startup.log` for progress, `bombai-docker.stderr.log` for Docker/WSL
errors, and `bombai-ollama.stderr.log` for native model errors. Failure popups
expire after 20 seconds and do not hold the startup lock. Use `-Restart` to
restart web processes originally started by this launcher. Its explicit `-Demo`
option uses synthetic task APIs while keeping public analysis and inference real.

Run the Windows startup regression suite under the normal desktop account:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/bombai/startup-tests.ps1
```

For a development installation with no active tasks, the following diagnostic
stops BombAI's containers, its recorded web process tree and native model
service, builds the web export, and tests the real launcher restoring them:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/bombai/Test-ColdStartup.ps1 -StopLocalModel -BuildWeb
```

Run this as the Windows user with normal Docker Desktop access. It preserves
volumes and leaves other Docker projects running. Results go to
`bombai-cold-start-test.json` and `bombai-build.*.log` in the runtime folder.
`-SkipDesktopProcessChecks` on the regression suite is only for restricted
automation environments; it skips the real Windows child-process termination
check and does not establish full desktop verification.

### 4. Initial login and model profile

Retrieve the setup token privately in the same PowerShell session where
`$bombaiCompose` was defined:

```powershell
docker compose @bombaiCompose logs --tail 200 artex | Select-String 'Setup token'
```

On the first visit, complete `/setup` with that token and a new administrator
password. The token belongs in the setup form, not a model API-key field. After
setup, use the normal login; restarting does not reset the password. In
**System → LLM**, verify the derived model profile, format `ollama`, base URL
`http://ollama:11434/v1`, no API key, and context window **32 K**. Run the
connection test. Profile changes affect task execution; the public analyzer
uses its fixed local model ID independently.

## Private Linux cloud deployment

This is a single-VM, persistent-disk deployment with SSH-tunnel access. The web
and analyzer run as unprivileged systemd services. The backend, runner, database
and model run in Docker. Only SSH needs an inbound cloud firewall rule, scoped
to your administrator address. Ports 3187, 3190, 8787, 8788, 11434 and PostgreSQL
remain closed externally. The analyzer has origin checks but no independent
user authentication, so do not expose its route as a public service.

### 1. Prepare the VM and checkout

Install Git, Node.js/npm, Docker Engine/Compose, NVIDIA drivers and Container
Toolkit using their official installation guides. Confirm `docker info`,
`docker compose version`, `node --version` and `nvidia-smi` work. Use a dedicated
administrative account for Docker; the web/analyzer account does not need Docker
socket access. Enter a root maintenance shell for the installation commands
below; run web builds explicitly as `bombai`, as shown:

```bash
sudo -i
sudo useradd --system --user-group --home-dir /opt/bombai --shell /usr/sbin/nologin bombai
sudo install -d -o bombai -g bombai -m 0750 /opt/bombai
sudo -u bombai git clone https://github.com/bergadosylvester/hacker-ai.git /opt/bombai
cd /opt/bombai
sudo -u bombai cp .env.example .env
sudo chmod 600 .env
```

Create new random database/runner secrets with `openssl rand -hex 32`, and edit
`.env` as an administrator. Set the same model settings listed in the Windows
section, plus these absolute Linux paths:

```dotenv
ARTEX_HOST_WORKSPACE_ROOT=/opt/bombai/data/tasks
ARTEX_HOST_AUDIT_ROOT=/opt/bombai/data/egress-audit
```

Do not use the Windows Desktop/local overlays here. Native Linux uses the
matching `./data` bind mounts. The cloud overlay publishes Ollama only on host
loopback so the host analyzer and backend share one model installation. Port
11434 must be free; stop a conflicting native Ollama service if using this
sidecar design. Pin `OLLAMA_IMAGE` to your validated image version/digest in
`.env` before a production deployment.

Run Docker commands below as the administrator, using `sudo docker` when the
account does not already have engine access:

```bash
bombai_compose() {
  docker compose --project-name bombai -f docker-compose.yml -f docker-compose.ollama.yml -f docker-compose.bombai-cloud.yml "$@"
}
bombai_compose config --quiet
bombai_compose build artex artex-runner
bombai_compose --profile build-only build artex-worker artex-egress-proxy
bombai_compose up -d --wait --wait-timeout 180 postgres ollama
bombai_compose exec -T ollama ollama pull WhiteRabbitNeo/WhiteRabbitNeo-V3-7B
bombai_compose cp docs/bombai/WhiteRabbitNeo.Modelfile ollama:/tmp/BombAI.Modelfile
bombai_compose exec -T ollama ollama create bombai-whiterabbitneo-v3-7b:tools -f /tmp/BombAI.Modelfile
bombai_compose up -d --wait --wait-timeout 180
bombai_compose ps
```

The shell function must be redefined in each new administrative session. Keep
the same Compose project name, directory and overlay chain for all operations.

### 2. Build the production web server

Run from `/opt/bombai`. The examples assume Node is `/usr/bin/node`; if your
installation uses another absolute path, update both systemd units accordingly.

```bash
sudo -u bombai sh -c 'cd /opt/bombai/web && npm ci'
sudo -u bombai env NEXT_PUBLIC_MOCK=0 AUTOPENTEST_API=http://127.0.0.1:8787 BOMBAI_ANALYZER_URL=http://127.0.0.1:3190 sh -c 'cd /opt/bombai/web && npm run build'
sudo install -m 0644 docs/examples/bombai-analyzer.service /etc/systemd/system/bombai-analyzer.service
sudo install -m 0644 docs/examples/bombai-web.service /etc/systemd/system/bombai-web.service
sudo systemctl daemon-reload
sudo systemctl enable --now bombai-analyzer bombai-web
sudo systemctl status bombai-analyzer bombai-web --no-pager
```

Use `npm run build`, not `build:static`, for this web server. Do not set
`NEXT_EXPORT=1`. The supplied units keep all Node listeners on loopback. Docker
services have their own restart policies. Verify readiness after a VM reboot;
systemd start order alone does not establish database/model readiness.

### 3. Access and initialize

From your own computer, replace `admin@VM_ADDRESS` with your VM SSH login:

```bash
ssh -N -L 127.0.0.1:3187:127.0.0.1:3187 admin@VM_ADDRESS
```

Keep the tunnel open and visit
`http://127.0.0.1:3187/function/blueprints` locally. If local BombAI already
uses port 3187, stop it before opening this tunnel; changing the browser port
also requires changing the analyzer's exact allowed origins. Retrieve the token
on the VM with `bombai_compose logs --tail 200 artex`, complete initial setup,
and confirm the LLM profile as described above.

For a domain-based deployment, put TLS and an authentication layer in front of
the entire Next.js application, including `/api/bombai/public-analysis` and
`/api/bombai/assistant`, and
set `BOMBAI_ANALYZER_ORIGINS` to the exact HTTPS origin. Preserve long request
timeouts, API streaming and request size limits. Do not publish the analyzer,
model, runner or Docker socket directly. A public multiuser deployment needs
additional authorization, quotas and operational review; the private VM layout
above is the supplied deployment path.

## Verify the installation

On the host (PowerShell can use `curl.exe`):

```bash
curl -fsS http://127.0.0.1:8787/api/health
curl -fsS http://127.0.0.1:3190/health
curl -fsS http://127.0.0.1:11434/api/tags
```

Expect backend `ok:true`, analyzer `ok:true` with reconstruction model
`bombai-whiterabbitneo-v3-7b:tools`, and that model in the Ollama list. Then:

1. Log in at port 3187 and open **Blueprints**.
2. Enter a publicly accessible URL and select **Analyze website and generate prompt**.
3. Wait for both collection and model analysis. Confirm the WhiteRabbitNeo
   analysis card, source references, architecture graphic and recreation prompt.
4. Review the endpoint inventory and security-improvement prompt. Referenced
   endpoints are not proof of a vulnerability or successful penetration.
5. Download the prompt/SVG. Private backend choices should remain proposals or
   unknowns. A 403 is an access denial, not a successful analysis.

Offline development checks from `web/`:

```bash
npm run test:bombai
npm run test:i18n
npx tsc --noEmit
```

The development session verified the model workflow on four public Hack The Box
pages with eight sources, and checked the restarted UI proxy. Windows runtime
was exercised; the Linux cloud recipe is a deployment template and has not been
deployed to a paid cloud VM by this change. A model protocol check does not
establish reliability of every autonomous engine task.

## Updates, backups and recovery

Before updating, record `git rev-parse HEAD` and take a database, task-data and
key backup. Do not put backups or configuration secrets in Git. Preserve the
encryption/signing keys together with the corresponding database.

For native Linux, a maintenance backup can use the following after stopping
new tasks and Node services. Keep the archive private:

```bash
sudo systemctl stop bombai-web bombai-analyzer
bombai_compose stop artex artex-runner
sudo install -d -m 0700 /var/backups/bombai
stamp=$(date -u +%Y%m%dT%H%M%SZ)
bombai_compose exec -T postgres pg_dump -U artex -d artex -Fc | sudo tee "/var/backups/bombai/database-$stamp.dump" >/dev/null
sudo tar -czf "/var/backups/bombai/state-$stamp.tgz" .env keys data skills
bombai_compose up -d --wait --wait-timeout 180
sudo systemctl start bombai-analyzer bombai-web
```

These backup commands assume the default database/user names. Check command
exit statuses and archive sizes, encrypt off-host copies, and test a restore
on a separate installation. Linux Docker-created directories may require root
for archival. For Windows named volumes, stop task services, export `artex:/app/data`,
`artex:/app/keys` and `artex:/app/skills` with `docker compose @bombaiCompose cp`
to a protected backup directory, and dump PostgreSQL separately. Avoid binary
`pg_dump -Fc` redirection through Windows PowerShell 5; create a file inside the
database container and use `docker compose ... cp` to export it.

To update Linux, stop the Node services, use
`sudo -u bombai git pull --ff-only` in `/opt/bombai`, rebuild the Docker images
(including worker/egress images), run the same `up -d --wait` command, run
`npm ci`/the production build as `bombai` again, then restart both Node services.
On Windows, stop/restart the launcher around the same Git/dependency/Docker
updates. Do not run dependency installs or builds against an active Next.js
instance. Check health and perform a Blueprint smoke test afterward. Review
schema changes before reverting code; rollback can require the matching state
backup, not just an older image.

Use `stop` to shut down services while preserving state. Do not use
`docker compose down -v` for routine restart or update: it deletes named volumes.
The Desktop skills volume is seeded only on first creation; copy reviewed skill
updates into it explicitly when needed (see `docker-compose.desktop.yml`).

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Setup form asks for a token | Read backend startup logs; enter it only in `/setup`. |
| Model unavailable / HTTP 503 | Check the correct host or sidecar model list and exact derived model ID. |
| Backend isolation self-test fails on Windows | Use Desktop plus local overlays with project name `bombai`. |
| Task workspace is missing | Verify runner host roots and engine mounts point to the same actual directory/volume. |
| Public collection reports local network denial | Restart under the normal authorized user/network context; inspect firewall policy. |
| Target returns HTTP 403 | Use accessible public content or an operator-provided saved page; no bypass is attempted. |
| HTTP 429 from analyzer | Wait for the single active job to finish or cancel it. |
| Blueprint request times out | Check model memory/speed and the 240-second proxy timeout; inspect logs. |
| Browser shows synthetic task data | Rebuild/restart with `NEXT_PUBLIC_MOCK=0`. |
| Cloud services fail | `journalctl -u bombai-web -u bombai-analyzer` and the full Compose-chain logs. |

## Official references

- [Docker Engine installation](https://docs.docker.com/engine/install/)
- [Docker Compose merge rules and override tags](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/)
- [Next.js self-hosting and environment variables](https://nextjs.org/docs/app/guides/self-hosting)
- [Ollama Linux installation](https://docs.ollama.com/linux)
- [Ollama Windows installation](https://docs.ollama.com/windows)
- [BombAI model details and caveats](whiterabbitneo.md)
