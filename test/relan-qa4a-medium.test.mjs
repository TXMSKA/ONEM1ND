import './relay-local-state.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootstrapConfig } from '../engine/service/install.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { runConfiguredService, stopService } from '../engine/service/service.mjs';
import { readHead, readOriginPack } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const FAST = { initialMs: 60, announceMs: 50, hostLossMs: 400, tickMs: 20, retryMs: 50, mediumMs: 100 };
const LOOPBACK_OFF = () => [];

async function writeConfig(fixture, config) {
  await mkdir(fixture.paths.localDirectory, { recursive: true });
  await writeFile(fixture.paths.configFile, JSON.stringify(bootstrapConfig({
    mindPath: fixture.paths.mind, machine: fixture.machine, stagingPath: fixture.paths.staging, ...config })));
}

function start(fixture, relan = {}, extra = {}) {
  return runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind, cosmicPath: fixture.paths.cosmic,
    hostname: fixture.machine, store: fixture.store, env: fixture.env, aclRunner: fixture.store.aclRunner, now: Date.now,
    userKey: randomUUID(), guardPort: 0, projects: [], clients: [], deferSync: false,
    relan: { addresses: LOOPBACK_OFF, port: 0, allowLoopback: true, discovery: { port: 0, targets: [] }, timers: FAST, ...relan }, ...extra });
}

function historyPack(machine, sequence, name, at) {
  const bytes = Buffer.from(`legacy ${name}`);
  const change = { format: 'hivem1nd-change-v1', id: randomUUID(), machine, at, target: { kind: 'mind', path: `user/${name}.txt` },
    operation: 'put', hash: hashBytes(bytes), size: bytes.length, baseHash: null, messageId: null, transactionId: null };
  return encodePack({ machine, sequence, changes: [change], objects: [{ hash: hashBytes(bytes), raw: bytes }], transactions: [] });
}

test('probe 6b: undecided service refuses plaintext folder writes before any member approval', async t => {
  const fixture=await makeCoreFixture({machine:'SCOUT'}); let handle;
  t.after(async()=>{if(handle)await stopService(handle,{force:true});await dispose(fixture);});
  const medium=path.join(fixture.root,'shared-medium');
  await writeHistory(medium,'OTHER',historyPack('OTHER',1,'qa-injected',new Date().toISOString()));
  await writeConfig(fixture,{origin:{kind:'folder',path:path.join(fixture.root,'mirror')},medium:{kind:'folder',path:medium}});
  const {markNetworkUndecided}=await import('../engine/service/network-settings.mjs');
  await markNetworkUndecided({localDirectory:fixture.paths.localDirectory,store:fixture.store});
  handle=await start(fixture);
  await new Promise(resolve=>setTimeout(resolve,700));
  assert.equal(handle.runtime.relan.status().entry.choice,'undecided');
  assert.equal(handle.runtime.relan.status().paired,false);
  const injected=await readFile(path.join(fixture.paths.mind,'user','qa-injected.txt'),'utf8').catch(()=>null);
  assert.equal(injected,null,'QA4A UNAPPROVED_WRITE: an undecided service applied plaintext folder history without a key or consent');
  assert.equal(await readHead(handle.runtime.origin, 'OTHER'), null, 'The unapproved head must not enter the mirror');
  assert.equal(await readOriginPack(handle.runtime.origin, 'OTHER', 1), null, 'The unapproved pack must not enter the mirror');
});

async function writeHistory(folder, machine, bytes) {
  const directory = path.join(folder, 'machines', machine);
  await mkdir(path.join(directory, 'packs'), { recursive: true });
  await writeFile(path.join(directory, 'packs', packFileName(1)), bytes);
  await writeFile(path.join(directory, 'head.json'), JSON.stringify({ format: 'hivem1nd-head-v1', machine, sequence: 1,
    updatedAt: '2026-10-10T12:00:00.000Z', packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] }));
}

