import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { dispose, makeCoreFixture } from '../core-fixture.mjs';
import { hashBytes } from '../../engine/service/identity.mjs';
import { createStore } from '../../engine/service/store.mjs';
import { applyPack, recoverIncomingGroups } from '../../engine/sync/apply.mjs';
import { openOrigin, publishPack, readHead, readOriginPack } from '../../engine/sync/origin.mjs';
import { decodePack, encodePack } from '../../engine/sync/pack.mjs';
import { ackPublished, observeLocalChange, openSync, readObject, settleAppliedMarker, targetKey } from '../../engine/sync/store.mjs';

const target = { kind: 'mind', path: 'user/note.txt' };
async function bytes(file) {
  try { return await fs.readFile(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function json(file) {
  const value = await bytes(file);
  return value && JSON.parse(value);
}
function reopen(f) {
  const now = () => f.clock.now;
  const store = createStore({ root: f.root, confineRoot: f.root, mindPath: f.paths.mind,
    localDirectory: f.paths.localDirectory, now });
  store.aclRunner = f.store.aclRunner;
  return openSync({ store, paths: f.paths, now });
}

// Pause inside the real durable-file retry loop. An observer sees the intermediate write
// before control returns to the engine. A revision conflict is a valid refusal.
async function busy(file, operation, intervene) {
  const original = fs.unlink;
  let reached = false;
  fs.unlink = async (name, ...args) => {
    if (name === file && !reached) {
      reached = true;
      await intervene();
      throw Object.assign(Error('simulated sharing violation'), { code: 'EBUSY' });
    }
    return original(name, ...args);
  };
  syncBuiltinESMExports();
  try { await operation(); }
  catch (error) { if (error.code !== 'revision_conflict') throw error; }
  finally { fs.unlink = original; syncBuiltinESMExports(); }
  assert.ok(reached, 'expected the first unlink attempt');
}

export async function syncWorld(s) {
  const writer = await makeCoreFixture({ machine: 'WRITER' });
  const reader = await makeCoreFixture({ machine: 'READER' });
  let a = reopen(writer), b = reopen(reader);
  const originFor = () => openOrigin({ ...a, paths: { ...a.paths, origin: path.join(writer.root, 'origin') } });
  let origin = originFor();
  const inbox = path.join(reader.paths.localDirectory, 'received', 'WRITER');
  const staging = path.join(writer.paths.localDirectory, 'staging');
  const row = id => path.join(staging, 'changes', id + '.json');
  const file = path.join(reader.paths.mind, target.path);
  const marker = path.join(reader.paths.localDirectory, 'staging', 'applied', targetKey(target) + '.json');
  const staged = new Map(), archived = new Map(), packs = [], published = [];
  let draft = [], received = 0, winner = null, expected = null;
  let interruptedReceipt = null;
  let expectedJournal = null;
  let fileInvariant = 'IMPORT', serial = 0, held = null, settled = null, pendingRecovery = false;

  s.checks.push(async () => {
    const head = await readHead(origin, 'WRITER');
    s.equal('PUB', head?.sequence ?? 0, published.length, 'committed head sequence');
    s.equal('PUB', head?.packs.map(p => [p.sequence, p.hash, p.bytes]) ?? [],
      published.map((p, i) => [i + 1, hashBytes(p.body), p.body.length]), 'committed head entries');
    const journal = await json(path.join(writer.paths.localDirectory, 'outgoing', 'publication.json'));
    s.equal('PUB', journal && [journal.sequence, journal.phase, journal.packHash, journal.bytes],
      expectedJournal, 'publication journal revision');
    for (const [i, pack] of published.entries())
      s.equal('PACK', await readOriginPack(origin, 'WRITER', i + 1), pack.body, 'retained pack bytes');
    for (const [id, value] of staged)
      s.equal('ACK', await json(row(id)), value, 'staged revision after acknowledgement');
    for (const [id, value] of archived)
      s.equal('ACK', await json(path.join(staging, 'acked', id + '.json')), value, 'archived revision');
    const checkpoint = await json(path.join(inbox, 'head.json'));
    s.equal('IMPORT', checkpoint?.sequence ?? 0, interruptedReceipt ?? received, 'contiguous receive checkpoint');
    for (let i = 0; i < published.length; i++) {
      const receipt = await json(path.join(inbox, (i + 1) + '.applied.json'));
      s.equal('MARK', receipt ? [receipt.sequence, receipt.packHash] : null,
        i < received ? [i + 1, hashBytes(published[i].body)] : null, 'receipt bound to committed bytes');
    }
    s.equal(fileInvariant, (await bytes(file))?.toString() ?? null, expected, 'receiver file');
    if (held !== null) {
      const record = (await json(marker))?.pendingLocal;
      s.equal('MARK', record && [record.hash, record.bytes], [hashBytes(Buffer.from(held)), Buffer.from(held).toString('base64')], 'held edit');
    }
    if (settled) {
      const change = await json(path.join(reader.paths.localDirectory, 'staging', 'changes', settled.id + '.json'));
      s.equal('MARK', change?.hash, hashBytes(Buffer.from(settled.text)), 'durably staged held edit');
    }
  });

  function edit(remove = false) {
    return s.step(remove ? 'A.delete' : 'A.edit', async () => {
      writer.clock.now++;
      const body = remove ? null : Buffer.from('edit-' + ++serial);
      const source = path.join(writer.paths.mind, target.path);
      if (remove) await fs.rm(source, { force: true });
      else await fs.writeFile(source, body);
      const result = await observeLocalChange(a, target, body ? { bytes: body } : { deleted: true });
      assert.ok(result.change, 'distinct local revision');
      draft.push({ change: result.change, body });
      staged.set(result.change.id, result.change);
    });
  }
  function prepare() {
    return s.step('A.prepare', async () => {
      assert.ok(draft.length);
      const changes = await Promise.all(draft.map(({ change }) => json(row(change.id))));
      const objects = [];
      for (const change of changes) {
        if (change.operation === 'put') objects.push({ hash: change.hash, raw: await readObject(a, change.hash) });
      }
      const body = encodePack({ machine: 'WRITER', sequence: packs.length + 1, changes, objects });
      packs.push({ body, edits: draft });
      draft = [];
    });
  }
  function publish(n, fault) {
    return s.step('A.publish' + n + (fault ? '/' + fault : ''), async () => {
      origin.fault = fault;
      if (fault) await assert.rejects(publishPack(origin, packs[n - 1].body), { code: 'injected_crash' });
      else await publishPack(origin, packs[n - 1].body);
      const body = packs[n - 1].body;
      expectedJournal = [n, fault === 'before-head' ? 'prepared' : 'committed', hashBytes(body), body.length];
      if (fault !== 'before-head' && n > published.length) published.push(packs[n - 1]);
    });
  }
  async function restart(side) {
    await s.step(side + '.crash', async () => { if (side === 'A') a = null; else b = null; });
    await s.step(side + '.restart', async () => {
      if (side === 'A') { a = reopen(writer); origin = originFor(); }
      else b = reopen(reader);
    });
  }
  function jump(delta) {
    return s.step('B.clock' + (delta > 0 ? '+' : '') + delta, async () => { reader.clock.now += delta; });
  }
  function ack(n, race = false) {
    return s.step('A.ack' + n, async () => {
      const changes = decodePack(published[n - 1].body).changes;
      const invoke = () => ackPublished(a, changes.map(c => c.id), changes);
      if (race) {
        assert.equal(changes.length, 1);
        const [old] = changes;
        await busy(row(old.id), invoke, () => s.step('restore row during unlink', async () => {
          const replacement = { ...old, target: { kind: 'mind', path: 'user/restored.txt' } };
          await fs.writeFile(row(old.id), JSON.stringify(replacement));
          staged.set(old.id, replacement);
          archived.set(old.id, old);
        }));
      } else {
        const result = await invoke();
        s.equal('ACK', result.acked, changes.map(c => c.id), 'published revisions acknowledged');
        for (const c of changes) { staged.set(c.id, null); archived.set(c.id, c); }
      }
    });
  }
  function receive(n, mode = '') {
    return s.step('B.import' + n + (mode ? '/' + mode : ''), async () => {
      const pack = published[n - 1];
      const provider = { readHead: () => readHead(origin, 'WRITER'), readPack: (machine, seq) => readOriginPack(origin, machine, seq) };
      const invoke = () => applyPack(b, pack.body, { provider });
      if (mode === 'receipt-cut') {
        const rename = fs.rename;
        let reached = false;
        fs.rename = async (source, dest, ...args) => {
          if (dest === path.join(inbox, n + '.applied.json')) {
            reached = true;
            throw Object.assign(Error('simulated interrupted receipt'), { code: 'EIO' });
          }
          return rename(source, dest, ...args);
        };
        syncBuiltinESMExports();
        try { await assert.rejects(invoke(), { code: 'EIO' }); }
        finally { fs.rename = rename; syncBuiltinESMExports(); }
        assert.ok(reached, 'cut the receipt replacement');
        expected = pack.edits.at(-1).body?.toString() ?? null;
        interruptedReceipt = n;
        return;
      }
      if (mode === 'crash') {
        b.applyFault = { afterWrites: 1 };
        await assert.rejects(invoke(), { code: 'injected_crash' });
        pendingRecovery = true;
        return;
      }
      let result;
      if (mode === 'busy') {
        await busy(file, async () => { result = await invoke(); }, () => s.step('B.save during unlink', async () => {
          expected = 'intervening edit';
          fileInvariant = 'DELETE';
          await fs.writeFile(file, expected);
        }));
      } else result = await invoke();
      if (!result) return;
      if (mode === 'busy' && result.status === 'pending') return;
      if (n > received + 1) { s.equal('IMPORT', result.status, 'pending', 'gap'); return; }
      s.equal(interruptedReceipt ? 'REC' : 'IMPORT', result.status, 'applied', 'receipt result');
      if (result.status !== 'applied') return;
      interruptedReceipt = null;
      if (n <= received) { s.equal('REC', result.replayed, true, 'duplicate delivery'); return; }
      received = n;
      for (const edit of pack.edits) {
        if (winner && [winner.at, winner.id].join() > [edit.change.at, edit.change.id].join()) continue;
        winner = edit.change;
        if (mode !== 'busy' && !pendingRecovery) {
          expected = edit.body?.toString() ?? null;
          fileInvariant = edit.body ? 'IMPORT' : 'DELETE';
        }
      }
      pendingRecovery = false;
    });
  }
  function restore(text) {
    return s.step('B.restore', async () => {
      expected = text;
      fileInvariant = pendingRecovery ? 'REC' : 'DELETE';
      await fs.writeFile(file, text);
    });
  }
  function recover() { return s.step('B.recover', () => recoverIncomingGroups(b)); }
  function mark() {
    return s.step('B.observe local edit', async () => {
      await fs.writeFile(file, 'held edit');
      expected = 'held edit';
      const result = await observeLocalChange(b, target, { bytes: Buffer.from(expected) });
      s.equal('MARK', result.held, true, 'observer held edit');
      held = expected;
    });
  }
  function settle() {
    return s.step('B.settle marker', async () => {
      const result = await settleAppliedMarker(b, target);
      s.equal('MARK', Boolean(result.change), true, 'settled into staging');
      settled = { text: held, id: result.change.id };
      held = null;
      s.equal('MARK', await bytes(marker), null, 'completed marker removed');
    });
  }
  return { edit, prepare, publish, restart, jump, ack, receive, restore, recover, mark, settle,
    close: async () => { await dispose(reader); await dispose(writer); } };
}

