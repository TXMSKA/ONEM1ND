import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// P20, frames 8-2a, 8-2b, 8-2c and the Offer of 12-4: Git is detected, offered and installed with winget. Git is never installed by a
// test: every call goes through `context.gitSetup.run`, a fake that answers each of the three results, and records what it was asked.
const setup = () => import('../engine/service/git-setup.mjs');
const asks = () => import('../engine/service/asks.mjs');
const offers = () => import('../engine/service/offer-asks.mjs');
const UNIT = 'project:plants:builder';

// A computer with or without Git, and a winget that answers as told. `calls` lists every program the service started.
function computer({ git = false, winget = { code: 0 } } = {}) {
  const calls = [], state = { git };
  const run = async (file, args) => {
    calls.push([file, ...args]);
    if (file === 'git') return state.git ? { code: 0, stdout: 'git version 2.55.0.windows.3\n', stderr: '' } : { code: null, stdout: '', stderr: '', missing: true };
    if (file === 'winget') {
      const answer = typeof winget === 'function' ? winget(state) : winget;
      if (answer.code === 0 && answer.installs !== false) state.git = true;
      return { stdout: '', stderr: '', missing: false, ...answer };
    }
    throw new Error(`Unexpected program: ${file}`);
  };
  return { calls, state, run };
}

async function world(t, options) {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const pc = computer(options);
  const base = { store: f.store, paths: f.paths, now: () => f.clock.now, gitSetup: { run: pc.run } };
  return { f, pc, base, desktop: { ...base, principal: { audience: 'desktop', unitId: 'root:master' } } };
}

const until = async (read, what) => {
  for (let attempt = 0; attempt < 200; attempt += 1) { const value = await read(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 25)); }
  assert.fail(`Timed out waiting for ${what}.`);
};

test('Git is detected from `git --version`, and a computer without it says so', async t => {
  const api = await setup();
  const yes = await world(t, { git: true });
  assert.deepEqual(await api.detectGit(yes.base), { installed: true, version: '2.55.0', command: 'git' });
  const no = await world(t, { git: false });
  assert.deepEqual(await api.detectGit(no.base), { installed: false, version: null, command: null });
  // The answer is kept for a moment; `fresh` reads again.
  no.pc.state.git = true;
  assert.equal((await api.detectGit(no.base)).installed, false);
  assert.equal((await api.detectGit(no.base, { fresh: true })).installed, true);
});

test('the real install call is `winget install --id Git.Git`, written and cited, and runs only through the fake here', async t => {
  const api = await setup();
  assert.deepEqual([...api.WINGET_ARGS], ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements']);
  const w = await world(t, { git: false });
  const result = await api.installGit(w.base);
  assert.deepEqual(result, { installed: true, version: '2.55.0' });
  assert.deepEqual(w.pc.calls.filter(call => call[0] === 'winget'), [['winget', ...api.WINGET_ARGS]], 'winget was asked once, with the package of the decision');
});

test('an install that fails says why: no network, no winget, no rights, or the program\'s own words', async t => {
  const api = await setup();
  const failing = async answer => api.installGit((await world(t, { git: false, winget: { installs: false, ...answer } })).base);
  assert.deepEqual(await failing({ code: 1, stderr: 'An unexpected error occurred while executing the command: 0x80072efd : A connection with the server could not be established' }),
    { installed: false, cause: 'network', detail: 'An unexpected error occurred while executing the command: 0x80072efd : A connection with the server could not be established' });
  assert.deepEqual(await failing({ code: null, missing: true }), { installed: false, cause: 'no-winget', detail: null });
  assert.equal((await failing({ code: 1, stdout: 'Installer failed: Access is denied.' })).cause, 'rights');
  assert.deepEqual(await failing({ code: 1, stdout: 'The installer hash does not match.' }), { installed: false, cause: 'other', detail: 'The installer hash does not match.' });
  // winget said yes and Git still does not answer: that is a failure too.
  assert.deepEqual(await failing({ code: 0 }), { installed: false, cause: 'other', detail: null });
});

test('8-2a: the offer is one ask of shape offer; Not now declines it and it is never offered twice', async t => {
  const api = await setup(), ask = await asks(), w = await world(t, { git: false });
  const folder = path.join(w.f.root, 'plants');
  const { ask: offer, created } = await api.offerGit(w.base, { unitId: UNIT, folder });
  assert.equal(created, true); assert.equal(offer.shape, 'offer'); assert.equal(offer.offer, 'git'); assert.equal(offer.state, 'pending'); assert.equal(offer.unitId, UNIT);
  const again = await api.offerGit(w.base, { unitId: 'project:plants:designer', folder });
  assert.equal(again.created, false); assert.equal(again.ask.id, offer.id);
  // The waiting list carries it with the others.
  const items = await ask.loadAskItems(w.base);
  assert.deepEqual(items.map(item => [item.shape, item.state, item.offer]), [['offer', 'pending', 'git']]);
  const answered = await ask.answerAsk(w.desktop, offer.id, { decision: 'not-now' });
  assert.equal(answered.state, 'declined');
  assert.equal((await api.offerGit(w.base, { unitId: UNIT, folder })).created, false, 'a declined offer stays declined');
  assert.equal(w.pc.calls.filter(call => call[0] === 'winget').length, 0, 'nothing was installed');
  // A phone never answers it.
  const phone = { ...w.base, principal: { audience: 'phone', unitId: 'root:master' } };
  await assert.rejects(ask.answerAsk(phone, offer.id, { decision: 'install' }), { code: 'phone_read_only' });
});

test('8-2b: Install runs winget behind the answer and the card turns to "installed"', async t => {
  const api = await setup(), ask = await asks(), store = await offers(), w = await world(t, { git: false });
  const { ask: offer } = await api.offerGit(w.base, { unitId: UNIT, folder: path.join(w.f.root, 'plants') });
  const answered = await ask.answerAsk(w.desktop, offer.id, { decision: 'install' });
  assert.equal(answered.state, 'installing', 'the answer comes at once, the call runs behind it');
  const done = await until(async () => { const now = await store.readOffer(w.base, offer.id); return now.state === 'installed' ? now : null; }, 'Git to be installed');
  assert.deepEqual(done.result, { kind: 'installed', version: '2.55.0' });
  assert.equal(w.pc.calls.filter(call => call[0] === 'winget').length, 1);
  await assert.rejects(ask.answerAsk(w.desktop, offer.id, { decision: 'install' }), { code: 'ask_answered' });
});

test('8-2c: a failed install keeps the card with Not now and Retry; Retry runs the call again and can end installed', async t => {
  const api = await setup(), ask = await asks(), store = await offers();
  let attempts = 0;
  const w = await world(t, { git: false, winget: () => (++attempts === 1 ? { code: 1, installs: false, stderr: '0x80072ee7 : The server name or address could not be resolved' } : { code: 0 }) });
  const { ask: offer } = await api.offerGit(w.base, { unitId: UNIT, folder: path.join(w.f.root, 'plants') });
  await ask.answerAsk(w.desktop, offer.id, { decision: 'install' });
  const failed = await until(async () => { const now = await store.readOffer(w.base, offer.id); return now.state === 'failed' ? now : null; }, 'the install to fail');
  assert.equal(failed.result.kind, 'failed'); assert.equal(failed.result.cause, 'network');
  // It is listed with the answered ones, because it still asks something of the person.
  assert.deepEqual((await ask.loadAskItems(w.base)).filter(item => item.state !== 'pending').map(item => item.state), ['failed']);
  await assert.rejects(ask.answerAsk(w.desktop, offer.id, { decision: 'install' }), { code: 'invalid_body' }, 'Install is for the first answer; a failure answers Retry');
  assert.equal((await ask.answerAsk(w.desktop, offer.id, { decision: 'retry' })).state, 'installing');
  const installed = await until(async () => { const now = await store.readOffer(w.base, offer.id); return now.state === 'installed' ? now : null; }, 'the retry to install');
  assert.equal(installed.result.kind, 'installed');
  assert.equal(w.pc.calls.filter(call => call[0] === 'winget').length, 2);
});

test('8-2c: after a failure the person can also decline; the folder stays in one-writer mode', async t => {
  const api = await setup(), ask = await asks(), store = await offers();
  const w = await world(t, { git: false, winget: { code: null, missing: true, installs: false } });
  const { ask: offer } = await api.offerGit(w.base, { unitId: UNIT, folder: path.join(w.f.root, 'plants') });
  await ask.answerAsk(w.desktop, offer.id, { decision: 'install' });
  const failed = await until(async () => { const now = await store.readOffer(w.base, offer.id); return now.state === 'failed' ? now : null; }, 'the install to fail');
  assert.equal(failed.result.cause, 'no-winget');
  assert.equal((await ask.answerAsk(w.desktop, offer.id, { decision: 'not-now' })).state, 'declined');
  assert.equal((await api.detectGit(w.base, { fresh: true })).installed, false);
});
