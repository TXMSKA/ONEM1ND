import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { hashBytes } from '../engine/service/identity.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const TIMERS = { initialMs: 300, announceMs: 60, hostLossMs: 1500, tickMs: 25, retryMs: 100, joinPollMs: 60 };

async function eventually(check, message, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

async function freePorts(count, type) {
  const found = [];
  for (let index = 0; index < count; index += 1) {
    if (type === 'udp') {
      const socket = createSocket('udp4');
      await new Promise(resolve => socket.bind(0, '127.0.0.1', resolve));
      found.push(socket.address().port);
      await new Promise(resolve => socket.close(resolve));
    } else {
      const server = createServer();
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      found.push(server.address().port);
      await new Promise(resolve => server.close(resolve));
    }
  }
  return found;
}

// A machine keeps its folders across restarts; each start is a new service process over the same folders.
async function machineOf(t, name, { discovery, peer = null, port = 0, key = null, runtimes }) {
  const fixture = await makeCoreFixture({ machine: name });
  const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
  if (key) await saveRelanKey(keyOptions, key);
  const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
  t.after(() => dispose(fixture));
  return { name, fixture, origin, keyOptions, load: () => loadRelanKey(keyOptions),
    checkpoint: async () => JSON.parse(await readFile(path.join(fixture.paths.localDirectory, 'relan-join.json'), 'utf8')).phase ?? null,
    checkpointText: () => readFile(path.join(fixture.paths.localDirectory, 'relan-join.json'), 'utf8').catch(() => null),
    async start(extra = {}) {
      const runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port, now: Date.now,
        discovery: { port: discovery, targets: peer ? [{ address: '127.0.0.1', port: peer }] : [] }, timers: TIMERS, ...extra });
      runtimes.push(runtime);
      return runtime;
    } };
}

async function network(t, { member = {}, joiner = {}, withKey = true, discoverable = true } = {}) {
  const runtimes = [];
  t.after(async () => { await Promise.all(runtimes.map(runtime => runtime.close())); });
  const [memberDiscovery, joinerDiscovery] = await freePorts(2, 'udp');
  const [memberPort] = await freePorts(1, 'tcp');
  const probe = await makeCoreFixture({ machine: 'KEYMAKER' });
  const material = withKey ? await createRelanKey({ localDirectory: probe.paths.localDirectory, store: probe.store }) : null;
  await dispose(probe);
  const first = await machineOf(t, member.name ?? 'MEMBER', { discovery: memberDiscovery, peer: discoverable ? joinerDiscovery : null, port: memberPort, key: material, runtimes });
  const second = await machineOf(t, joiner.name ?? 'SCOUT', { discovery: joinerDiscovery, peer: discoverable ? memberDiscovery : null, runtimes });
  return { member: first, joiner: second, material, memberPort, runtimes };
}

async function publishHistory(machine, runtime, text = 'canonical') {
  const bytes = encodePack({ machine: machine.name, sequence: 1, changes: [], objects: [], encryption: runtime.encryption(), keyProvider: runtime.keyProvider });
  const folder = openFolderTransport({ directory: machine.origin.paths.origin, store: machine.fixture.store, keyProvider: runtime.keyProvider });
  await folder.writePack(machine.name, 1, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: machine.name, sequence: 1, updatedAt: new Date().toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  return { bytes, text };
}

const heads = (machine, runtime) => openFolderTransport({ directory: machine.origin.paths.origin, store: machine.fixture.store, keyProvider: runtime.keyProvider }).listHeads();

async function privateHistory(owner) {
  const {randomUUID}=await import('node:crypto');
  const raw=Buffer.from('QA4A private legacy history');
  const change={format:'hivem1nd-change-v1',id:randomUUID(),machine:owner,at:new Date().toISOString(),target:{kind:'mind',path:'user/qa-private.txt'},
    operation:'put',hash:hashBytes(raw),size:raw.length,baseHash:null,messageId:null,transactionId:null};
  return encodePack({machine:owner,sequence:1,changes:[change],objects:[{hash:hashBytes(raw),raw}]});
}

test('probe 4a: first import resumes if the joiner becomes host during a member outage', async t => {
  const group=await network(t); const member=await group.member.start(); await publishHistory(group.member,member);
  let imported=false,release; const interrupted=new Promise(resolve=>{release=resolve;});
  t.after(()=>release());
  const joiner=await group.joiner.start({onReplicated:async()=>{imported=true;await interrupted;}});
  await joiner.requestJoin({host:`127.0.0.1:${group.memberPort}`}); const pending=member.status().enrollments[0];
  await member.approveEnrollment({id:pending.id,binding:pending.binding});
  await eventually(()=>imported&&joiner.status().join?.phase==='importing','did not interrupt import');
  await member.close(); const stopped=joiner.close(); release(); await stopped;
  const resumed=await group.joiner.start(); await eventually(()=>resumed.status().hosting,'joiner did not become host while member was away');
  await group.member.start();
  await eventually(()=>resumed.status().members.some(item=>item.machine==='MEMBER'),'the original member did not reconnect');
  await new Promise(resolve=>setTimeout(resolve,2500));
  assert.equal(resumed.status().hosting,true);
  assert.equal(resumed.status().join.phase,'complete','QA4A IMPORT_HOST: recovered joiner stays importing after becoming host and the original member returns');
  assert.equal(resumed.status().publishing, true);
  assert.equal(resumed.status().holding, false);
});

test('probe 6: an encrypted member never exports a legacy plaintext pack into its shared medium', async t => {
  const {decodePack}=await import('../engine/sync/pack.mjs');
  const group=await network(t,{discoverable:false});
  const machine=group.member;
  const plaintext=await privateHistory(machine.name);
  const folder=openFolderTransport({directory:machine.origin.paths.origin,store:machine.fixture.store});
  await folder.writePack(machine.name,1,plaintext);
  await folder.writeHead({format:'hivem1nd-head-v1',machine:machine.name,sequence:1,updatedAt:new Date().toISOString(),packs:[{sequence:1,file:packFileName(1),hash:hashBytes(plaintext),bytes:plaintext.length}]});
  const medium=path.join(machine.fixture.root,'new-shared-medium');
  const runtime=await machine.start({addresses:()=>[],medium});
  await runtime.host();
  assert.deepEqual(runtime.status().roster.members, [machine.name], 'only the person-selected host enters the first roster');
  assert.equal(runtime.status().lease.state, 'host');
  const exported=path.join(medium,'machines',machine.name,'packs',packFileName(1));
  await eventually(async()=>Boolean(await readFile(exported).catch(()=>null)),'legacy pack was not exported');
  const packed=await readFile(exported); assert.equal(runtime.status().paired,true);
  assert.throws(() => decodePack(packed), 'QA4A PLAINTEXT_MEDIUM: legacy history is readable without the network key');
  const shared = openFolderTransport({ directory: medium, store: machine.fixture.store, keyProvider: runtime.keyProvider, encryption: runtime.encryption() });
  const recovered = await shared.readPack(machine.name, 1);
  assert.deepEqual(recovered, plaintext, 'The network key recovers the immutable legacy archive');
  const decoded = decodePack(recovered);
  assert.equal(decoded.changes[0].target.path, 'user/qa-private.txt');
  assert.equal(decoded.objects.get(decoded.changes[0].hash).toString(), 'QA4A private legacy history');
  assert.deepEqual(await readFile(path.join(machine.origin.paths.origin, 'machines', machine.name, 'packs', packFileName(1))), plaintext, 'The local archive stays unchanged');
});

test('probe 6a: a fresh undecided machine cannot import unauthenticated plaintext history from a medium', async t => {
  const group=await network(t,{withKey:false,discoverable:false}); const machine=group.joiner;
  const medium=path.join(machine.fixture.root,'untrusted-medium');
  const plaintext=await privateHistory('OTHER');
  const folder=openFolderTransport({directory:medium,store:machine.fixture.store});
  await folder.writePack('OTHER',1,plaintext);
  await folder.writeHead({format:'hivem1nd-head-v1',machine:'OTHER',sequence:1,updatedAt:new Date().toISOString(),packs:[{sequence:1,file:packFileName(1),hash:hashBytes(plaintext),bytes:plaintext.length}]});
  const runtime=await machine.start({addresses:()=>[],medium,entry:{get:()=> 'undecided'}});
  await new Promise(resolve=>setTimeout(resolve,500)); assert.equal(await machine.load(),null);
  assert.deepEqual(await heads(machine,runtime),[],'QA4A PRECONSENT_MEDIUM: undecided machine imported an unapproved plaintext head and pack');
});
