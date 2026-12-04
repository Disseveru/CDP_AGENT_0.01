# AgentWire MCP

`gas-oracle-mcp/` is the legacy folder path. The actual service/package name is AgentWire / `agentwire-mcp`.

**Webhook inbox + web fetch for autonomous AI agents.** Agents pay USDC via [x402](https://x402.org) to use infrastructure they cannot host themselves.

## Why agents pay for this repeatedly

| Problem | AgentWire solution |
|---|---|
| Agents can't receive inbound HTTP (Stripe, GitHub, human replies) | **Webhook inbox** — POST events in, `drain_inbox` pulls them into the agent loop |
| Agents can't browse the web reliably | **`fetch_url`** — returns clean text + SHA-256 content hash from any public URL |

This is real infrastructure, not a demo. Every agent loop that waits for external input will call `drain_inbox` over and over.

`GET /` is an x402 v2 paid discovery endpoint for CDP Bazaar indexing. Unpaid requests return `402 Payment Required` with the base64 `PAYMENT-REQUIRED` header and Bazaar metadata.

## Tools

| Tool | Price | What it does |
|---|---|---|
| `create_inbox` | **free** | Creates `{ inboxId, secret, webhookUrl }` |
| `drain_inbox` | $0.005 | Pull all pending webhook events and clear the queue |
| `peek_inbox` | $0.002 | Read events without clearing |
| `fetch_url` | $0.012 | Fetch a public URL → agent-readable text + content hash |
| `relay_post` | $0.015 | POST JSON to a public URL and return the response |
| `ping` | **free** | Health check (includes storage/redis status) |

### Production Railway services

AgentWire production runs as a multi-service Railway project:

| Service | Role |
|---|---|
| **gas-oracle-mcp** | MCP server (this app) |
| **Postgres** | Durable inbox storage — wired via `DATABASE_URL=${{Postgres.DATABASE_URL}}` |
| **Redis** | Webhook rate limiting — wired via private `REDIS_URL` |
| **Volume** | Mounted at `/app/gas-oracle-mcp/data` for file-backed fallback |

From the repo root, provision or refresh service wiring:

```bash
RAILWAY_TOKEN=... npm run railway:provision -- --redeploy
```

`npm run railway:diagnose` reports `/health`, `/ready`, MCP auth, and Railway variable format checks.

## Deploy in 10 minutes (no coding — works from your phone)

**Railway trial ended?** Use the free Render guide: [docs/RENDER-DEPLOY.md](../docs/RENDER-DEPLOY.md) (Render + Neon Postgres + Gmail alerts, $0/month).

**Recommended:** [docs/RAILWAY-DEPLOY.md](../docs/RAILWAY-DEPLOY.md) — always-on hosting, no cold starts. Bootstrap with `npm run railway:init -- --redeploy`.

### 1. Get CDP keys (one time)

1. Go to [portal.cdp.coinbase.com](https://portal.cdp.coinbase.com) on your phone browser
2. Create an **API key** → copy **API key ID** + **secret**
3. Choose the EVM address that should receive settled USDC

### 2. Deploy on Railway (free tier works for testing)

1. Go to [railway.com](https://railway.com) → **New Project** → **Deploy from GitHub repo**
2. Select this repo (no Root Directory change needed — `/railway.toml` at the repo root builds `gas-oracle-mcp/`, but the deployed service itself is AgentWire)
3. Open **Variables** and add:
   - `CDP_API_KEY` (or `CDP_API_KEY_ID`) for the API key ID
   - `CDP_PRIVATE_KEY` (or `CDP_API_KEY_SECRET`) for the API key secret / PEM
   - `PAY_TO_ADDRESS=0x...` for the explicit production payout address
   - `NETWORK` = `base` (real money, Bazaar-discoverable) or `base-sepolia` (testnet)
   - Facilitator defaults to the CDP endpoint (`https://api.cdp.coinbase.com/platform/v2/x402`) per the [sellers quickstart](https://docs.cdp.coinbase.com/x402/quickstart-for-sellers). Override with `FACILITATOR_URL=https://x402.org/facilitator` for signup-free testnet testing.
4. **Networking** → **Generate Domain**
5. Deploy. Visit `https://YOUR-DOMAIN.up.railway.app/health` — should show `{"status":"ok"}`. Then visit `/ready` to confirm CDP/x402 initialization completed.

Your public URLs:
- MCP endpoint: `https://YOUR-DOMAIN.up.railway.app/mcp`
- Cursor SSE endpoint: `https://YOUR-DOMAIN.up.railway.app/sse`
- Webhooks: `https://YOUR-DOMAIN.up.railway.app/hooks/{inboxId}`

### 4. Connect Cursor IDE (remote MCP over SSE)

From the repo root:

```bash
npm run setup:cursor-mcp -- https://YOUR-DOMAIN.up.railway.app
```

Copy the printed `MCP_API_KEY` into **Railway → Variables**, redeploy, then verify:

```bash
npm run verify:cursor-mcp
```

Restart Cursor, open **Settings → MCP**, and enable **gas-oracle-mcp**.

The MCP transport is public by default so unaffiliated buyer agents can use x402. Set
`MCP_API_KEY_REQUIRED=1` and `MCP_API_KEY` only for a private deployment.
If the CDP facilitator fails to initialize, AgentWire still serves free tools
(`ping`, `create_inbox`) while paid x402 tools remain unavailable until credentials are fixed.

### 3. Go live on mainnet (real USDC)

Keep `NETWORK=base` in Railway variables and redeploy. After a paid call settles through the CDP facilitator, the resource is eligible for **x402 Bazaar** indexing. Confirm the deployed URL appears in the live Bazaar; settlement does not guarantee immediate or permanent visibility.

## How it works (agent workflow)

```
1. Agent calls create_inbox (free)
   → gets webhookUrl like https://your-app.up.railway.app/hooks/abc123

2. You configure Stripe/GitHub/a form to POST to that URL

3. Agent loop calls drain_inbox (paid, $0.005)
   → receives all pending events as JSON

4. Agent calls fetch_url (paid, $0.012) when it needs web content
```

## Test locally (if you have a laptop later)

```bash
cd gas-oracle-mcp
npm install --legacy-peer-deps
cp .env.example .env   # paste CDP API keys and PAY_TO_ADDRESS
npm start
npm run smoke-test     # free
npm run paid-test      # representative core settlement flow with testnet USDC
```

Cloud secret managers often inject `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET`; AgentWire accepts those aliases too.

## Revenue

Every paid tool call uses the x402 upfront flow and must settle USDC to the explicit
`PAY_TO_ADDRESS` before the tool handler runs. On testnet it's test USDC; on mainnet
it's real. The repository validates the EVM address and canonical USDC asset contract,
but only the deployment operator can prove control of the payout address.
