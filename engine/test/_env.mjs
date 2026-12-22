// Test bootstrap: point the engine at ethers v6. Default = the copy vendored for the browser (web/vendor/ethers.min.js),
// so `node --test engine/test/*.test.mjs` works from a fresh clone with no npm install.
// Override with NOTRAIL_ETHERS=file:///…/ethers/lib.esm/index.js
if (!process.env.NOTRAIL_ETHERS) {
  process.env.NOTRAIL_ETHERS = new URL('../../web/vendor/ethers.min.js', import.meta.url).href;
}
export const LIVE = process.env.LIVE === '1';
