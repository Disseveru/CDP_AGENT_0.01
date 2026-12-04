import { safeCompareSecret } from "./captcha/tokens.js";

export function isMcpRequestAuthorized(options: {
  required: boolean;
  configuredKey?: string;
  authorization?: string;
  apiKey?: string;
}): boolean {
  if (!options.required) {
    return true;
  }
  if (!options.configuredKey) {
    return false;
  }

  const bearer = options.authorization?.startsWith("Bearer ")
    ? options.authorization.slice(7)
    : undefined;
  if (bearer && safeCompareSecret(bearer, options.configuredKey)) {
    return true;
  }
  return Boolean(
    options.apiKey && safeCompareSecret(options.apiKey, options.configuredKey),
  );
}
