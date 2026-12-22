// notrail — Nym mix-fetch routing proof (node ≥ 22). Read-only: an IP echo, eth_blockNumber, GET /v0/tokens.
//   NOTRAIL_MIXFETCH=file:///G:/zhh-deps/nym/node_modules/@nymproject/mix-fetch/dist/index.js node tools/nym-proof.mjs
// Prints: tunnel setup time, whether the exit IP differs from ours (our IP itself is never printed),
// the exit's /16, and 3× latency mixnet vs clearnet for the BSC RPC and the 1Click API.
const M = await import(process.env.NOTRAIL_MIXFETCH || '@nymproject/mix-fetch');
const t0 = Date.now();
await M.setupMixTunnel();
const report = { setupMs: Date.now() - t0, node: process.version };
const ip = async (f) => (await (await f('https://api.ipify.org?format=json')).json()).ip;
const time = async (fn) => { const s = Date.now(); const r = await fn(); return [Date.now() - s, r]; };
const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] });
const bsc = (f) => f('https://bsc-rpc.publicnode.com', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'notrail-nym-proof' }, body }).then((r) => r.json());
const oc = (f) => f('https://1click.chaindefuser.com/v0/tokens').then((r) => r.json());
const clear = await ip(fetch), mix = await ip(M.mixFetch);
report.exitDiffers = clear !== mix;
report.exitSlash16 = mix.replace(/\.\d+\.\d+$/, '.x.x');
report.bsc = []; report.oneclick = [];
for (let i = 0; i < 3; i++) {
  const [mm, mr] = await time(() => bsc(M.mixFetch)); const [cm] = await time(() => bsc(fetch));
  report.bsc.push({ mixMs: mm, clearMs: cm, block: parseInt(mr.result, 16) });
  const [om, or] = await time(() => oc(M.mixFetch)); const [ocm] = await time(() => oc(fetch));
  report.oneclick.push({ mixMs: om, clearMs: ocm, tokens: Array.isArray(or) ? or.length : null });
}
console.log(JSON.stringify(report, null, 1));
await M.disconnectMixTunnel?.();
process.exit(0);
