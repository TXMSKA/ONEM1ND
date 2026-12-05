// Package F6b: the service's own writes start no pass over the whole M1ND, and every write made by anything else is still
// reconciled as before: at the same moment as a service write, to the very file the service just wrote, and a removal of it.
// Runs on the core the GUI scenes use (production HTTP, store, sync and file watcher, a temporary M1ND); no browser.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { observationSnapshot, openSync } from '../engine/sync/store.mjs';
import { bootWorld } from './visual/core.mjs';
import { chatsBoot, seedChats, startSession } from './visual/chats-helpers.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('own writes and outside writes under the file watcher', { timeout: 300000 }, async t => {
  const world = await bootWorld({ language: 'en', look: 'modern', ...chatsBoot });
  t.after(() => world.close());
  const { store, paths } = world.fx.fixture;
  const sync = openSync({ store, paths });
  const seeded = await seedChats(world);
  await startSession(world, seeded.a, { busy: false });
  const chatId = seeded.chat.id;
  const send = body => world.call('POST', `/chats/${chatId}/messages`, { body });
  const file = relative => path.join(paths.mind, ...relative.split('/'));
  // Whether sync holds `bytes` (null: the removal) as the staged version of the M1ND file: what a pass stages for a change.
  const staged = async (relative, bytes) => (await observationSnapshot(sync)).unchanged({ kind: 'mind', path: relative }, bytes, bytes === null);
  async function stagedWithin(relative, bytes, ms = 15000) {
    for (const end = Date.now() + ms; Date.now() < end; await pause(100)) if (await staged(relative, bytes)) return true;
    return false;
  }
  // The watcher has settled the writes of the setup.
  await send('first');
  await pause(2000);

  await t.test('a message the service writes starts no pass', async () => {
    const before = store.localPasses;
    assert.equal(typeof before, 'number', 'the watcher counts its passes');
    const sent = await send('own write');
    await pause(2000);
    assert.equal(store.localPasses, before, 'no pass over the M1ND for the service\'s own write');
    const relative = `user/relay/chats/${chatId}/${sent.message.id}.md`;
    assert.equal(await staged(relative, await readFile(file(relative))), true, 'the message is staged by its own commit');
  });

  await t.test('an outside write made at the same moment as a service write is reconciled', async () => {
    const relative = `user/relay/chats/${chatId}/${randomUUID()}.md`;
    const bytes = Buffer.from(`id: ${path.basename(relative, '.md')}\nfrom-id: root:master\ntimestamp: 2026-10-10T12:00:00.000Z\n\nwritten by another program\n`);
    const before = store.localPasses;
    await Promise.all([send('beside an outside write'), writeFile(file(relative), bytes)]);
    assert.equal(await stagedWithin(relative, bytes), true, 'the outside file is staged by a pass');
    assert.ok(store.localPasses > before, 'a pass ran');
  });

  await t.test('an outside write to the file the service just wrote is seen', async () => {
    const sent = await send('to be edited outside');
    const relative = `user/relay/chats/${chatId}/${sent.message.id}.md`;
    await pause(300);
    const edited = Buffer.concat([await readFile(file(relative)), Buffer.from('edited by a person\n')]);
    const before = store.localPasses;
    await writeFile(file(relative), edited);
    assert.equal(await stagedWithin(relative, edited), true, 'the edited bytes are staged');
    assert.ok(store.localPasses > before, 'a pass ran');
  });

  await t.test('an outside removal of a file the service wrote is seen', async () => {
    const sent = await send('to be moved away outside');
    const relative = `user/relay/chats/${chatId}/${sent.message.id}.md`;
    await pause(2000);
    // Moved out of the M1ND (not deleted): for sync the file is gone.
    const away = path.join(world.fx.fixture.root, 'moved-away');
    await mkdir(away, { recursive: true });
    await rename(file(relative), path.join(away, `${sent.message.id}.md`));
    assert.equal(await stagedWithin(relative, null), true, 'the removal is staged');
  });
});
