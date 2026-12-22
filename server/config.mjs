// notrail server — env loader, paths, router deployment record. No dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(SERVER_DIR, '..');   // release root: server/ web/ engine/ contracts/deployments/

export const OWNER_TREASURY = '0x9AA65D42656459cDc22243C194d9EFcF84D62940';
export const LINKS = Object.freeze({ x: 'https://x.com/notrail_fun', github: 'https://github.com/notrailbnb/notrail' });

/** Parse KEY=VALUE lines (comments, blank lines, `export ` prefix and surrounding quotes allowed). */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** Load one env file into `env` without overriding values that are already set. Returns the number of keys added, or -1 if unreadable. */
export function loadEnvFile(file, env = process.env) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return -1; }   // missing or not readable (on the box /etc/notrail.env is root-only; systemd already loaded it)
  let n = 0;
  for (const [k, v] of Object.entries(parseEnv(text))) if (env[k] === undefined) { env[k] = v; n++; }
  return n;
}

/** NOTRAIL_ENV_FILE, else /etc/notrail.env (server), else ~/.codex/private/zhh/zhh.env (local; may not exist). */
export function loadEnv(env = process.env) {
  const files = env.NOTRAIL_ENV_FILE ? [env.NOTRAIL_ENV_FILE] : ['/etc/notrail.env', path.join(os.homedir(), '.codex', 'private', 'zhh', 'zhh.env')];
  for (const f of files) if (loadEnvFile(f, env) >= 0) return f;
  return null;
}

const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));

/**
 * Router from contracts/deployments/bsc-notrail.json (mainnet record written by the coordinator's deploy).
 * The fork record (bsc-fork-notrail.local.json, network "hardhat") is never used. ROUTER_ADDRESS in env overrides.
 */
export function readRouter({ root = ROOT, env = process.env } = {}) {
  if (isAddr(env.ROUTER_ADDRESS)) return { address: env.ROUTER_ADDRESS, feeBps: env.ROUTER_FEE_BPS ? Number(env.ROUTER_FEE_BPS) : null, source: 'env' };
  const file = path.join(root, 'contracts', 'deployments', 'bsc-notrail.json');
  let d;
  try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { address: null, feeBps: null, source: 'none' }; }
  const address = d?.contracts?.NotrailRouter?.address;
  if (d?.chainId !== 56 || d?.network === 'hardhat' || !isAddr(address)) return { address: null, feeBps: null, source: 'invalid' };
  return { address, feeBps: Number.isFinite(d.feeBps) ? d.feeBps : null, block: d.block ?? null, tx: d.contracts.NotrailRouter.tx ?? null, source: 'deployment' };
}

/**
 * The engine imports ethers v6 through NOTRAIL_ETHERS. One copy for browser + server: web/vendor/ethers.min.js (ESM build of
 * ethers 6.17.0). Locally falls back to bull/holders/contracts/node_modules/ethers if the vendor file is missing.
 */
export function ensureEthers({ root = ROOT, env = process.env } = {}) {
  if (env.NOTRAIL_ETHERS) return env.NOTRAIL_ETHERS;
  const candidates = [
    path.join(root, 'web', 'vendor', 'ethers.min.js'),
    path.resolve(root, '..', 'holders', 'contracts', 'node_modules', 'ethers', 'lib.esm', 'index.js'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return (env.NOTRAIL_ETHERS = pathToFileURL(c).href);
  return null;
}

export function settings(env = process.env) {
  const appFeeBps = env.APP_FEE_BPS === undefined || env.APP_FEE_BPS === '' ? 0 : Number(env.APP_FEE_BPS);
  if (!Number.isInteger(appFeeBps) || appFeeBps < 0 || appFeeBps > 100) throw new Error('APP_FEE_BPS must be an integer 0..100');
  const treasury = isAddr(env.TREASURY) ? env.TREASURY : OWNER_TREASURY;
  return {
    port: Number(env.PORT || 4690),
    host: env.HOST || '127.0.0.1',
    apiKey: env.ONECLICK_API_KEY || '',
    appFeeBps,
    treasury,
    production: env.NODE_ENV === 'production',
    nymStrict: env.NYM_STRICT === '1',
    bscRpcs: env.BSC_RPCS ? env.BSC_RPCS.split(',').map((s) => s.trim()).filter(Boolean) : null,
    webDir: env.WEB_DIR || path.join(ROOT, 'web'),
    engineDir: env.ENGINE_DIR || path.join(ROOT, 'engine'),
  };
}
