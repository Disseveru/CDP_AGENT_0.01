/**
 * SSRF guards shared by fetch_url, relay_post, and extract_links.
 */
import dns from "node:dns/promises";
import net from "node:net";
import { Agent, type Dispatcher } from "undici";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
]);

function normalizeIpv4(ip: string): string {
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      return mapped;
    }
    const hexMapped = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMapped) {
      const high = Number.parseInt(hexMapped[1], 16);
      const low = Number.parseInt(hexMapped[2], 16);
      return `${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`;
    }
  }
  return ip;
}

function parseNumericHostname(hostname: string): string | null {
  if (/^\d+$/.test(hostname)) {
    const num = Number(hostname);
    if (Number.isInteger(num) && num >= 0 && num <= 0xffffffff) {
      return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
    }
  }

  if (/^0x[0-9a-f]+$/i.test(hostname)) {
    const num = Number(hostname);
    if (Number.isInteger(num) && num >= 0 && num <= 0xffffffff) {
      return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
    }
  }

  return null;
}

function isPrivateIp(ip: string): boolean {
  const normalized = normalizeIpv4(ip);

  if (net.isIPv4(normalized)) {
    const parts = normalized.split(".").map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] === 0) return true;
    return false;
  }

  const lower = ip.toLowerCase();
  if (
    lower === "::" ||
    lower === "::1" ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb") ||
    lower.startsWith("ff")
  ) {
    return true;
  }
  return false;
}

interface SafePublicUrl {
  url: URL;
  addresses: Array<{ address: string; family: number }>;
}

function abortError(): Error {
  return new DOMException("The operation was aborted", "AbortError");
}

async function awaitWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    throw abortError();
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Resolves a URL once and blocks localhost, cloud metadata, and private networks. */
export async function resolveSafePublicUrl(
  rawUrl: string,
  signal?: AbortSignal,
): Promise<SafePublicUrl> {
  if (signal?.aborted) {
    throw abortError();
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hostname.endsWith(".localhost") || BLOCKED_HOSTNAMES.has(hostname)) {
    throw new Error("Blocked hostname");
  }

  const mappedAddress = normalizeIpv4(hostname);
  const numericIp = parseNumericHostname(hostname);
  if (numericIp && isPrivateIp(numericIp)) {
    throw new Error("Blocked private IP address");
  }
  if (mappedAddress !== hostname && isPrivateIp(mappedAddress)) {
    throw new Error("Blocked private IP address");
  }

  const literalIp = net.isIP(hostname);
  if (literalIp && isPrivateIp(hostname)) {
    throw new Error("Blocked private IP address");
  }

  let addresses: Array<{ address: string; family: number }>;
  if (!literalIp && !numericIp) {
    addresses = await awaitWithSignal(dns.lookup(hostname, { all: true }), signal);
    for (const { address } of addresses) {
      if (isPrivateIp(address)) {
        throw new Error(`Hostname ${hostname} resolves to blocked address ${address}`);
      }
    }
  } else {
    const address = numericIp || hostname;
    addresses = [{ address, family: net.isIPv4(address) ? 4 : 6 }];
  }
  if (addresses.length === 0) {
    throw new Error(`Hostname ${hostname} did not resolve to an address`);
  }

  return { url: parsed, addresses };
}

/** Blocks SSRF to localhost, cloud metadata, and private networks. */
export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  return (await resolveSafePublicUrl(rawUrl)).url;
}

/**
 * Performs an HTTP operation with DNS results pinned to the addresses that
 * passed the public-network check, preventing DNS rebinding between validation
 * and connection establishment.
 */
export async function withSafePublicUrl<T>(
  rawUrl: string,
  operation: (url: URL, dispatcher: Dispatcher) => Promise<T>,
  options: { signal?: AbortSignal } = {},
): Promise<T> {
  const safe = await resolveSafePublicUrl(rawUrl, options.signal);
  const dispatcher = new Agent({
    connect: {
      lookup: (hostname, options, callback) => {
        if (options.all) {
          callback(null, safe.addresses);
          return;
        }
        const first = safe.addresses[0];
        callback(null, first.address, first.family);
      },
    },
  });

  try {
    return await operation(safe.url, dispatcher);
  } finally {
    await dispatcher.close();
  }
}

const BLOCKED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
]);

export function sanitizeRequestHeaders(headers?: Record<string, string>): Record<string, string> {
  const sanitized: Record<string, string> = {};
  if (!headers) return sanitized;

  for (const [key, value] of Object.entries(headers)) {
    if (!BLOCKED_REQUEST_HEADERS.has(key.toLowerCase())) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}
