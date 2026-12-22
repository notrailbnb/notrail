import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv, loadEnvFile, readRouter, ensureEthers, settings, ROOT } from '../config.mjs';

test('parseEnv handles comments, export, quotes and CRLF', () => {
  assert.deepEqual(parseEnv('# c\r\nA=1\r\nexport B="two words"\nC=\'x=y\'\n\nbad line\n'), { A: '1', B: 'two words', C: 'x=y' });
});

test('loadEnvFile never overrides existing values; missing file → -1', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'notrail-env-'));
  const f = path.join(d, 'x.env');
  fs.writeFileSync(f, 'A=file\nB=file\n');
  const env = { A: 'set' };
  assert.equal(loadEnvFile(f, env), 1);
  assert.deepEqual(env, { A: 'set', B: 'file' });
  assert.equal(loadEnvFile(path.join(d, 'missing.env'), env), -1);
  fs.rmSync(d, { recursive: true, force: true });
});

test('router comes only from a BSC mainnet record; the hardhat fork record is ignored', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notrail-dep-'));
  const dir = path.join(root, 'contracts', 'deployments');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(readRouter({ root, env: {} }).address, null);
  const rec = { chainId: 56, network: 'hardhat', feeBps: 30, contracts: { NotrailRouter: { address: '0x3f179B1F3D5362634c19d5aF913C273423A73560' } } };
  fs.writeFileSync(path.join(dir, 'bsc-notrail.json'), JSON.stringify(rec));
  assert.equal(readRouter({ root, env: {} }).address, null);
  fs.writeFileSync(path.join(dir, 'bsc-notrail.json'), JSON.stringify({ ...rec, network: 'bsc' }));
  const r = readRouter({ root, env: {} });
  assert.equal(r.address, '0x3f179B1F3D5362634c19d5aF913C273423A73560');
  assert.equal(r.feeBps, 30);
  assert.equal(readRouter({ root, env: { ROUTER_ADDRESS: '0x' + 'a'.repeat(40) } }).address, '0x' + 'a'.repeat(40));
  fs.rmSync(root, { recursive: true, force: true });
});

test('settings validate APP_FEE_BPS and fall back to the owner treasury', () => {
  assert.throws(() => settings({ APP_FEE_BPS: '101' }), /APP_FEE_BPS/);
  assert.throws(() => settings({ APP_FEE_BPS: '1.5' }), /APP_FEE_BPS/);
  const s = settings({ APP_FEE_BPS: '20', TREASURY: 'nope' });
  assert.equal(s.appFeeBps, 20);
  assert.equal(s.treasury, '0x9AA65D42656459cDc22243C194d9EFcF84D62940');
  assert.equal(s.port, 4690);
  assert.equal(s.host, '127.0.0.1');
});

test('the vendored ethers build loads and the engine coin reader imports with it (no network)', async () => {
  const env = {};
  const url = ensureEthers({ root: ROOT, env });
  assert.ok(url, 'web/vendor/ethers.min.js or the holders copy exists');
  const prev = process.env.NOTRAIL_ETHERS;
  process.env.NOTRAIL_ETHERS = url;
  try {
    const B = await import('../../engine/bsc.mjs');
    assert.equal(typeof B.readCoin, 'function');
    assert.equal(B.CHAIN_ID, 56);
  } finally { if (prev === undefined) delete process.env.NOTRAIL_ETHERS; else process.env.NOTRAIL_ETHERS = prev; }
});
