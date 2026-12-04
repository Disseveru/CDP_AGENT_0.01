const HEX_32 = `0x${"a".repeat(64)}`;
const HEX_20 = "0x0000000000000000000000000000000000000001";

function rpcResult(method: string): unknown {
  switch (method) {
    case "eth_getBlockByNumber":
      return {
        baseFeePerGas: "0x3b9aca00",
        difficulty: "0x0",
        extraData: "0x",
        gasLimit: "0x1c9c380",
        gasUsed: "0x100000",
        hash: HEX_32,
        logsBloom: `0x${"0".repeat(512)}`,
        miner: HEX_20,
        mixHash: HEX_32,
        nonce: "0x0000000000000000",
        number: "0x64",
        parentHash: HEX_32,
        receiptsRoot: HEX_32,
        sha3Uncles: HEX_32,
        size: "0x200",
        stateRoot: HEX_32,
        timestamp: "0x6553f100",
        transactions: [],
        transactionsRoot: HEX_32,
        uncles: [],
      };
    case "eth_gasPrice":
    case "eth_maxPriorityFeePerGas":
      return "0x3b9aca00";
    case "eth_feeHistory":
      return {
        baseFeePerGas: Array.from({ length: 6 }, () => "0x3b9aca00"),
        gasUsedRatio: Array.from({ length: 5 }, () => 0.5),
        oldestBlock: "0x60",
        reward: Array.from({ length: 5 }, () => ["0x5f5e100", "0x1dcd6500", "0x3b9aca00"]),
      };
    case "eth_getBalance":
      return "0x0";
    case "eth_getTransactionByHash":
    case "eth_getTransactionReceipt":
      return null;
    case "eth_estimateGas":
      return "0x5208";
    default:
      return null;
  }
}

export function installMockRpcFetch(): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("coingecko.com")) {
      return new Response(JSON.stringify({ ethereum: { usd: 3000 }, "matic-network": { usd: 1 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const respond = (request: { id?: number | string; method: string }) => ({
      jsonrpc: "2.0",
      id: request.id ?? 1,
      result: rpcResult(request.method),
    });
    const payload = Array.isArray(body) ? body.map(respond) : respond(body ?? { method: "" });
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}
