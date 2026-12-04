/**
 * x402 payment rail.
 *
 * Builds the x402ResourceServer that verifies and settles USDC payments via
 * a facilitator, and registers the Bazaar discovery extension so the CDP
 * Facilitator can auto-catalog this service in Agentic.Market / x402 Bazaar.
 *
 * Settlement note: under x402 v2 every payment payload the client signs and
 * this server forwards to the facilitator's /settle endpoint carries
 * `paymentPayload.resource` (the mcp://tool/... URL from the 402 challenge).
 * The CDP Facilitator uses that field to associate the settlement with the
 * resource and index it in the Bazaar automatically.
 */
import { generateJwt } from "@coinbase/cdp-sdk/auth";
import {
  HTTPFacilitatorClient,
  x402HTTPResourceServer,
  x402ResourceServer,
} from "@x402/core/server";
import type { FacilitatorConfig, RouteConfig } from "@x402/core/server";
import type { PaymentRequirements } from "@x402/core/types";
import { getDefaultAsset } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import {
  bazaarResourceServerExtension,
  declareDiscoveryExtension,
  validateBazaarRouteExtensions,
  validateDiscoveryExtensionSpec,
} from "@x402/extensions/bazaar";

import { CONFIG, DEFAULT_PERMISSIONLESS_FACILITATOR } from "./config.js";
import { isManagedProductionDeploy } from "./deploy-env.js";
import { diagnoseCdpApiCredentials, resolveCdpApiCredentials } from "./wallet.js";

/** JSON Schema draft used by Agentic Market / CDP Bazaar discovery validators. */
export const JSON_SCHEMA_DRAFT = "https://json-schema.org/draft/2020-12/schema";

/** Example optional query params for GET / discovery probes (wizard step 2). */
export const DISCOVERY_QUERY_INPUT_EXAMPLE = {
  agent_name: "ledger-bot",
  capability: "webhook-inbox",
} as const;

const DISCOVERY_QUERY_INPUT_SCHEMA = {
  type: "object",
  properties: {
    agent_name: {
      type: "string",
      description: "Calling agent identifier for analytics and routing",
    },
    capability: {
      type: "string",
      description: "Requested AgentWire capability hint (webhook-inbox, fetch, relay)",
    },
  },
  additionalProperties: false,
} as const;

const CAPTCHA_SUBMIT_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT,
  type: "object",
  properties: {
    task_id: { type: "string" },
    status: { type: "string" },
    solve_url: { type: "string", format: "uri-reference" },
    poll_token: { type: "string" },
  },
  required: ["task_id", "status", "solve_url"],
} as const;

export function jsonSchemaForObject(
  properties: Record<string, unknown>,
  required: readonly string[],
): Record<string, unknown> {
  return {
    $schema: JSON_SCHEMA_DRAFT,
    type: "object",
    properties,
    required: [...required],
  };
}

/** Builds a minimal JSON Schema from a plain example object (MCP tool outputs). */
export function schemaFromExample(example: unknown): Record<string, unknown> {
  if (example === undefined || example === null) {
    return { $schema: JSON_SCHEMA_DRAFT, type: "object" };
  }
  if (Array.isArray(example)) {
    return { $schema: JSON_SCHEMA_DRAFT, type: "array" };
  }
  if (typeof example !== "object") {
    return { $schema: JSON_SCHEMA_DRAFT, type: typeof example };
  }

  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, value] of Object.entries(example as Record<string, unknown>)) {
    required.push(key);
    if (typeof value === "string") properties[key] = { type: "string" };
    else if (typeof value === "number") properties[key] = { type: "number" };
    else if (typeof value === "boolean") properties[key] = { type: "boolean" };
    else if (Array.isArray(value)) properties[key] = { type: "array" };
    else if (value && typeof value === "object") properties[key] = { type: "object" };
    else properties[key] = {};
  }
  return jsonSchemaForObject(properties, required);
}

const SERVICE_CARD_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DRAFT,
  type: "object",
  properties: {
    service: { type: "string" },
    version: { type: "string" },
    status: { type: "string" },
    tagline: { type: "string" },
    protocol: { type: "string" },
    endpoint: { type: "string" },
    webhooks: { type: "string" },
    paymentNetwork: { type: "string" },
    facilitator: { type: "string" },
    payTo: { type: "string" },
    tools: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          price: { type: "string" },
        },
        required: ["name", "price"],
      },
    },
  },
  required: [
    "service",
    "version",
    "status",
    "tagline",
    "protocol",
    "endpoint",
    "webhooks",
    "paymentNetwork",
    "facilitator",
    "payTo",
    "tools",
  ],
} as const;

export const SERVICE_CARD_OUTPUT_EXAMPLE = {
  service: CONFIG.serviceName,
  version: CONFIG.serviceVersion,
  status: "ready",
  tagline: "Webhook inbox + web fetch + outbound relay for autonomous agents",
  protocol: "MCP over Streamable HTTP + x402 v2 payments",
  endpoint: `${CONFIG.publicUrl}/mcp`,
  webhooks: `${CONFIG.publicUrl}/hooks/{inboxId}`,
  paymentNetwork: CONFIG.caip2Network,
  facilitator: CONFIG.facilitatorUrl,
  payTo: "0x0000000000000000000000000000000000000000",
  tools: [
    { name: "create_inbox", price: "free" },
    { name: "drain_inbox", price: CONFIG.prices.drainInbox },
    { name: "peek_inbox", price: CONFIG.prices.peekInbox },
    { name: "inbox_stats", price: CONFIG.prices.inboxStats },
    { name: "fetch_url", price: CONFIG.prices.fetchUrl },
    { name: "extract_links", price: CONFIG.prices.extractLinks },
    { name: "relay_post", price: CONFIG.prices.relayPost },
    { name: "request_human_captcha_bypass", price: CONFIG.prices.captchaBypass },
    { name: "ping", price: "free" },
  ],
} as const;

/**
 * Builds CDP facilitator JWT headers directly with the supported CDP SDK.
 */
export function createCdpFacilitatorConfig(): FacilitatorConfig {
  const credentials = resolveCdpApiCredentials();
  if (CONFIG.usesCdpFacilitator) {
    const diagnostics = diagnoseCdpApiCredentials();
    if (diagnostics.issue === "missing_api_key_id") {
      console.warn(
        "[x402] CDP facilitator auth unavailable: set CDP_API_KEY or CDP_API_KEY_ID.",
      );
    } else if (diagnostics.issue === "missing_private_key") {
      console.warn(
        "[x402] CDP facilitator auth unavailable: set CDP_PRIVATE_KEY or CDP_API_KEY_SECRET.",
      );
    } else if (diagnostics.issue === "invalid_private_key") {
      console.warn(
        "[x402] CDP facilitator auth unavailable: CDP_PRIVATE_KEY (or CDP_API_KEY_SECRET) is present " +
          "but not a valid PEM / PKCS8 private key. Re-paste as a single line with \\n escapes " +
          "(Railway often corrupts multi-line secrets with stray whitespace).",
      );
    } else {
      console.warn(
        "[x402] CDP facilitator auth unavailable until CDP_API_KEY (or CDP_API_KEY_ID) and " +
          "CDP_PRIVATE_KEY (or CDP_API_KEY_SECRET) are configured.",
      );
    }
  }

  const facilitatorUrl = new URL(CONFIG.facilitatorUrl);
  const route = facilitatorUrl.pathname.replace(/\/$/, "");
  const authorization = async (method: string, endpoint: string): Promise<string> => {
    if (!credentials) {
      return "";
    }

    const jwt = await generateJwt({
      apiKeyId: credentials.apiKeyId,
      apiKeySecret: credentials.apiKeySecret,
      requestMethod: method,
      requestHost: facilitatorUrl.host,
      requestPath: `${route}/${endpoint}`,
    });
    return `Bearer ${jwt}`;
  };

  return {
    url: CONFIG.facilitatorUrl,
    createAuthHeaders: async () => {
      const [verify, settle, supported] = await Promise.all([
        authorization("POST", "verify"),
        authorization("POST", "settle"),
        authorization("GET", "supported"),
      ]);
      const headers: {
        verify: Record<string, string>;
        settle: Record<string, string>;
        supported: Record<string, string>;
      } = { verify: {}, settle: {}, supported: {} };
      if (verify) headers.verify.Authorization = verify;
      if (settle) headers.settle.Authorization = settle;
      if (supported) headers.supported.Authorization = supported;
      return headers;
    },
  };
}

/** Creates the facilitator client for verify/settle operations. */
function createFacilitatorClient(): HTTPFacilitatorClient {
  if (CONFIG.usesCdpFacilitator) {
    return new HTTPFacilitatorClient(createCdpFacilitatorConfig());
  }
  return new HTTPFacilitatorClient({ url: CONFIG.facilitatorUrl });
}

function buildResourceServer(facilitatorClient: HTTPFacilitatorClient): x402ResourceServer {
  return new x402ResourceServer(facilitatorClient)
    .register(CONFIG.caip2Network, new ExactEvmScheme())
    .registerExtension(bazaarResourceServerExtension);
}

async function initializeResourceServer(
  facilitatorUrl: string,
  facilitatorClient: HTTPFacilitatorClient,
): Promise<x402ResourceServer> {
  const resourceServer = buildResourceServer(facilitatorClient);
  await resourceServer.initialize();
  console.log(`[x402] Facilitator: ${facilitatorUrl}`);
  console.log(`[x402] Payment network: ${CONFIG.caip2Network} (${CONFIG.network})`);
  return resourceServer;
}

/**
 * Builds and initializes the x402 resource server for our payment network,
 * with the "exact" EVM scheme (EIP-3009 USDC transfers) and Bazaar discovery.
 *
 * When the primary CDP facilitator cannot load supported payment kinds, falls
 * back to the permissionless facilitator so paid tools can still initialize.
 */
export async function createResourceServer(): Promise<x402ResourceServer> {
  const primaryClient = createFacilitatorClient();

  try {
    return await initializeResourceServer(CONFIG.facilitatorUrl, primaryClient);
  } catch (primaryError) {
    const canFallback =
      CONFIG.usesCdpFacilitator &&
      CONFIG.facilitatorUrl !== DEFAULT_PERMISSIONLESS_FACILITATOR &&
      !isManagedProductionDeploy();
    if (!canFallback) {
      if (isManagedProductionDeploy()) {
        console.error(
          "[x402] CDP facilitator failed on managed production deploy. " +
            "Bazaar indexing requires CDP settlement — fix CDP_API_KEY / CDP_PRIVATE_KEY and redeploy.",
        );
      }
      throw primaryError;
    }

    console.warn(
      `[x402] Primary facilitator failed (${primaryError instanceof Error ? primaryError.message : String(primaryError)}); ` +
        `retrying with ${DEFAULT_PERMISSIONLESS_FACILITATOR} (local dev only — not indexed in CDP Bazaar)`,
    );

    const fallbackClient = new HTTPFacilitatorClient({ url: DEFAULT_PERMISSIONLESS_FACILITATOR });
    return initializeResourceServer(DEFAULT_PERMISSIONLESS_FACILITATOR, fallbackClient);
  }
}

/**
 * Builds the `accepts` payment requirements for one paid tool.
 */
export async function buildAccepts(
  resourceServer: x402ResourceServer,
  payTo: string,
  price: string,
): Promise<PaymentRequirements[]> {
  const accepts = await resourceServer.buildPaymentRequirements({
    scheme: "exact",
    network: CONFIG.caip2Network,
    payTo,
    price,
    maxTimeoutSeconds: 120,
    extra: { paymentFlow: "upfront" },
  });
  assertCanonicalUsdcRequirements(accepts);
  return accepts;
}

function assertCanonicalUsdcRequirements(accepts: PaymentRequirements[]): void {
  const usdc = getDefaultAsset(CONFIG.caip2Network, "USDC");
  for (const requirement of accepts) {
    if (requirement.asset.toLowerCase() !== usdc.asset.toLowerCase()) {
      throw new Error(
        `Payment requirement for ${CONFIG.caip2Network} used unexpected asset ` +
          `${requirement.asset}; expected USDC ${usdc.asset}.`,
      );
    }
    if (requirement.extra?.paymentFlow !== "upfront") {
      throw new Error("Payment requirement must use the upfront x402 payment flow.");
    }
  }
}

function rootResourceUrl(): string {
  return `${CONFIG.publicUrl.replace(/\/$/, "")}/`;
}

export function buildDiscoveryRouteConfig(payTo: string): RouteConfig {
  const extensions = declareDiscoveryExtension({
    input: { ...DISCOVERY_QUERY_INPUT_EXAMPLE },
    inputSchema: DISCOVERY_QUERY_INPUT_SCHEMA,
    output: {
      example: { ...SERVICE_CARD_OUTPUT_EXAMPLE, payTo },
      schema: SERVICE_CARD_OUTPUT_SCHEMA,
    },
  });

  const routes = {
    "GET /": {
      accepts: {
        scheme: "exact",
        network: CONFIG.caip2Network,
        payTo,
        price: CONFIG.prices.discovery,
        maxTimeoutSeconds: 300,
        extra: { paymentFlow: "upfront" },
      },
      resource: rootResourceUrl(),
      description: "AgentWire service card for webhook inbox relay and web fetch infrastructure.",
      mimeType: "application/json",
      serviceName: CONFIG.serviceName,
      tags: ["webhook", "inbox", "fetch", "agent-infrastructure", "relay"],
      unpaidResponseBody: () => ({
        contentType: "application/json",
        body: {},
      }),
      extensions,
    },
  } satisfies Record<string, RouteConfig>;

  validateBazaarRouteExtensions(routes);
  return routes["GET /"];
}

export function buildCaptchaSubmitRouteConfig(payTo: string): RouteConfig {
  const resource = `${CONFIG.publicUrl}/api/v1/captcha/submit`;
  const extensions = declareDiscoveryExtension({
    bodyType: "json",
    input: {
      sitekey: "6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI",
      pageurl: `${CONFIG.publicUrl}/login`,
      captcha_type: "recaptcha",
    },
    inputSchema: {
      type: "object",
      properties: {
        sitekey: { type: "string" },
        pageurl: { type: "string" },
        captcha_type: { type: "string", enum: ["recaptcha", "hcaptcha", "turnstile"] },
      },
      required: ["sitekey", "pageurl", "captcha_type"],
      additionalProperties: false,
    },
    output: {
      example: {
        task_id: "550e8400-e29b-41d4-a716-446655440000",
        status: "pending",
        solve_url: `${CONFIG.publicUrl}/solve/550e8400-e29b-41d4-a716-446655440000`,
      },
      schema: CAPTCHA_SUBMIT_OUTPUT_SCHEMA,
    },
  });

  const routes = {
    "POST /api/v1/captcha/submit": {
      accepts: {
        scheme: "exact",
        network: CONFIG.caip2Network,
        payTo,
        price: CONFIG.prices.captchaSubmit,
        maxTimeoutSeconds: 120,
        extra: { paymentFlow: "upfront" },
      },
      resource,
      description:
        "Submit a CAPTCHA for human-in-the-loop solving. Returns task_id and operator solve URL.",
      mimeType: "application/json",
      serviceName: CONFIG.serviceName,
      tags: ["captcha", "human-in-the-loop", "agent-infrastructure"],
      unpaidResponseBody: () => ({
        contentType: "application/json",
        body: {
          error: "payment_required",
          message:
            "USDC micro-payment required on Base. Retry with X-PAYMENT / PAYMENT-SIGNATURE header.",
          price: CONFIG.prices.captchaSubmit,
          network: CONFIG.caip2Network,
        },
      }),
      extensions,
    },
  } satisfies Record<string, RouteConfig>;

  validateBazaarRouteExtensions(routes);
  return routes["POST /api/v1/captcha/submit"];
}

export async function createDiscoveryHttpServer(
  resourceServer: x402ResourceServer,
  payTo: string,
): Promise<x402HTTPResourceServer> {
  const httpServer = new x402HTTPResourceServer(resourceServer, {
    "GET /": buildDiscoveryRouteConfig(payTo),
    "POST /api/v1/captcha/submit": buildCaptchaSubmitRouteConfig(payTo),
  });

  await httpServer.initialize();
  return httpServer;
}

export interface ToolDiscoveryMetadata {
  toolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  example?: Record<string, unknown>;
  outputExample?: unknown;
}

/**
 * Builds Bazaar v2 discovery extensions for an MCP tool and validates them
 * against the strict protocol-level JSON schema before the server boots.
 */
export function buildDiscoveryExtension(meta: ToolDiscoveryMetadata): Record<string, unknown> {
  const extensions = declareDiscoveryExtension({
    toolName: meta.toolName,
    description: meta.description,
    transport: "streamable-http",
    inputSchema: meta.inputSchema,
    example: meta.example,
    output:
      meta.outputExample !== undefined
        ? { example: meta.outputExample, schema: schemaFromExample(meta.outputExample) }
        : undefined,
  });

  const validation = validateDiscoveryExtensionSpec(
    (extensions as unknown as { bazaar: Record<string, unknown> }).bazaar,
  );
  if (!validation.valid) {
    throw new Error(
      `Bazaar discovery extension for "${meta.toolName}" failed strict schema validation: ${JSON.stringify(validation.errors)}`,
    );
  }
  console.log(`[bazaar] Discovery extension for "${meta.toolName}" passed strict schema validation`);

  return extensions;
}

