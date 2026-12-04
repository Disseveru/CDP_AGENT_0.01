/**
 * Free smoke test (no payment needed).
 *
 * Usage: npm run smoke-test  (server must be running)
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { extractPaymentRequiredFromError } from "@x402/mcp";
import { validateDiscoveryExtensionSpec } from "@x402/extensions/bazaar";
import { getDefaultAsset } from "@x402/evm";

import { createStreamableMcpTransport } from "./mcp-transport.js";

const SERVER_URL = process.env.SERVER_URL || "http://localhost:4021/mcp";
const BASE_URL = SERVER_URL.replace(/\/mcp$/, "");

const ALWAYS_AVAILABLE_TOOLS = [
  "bundle_agent_quote",
  "cheapest_chain",
  "compare_seller_quotes",
  "create_inbox",
  "decode_402",
  "drain_inbox",
  "estimate_tx_cost",
  "extract_links",
  "facilitator_failover",
  "facilitator_health",
  "fetch_url",
  "get_balance",
  "get_tx_status",
  "inbox_stats",
  "peek_inbox",
  "ping",
  "plan_agent_spend",
  "poll_facilitator_settle",
  "preflight_pay_session",
  "probe_facilitator_bundle",
  "probe_x402_endpoint",
  "quote_gas",
  "quote_gas_bundle",
  "quote_sla_escrow",
  "relay_post",
  "score_x402_seller",
  "screen_payee",
  "screen_token",
  "search_agentic_market",
  "verify_settlement",
] as const;

const OPTIONAL_TOOLS = [
  "issue_delivery_receipt",
  "request_human_captcha_bypass",
  "verify_delivery_receipt",
] as const;

function exampleForSchema(schema: Record<string, unknown>): unknown {
  const variants = Array.isArray(schema.type) ? schema.type : [];
  const type = typeof schema.type === "string" ? schema.type : variants[0];
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (schema.anyOf) {
    const first = (schema.anyOf as Record<string, unknown>[])[0];
    return first ? exampleForSchema(first) : "test";
  }
  if (schema.oneOf) {
    const first = (schema.oneOf as Record<string, unknown>[])[0];
    return first ? exampleForSchema(first) : "test";
  }
  switch (type) {
    case "integer":
    case "number":
      return 1;
    case "boolean":
      return true;
    case "array": {
      const minItems =
        typeof schema.minItems === "number" ? Math.min(schema.minItems, 2) : 0;
      if (minItems === 0) return [];
      const itemSchema =
        schema.items && typeof schema.items === "object"
          ? (schema.items as Record<string, unknown>)
          : {};
      return Array.from({ length: minItems }, () => exampleForSchema(itemSchema));
    }
    case "object": {
      const properties =
        schema.properties && typeof schema.properties === "object"
          ? (schema.properties as Record<string, Record<string, unknown>>)
          : {};
      const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
      return Object.fromEntries(
        required.map((name) => [name, exampleForSchema(properties[name] ?? {})]),
      );
    }
    case "string":
      if (schema.format === "uri" || schema.format === "url") return "https://example.com";
      return "test";
    default:
      return "test";
  }
}

function argsForTool(inputSchema: Record<string, unknown>): Record<string, unknown> {
  const generated = exampleForSchema(inputSchema);
  return generated && typeof generated === "object" && !Array.isArray(generated)
    ? (generated as Record<string, unknown>)
    : {};
}

async function getUnpaidPaymentRequired(
  client: Client,
  toolName: string,
  inputSchema: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  try {
    const result = await client.callTool({
      name: toolName,
      arguments: argsForTool(inputSchema),
    });
    const structured = result.structuredContent as Record<string, unknown> | undefined;
    if (structured && Array.isArray(structured.accepts)) return structured;
    const text = (result.content as Array<{ text?: string }>)?.[0]?.text;
    const parsed = text ? JSON.parse(text) : null;
    if (parsed && Array.isArray(parsed.accepts)) return parsed;
    throw new Error(`Paid tool returned without payment challenge: ${JSON.stringify(result)}`);
  } catch (error) {
    const fromError = extractPaymentRequiredFromError(error);
    if (!fromError) throw error;
    return fromError as unknown as Record<string, unknown>;
  }
}

function assertChallenge(
  toolName: string,
  paymentRequired: Record<string, unknown>,
  expectedResourceUrl = `mcp://tool/${toolName}`,
): void {
  const accepts = (paymentRequired.accepts as Array<Record<string, unknown>>)?.[0];
  if (!accepts) throw new Error(`Missing accepts in PaymentRequired for ${toolName}`);
  const network = String(accepts.network);
  const usdc = getDefaultAsset(network as Parameters<typeof getDefaultAsset>[0], "USDC");
  if (String(accepts.asset).toLowerCase() !== usdc.asset.toLowerCase()) {
    throw new Error(
      `Unexpected asset for ${toolName}: ${String(accepts.asset)} (expected ${usdc.asset})`,
    );
  }
  const extra = accepts.extra as { paymentFlow?: string } | undefined;
  if (extra?.paymentFlow !== "upfront") {
    throw new Error(`Tool ${toolName} does not require upfront settlement`);
  }
  const resourceUrl = (paymentRequired as { resource?: { url?: string } }).resource?.url;
  if (resourceUrl !== expectedResourceUrl) {
    throw new Error(`Unexpected resource url for ${toolName}: ${resourceUrl}`);
  }
  const bazaar = (paymentRequired.extensions as Record<string, unknown> | undefined)?.bazaar;
  if (!bazaar) throw new Error(`Missing bazaar discovery extension for ${toolName}`);
  const validation = validateDiscoveryExtensionSpec(bazaar as Record<string, unknown>);
  if (!validation.valid) {
    throw new Error(`Bazaar validation failed for ${toolName}: ${JSON.stringify(validation.errors)}`);
  }
}

async function main(): Promise<void> {
  const client = new Client({ name: "smoke-test", version: "1.0.0" });
  await client.connect(createStreamableMcpTransport(SERVER_URL));

  console.log("=== 1. listTools ===");
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  for (const tool of tools) {
    console.log(`- ${tool.name}`);
  }
  const alwaysAvailable = [...ALWAYS_AVAILABLE_TOOLS].sort();
  const missing = alwaysAvailable.filter((name) => !names.includes(name));
  const known = new Set<string>([...ALWAYS_AVAILABLE_TOOLS, ...OPTIONAL_TOOLS]);
  const unexpected = names.filter((name) => !known.has(name));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `Tool catalog mismatch: missing=[${missing.join(", ")}] unexpected=[${unexpected.join(", ")}]`,
    );
  }

  console.log("\n=== 2. Free tool: ping ===");
  const ping = await client.callTool({ name: "ping", arguments: {} });
  console.log((ping.content as Array<{ text: string }>)[0].text);

  console.log("\n=== 3. Free tool: create_inbox ===");
  const created = await client.callTool({ name: "create_inbox", arguments: {} });
  const inbox = JSON.parse((created.content as Array<{ text: string }>)[0].text) as {
    inboxId: string;
    secret: string;
    webhookUrl: string;
  };
  console.log(`inboxId=${inbox.inboxId}`);
  console.log(`webhookUrl=${inbox.webhookUrl}`);

  console.log("\n=== 4. POST test webhook event ===");
  const hookRes = await fetch(inbox.webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "smoke_test", message: "hello agent" }),
  });
  if (!hookRes.ok) throw new Error(`Webhook POST failed: ${hookRes.status}`);
  console.log(await hookRes.json());

  console.log("\n=== 5. Every configured paid tool -> valid x402 challenge ===");
  for (const tool of tools) {
    if (tool.name === "create_inbox" || tool.name === "ping") continue;
    const paymentRequired = await getUnpaidPaymentRequired(
      client,
      tool.name,
      tool.inputSchema as Record<string, unknown>,
    );
    assertChallenge(tool.name, paymentRequired);
    const accepts = (paymentRequired.accepts as Array<Record<string, unknown>>)[0];
    console.log(
      `402 OK: ${tool.name} -> ${String(accepts.amount)} base units on ${String(accepts.network)}`,
    );
  }
  console.log("All paid-tool Bazaar discovery extensions OK");

  console.log("\n=== 6. Discovery endpoint -> expect x402 v2 header challenge ===");
  const card = await fetch(BASE_URL);
  if (card.status !== 402) {
    throw new Error(`Expected discovery endpoint to return 402, got ${card.status}`);
  }
  const paymentRequiredHeader = card.headers.get("payment-required");
  if (!paymentRequiredHeader) {
    throw new Error("Missing payment-required header on discovery endpoint");
  }
  const discoveryPaymentRequired = decodePaymentRequiredHeader(paymentRequiredHeader);
  const discoveryBazaar = discoveryPaymentRequired.extensions?.bazaar;
  if (!discoveryBazaar) throw new Error("Missing bazaar extension on discovery endpoint");
  const discoveryValidation = validateDiscoveryExtensionSpec(
    discoveryBazaar as Record<string, unknown>,
  );
  if (!discoveryValidation.valid) {
    throw new Error(`Discovery Bazaar validation failed: ${JSON.stringify(discoveryValidation.errors)}`);
  }
  console.log(
    `Discovery 402 OK: ${discoveryPaymentRequired.resource.url} on ${discoveryPaymentRequired.accepts[0]?.network}`,
  );
  assertChallenge(
    "discovery",
    discoveryPaymentRequired as unknown as Record<string, unknown>,
    discoveryPaymentRequired.resource.url,
  );

  await client.close();
  console.log("\nSMOKE TEST PASSED");
}

main().catch((error) => {
  console.error("SMOKE TEST FAILED:", error);
  process.exit(1);
});
