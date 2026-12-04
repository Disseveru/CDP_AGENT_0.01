#!/usr/bin/env node

const fs = require("node:fs");
const readline = require("node:readline");
const { CdpClient } = require("@coinbase/cdp-sdk");
const { config } = require("dotenv");
const { isAddress, parseEther } = require("viem");

const { resolveCdpCredentials } = require("./lib/cdp/credentials.js");
const { WALLET_DATA_PATH } = require("./lib/cdp/wallet-policy.js");

config();

const DEFAULT_NETWORK = "base-sepolia";
const SUPPORTED_NETWORKS = new Set(["base-sepolia", "base", "ethereum-sepolia", "ethereum"]);

function resolveNetwork() {
  const network = process.env.NETWORK_ID || DEFAULT_NETWORK;
  if (!SUPPORTED_NETWORKS.has(network)) {
    throw new Error(
      `Unsupported NETWORK_ID "${network}". Use base-sepolia, base, ethereum-sepolia, or ethereum.`,
    );
  }
  return network;
}

function readSavedAddress() {
  if (!fs.existsSync(WALLET_DATA_PATH)) {
    return undefined;
  }

  let walletData;
  try {
    walletData = JSON.parse(fs.readFileSync(WALLET_DATA_PATH, "utf8"));
  } catch (error) {
    throw new Error(
      `Could not read ${WALLET_DATA_PATH}; back it up and repair the JSON before continuing.`,
      { cause: error },
    );
  }

  if (
    !walletData ||
    typeof walletData !== "object" ||
    typeof walletData.address !== "string" ||
    !isAddress(walletData.address)
  ) {
    throw new Error(
      `The saved wallet data does not contain a valid CDP EOA address. Legacy wallet formats are no longer supported; back up the file before migrating.`,
    );
  }
  return walletData.address;
}

async function initializeAccount(cdp) {
  const address = readSavedAddress();
  if (address) {
    return cdp.evm.getAccount({ address });
  }

  if (process.env.ALLOW_NEW_CDP_WALLET !== "1" && process.env.ALLOW_NEW_CDP_WALLET !== "true") {
    throw new Error(
      "No saved CDP EOA was found. Set ALLOW_NEW_CDP_WALLET=1 only if you intend to create a new wallet.",
    );
  }

  const account = await cdp.evm.createAccount({
    name: "CDP Agent CLI",
    idempotencyKey: "cdp-agent-cli-default-eoa",
  });
  fs.writeFileSync(WALLET_DATA_PATH, JSON.stringify({ address: account.address }, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  return account;
}

function parseCommandInput(input) {
  const [name, ...args] = input.trim().split(/\s+/);
  if (!name) {
    return undefined;
  }

  if (name === "help" || name === "exit" || name === "wallet" || name === "faucet") {
    if (args.length > 0) {
      throw new Error(`${name} does not accept arguments.`);
    }
    return { name, args };
  }

  if (name === "send") {
    if (args.length !== 2 || !isAddress(args[0])) {
      throw new Error("Usage: send <recipient-address> <amount-in-ETH>");
    }
    if (!/^(?:\d+)(?:\.\d{1,18})?$/.test(args[1])) {
      throw new Error("ETH amount must be a positive decimal with at most 18 fractional digits.");
    }
    const amount = parseEther(args[1]);
    if (amount <= 0n) {
      throw new Error("ETH amount must be greater than zero.");
    }
    return { name, args: [args[0], amount] };
  }

  throw new Error(`Unknown command "${name}". Type "help" for available commands.`);
}

function printHelp() {
  console.log("Commands:");
  console.log("  wallet                     Show the saved CDP EOA and network");
  console.log("  send <address> <ETH>       Transfer native ETH");
  console.log("  faucet                     Request testnet ETH (Base Sepolia only)");
  console.log("  help                       Show this help");
  console.log("  exit                       Quit");
}

async function runCommand(command, account, network) {
  if (command.name === "help") {
    printHelp();
  } else if (command.name === "wallet") {
    console.log(`Address: ${account.address}`);
    console.log(`Network: ${network}`);
  } else if (command.name === "send") {
    const [to, amount] = command.args;
    const result = await account.transfer({ to, amount, token: "eth", network });
    console.log(`Transaction: ${result.transactionHash}`);
  } else if (command.name === "faucet") {
    if (network !== "base-sepolia" && network !== "ethereum-sepolia") {
      throw new Error("The CDP faucet is available only on Base Sepolia or Ethereum Sepolia.");
    }
    const result = await account.requestFaucet({ network, token: "eth" });
    console.log(`Faucet transaction: ${result.transactionHash}`);
  }
}

async function runRepl(account, network) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const question = (prompt) => new Promise((resolve) => rl.question(prompt, resolve));

  console.log("\nCDP EOA CLI ready.");
  console.log('Type "help" for commands or "exit" to quit.\n');

  try {
    while (true) {
      const input = (await question("Prompt> ")).trim();
      if (!input) {
        continue;
      }

      try {
        const command = parseCommandInput(input);
        if (command?.name === "exit") {
          break;
        }
        await runCommand(command, account, network);
      } catch (error) {
        console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const network = resolveNetwork();
  const credentials = resolveCdpCredentials();
  const cdp = new CdpClient({
    apiKeyId: credentials.apiKeyId,
    apiKeySecret: credentials.apiKeySecretV2,
    walletSecret: credentials.walletSecret,
  });
  const account = await initializeAccount(cdp);
  console.log(`CDP EOA: ${account.address}`);
  console.log(`Network: ${network}`);
  await runRepl(account, network);
}

module.exports = {
  parseCommandInput,
  resolveCdpCredentials,
  resolveNetwork,
};

if (require.main === module) {
  main().catch((error) => {
    console.error("Fatal error:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
