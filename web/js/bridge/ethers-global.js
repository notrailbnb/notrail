// Load the vendored ethers v6 ESM build (web/vendor/ethers.min.js, copied from ethers 6.17.0 dist — no CDN)
// and expose it as globalThis.ethers before any engine module asks for it (engine/deps.mjs checks the global
// first). app.html also declares an import map `"ethers": "/vendor/ethers.min.js"`; this shim makes the engine
// work on pages without the map and in node tests.
import * as ethers from '../../vendor/ethers.min.js';

if (!globalThis.ethers || !globalThis.ethers.Wallet) globalThis.ethers = ethers;
export default ethers;
