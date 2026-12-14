# Operator target override (testing private / local targets)

By default BombAI's public-site analyzer only reaches **publicly reachable sites
on ports 80/443** and refuses private, loopback and reserved networks. This is an
SSRF protection, and it is why `http://localhost:8100/` is rejected with:

> Use a public HTTP(S) URL on port 80 or 443 without credentials, a query or a fragment.

The **operator target override** lifts that restriction so you can analyze and
test a private / local / non-standard-port target **you are authorized to
assess** — for example your own application running at `http://localhost:8100/`.

> You are responsible for target authorization while the override is on. Only
> point BombAI at systems you own or have explicit written permission to test.

## Two different components reach the target two different ways

| Component | Where it runs | Target to enter |
|---|---|---|
| **Public-site analyzer** (Blueprints, port 3187/3190) | Natively on your host | `http://localhost:8100/` (host → host) |
| **Task engine** (Docker, port 8787) | Inside Docker | `http://host.docker.internal:8100/` (container → host) |

Inside a container, `localhost` is the container itself, so the engine must use
`host.docker.internal` to reach an app on your machine. The compose files already
map `host.docker.internal:host-gateway`.

## Enable the override for the analyzer

Set the environment variable before launching (e.g. in `.env`, off by default):

```dotenv
BOMBAI_ALLOW_PRIVATE_TARGETS=1
```

Restart the analyzer (relaunch BombAI) so the collector process picks it up.
Confirm it is on:

```
GET http://127.0.0.1:3190/health  ->  { "allow_private_targets": true, ... }
```

With it on, enter `http://localhost:8100/` in Blueprints and the analyzer will
collect it. With it off (default), only public URLs are accepted; the
"save the page as HTML and import it" path still works for any page.

The override can also be flipped at runtime in-process via
`setPrivateTargetsAllowed(true|false|null)` in `bombai-public-fetch.mjs`
(`null` restores the environment default).

## What the override does **not** change

The override only relaxes the analyzer's target address check. It does **not**
disable the task engine's sandbox or egress containment (`ARTEX_SANDBOX=required`
and the egress proxy), which keep the pentest worker from escaping the host and
reaching networks you did not intend. Testing a local target does not require
turning those off — the worker reaches `host.docker.internal:8100` with the
sandbox on. Changing those controls is a manual `.env` edit the operator makes
deliberately; it is intentionally not an automated action.
