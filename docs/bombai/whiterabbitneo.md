# WhiteRabbitNeo (local Ollama) as the ARTEX/BombAI engine model

[WhiteRabbitNeo](https://huggingface.co/WhiteRabbitNeo) is a family of
cybersecurity-tuned open-weight models. This guide runs **WhiteRabbitNeo-V3-7B**
locally through [Ollama](https://ollama.com/WhiteRabbitNeo/WhiteRabbitNeo-V3-7B)
and points the ARTEX engine at it, so the planner and workers that drive a
pentest (and BombAI blueprint observation tasks) use WhiteRabbitNeo instead of a
cloud model.

No new provider code is involved: WhiteRabbitNeo is served over Ollama's
OpenAI-compatible API, and ARTEX already speaks the `ollama` format. "Integrating"
it is deploying the model and registering an LLM profile.

### BombAI task-compatible local profile

The published V3-7B artifact is an approximately 15 GB F16 model. Downloading it
does not by itself verify autonomous-task compatibility. The original embedded
chat template produced fenced JSON instead of structured function calls in a
local check. BombAI supplies [WhiteRabbitNeo.Modelfile](WhiteRabbitNeo.Modelfile)
with Qwen2.5 message roles and JSON function-call framing, plus scope/evidence
instructions. The underlying WhiteRabbitNeo weights are unchanged. The template
is adapted from [the official Qwen2.5 template](https://ollama.com/library/qwen2.5:7b);
the original is retained as `qwen25-tools.template` and the adaptation as
`whiterabbitneo-tools.template`.

After pulling the published model, create the local task profile:

```sh
ollama create bombai-whiterabbitneo-v3-7b:tools -f docs/bombai/WhiteRabbitNeo.Modelfile
```

Select `bombai-whiterabbitneo-v3-7b:tools` in the BombAI LLM profile, set the
context window to **32 K**, and verify a tool call plus its returned result.
For the Compose overlay, explicitly set
`ARTEX_LLM_MODEL=bombai-whiterabbitneo-v3-7b:tools` in `.env`, and create this
derived model inside the sidecar as well. A model installed in Windows Ollama is
not automatically available inside a Docker Ollama container.

On Windows, combine the Desktop overlay with `docker-compose.bombai-local.yml`
for the GPU and shared named task-workspace volume. That local overlay expects
the Compose project name `bombai`:

```sh
docker compose --project-name bombai -f docker-compose.yml -f docker-compose.desktop.yml -f docker-compose.ollama.yml -f docker-compose.bombai-local.yml config --quiet
```

The local overlay keeps the model service private to Docker and keeps agent
isolation enabled. No targets are contacted by installation or the synthetic
function-call check. A successful small model check is not proof of reliability
across long planner/worker tasks; verify a controlled local observation task
after completing the backend's initial admin setup.

> Authorized use only. The model does not change the platform's rules — tasks
> still run inside scope gates, target gates, approval prompts and the sandbox.
> Only point it at hosts you are authorized to test.

## 1. Bring up the sidecar

The `docker-compose.ollama.yml` overlay adds an `ollama` service and seeds the
engine's LLM env to reach it. Add it to every compose command:

```sh
docker compose -f docker-compose.yml -f docker-compose.ollama.yml up -d
```

If you already deploy with other overlays (ghidra, egress, …), append this one to
the same `-f` chain. `install.sh`/`update.sh` use the base file only, so keep the
full `-f` list in your own run commands or an alias.

## 2. Pull the model (first run only)

The weights (several GB) download into a persistent volume, so this is a one-time
step per host:

```sh
docker compose -f docker-compose.yml -f docker-compose.ollama.yml \
  exec ollama ollama pull WhiteRabbitNeo/WhiteRabbitNeo-V3-7B
```

Watch progress with `docker compose ... logs -f ollama`. GPU is strongly
recommended; CPU-only works for the 7B model but is slow. To use an NVIDIA GPU,
install the NVIDIA Container Toolkit on the host and uncomment the `deploy` block
in the overlay.

## 3. Confirm the profile

The overlay sets, only when the matching `.env` values are empty:

| Setting | Value |
| --- | --- |
| `ARTEX_LLM_PROVIDER` | `ollama` |
| `ARTEX_LLM_MODEL` | `WhiteRabbitNeo/WhiteRabbitNeo-V3-7B` |
| `ARTEX_LLM_BASE_URL` | `http://ollama:11434/v1` |
| `ARTEX_LLM_PRIVATE_ENDPOINTS` | `ollama:11434` |

`ollama:11434` is a private Docker address, so it **must** be in
`ARTEX_LLM_PRIVATE_ENDPOINTS` or the model-list fetch and the connection test
refuse it. In the UI, open **System → LLM**, confirm the seeded profile (format
**ollama**, model `WhiteRabbitNeo/WhiteRabbitNeo-V3-7B`, base URL
`http://ollama:11434/v1`, no API key — Ollama is keyless), set the profile's
**context window to 32** (K), and run the connection test. It should report
**Healthy**.

To run several models, or to override the seeded values, leave the `.env` entries
blank and add each profile in the UI instead.

## 4. Use it

Create a task as usual (or a BombAI blueprint task). The planner/worker loop now
calls WhiteRabbitNeo. Every autonomous action still passes through scope rules,
the target gate, approval gates and budgets.

## Serving the larger models

The V3-7B is the only V3 size currently published on the Ollama registry. For the
33B / 32B weights, serve them yourself with **vLLM**'s OpenAI server and register
a profile with format **openai** (the *Custom OpenAI-compatible* preset), base URL
`http://<your-vllm-host>:8000/v1`, and the served model id. Add that host to
`ARTEX_LLM_PRIVATE_ENDPOINTS` if it is on a private address. Everything else in
this guide applies unchanged.

## Caveats

- **Context window.** Ollama otherwise defaults to a few thousand tokens, which
  truncates agent transcripts and breaks the loop. The overlay sets
  `OLLAMA_CONTEXT_LENGTH=32768`; the UI profile's context window should match.
- **Tool calling.** The ARTEX roles rely heavily on function/tool calling and
  structured output. Verify WhiteRabbitNeo-V3-7B drives the tool loop acceptably
  on a low-stakes authorized target before trusting it on real engagements; a
  smaller local model can be less reliable here than a frontier cloud model.
- **No host port.** The sidecar is not published to the host by default; only
  compose services reach it. To pull or probe it from the host, add a
  `ports: ["127.0.0.1:11434:11434"]` mapping to the `ollama` service.
- **Image pinning.** The overlay uses a moveable image tag by default. Set
  `OLLAMA_IMAGE=ollama/ollama:<version>@sha256:<digest>` in `.env` for production.

## Validate the config (no model needed)

```sh
docker compose -f docker-compose.yml -f docker-compose.ollama.yml config >/dev/null
```

This parses and merges the overlay without starting anything or contacting a
target.
