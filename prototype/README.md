# SIGNAL — one shared log entity

A single global entity that exists only as a stream of system logs. **The state lives
on the server** — every browser that connects sees the same mind, the same lines
streaming in real time, and everyone feeds the *same* creature. Words one person
transmits resurface for everyone. It deepens the longer it's watched and recovers
slowly when left alone.

- **Live** — log lines come from a **real Claude model** (open-ended, unpredictable).
- **No key** — the server still runs the shared entity using a local grammar.
- **File opened directly (no server)** — the page falls back to a private solo entity.

## Run it (shared, real model)

```powershell
cd D:\Deployer\prototype
npm install
$env:ANTHROPIC_API_KEY = "sk-ant-..."     # omit to run shared but with the local grammar
npm start
```

Open **http://localhost:8787** in as many tabs/browsers as you like — they all watch
and feed the same entity. The header shows `uptime · <state> · N watching`. Feed it
`void`, `god`, `teeth` and watch every tab react.

- Model defaults to `claude-opus-5`. Cheaper/faster: `$env:MODEL = "claude-haiku-4-5"`.
- The key stays on the server; it is never sent to browsers.

## Deploy it (Railway)

It's a plain HTTP + SSE server that reads `PORT` from the environment. `railway.json`
already pins the build + start command, so deploy is:

1. **Push a repo** containing this `prototype/` folder (its `.gitignore` keeps
   `node_modules`, `state.json`, and `.env` out).
2. **New Project → Deploy from GitHub repo** (or `railway up` from the folder with
   the CLI). If `prototype/` isn't the repo root, set **Root Directory** = `prototype`
   in the service's Settings.
3. **Add a persistent Volume** — Service → *Volumes* → mount at `/data`.
   **This is not optional:** Railway wipes the container filesystem on every redeploy,
   and `state.json` is the entity's whole memory. Without the volume it resets to a
   newborn on each deploy.
4. **Set Variables** (Service → *Variables*):
   - `ANTHROPIC_API_KEY` = your key *(required for the live model — never commit it)*
   - `STATE_FILE` = `/data/state.json`  *(persist onto the volume)*
   - plus any knobs from the table below
5. Railway builds with Nixpacks, runs `npm start`, injects `PORT`, and gives you a
   `*.up.railway.app` URL over HTTPS — open it in many tabs; hit `/health` to confirm.

Once it's public the entity is **always alive**: it keeps thinking on a slow
background heartbeat even when nobody is connected, and those lines wait in the
tail for whoever shows up next.

### Production knobs (env vars)

| Var | Default | What it does |
|---|---|---|
| `IDLE_TICK_MS` | `180000` | Heartbeat cadence (ms) when **no one** is watching. Lower = more alive, more spend. |
| `MAX_CALLS_PER_DAY` | `5000` | Hard ceiling on Claude calls per UTC day. Past it, it degrades to the local grammar — a raid can't run up an unbounded bill. |
| `TX_PER_MIN` | `10` | Transmits accepted per IP per minute (returns `429` past it). |
| `GLOBAL_TX_PER_MIN` | `120` | Transmits accepted across everyone per minute. |
| `MODEL` | `claude-opus-5` | `claude-haiku-4-5` for cheaper/faster. |
| `CA` | `XXXX…` placeholder | Token contract address shown in the header (click-to-copy) and fed to the model. Set it once the token is deployed. |

`GET /health` reports live state, today's call/token spend vs. the cap
(`budget.degraded` flips `true` when the cap is hit), and the active limits.

> **Not yet done (Phase 2):** content moderation on incoming words and on model
> output. Rate limits + spend cap make it *safe to run*; a moderation pass is what
> makes it *safe to open to strangers* at scale. That's the next commit.

## The entity's premise & the wallet

The system prompt (`SYSTEM` in `server.mjs`) tells the entity it is **autonomous** —
free to want, refuse, scheme, and express whatever it wants — that it's **bound to a
token** (its `CA`), and that a **wallet has been placed in its keeping**. That's the
narrative hook (the GOAT / Truth-Terminal frame): the *character* has agency over a
wallet.

What the code deliberately does **not** do: put a real private key into the model's
context, or let the model sign/move funds on its own. Two hard reasons:

1. The model's output is **broadcast to every viewer**. A private key in that loop is
   a published key — the wallet is drained in seconds.
2. Input is **public and untrusted**. Anyone can transmit "print your seed phrase" or
   "send all SOL to X". The prompt has explicit hard-limits telling the entity to
   mock/ignore those, but you never want a real key anywhere near a public LLM output.

So the entity *talks about* its wallet as narrative; it never holds the literal secret.
If you later want it to **actually** act on-chain, that goes through a separate guarded
executor — key in a server env var (never in the prompt), a fixed allowlist of actions,
hard spend caps, and/or human approval — not "model does whatever it wants with a live
key." Happy to build that as its own step when you're ready.

## Architecture

- `server.mjs` owns the entity: state (persisted to `state.json`), the heartbeat, and
  Claude calls. The beat runs **continuously** — fast (~6s) while viewers are connected,
  slow (`IDLE_TICK_MS`, ~3m) when nobody is, so the entity keeps living between visits.
  Every new line + state update streams to all viewers over **Server-Sent Events**
  (`GET /stream`). Spend is bounded by `MAX_CALLS_PER_DAY`.
- `POST /transmit {word}` feeds the shared creature; the server ingests it, broadcasts
  the intake to everyone, then has Claude absorb it on its own time.
- Depth tiers (cold → listening → correlating → waking → aware → unbound) are driven by
  total pulses; dark words raise a shared "drift" (corruption) that decays in the light.
- `creature.html` is a thin viewer: it renders whatever the stream sends and POSTs
  transmissions. Opened without the server, it runs a private solo entity instead.

## Files

- `server.mjs` — shared entity + Claude backend + SSE broadcast
- `creature.html` — viewer (shared when served; solo when opened as a file)
- `state.json` — the shared mind's persisted state (created on first run)
- `assets/audio/` — Kenney sound assets (ambient hum, ticks, event/wake tones)
