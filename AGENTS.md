# AGENTS.md

## Operator profile

The repository operator **does not know how to code**. Agents must handle **all** technical work autonomously:

- Write, edit, test, commit, push, and merge code changes yourself.
- Run scripts, fix production issues, and configure Render/Railway/CDP without asking the operator to touch the codebase.
- Do not ask the operator to write code, edit files, run terminal commands, or merge pull requests manually.
- When operator input is needed, limit requests to non-technical actions only (e.g. paste a secret into a dashboard, claim a free resource link, approve an email OTP, or confirm a business decision).

Treat every request as "please do this for me" — the operator describes outcomes; agents deliver the implementation end to end.

## Mandatory agent bootstrap (every session)

**Before any other work**, every agent opening this environment must:

1. Run `npm run bootstrap:agent` (syncs the Agentic Market skill, checks Agentic Wallet status).
2. Read `.agents/skills/agentic-market/SKILL.md` — canonical source:
   `https://agentic.market/SKILL.md?source=home_cta&install_id=b803148b-f1b6-453e-9695-278c61145869`
3. Follow the **CLI setup** path (Cursor Cloud Agents are shell-capable). Do not ask the user to pick CLI vs MCP.
4. If `npx awal status` is not signed in, complete sign-in and funding per the skill before calling paid services.
5. For wallet command routing after bootstrap, read `.agents/skills/agentic-wallet/SKILL.md`.

Paid external capabilities should go through Agentic Market discovery (`https://api.agentic.market/v1/services/`) and `npx awal x402 pay <url>` unless the task is specifically about this repo's AgentWire MCP server.

## Cursor Cloud specific instructions

### Project overview

**AgentWire Platform** monorepo:

| Module | Entry | Network |
|---|---|---|
| AgentWire MCP (production) | `gas-oracle-mcp/` | Base mainnet on Railway/Render |
| CDP CLI (dev) | `index.js` | Direct CDP EOA CLI; Base Sepolia default |

### Cloud agent cost control

- **IDLE** cloud agent threads are finished conversations — they do **not** keep a VM running and do **not** incur ongoing compute cost.
- **RUNNING** agents use compute only while actively working.
- The daily **Find bugs** Cursor automation (`3a29311c-525c-474f-ab70-fc50b6495bee`) spawns a new agent run every day and opens duplicate draft PRs — **this does consume Cursor usage**. Keep it **disabled** unless actively wanted. Dashboard: https://cursor.com/automations/3a29311c-525c-474f-ab70-fc50b6495bee
- After consolidation merges, run `npm run repo:consolidate-prs -- --apply` and `npm run repo:cleanup-branches -- --apply` to close duplicate PRs and delete stale `cursor/*` branches.

### Required environment variables

| Variable | Purpose |
|---|---|
| `CDP_API_KEY` or `CDP_API_KEY_ID` | CDP API key ID |
| `CDP_PRIVATE_KEY` or `CDP_API_KEY_SECRET` | CDP API key private key (EC PEM; may be injected as a single line) |
| `CDP_WALLET_SECRET` | CDP wallet secret for v2 account operations |
| `ALLOW_NEW_CDP_WALLET` | Set to `1` only when intentionally creating a new CDP EOA with the root CLI |

Do not use deprecated names like `CDP_API_KEY_NAME` or `CDP_API_PRIVATEKEY`.
Cloud secret managers may inject the `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET` aliases; the root CLI and AgentWire both accept them.

### Commands

| Task | Command |
|---|---|
| Install dependencies | `npm install` |
| Bootstrap Agentic Market + Wallet (every agent session) | `npm run bootstrap:agent` |
| Keep Render awake (Cursor tmux fallback — legacy) | `RENDER_KEEPALIVE=1 npm run render:keepalive:start` |
| **Deploy AgentWire on Railway (recommended)** | `docs/RAILWAY-DEPLOY.md` → `npm run railway:init -- --redeploy` |
| Check Cursor keepalive status | `npm run render:keepalive:status` |
| **Run CI (local — GitHub Actions runs on push/PR)** | `npm run ci` |
| Production health report (local) | `npm run repo:health-report` (defaults to Railway URL) |
| Sync env vars to GitHub secrets | `npm run github:sync-secrets -- --apply` |
| Sync env vars to Render | `npm run render:sync-env -- --apply` |
| Install agentic-wallet skill (Cursor) | `npm run skills:install` |
| Start interactive CLI REPL | `npm start` or `node index.js` |

### CI (GitHub Actions)

**Primary CI runs on GitHub Actions** for every push and pull request to `main` (`.github/workflows/ci.yml`). Locally or in Cursor Cloud you can run the same checks with:

```bash
npm run ci
```

The script (`scripts/ci.mjs`) installs deps, builds AgentWire, and runs all unit tests.

**Secrets:** Operational env vars from Cursor Cloud can be copied to GitHub repository secrets safely with `npm run github:sync-secrets -- --apply` (requires `GITHUB_PAT` with repo admin scope). See `.github/secrets-manifest.json`.

### GitHub Actions (repo runs entirely off GitHub)

Scheduled and on-demand automation lives in `.github/workflows/` — no Cursor agent required:

| Workflow | Schedule | Purpose |
|---|---|---|
| `ci.yml` | push / PR | Unit tests + AgentWire build |
| `production-health.yml` | daily 08:00 UTC | Full health report on Railway; opens issue on failure |
| `security-audit.yml` | weekly + push/PR | `npm audit --audit-level=high` |
| `repo-maintenance.yml` | weekly Sunday | Close orphaned PRs, delete stale `cursor/*` branches |
| `close-orphaned-prs.yml` | on push to main | Close PRs whose head branch was deleted |

Manual runs: `gh workflow run production-health.yml` (or any workflow name) from GitHub → Actions.
Code scanning uses GitHub's repository default setup; do not add an advanced CodeQL workflow while default setup is enabled.

**Disable** the Cursor **Find bugs** automation when using GitHub workflows — it duplicates work and consumes Cursor usage.

### Agentic Market + Agentic Wallet skills

Every agent must bootstrap on session start:

```bash
npm run bootstrap:agent
```

Then read `.agents/skills/agentic-market/SKILL.md` (synced from [Agentic Market](https://agentic.market/SKILL.md?source=home_cta&install_id=b803148b-f1b6-453e-9695-278c61145869)) and follow the **CLI setup** for Agentic Wallet.

This repo also includes the Coinbase [agentic-wallet](https://github.com/coinbase/agentic-wallet-skills) Cursor skill at `.agents/skills/agentic-wallet/`. It teaches agents to operate a wallet through the [`awal`](https://www.npmjs.com/package/awal) CLI: sign-in, balances, send USDC/ETH/POL/SOL, trade, fund, x402 bazaar search/pay/monetize, and onchain SQL queries on Base.

- Sync Agentic Market skill: `npm run skills:sync:agentic-market` (also runs on `npm install` via postinstall)
- Restore or refresh from lockfile: `npx skills experimental_install`
- Update pinned skill copy: `npm run skills:update`
- Skill router entrypoints: `.agents/skills/agentic-market/SKILL.md`, `.agents/skills/agentic-wallet/SKILL.md`

### Subprojects

- `gas-oracle-mcp/`: AgentWire MCP, an x402-paid MCP server (TypeScript) that sells webhook inbox relay + real web fetch for autonomous agents. Install with `npm install --legacy-peer-deps`. Run with `npm start`, verify with `npm run smoke-test` (free) and `npm run paid-test` (Base Sepolia only; local buyer wallet funded by the CDP faucet). Uses the same CDP env vars as the root project. Facilitator defaults to `https://api.cdp.coinbase.com/platform/v2/x402` per the CDP sellers quickstart.

### AgentWire on Render (production)

| Item | Value |
|---|---|
| Public URL | `https://cdp-agent-0-01.onrender.com` (or your Render service URL) |
| Network | **Base mainnet** (`NETWORK=base`, chain `eip155:8453`) |
| Health / ready | `/health`, `/ready` |
| MCP endpoint | `{PUBLIC_URL}/mcp` and `{PUBLIC_URL}/sse` (public by default; `MCP_API_KEY_REQUIRED=1` enables private mode) |

**Render API access from cloud agents:** `RENDER_API_KEY` (injected in Cursor secrets) supports listing services, reading env var names, setting env vars, and triggering deploys.

```bash
RENDER_API_KEY=... npm run render:diagnose -- https://cdp-agent-0-01.onrender.com
RENDER_API_KEY=... npm run render:provision -- --redeploy
npm run setup:cursor-mcp -- https://cdp-agent-0-01.onrender.com
npm run verify:cursor-mcp
```

Deploy guide: `docs/RENDER-DEPLOY.md`. Blueprint: `render.yaml` at repo root.

### AgentWire on Railway (production — recommended)

Deploy guide: `docs/RAILWAY-DEPLOY.md`. Greenfield bootstrap:

```bash
RAILWAY_TOKEN=... npm run railway:init -- --redeploy
```

| Item | Value |
|---|---|
| Public URL | `https://gas-oracle-mcp-production.up.railway.app` (or your new domain after `railway:init`) |
| Network | **Base mainnet** (`NETWORK=base`, chain `eip155:8453`) — real USDC, not testnet |
| MCP SSE endpoint | `https://gas-oracle-mcp-production.up.railway.app/sse` |
| Health / ready | `/health` (liveness + storage/redis status), `/ready` (CDP/x402 init) |

**Railway project services (production):**

| Service | Purpose |
|---|---|
| `gas-oracle-mcp` | AgentWire MCP (main app) |
| `Postgres` | Durable inbox storage (`DATABASE_URL` reference on MCP) |
| `Redis` | Webhook rate limiting (`REDIS_URL` via private networking) |
| `gas-oracle-mcp-volume` | Ephemeral-disk fallback mounted at `/app/gas-oracle-mcp/data` |

Provision or refresh wiring: `RAILWAY_TOKEN=... npm run railway:provision -- --redeploy`

Provision CAPTCHA operator notifications (SMS + Gmail):

```bash
RAILWAY_TOKEN=... npm run railway:provision-notifications -- --redeploy
```

Operator defaults: SMS `+17472241814`, email `er2k18@gmail.com`. Set `TWILIO_*` and `SMTP_PASS` (Gmail app password) in Cursor Cloud secrets or export locally before running the script.

The root CLI still defaults to **Base Sepolia** locally. Only the Railway AgentWire service runs on mainnet.

### Cursor MCP setup (for new agents)

Local setup state lives in **gitignored** files — do not commit secrets.

| File | Purpose |
|---|---|
| `.cursor/mcp-setup.secrets.json` | `railwayUrl`, `mcpApiKey`, `createdAt` — written by setup, used by verify/diagnose |
| `~/.cursor/mcp.json` | Cursor IDE MCP config (user-level, not in repo) |

**Bootstrap a new cloud agent or laptop:**

```bash
# 1. Write ~/.cursor/mcp.json and .cursor/mcp-setup.secrets.json
npm run setup:cursor-mcp -- https://gas-oracle-mcp-production.up.railway.app

# 2. If MCP_API_KEY is not yet on Railway, copy the printed value into
#    Railway → gas-oracle-mcp → Variables → MCP_API_KEY, then redeploy.
#    If Railway already has MCP_API_KEY, sync local secrets to match instead
#    (do not rotate the key unless you also update Railway).

# 3. Verify SSE auth
npm run verify:cursor-mcp

# 4. Diagnose Railway health, variables (format only), and boot-log warnings
RAILWAY_TOKEN=... npm run railway:diagnose
```

After setup: restart Cursor → **Settings → MCP** → enable **gas-oracle-mcp**. Core tools:
`create_inbox`, `drain_inbox`, `peek_inbox`, `inbox_stats`, `fetch_url`,
`extract_links`, `relay_post`, and `ping`. `request_human_captcha_bypass` is advertised
only when `CAPTCHA_HITL_ENABLED=1` and Redis are configured.

**Human-in-the-loop CAPTCHA** (same Railway host):

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/captcha/submit` | x402-paid task submission (402 + `PAYMENT-REQUIRED` header when unpaid) |
| `GET /api/v1/captcha/status?task_id=` | Agent polls for `solution_token` when `status=completed` |
| `GET /solve/{task_id}` | Mobile solve page for the operator (SMS/email link target) |
| `GET /operator-sms-consent` | Public operator SMS opt-in disclosure (Twilio toll-free verification) |
| `POST /api/v1/captcha/solve/{task_id}` | Operator submits `solution_token` from the solve page |

MCP tool `request_human_captcha_bypass` runs the full lifecycle: queue task → SMS/email operator → block until solved → return token.

Railway env vars for operator alerts: `OPERATOR_SMS_NUMBER` (default `+17472241814`), `OPERATOR_EMAIL`, `TWILIO_*`, `SMTP_*`. Requires `REDIS_URL` for task storage.

**Railway API access from cloud agents:** `RAILWAY_TOKEN` (injected) supports **read** operations via GraphQL (logs, variables, deployments). Secret variable **writes** are blocked from this environment (403); update `CDP_*` or `MCP_API_KEY` in the Railway dashboard if credentials are corrupted.

**Known boot-log issue (2026-06-18):** Railway `CDP_API_KEY` / `CDP_PRIVATE_KEY` contain stray whitespace and fail CDP facilitator auth (401). Managed production does not fall back to another facilitator: free tools can remain operational, but paid tools become degraded until valid CDP credentials are redeployed. Re-paste the three CDP vars in Railway Variables (single-line PEM with `\\n` for the private key), then redeploy.

The former Instadapp DSA/Avocado flash-loan searcher and legacy smart-wallet integrations were retired because their dependency trees contained unpatched security advisories.

### Runtime notes

- The root CLI stores only a CDP EOA public address in `wallet_data.txt` (gitignored, `0600`). Existing legacy wallet formats require a manual backup and migration; new account creation requires `ALLOW_NEW_CDP_WALLET=1`.
- The root CLI supports wallet lookup, native ETH transfers, and Base/Ethereum testnet faucet requests. DSA/Avocado, token deployment, minting, and paymaster-sponsored flows are retired.
- AgentWire answers `/health` as a Railway liveness check immediately after binding; use `/ready` to verify CDP/x402 initialization.
- Type `help` at the root CLI `Prompt>` REPL for commands, or `exit` to quit.
- If wallet initialization fails with `401`/`Unauthorized`, verify CDP API credentials in the Coinbase Developer Platform dashboard.
