# AgentWire Platform

One monorepo, one product family — **AgentWire** sells paid MCP tools to autonomous agents (webhook inbox, web fetch, CAPTCHA human-in-the-loop) on **Base mainnet** via [x402](https://x402.org). Everything else here supports that product:

| Module | Path | Role |
|---|---|---|
| **AgentWire MCP** (production) | `gas-oracle-mcp/` | Paid MCP server — primary revenue surface. Deploy on **Railway** (primary) or **Render** (free-tier fallback). |
| **CDP CLI** (dev wallet) | `index.js` | Interactive Coinbase CDP EOA REPL for wallet lookup, native ETH transfers, and testnet faucet requests. |

AgentWire and the root CLI share the same CDP credentials. Legacy AgentKit, DSA/Avocado, token deployment, and paymaster features were retired because their dependency trees contained unpatched security advisories. See `AGENTS.md` for agent bootstrap and production URLs.

This repo also ships Cursor agent skills for **Agentic Market** (`.agents/skills/agentic-market/`) and **Agentic Wallet** (`.agents/skills/agentic-wallet/`). Every agent session should run `npm run bootstrap:agent` first — it syncs the [Agentic Market skill](https://agentic.market/SKILL.md?source=home_cta&install_id=b803148b-f1b6-453e-9695-278c61145869) and checks Agentic Wallet status via [`awal`](https://www.npmjs.com/package/awal).

---

## Agent bootstrap (every Cursor agent session)

```bash
npm run bootstrap:agent
```

Then read `.agents/skills/agentic-market/SKILL.md` and follow the **CLI setup** path. See `AGENTS.md` for the full mandatory checklist.

---

## Agentic Wallet skill (Cursor)

- Node.js `>= 20`
- A Coinbase Developer Platform account ([portal.cdp.coinbase.com](https://portal.cdp.coinbase.com)) with an API key and Wallet Secret

---

## Environment variables

Create a `.env` in the project root (gitignored). The root agent and the subproject read the same CDP credentials.

### Required

| Variable | Used by | Purpose |
|---|---|---|
| `CDP_API_KEY` or `CDP_API_KEY_ID` | both | CDP API key ID (UUID-style string) |
| `CDP_PRIVATE_KEY` or `CDP_API_KEY_SECRET` | both | CDP API key secret (PEM, may be a single line — `\n` escapes are fine) |
| `CDP_WALLET_SECRET` | both | CDP Wallet Secret for v2 server-wallet operations |

> Do **not** use deprecated names like `CDP_API_KEY_NAME` or `CDP_API_PRIVATEKEY`.
> Cloud secret managers often inject the `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET` aliases; both entrypoints accept them.

### Optional (root CLI)

| Variable | Default | Purpose |
|---|---|---|
| `NETWORK_ID` | `base-sepolia` | Select `base-sepolia`, `base`, `ethereum-sepolia`, or `ethereum` |
| `ALLOW_NEW_CDP_WALLET` | unset | Set to `1` only when intentionally creating a new CDP EOA |

### Optional (`gas-oracle-mcp/`)

See `gas-oracle-mcp/.env.example` for the annotated list: `NETWORK`, `PAY_TO_ADDRESS`, `FACILITATOR_URL`, `PRICE_DRAIN_INBOX`, `PRICE_PEEK_INBOX`, `PRICE_FETCH_URL`, `PORT`, `PUBLIC_URL`.

---

## Agentic Wallet skill (Cursor)

Install or refresh the bundled Coinbase agent skill:

```bash
npm run skills:install
```

That copies [`coinbase/agentic-wallet-skills`](https://github.com/coinbase/agentic-wallet-skills) into `.agents/skills/agentic-wallet/` for Cursor. After install, agents can use `npx awal@2.10.0` commands for wallet auth, transfers, trades, funding, and x402 flows. See `.agents/skills/agentic-wallet/SKILL.md` for the full routing table.

To update later:

```bash
npm run skills:update
```

---

## Root CLI agent

### Install

```bash
npm install
```

### Run

```bash
npm start
# or: node index.js
```

You'll get an interactive `Prompt>` REPL. It reuses the saved CDP EOA address in `wallet_data.txt`; legacy wallet files must be backed up and migrated manually. A new account is created only when `ALLOW_NEW_CDP_WALLET=1` is set. Type `help` for commands or `exit` to quit.

Example commands:

```text
wallet
send 0xRecipientAddress 0.001
faucet
```

The CLI stores only the public address in `wallet_data.txt` with `0600` permissions. It transfers native ETH only; `faucet` is limited to Base Sepolia and Ethereum Sepolia. Transactions use the selected network and require explicit commands.

If wallet init fails with `401`/`Unauthorized`, double-check your CDP credentials in the CDP Dashboard.

---

## Retired wallet integrations

The former Instadapp DSA/Avocado flash-loan searcher, smart-wallet paymaster flow, token deployment, and mint tools are no longer included. Their dependencies had unresolved advisories and relied on incompatible legacy wallet SDKs.

---

## AgentWire (`gas-oracle-mcp/`) — paid MCP server

Sells webhook inbox relay, web fetch, link extraction, and outbound HTTP relay to autonomous agents over MCP Streamable HTTP, with USDC micro-payments settled via the x402 protocol.

| Tool | Price | Purpose |
|---|---|---|
| `create_inbox` | free | Create `{ inboxId, secret, webhookUrl }` |
| `drain_inbox` | $0.005 | Pull all pending webhook events and clear the queue |
| `peek_inbox` | $0.002 | Read events without clearing |
| `inbox_stats` | $0.001 | Count pending events without reading payloads |
| `fetch_url` | $0.012 | Fetch a public URL → agent-readable text + content hash |
| `extract_links` | $0.008 | Extract anchor links from a public page |
| `relay_post` | $0.015 | Relay outbound POST/PUT/PATCH to a public API |
| `ping` | free | Health check (includes storage/redis status) |

### Install and run

```bash
cd gas-oracle-mcp
npm install --legacy-peer-deps
cp .env.example .env               # fill in your CDP keys
npm start                          # builds and runs dist/server.js
```

The server prints your **revenue wallet address** (`payTo`) on boot. Managed production
deployments require an explicit `PAY_TO_ADDRESS`; local development retains the legacy
address only as a convenience. Public x402 access is the default; set
`MCP_API_KEY_REQUIRED=1` for a private MCP deployment.

### Test it

```bash
npm run smoke-test     # no payment; verifies every configured tool's x402 challenge + Bazaar metadata
npm run paid-test      # representative core payment E2E on Base Sepolia
```

### Go live on mainnet

Change `NETWORK=base` in `.env` and restart. Payments will then settle in real USDC via the CDP facilitator. A successful CDP settlement makes the resource eligible for x402 Bazaar indexing; verify the live listing separately because indexing and visibility are not guaranteed.

### Deploy on Railway

A [Railway](https://railway.com) config is included (`gas-oracle-mcp/railway.toml`). Connect this GitHub repo, set the service **Root Directory** to `gas-oracle-mcp`, and name the Railway service `AgentWire` if you want the dashboard label to match the app name. Generate a public domain and add your CDP env vars in the Railway dashboard. `PUBLIC_URL` is optional on Railway — the server auto-detects `RAILWAY_PUBLIC_DOMAIN`. Railway checks `/health` for liveness; use `/ready` to confirm CDP/x402 initialization completed.

See `gas-oracle-mcp/README.md` for step-by-step Railway setup and buyer-agent integration details.

### Fix deployments from Cursor

This repo includes [Railway MCP](https://docs.railway.com/ai/mcp-server#cursor) in `.cursor/mcp.json` so Cursor can manage Railway directly (logs, redeploys, env vars, and deployment debugging).

1. **Restart Cursor** after pulling so it picks up `.cursor/mcp.json`.
2. Open **Cursor Settings → MCP** and confirm `railway` and/or `railway-remote` are enabled.
3. **Authenticate:**
   - **`railway-remote`** (easiest): when Cursor connects, sign in to Railway in the browser (OAuth). Use this to ask things like *"Why is my backend crashing on deploy?"* — it can call Railway's `railway-agent` tool.
   - **`railway`** (local CLI): install the [Railway CLI](https://docs.railway.com/develop/cli), then run `railway login`. Gives direct access to logs, variables, deploys, and more.

One-time CLI setup (optional, for the local server):

```bash
bash <(curl -fsSL https://railway.com/install.sh)
railway login
railway mcp install --agent cursor   # merges into ~/.cursor/mcp.json if you prefer user-level config
```

---

## Repo layout

```
.
├── .agents/skills/       Cursor agent skills (agentic-wallet from Coinbase)
├── skills-lock.json      Pinned skill versions for `npx skills experimental_install`
├── index.js              Root CLI agent (CommonJS, Node 20+)
├── package.json
├── gas-oracle-mcp/       Paid MCP server subproject (TypeScript, ESM)
│   ├── railway.toml      Railway deploy config
│   ├── src/
│   ├── scripts/
│   └── README.md
├── .cursor/
│   └── mcp.json          Railway MCP servers for Cursor
└── AGENTS.md             Agent / contributor instructions
```
