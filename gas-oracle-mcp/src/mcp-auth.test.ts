import assert from "node:assert/strict";
import test from "node:test";

import { isMcpRequestAuthorized } from "./mcp-auth.js";

test("public x402 mode accepts requests without an MCP API key", () => {
  assert.equal(
    isMcpRequestAuthorized({ required: false, configuredKey: "secret" }),
    true,
  );
});

test("private mode requires the configured bearer or API key", () => {
  assert.equal(
    isMcpRequestAuthorized({ required: true, configuredKey: "secret" }),
    false,
  );
  assert.equal(
    isMcpRequestAuthorized({
      required: true,
      configuredKey: "secret",
      authorization: "Bearer secret",
    }),
    true,
  );
  assert.equal(
    isMcpRequestAuthorized({
      required: true,
      configuredKey: "secret",
      apiKey: "secret",
    }),
    true,
  );
  assert.equal(
    isMcpRequestAuthorized({
      required: true,
      configuredKey: "secret",
      apiKey: "wrong",
    }),
    false,
  );
});
