const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const walletPolicy = require("./wallet-policy");

test("wallet data is scoped to the current repository directory", () => {
  assert.equal(walletPolicy.WALLET_DATA_PATH, path.join(process.cwd(), "wallet_data.txt"));
});

test("canonical AgentWire pay-to wallet remains stable", () => {
  assert.equal(walletPolicy.CANONICAL_LEGACY_ADDRESS, "0xed7d30e8bc643503f9da261ed8e623bb6ecf6189");
});
