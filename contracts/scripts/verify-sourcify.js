// Verify the deployed NotrailRouter on Sourcify (v2 API), using the exact solc standard-JSON input from the build-info whose
// compiled runtime bytecode matches what is on chain (immutables masked).
//
//   npx hardhat compile && node scripts/verify-sourcify.js [network=bsc]   (reads deployments/<network>-notrail.json;
//                                                                        NOTRAIL_DEPLOYMENT=<file> for another record)
//   DRY=1 node scripts/verify-sourcify.js                                (only match build-info ↔ chain, submit nothing)
//
// Read-only on chain. Submits a job to https://sourcify.dev/server/v2/verify/<chainId>/<address>, polls it, then prints
// GET /server/v2/contract/<chainId>/<address> (match / creationMatch / runtimeMatch).
// BscScan: npx hardhat verify --network bsc <address> <constructor args from the deployment file> (needs ETHERSCAN_API_KEY).
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const NET = process.argv[2] || "bsc";
const RPC = { bsc: process.env.BSC_RPC || "https://bsc-dataseed.bnbchain.org" };
const SOURCIFY = process.env.SOURCIFY_URL || "https://sourcify.dev/server";
const FQN = { NotrailRouter: "contracts/NotrailRouter.sol:NotrailRouter" };
const root = path.join(__dirname, "..");
const artifactsDir = process.env.NOTRAIL_ARTIFACTS_DIR || path.join(root, "artifacts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mask(hex, refs) {
  let h = hex;
  for (const list of Object.values(refs || {})) for (const r of list) h = h.slice(0, r.start * 2) + "0".repeat(r.length * 2) + h.slice((r.start + r.length) * 2);
  return h;
}

async function http(method, url, body) {
  const res = await fetch(url, { method, headers: { "content-type": "application/json", "user-agent": "notrail-verify/1.0" }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { status: res.status, json };
}

async function main() {
  const d = JSON.parse(fs.readFileSync(path.join(root, "deployments", process.env.NOTRAIL_DEPLOYMENT || `${NET}-notrail.json`), "utf8"));
  const provider = new ethers.JsonRpcProvider(RPC[NET], d.chainId, { staticNetwork: true });
  const biDir = path.join(artifactsDir, "build-info");
  const bis = fs.readdirSync(biDir).map((f) => ({ f, j: JSON.parse(fs.readFileSync(path.join(biDir, f), "utf8")) }));
  for (const [name, c] of Object.entries(d.contracts)) {
    const fqn = FQN[name];
    const [src, cname] = fqn.split(":");
    const onchain = (await provider.getCode(c.address)).slice(2);
    let pick = null;
    for (const b of bis) {
      const art = b.j.output.contracts[src]?.[cname];
      if (!art) continue;
      const refs = art.evm.deployedBytecode.immutableReferences;
      if (mask(art.evm.deployedBytecode.object, refs) === mask(onchain, refs)) { pick = b; break; }
    }
    if (!pick) { console.log(`${name} ${c.address}: NO build-info matches the on-chain runtime code (run npx hardhat compile with the same settings)`); continue; }
    console.log(`${name} ${c.address}: runtime matches build-info ${pick.f} (solc ${pick.j.solcLongVersion})`);
    if (process.env.DRY) continue;

    const body = { stdJsonInput: pick.j.input, compilerVersion: pick.j.solcLongVersion, contractIdentifier: fqn, ...(c.tx ? { creationTransactionHash: c.tx } : {}) };
    const r = await http("POST", `${SOURCIFY}/v2/verify/${d.chainId}/${c.address}`, body);
    if (!r.json.verificationId) { console.log(`  submit → HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`); continue; }
    console.log(`  job ${r.json.verificationId}`);
    let job;
    for (let i = 0; i < 60; i++) {
      await sleep(5000);
      job = (await http("GET", `${SOURCIFY}/v2/verify/${r.json.verificationId}`)).json;
      if (job.isJobCompleted) break;
    }
    console.log(`  job done: ${job.isJobCompleted} ${job.error ? "error " + JSON.stringify(job.error).slice(0, 300) : ""}${job.contract ? " match=" + job.contract.match + " creation=" + job.contract.creationMatch + " runtime=" + job.contract.runtimeMatch : ""}`);
  }
  if (process.env.DRY) return;
  console.log("\nSourcify status (GET /v2/contract):");
  for (const [name, c] of Object.entries(d.contracts)) {
    const r = await http("GET", `${SOURCIFY}/v2/contract/${d.chainId}/${c.address}`);
    console.log(`  ${name.padEnd(14)} ${c.address}  match=${r.json.match} creationMatch=${r.json.creationMatch} runtimeMatch=${r.json.runtimeMatch}`);
    console.log(`  https://repo.sourcify.dev/${d.chainId}/${c.address}   https://bscscan.com/address/${c.address}#code`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
