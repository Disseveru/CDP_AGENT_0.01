import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CdpClient, type EvmServerAccount } from "@coinbase/cdp-sdk";
import type { ClientEvmSigner } from "@x402/evm";
import { toClientEvmSigner } from "@x402/evm";
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";

import { resolveCdpCredentials } from "../src/wallet.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUYER_KEY_PATH = path.join(__dirname, "..", ".buyer_key");
const BASE_RPC_URL = "https://mainnet.base.org";
const CANONICAL_LEGACY_ADDRESS = "0xed7d30e8bc643503f9da261ed8e623bb6ecf6189";

export function loadTestnetEoaBuyer() {
  let key: `0x${string}`;
  if (fs.existsSync(BUYER_KEY_PATH)) {
    key = fs.readFileSync(BUYER_KEY_PATH, "utf8").trim() as `0x${string}`;
  } else {
    key = generatePrivateKey();
    fs.writeFileSync(BUYER_KEY_PATH, key, { encoding: "utf8", mode: 0o600 });
  }
  return privateKeyToAccount(key);
}

export function createLocalEnvBuyer() {
  const mnemonic = process.env.MNEMONIC_PHRASE?.trim();
  const privateKey = process.env.EOA_PRIVATE_KEY?.trim() || process.env.PRIVATE_KEY?.trim();

  if (mnemonic) {
    return mnemonicToAccount(mnemonic);
  }

  if (privateKey) {
    const normalized = privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`;
    return privateKeyToAccount(normalized as `0x${string}`);
  }

  throw new Error("No local buyer credentials (MNEMONIC_PHRASE or EOA_PRIVATE_KEY).");
}

export async function createCanonicalLegacyBuyer() {
  const cdp = new CdpClient(resolveCdpCredentials());
  const ownerProvider = await cdp.evm.getAccount({
    address: CANONICAL_LEGACY_ADDRESS,
  });
  return { ownerProvider };
}

export function toX402Signer(account: EvmServerAccount): ClientEvmSigner {
  const publicClient = createPublicClient({
    chain: base,
    transport: http(BASE_RPC_URL),
  });

  return toClientEvmSigner(
    {
      address: account.address,
      signTypedData: (typedData) => account.signTypedData(typedData),
    },
    publicClient,
  );
}
