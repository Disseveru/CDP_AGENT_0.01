const path = require("node:path");

const CANONICAL_LEGACY_ADDRESS = "0xed7d30e8bc643503f9da261ed8e623bb6ecf6189";
const WALLET_DATA_PATH = path.join(process.cwd(), "wallet_data.txt");

module.exports = {
  CANONICAL_LEGACY_ADDRESS,
  WALLET_DATA_PATH,
};
