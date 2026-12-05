import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function eventually(check, message, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await sleep(20); }
  assert.fail(message);
}

async function network(t, { deliverMs = 120000 } = {}) {
  const names = ['HOST', 'STAY', 'OUT'];
  const ports = [];
  for (const name of names) {
    const socket = createSocket('udp4');
    await new Promise(resolve => socket.bind(0, '127.0.0.1', resolve));
    ports.push(socket.address().port);
    await new Promise(resolve => socket.close(resolve));
  }
  const machines = {}, runtimes = [];
  t.after(async () => {
    await Promise.allSettled(runtimes.map(runtime => runtime.close()));
    for (const member of Object.values(machines)) await dispose(member.fixture);
  });
  let material;
  for (const [index, name] of names.entries()) {
    const fixture = await makeCoreFixture({ machine: name });
    const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
    if (!material) material = await createRelanKey(options);
    else await saveRelanKey(options, material);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
    const member = { fixture, options, origin, runtime: null, load: () => loadRelanKey(options),
      async start() {
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port: 0,
          discovery: { port: ports[index], targets: ports.filter((_, other) => other !== index).map(port => ({ address: '127.0.0.1', port })) },
          ...(name === 'HOST' ? { enrollment: { deliverMs } } : {}),
          timers: { initialMs: 300, announceMs: 60, hostLossMs: 1500, tickMs: 25, retryMs: 120, joinPollMs: 60 } });
        runtimes.push(this.runtime);
      } };
    machines[name] = member;
    await member.start();
    if (name === 'HOST') await member.runtime.host();
    else {
      const host = machines.HOST.runtime;
      await member.runtime.requestJoin({ host: `127.0.0.1:${host.status().listeners[0].port}`, relanId: material.relanId });
      await eventually(() => host.enrollments().some(item => item.machine === name), 'The host receives the named enrollment.');
      const ask = host.enrollments().find(item => item.machine === name);
      await host.approveEnrollment({ id: ask.id, binding: ask.binding });
      try {
        await eventually(() => member.runtime.status().lease?.state === 'current' && member.runtime.status().join?.phase === 'complete', 'The approved member finishes importing and receives its lease.');
      } catch (error) {
        console.log(JSON.stringify({ host: host.status(), member: member.runtime.status() }));
        throw error;
      }
    }
  }
  return { ...machines, material };
}

async function lockKey(member) {
  const file = path.join(member.options.localDirectory, 'relan-key.json');
  const script = `$handle = [IO.File]::Open('${file.replaceAll("'", "''")}', [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try { [Console]::Out.WriteLine('LOCKED'); [Console]::Out.Flush(); [void][Console]::In.ReadLine() } finally { $handle.Dispose() }`;
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => { errors += bytes; });
  const ended = new Promise(resolve => child.once('exit', resolve));
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.on('data', () => { if (output.includes('LOCKED')) resolve(); });
    child.once('exit', code => reject(new Error(`The fixture lock exited with ${code}: ${errors}`)));
  });
  return async () => {
    if (!child.stdin.writableEnded) child.stdin.end('\n');
    if (child.exitCode === null) await ended;
  };
}

for (const scenario of [{ restart: false, expire: false }, { restart: true, expire: false }, { restart: true, expire: true }]) test(`approved readmission survives a Windows key lock${scenario.expire ? ' after approval expiry' : ''}${scenario.restart ? ' and a member restart' : ''}`, { skip: process.platform !== 'win32', timeout: 45000 }, async t => {
  const { restart, expire } = scenario;
  const { HOST, STAY, OUT } = await network(t, { deliverMs: expire ? 1200 : 120000 });
  const old = await OUT.load();
  await HOST.runtime.putOut('OUT');
  const fresh = await HOST.load();
  assert.notEqual(fresh.keyId, old.keyId);
  await eventually(async () => (await STAY.load()).keyId === fresh.keyId, 'The remaining member receives the rotated key.');
  await eventually(() => OUT.runtime.status().lastError?.code === 'member_put_out', 'The removed identity is refused.');
  await OUT.runtime.leave();
  await OUT.runtime.requestJoin({ host: `127.0.0.1:${HOST.runtime.status().listeners[0].port}`, relanId: fresh.relanId });
  await eventually(() => HOST.runtime.enrollments().some(item => item.machine === 'OUT'), 'The returning enrollment reaches the host.');
  const ask = HOST.runtime.enrollments().find(item => item.machine === 'OUT');
  const release = await lockKey(OUT);
  try {
    await HOST.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
    await sleep(expire ? 1700 : 1000);
    await eventually(() => OUT.runtime.status().join?.phase === 'key' && ['EPERM', 'EBUSY'].includes(OUT.runtime.status().join?.error?.code), 'The extended lock remains pending after a failed replacement.');
    const checkpointFile = path.join(OUT.options.localDirectory, 'relan-join.json');
    const checkpoint = JSON.parse(await readFile(checkpointFile, 'utf8'));
    assert.equal(checkpoint.retryKey, true);
    assert.ok(checkpoint.request, 'The approved enrollment request remains available for recovery.');
    assert.equal(checkpoint.receivingKeyId, fresh.keyId);
    assert.equal((await OUT.load()).keyId, old.keyId, 'A denied replacement preserves the old key.');
    const saved = JSON.stringify(checkpoint);
    assert.equal(saved.includes(fresh.key.toString('base64url')), false, 'The checkpoint contains no approved network key.');
    if (restart) {
      await OUT.runtime.close();
      await OUT.start();
      await sleep(180);
      assert.equal((await OUT.load()).keyId, old.keyId);
      assert.equal(['importing', 'complete'].includes(OUT.runtime.status().join?.phase), false, 'The old retained key is not mistaken for the approved replacement.');
      const restarted = JSON.parse(await readFile(checkpointFile, 'utf8'));
      assert.ok(restarted.request, `The restart keeps the approval request pending: ${JSON.stringify({ phase: restarted.phase, retryKey: restarted.retryKey, error: restarted.error })}`);
    }
    await release();
    await eventually(async () => (await OUT.load()).keyId === fresh.keyId && OUT.runtime.status().lease?.state === 'current', 'The approved replacement lands after the lock is released.');
    assert.equal(HOST.runtime.enrollments().some(item => item.machine === 'OUT'), false, 'Readmission requires no second approval.');
    assert.equal(OUT.runtime.status().join?.error, null);
  } finally { await release(); }
});
