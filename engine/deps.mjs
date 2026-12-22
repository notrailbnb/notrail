// notrail engine — the one external dependency: ethers v6.
//
// Browser: load ethers v6 before the engine, either as `globalThis.ethers` (UMD build) or through an
// import map entry `"ethers": "/vendor/ethers.min.js"`.
// Node tests: set NOTRAIL_ETHERS to a file:// URL of ethers/lib.esm/index.js (see test/_env.mjs).
// Nothing else is imported by the engine.

async function load() {
  if (globalThis.ethers && globalThis.ethers.Wallet) return globalThis.ethers;
  const fromEnv = typeof process !== 'undefined' && process.env && process.env.NOTRAIL_ETHERS;
  return import(fromEnv || 'ethers');
}

export const ethers = await load();
export default ethers;
