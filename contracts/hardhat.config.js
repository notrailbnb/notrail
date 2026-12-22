require("@nomicfoundation/hardhat-toolbox");
const fs = require("fs");
const os = require("os");
const path = require("path");

// notrail (notrail.fun) contracts. Secrets live ONLY in ~/.codex/private/zhh/deployer.env (DEPLOYER_ADDRESS,
// DEPLOYER_PRIVATE_KEY). This loader never prints values. The public ADDRESS goes into process.env.NOTRAIL_DEPLOYER;
// the KEY stays in a local variable (network accounts for `bsc` only). Nothing secret is ever committed to this folder.
const PRIV = process.env.NOTRAIL_PRIVATE_DIR || path.join(os.homedir(), ".codex", "private", "zhh");
function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
  }
  return out;
}
const DEP = readEnv(process.env.NOTRAIL_DEPLOYER_ENV || path.join(PRIV, "deployer.env"));
if (DEP.DEPLOYER_ADDRESS && !process.env.NOTRAIL_DEPLOYER) process.env.NOTRAIL_DEPLOYER = DEP.DEPLOYER_ADDRESS;
const KEY = DEP.DEPLOYER_PRIVATE_KEY ? [DEP.DEPLOYER_PRIVATE_KEY.startsWith("0x") ? DEP.DEPLOYER_PRIVATE_KEY : "0x" + DEP.DEPLOYER_PRIVATE_KEY] : [];

// BSC mainnet fork (chainId 56): `npm run test:fork` (or NOTRAIL_FORK=1). Read-only against the RPC, nothing is broadcast.
const FORK = process.env.NOTRAIL_FORK === "1" || process.argv.some((a) => a.includes("test-fork"));
const UA = { "user-agent": "Mozilla/5.0" };

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "cancun" },
  },
  paths: {
    // keep the build small and off the nearly-full C: drive when asked to
    cache: process.env.NOTRAIL_CACHE_DIR || "./cache",
    artifacts: process.env.NOTRAIL_ARTIFACTS_DIR || "./artifacts",
  },
  networks: {
    hardhat: {
      chains: { 56: { hardforkHistory: { cancun: 0, prague: 0 } } },
      ...(FORK
        ? {
            chainId: 56,
            forking: {
              url: process.env.BSC_FORK_RPC || "https://bsc-rpc.publicnode.com",
              httpHeaders: UA,
              ...(process.env.BSC_FORK_BLOCK ? { blockNumber: Number(process.env.BSC_FORK_BLOCK) } : {}),
            },
          }
        : {}),
    },
    bsc: { url: process.env.BSC_RPC || "https://bsc-dataseed.bnbchain.org", chainId: 56, accounts: KEY, httpHeaders: UA },
  },
  etherscan: { apiKey: process.env.ETHERSCAN_API_KEY || process.env.BSCSCAN_API_KEY || "" },
  sourcify: { enabled: true },
  mocha: { timeout: FORK ? 1_200_000 : 120_000 },
};
