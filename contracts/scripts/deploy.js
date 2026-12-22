// notrail (notrail.fun) — BSC MAINNET deploy of NotrailRouter.
//
//   DRY RUN (default, sends nothing):   npx hardhat run scripts/deploy.js --network bsc
//   REAL DEPLOY (coordinator only, after the owner funds the deployer and says go):
//                                        CONFIRM_MAINNET=1 npx hardhat run scripts/deploy.js --network bsc
//                                        (PowerShell: $env:CONFIRM_MAINNET=1; npx hardhat run scripts/deploy.js --network bsc)
//   Rehearsal on a local BSC fork:       NOTRAIL_FORK=1 CONFIRM_MAINNET=1 npx hardhat run scripts/deploy.js
//                                        (hardhat network, chainId 56, forked at the latest block; the deployer keeps its real
//                                        nonce and balance; if short it is topped up with hardhat_setBalance — fork only)
//
// Deployer key: ~/.codex/private/zhh/deployer.env (override NOTRAIL_DEPLOYER_ENV): DEPLOYER_ADDRESS + DEPLOYER_PRIVATE_KEY.
// Loaded in-process only; never printed, logged or copied. The key must derive DEPLOYER_ADDRESS (0xCEA1…e5F4).
// Roles on BSC mainnet are FIXED (SPEC §6): owner = treasury = 0x9AA6…2940 (the owner's wallet). The deployer keeps NO role.
// Venue addresses are FIXED (scripts/lib/bsc.js) and checked to have code. Fee starts at 30 bps (NOTRAIL_FEE_BPS to change, <= 100).
// Writes deployments/bsc-notrail.json (address, tx, constructor args, block, gas, compiler) for the web and verify scripts.
// Fork / local runs write deployments/bsc-fork-notrail.local.json.
// Gas price for the BNB estimate: the live BSC price (BSC_RPC, default bsc-dataseed) + GAS_BUFFER_PCT (default 30 %).
const fs = require("fs");
const os = require("os");
const path = require("path");
const hre = require("hardhat");
const { ethers } = hre;
const { BSC, ROLES } = require("./lib/bsc");

const BUFFER_PCT = BigInt(process.env.GAS_BUFFER_PCT || 30);
const DEPLOYER_ENV = process.env.NOTRAIL_DEPLOYER_ENV || path.join(os.homedir(), ".codex", "private", "zhh", "deployer.env");

/** Read DEPLOYER_ADDRESS / DEPLOYER_PRIVATE_KEY into a local object (NOT into process.env). */
function readDeployerEnv() {
  if (!fs.existsSync(DEPLOYER_ENV)) return null;
  const out = {};
  for (const line of fs.readFileSync(DEPLOYER_ENV, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?(DEPLOYER_ADDRESS|DEPLOYER_PRIVATE_KEY)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
  }
  return out;
}

async function deployerSigner(chainId, local) {
  const env = readDeployerEnv();
  if (!env || !env.DEPLOYER_PRIVATE_KEY) {
    if (chainId === 56 && !local) throw new Error(`mainnet: deployer env ${DEPLOYER_ENV} with DEPLOYER_PRIVATE_KEY is required`);
    const [s] = await ethers.getSigners();
    return { signer: s, source: "hardhat signer" };
  }
  let wallet;
  try {
    const k = env.DEPLOYER_PRIVATE_KEY.startsWith("0x") ? env.DEPLOYER_PRIVATE_KEY : "0x" + env.DEPLOYER_PRIVATE_KEY;
    wallet = new ethers.Wallet(k, ethers.provider);
  } catch {
    throw new Error(`DEPLOYER_PRIVATE_KEY in ${DEPLOYER_ENV} is not a valid private key`); // never echo the value
  }
  if (env.DEPLOYER_ADDRESS && env.DEPLOYER_ADDRESS.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new Error(`DEPLOYER_PRIVATE_KEY does not belong to DEPLOYER_ADDRESS ${env.DEPLOYER_ADDRESS}`);
  }
  if (chainId === 56 && wallet.address.toLowerCase() !== ROLES.deployer.toLowerCase() && process.env.ALLOW_OTHER_DEPLOYER !== "1") {
    throw new Error(`mainnet: deployer ${wallet.address} is not the notrail deployer ${ROLES.deployer}`);
  }
  return { signer: wallet, source: path.basename(DEPLOYER_ENV) };
}

/** Live BSC gas price. On a local fork the hardhat price is meaningless, so read mainnet directly (read-only call). */
async function liveGasPrice(local) {
  if (local) {
    try {
      const live = new ethers.JsonRpcProvider(process.env.BSC_RPC || "https://bsc-dataseed.bnbchain.org", 56, { staticNetwork: true });
      const gp = (await live.getFeeData()).gasPrice;
      live.destroy();
      if (gp) return gp;
    } catch {}
    console.log("warning: could not read the live BSC gas price; using the fork's");
  }
  return (await ethers.provider.getFeeData()).gasPrice;
}

async function main() {
  const net = await ethers.provider.getNetwork();
  const chainId = Number(net.chainId);
  if (chainId !== 56 && !process.env.ALLOW_ANY_CHAIN) throw new Error(`unexpected chainId ${chainId} (BSC mainnet 56 only)`);
  const local = hre.network.name === "hardhat";
  if (local) await ethers.provider.send("hardhat_mine", ["0x1"]); // calls at the fork block need a hardfork table hardhat lacks
  const CONFS = local ? 1 : 2;
  const { signer: deployer, source } = await deployerSigner(chainId, local);

  const owner = process.env.NOTRAIL_OWNER || ROLES.owner;
  const treasury = process.env.NOTRAIL_TREASURY || ROLES.treasury;
  const feeBps = Number(process.env.NOTRAIL_FEE_BPS ?? ROLES.feeBps);
  for (const [k, v] of Object.entries({ owner, treasury })) if (!ethers.isAddress(v)) throw new Error(`bad ${k}`);
  if (!(feeBps >= 0 && feeBps <= 100)) throw new Error("NOTRAIL_FEE_BPS must be 0..100");
  if (chainId === 56 && process.env.ALLOW_ROLE_OVERRIDE !== "1") {
    if (owner.toLowerCase() !== ROLES.owner.toLowerCase() || treasury.toLowerCase() !== ROLES.treasury.toLowerCase())
      throw new Error("mainnet: owner/treasury differ from the fixed 0x9AA6…2940 (ALLOW_ROLE_OVERRIDE=1 to force)");
  }
  if ([owner, treasury].some((a) => a.toLowerCase() === deployer.address.toLowerCase())) throw new Error("the deployer must hold no role");
  for (const [k, a] of Object.entries({ FOUR_TOKEN_MANAGER: BSC.FOUR_TOKEN_MANAGER, FLAP_PORTAL: BSC.FLAP_PORTAL, PANCAKE_V2_ROUTER: BSC.PANCAKE_V2_ROUTER }))
    if ((await ethers.provider.getCode(a)) === "0x") throw new Error(`${k} ${a} has no code on this chain`);

  const bal = await ethers.provider.getBalance(deployer.address);
  const nonce = await ethers.provider.getTransactionCount(deployer.address, "pending");
  const gasPrice = await liveGasPrice(local);
  const args = [owner, treasury, feeBps, BSC.FOUR_TOKEN_MANAGER, BSC.FLAP_PORTAL, BSC.PANCAKE_V2_ROUTER];
  const F = await ethers.getContractFactory("NotrailRouter", deployer);
  const predicted = ethers.getCreateAddress({ from: deployer.address, nonce });
  const gas = await ethers.provider.estimateGas({ from: deployer.address, data: (await F.getDeployTransaction(...args)).data });
  const need = (gas * gasPrice * (100n + BUFFER_PCT)) / 100n;
  console.log(`network    ${hre.network.name} (chainId ${chainId})${local ? " — LOCAL hardhat network" : ""}`);
  console.log(`deployer   ${deployer.address}  (${source})  balance ${ethers.formatEther(bal)} BNB  nonce ${nonce}`);
  console.log(`owner      ${owner}`);
  console.log(`treasury   ${treasury}`);
  console.log(`fee        ${feeBps} bps (cap 100)`);
  console.log(`venues     four.meme ${BSC.FOUR_TOKEN_MANAGER}  flap ${BSC.FLAP_PORTAL}  PancakeV2 ${BSC.PANCAKE_V2_ROUTER}`);
  console.log(`predicted  NotrailRouter ${predicted}`);
  console.log(`gasPrice   ${ethers.formatUnits(gasPrice, "gwei")} gwei`);
  console.log(`gas (est.) ${gas}`);
  console.log(`needed     ≈ ${ethers.formatEther(gas * gasPrice)} BNB; +${BUFFER_PCT}% = ${ethers.formatEther(need)} BNB`);
  console.log(`funded?    ${bal >= need ? "yes" : `NO — send at least ${ethers.formatEther(need - bal)} BNB to ${deployer.address}`}`);

  if (process.env.CONFIRM_MAINNET !== "1") {
    console.log("\nDRY RUN — nothing sent. Set CONFIRM_MAINNET=1 to deploy.");
    return;
  }
  if (local && bal < need) {
    await ethers.provider.send("hardhat_setBalance", [deployer.address, ethers.toQuantity(need)]);
    console.log(`fork       deployer topped up to ${ethers.formatEther(need)} BNB (hardhat_setBalance, local only)`);
  } else if (bal < need) {
    throw new Error(`deployer underfunded: has ${ethers.formatEther(bal)}, needs ~${ethers.formatEther(need)} BNB`);
  }

  const router = await F.deploy(...args, { gasPrice }); // explicit legacy price (ethers would default the tip to 1 gwei on BSC)
  const rc = await router.deploymentTransaction().wait(CONFS);
  const addr = await router.getAddress();
  console.log(`NotrailRouter ${addr}  tx ${rc.hash}  gas ${rc.gasUsed}  cost ${ethers.formatEther(rc.gasUsed * gasPrice)} BNB`);

  const checks = {
    owner: (await router.owner()).toLowerCase() === owner.toLowerCase(),
    treasury: (await router.treasury()).toLowerCase() === treasury.toLowerCase(),
    feeBps: (await router.feeBps()) === BigInt(feeBps),
    maxFee: (await router.MAX_FEE_BPS()) === 100n,
    four: (await router.fourTokenManager()).toLowerCase() === BSC.FOUR_TOKEN_MANAGER.toLowerCase(),
    flap: (await router.flapPortal()).toLowerCase() === BSC.FLAP_PORTAL.toLowerCase(),
    pancake: (await router.pancakeV2Router()).toLowerCase() === BSC.PANCAKE_V2_ROUTER.toLowerCase(),
    wbnb: (await router.wbnb()).toLowerCase() === BSC.WBNB.toLowerCase(),
    buysOpen: (await router.buysPaused()) === false,
    deployerHasNoRole: (await router.owner()).toLowerCase() !== deployer.address.toLowerCase(),
  };
  console.log("checks", checks);
  if (Object.values(checks).some((x) => !x)) throw new Error("post-deploy check failed");

  const out = {
    project: "notrail",
    network: hre.network.name,
    chainId,
    deployedAt: new Date().toISOString(),
    block: rc.blockNumber,
    deployer: deployer.address,
    owner,
    treasury,
    feeBps,
    venues: { fourTokenManager: BSC.FOUR_TOKEN_MANAGER, flapPortal: BSC.FLAP_PORTAL, pancakeV2Router: BSC.PANCAKE_V2_ROUTER, wbnb: BSC.WBNB },
    contracts: { NotrailRouter: { address: addr, tx: rc.hash, args } },
    gasUsed: rc.gasUsed.toString(),
    gasPriceGwei: ethers.formatUnits(gasPrice, "gwei"),
    compiler: hre.config.solidity.compilers[0],
  };
  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, local ? "bsc-fork-notrail.local.json" : `${hre.network.name}-notrail.json`);
  fs.writeFileSync(f, JSON.stringify(out, null, 2));
  console.log(`wrote ${f}${local ? "" : "\nnext: node scripts/verify-sourcify.js bsc   (and BscScan: npx hardhat verify --network bsc " + addr + " " + args.join(" ") + ")"}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
