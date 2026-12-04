import assert from "node:assert/strict";
import test from "node:test";

import {
  matchSettlementRecipient,
  parseUsdAmount,
  planAgentSpend,
} from "./agent-commerce.js";
import type { GetTxStatusResult } from "./gas.js";
import { EXTRA_PAID_TOOLS } from "./paid-tools-extra.js";

test("parseUsdAmount accepts $ and plain decimals", () => {
  assert.equal(parseUsdAmount("$0.005", "price"), 0.005);
  assert.equal(parseUsdAmount("1.25", "price"), 1.25);
  assert.equal(parseUsdAmount(2, "price"), 2);
});

test("parseUsdAmount rejects garbage", () => {
  assert.throws(() => parseUsdAmount("free", "price"), /must be a non-negative USD amount/);
  assert.throws(() => parseUsdAmount(-1, "price"), /must be a non-negative USD amount/);
});

test("planAgentSpend computes affordable call count and reserve", () => {
  const plan = planAgentSpend({
    balanceUsd: "1.00",
    pricePerCallUsd: "$0.25",
    reserveUsd: "0.10",
    maxCalls: 10,
  });
  assert.equal(plan.spendableUsd, 0.9);
  assert.equal(plan.maxAffordableCalls, 3);
  assert.equal(plan.plannedCalls, 3);
  assert.equal(plan.canAffordAtLeastOne, true);
  assert.match(plan.recommendation, /Buy 3/);
});

test("planAgentSpend refuses spend at reserve floor", () => {
  const plan = planAgentSpend({
    balanceUsd: "0.05",
    pricePerCallUsd: "0.25",
    reserveUsd: "0.05",
  });
  assert.equal(plan.canAffordAtLeastOne, false);
  assert.match(plan.recommendation, /Do not buy/);
});

test("planAgentSpend rejects zero price", () => {
  assert.throws(
    () => planAgentSpend({ balanceUsd: 1, pricePerCallUsd: 0 }),
    /greater than 0/,
  );
});

test("settlement recipient matching reads ERC-20 transfer logs", () => {
  const payTo = "0x1111111111111111111111111111111111111111";
  const tx = {
    to: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    tokenTransfers: [
      {
        token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        from: "0x2222222222222222222222222222222222222222",
        to: payTo,
        value: "1000",
      },
    ],
  } as GetTxStatusResult;

  assert.deepEqual(matchSettlementRecipient(tx, { to: payTo }), {
    toMatched: true,
    matchedBy: "token_transfer",
  });
  assert.deepEqual(matchSettlementRecipient(tx, {
    to: "0x3333333333333333333333333333333333333333",
  }), {
    toMatched: false,
    matchedBy: null,
  });
  assert.deepEqual(matchSettlementRecipient(tx, {
    to: payTo,
    token: tx.tokenTransfers[0].token,
    amountAtomic: "1000",
  }), {
    toMatched: true,
    matchedBy: "token_transfer",
  });
  assert.equal(
    matchSettlementRecipient(tx, { to: payTo, amountAtomic: "2000" }).toMatched,
    false,
  );
  assert.equal(
    matchSettlementRecipient(tx, { token: tx.tokenTransfers[0].token }).toMatched,
    true,
  );
  assert.equal(matchSettlementRecipient(tx, { amountAtomic: "1000" }).toMatched, true);
  assert.equal(matchSettlementRecipient(tx, { amountAtomic: "2000" }).toMatched, false);
});

test("settlement amount schema rejects unsafe numeric JSON amounts", () => {
  const tool = EXTRA_PAID_TOOLS.find((entry) => entry.name === "verify_settlement");
  assert.ok(tool);
  const amount = tool.zodShape.expectedAmountAtomic;
  assert.equal(amount.safeParse("1000000000000000001").success, true);
  assert.equal(amount.safeParse(1_000_000).success, true);
  assert.equal(amount.safeParse(10_000_000_000_000_001).success, false);
  assert.equal(amount.safeParse("1000000000000000001.0").success, false);
});
