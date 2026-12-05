import assert from 'node:assert/strict';
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { parseAttrib, windowsCloudFiles } from '../engine/setup-progress.mjs';
import { BOARD, connectWizard, engineWorld, fire, submit, text } from './setup-wizard-fixture.mjs';

// Board 1-2 (.work\board\frames\dev-r1.mjs:94): "Downloading files from OneDrive". The files of the chosen folder that are not on this computer yet
// (Windows marks them with the cloud file attribute) are counted against all of them while they arrive. The stand-in for the attribute is a file
// name: a file called online-* is "online only"; renaming it is the file arriving. The folder is a throwaway one under TEMP.

const standIn = (calls = []) => async ({ directory }) => {
  calls.push(directory);
  const names = await readdir(directory);
  const online = names.filter(name => name.startsWith('online-'));
  return { total: names.length, online: online.length, files: online.map(name => path.join(directory, name)) };
};
async function folderWith(world, { here, online }) {
  for (let index = 0; index < here; index += 1) await writeFile(path.join(world.folders.empty, `file-${index}.md`), 'x');
  for (let index = 0; index < online; index += 1) await writeFile(path.join(world.folders.empty, `online-${index}.md`), 'x');
  return world.folders.empty;
}
const arrive = async (folder, count) => {
  const waiting = (await readdir(folder)).filter(name => name.startsWith('online-')).slice(0, count);
  for (const name of waiting) await rename(path.join(folder, name), path.join(folder, name.replace('online-', 'here-')));
};
const installing = (language, extra = {}) => ({ language, cloudInterval: 0, serviceSetup: true, serviceDryRun: false, ...extra,
  serviceStart: async () => ({ viewerUrl: 'http://127.0.0.1:9/gui/viewer' }),
  serviceRunner: async () => assert.fail('No login registration'), serviceQuery: async () => assert.fail('No login query') });

test('files still online only hold the folder answer on the Opening screen, counted against all of them, and it updates as they arrive', async context => {
  const calls = [];
  const world = await engineWorld(context, { sessionOptions: installing('en', { cloudFiles: standIn(calls) }) });
  const folder = await folderWith(world, { here: 12, online: 136 });
  const held = await world.session.answer({ mindPath: folder });
  assert.deepEqual(held.opening, { done: 12, total: 148, path: folder });
  assert.deepEqual([held.id, held.back, held.busy], ['location', true, false], 'it can be cancelled');
  assert.deepEqual(calls.at(-1), folder);
  await arrive(folder, 36);
  assert.deepEqual((await world.session.getStep()).opening, { done: 48, total: 148, path: folder });
  await arrive(folder, 100);
  const going = await world.session.getStep();
  assert.equal(going.opening, undefined, 'every file is here');
  assert.deepEqual([going.id, going.number, going.total], ['service', 2, 2], 'the install goes on');
  assert.equal((await world.session.getStep()).opening, undefined);
});

test('Cancel stops the opening and returns to the folder screen with the folder and the Additionals kept', async context => {
  const world = await engineWorld(context, { sessionOptions: installing('en', { cloudFiles: standIn() }) });
  const folder = await folderWith(world, { here: 2, online: 3 });
  await world.session.answer({ mindPath: folder, lyra: true, share: true });
  const back = await world.session.back();
  assert.equal(back.opening, undefined);
  assert.deepEqual([back.id, back.values.mindPath, back.back], ['location', folder, false]);
  assert.deepEqual([back.additionals.lyra, back.additionals.ollama, back.additionals.share], [true, true, true]);
  await assert.rejects(world.session.back(), error => error.code === 'back_unavailable', 'with no opening Back is still not offered');
  // The folder answer can be made again; the files still wait, so the opening comes back.
  assert.ok((await world.session.answer({ mindPath: folder })).opening);
});

test('with every file already here, or a runner that cannot count, the folder answer goes straight on', async context => {
  const here = await engineWorld(context, { sessionOptions: installing('en', { cloudFiles: standIn() }) });
  await folderWith(here, { here: 4, online: 0 });
  assert.equal((await here.session.answer({ mindPath: here.folders.empty })).id, 'service');
  const broken = await engineWorld(context, { sessionOptions: installing('en', { cloudFiles: async () => { throw new Error('no powershell'); } }) });
  assert.equal((await broken.session.answer({ mindPath: broken.mindPath })).id, 'service');
  // Without a runner, a folder outside OneDrive is never counted: nothing asks Windows.
  const plain = await engineWorld(context, { sessionOptions: installing('en') });
  assert.equal((await plain.session.answer({ mindPath: plain.mindPath })).id, 'service');
});

test('attrib output: every line is a file, the Offline flag marks the ones online only, paths may hold spaces and shares', () => {
  const notes = String.raw`C:\Users\ana\M1ND\user\my notes.md`, share = String.raw`\\server\share\M1ND\files.md`;
  const output = [
    String.raw`A                    C:\Users\ana\M1ND\rules.md`,
    `A    O               ${notes}`,
    `     O   I           ${share}`,
    '',
  ].join('\r\n');
  assert.deepEqual(parseAttrib(output), { total: 3, online: 2, files: [notes, share] });
  assert.deepEqual(parseAttrib(''), { total: 0, online: 0, files: [] });
});

test('while the Opening shows the engine brings the files itself, a few at a time, and the install goes on without anyone doing anything', async context => {
  let active = 0, most = 0;
  const brought = [];
  const fetchFile = async file => {
    active += 1; most = Math.max(most, active);
    await new Promise(resolve => setTimeout(resolve, 120));
    brought.push(path.basename(file));
    await rename(file, path.join(path.dirname(file), path.basename(file).replace('online-', 'here-')));
    active -= 1;
  };
  const world = await engineWorld(context, { sessionOptions: installing('en', { cloudFiles: standIn(), fetchFile }) });
  const folder = await folderWith(world, { here: 2, online: 10 });
  assert.ok((await world.session.answer({ mindPath: folder })).opening);
  let step = await world.session.getStep();
  for (let waited = 0; step.opening && waited < 100; waited += 1) { await new Promise(resolve => setTimeout(resolve, 30)); step = await world.session.getStep(); }
  assert.equal(step.opening, undefined, 'every file arrived');
  assert.equal(step.id, 'service');
  assert.equal(brought.length, 10);
  assert.ok(most > 1 && most <= 4, 'four at a time at most: ' + most);
});

test('a file that cannot be read is tried once; the screen keeps waiting and Cancel leaves', async context => {
  const tried = [];
  const fetchFile = async file => { tried.push(path.basename(file)); throw new Error('offline'); };
  const world = await engineWorld(context, { sessionOptions: installing('en', { cloudFiles: standIn(), fetchFile }) });
  const folder = await folderWith(world, { here: 1, online: 3 });
  await world.session.answer({ mindPath: folder });
  for (let index = 0; index < 8; index += 1) { await new Promise(resolve => setTimeout(resolve, 30)); assert.ok((await world.session.getStep()).opening); }
  assert.deepEqual(tried.sort(), ['online-0.md', 'online-1.md', 'online-2.md']);
  assert.equal((await world.session.back()).opening, undefined);
});

test('on Windows the default runner counts the files of a folder and reports none online for local files', { skip: process.platform !== 'win32' }, async context => {
  const world = await engineWorld(context);
  await folderWith(world, { here: 3, online: 0 });
  assert.deepEqual(await windowsCloudFiles({ directory: world.folders.empty }), { total: 3, online: 0, files: [] });
});

for (const language of ['en', 'es']) {
  const words = BOARD[language];

  test(`1-2 the wizard shows the Opening screen from the engine's figures and follows them (${language})`, async context => {
    const world = await engineWorld(context, { sessionOptions: installing(language, { cloudFiles: standIn() }) });
    const folder = await folderWith(world, { here: 12, online: 136 });
    const wizard = await connectWizard(context, world);
    const { document } = wizard;
    document.getElementById('mind-path').value = folder;
    await fire(document.getElementById('mind-path'));
    await submit(document); // Continue: the Additionals
    const install = submit(document); // Install: the engine holds the folder
    for (let waited = 0; !document.querySelector('.opening') && waited < 40; waited += 1) await new Promise(resolve => setTimeout(resolve, 50));
    const opening = document.querySelector('.opening');
    assert.ok(opening, 'the Opening screen');
    assert.equal(document.getElementById('step-card').dataset.screen, 'opening');
    assert.equal(opening.querySelector('h2').textContent, words.downloading);
    assert.equal(opening.querySelectorAll('p')[0].textContent, words.files);
    assert.deepEqual([opening.querySelector('.sync-bar').value, opening.querySelector('.sync-bar').max], [12, 148]);
    assert.equal(opening.querySelector('.opening-path').textContent, folder);
    assert.deepEqual([document.getElementById('back-button').hidden, document.getElementById('back-button').textContent], [false, words.cancel]);
    assert.equal(document.getElementById('continue-button').hidden, true);
    // The files arrive: the figures move, then the install goes on and finishes.
    await arrive(folder, 36);
    for (let waited = 0; document.querySelector('.opening')?.querySelector('.sync-bar').value !== 48 && waited < 40; waited += 1) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(document.querySelector('.opening')?.querySelectorAll('p')[0].textContent, words.files.replace('12', '48'));
    await arrive(folder, 100);
    await install;
    assert.equal(wizard.calls.some(call => call.route === 'install'), true, 'the install started when the last file was here');
    assert.equal(document.getElementById('step-title').textContent, words.running);
  });

  test(`1-2 Cancel on the Opening screen goes back to the folder screen (${language})`, async context => {
    const world = await engineWorld(context, { sessionOptions: installing(language, { cloudFiles: standIn() }) });
    const folder = await folderWith(world, { here: 1, online: 2 });
    const wizard = await connectWizard(context, world);
    const { document } = wizard;
    document.getElementById('mind-path').value = folder;
    await fire(document.getElementById('mind-path'));
    await submit(document);
    const install = submit(document);
    for (let waited = 0; !document.querySelector('.opening') && waited < 40; waited += 1) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(document.querySelector('.opening'));
    await fire(document.getElementById('back-button'), 'click');
    await install;
    assert.equal(document.querySelector('.opening'), null);
    assert.equal(document.getElementById('step-title').textContent, words.location);
    assert.equal(text(document, '.step-count'), words.step1, 'the folder screen, not the Additionals');
    assert.equal(document.getElementById('mind-path').value, folder);
    assert.equal(wizard.calls.some(call => call.route === 'install'), false);
    assert.equal(wizard.calls.filter(call => call.route === 'back').length, 1);
  });
}

test('the record of the Additionals is kept where the service can read it on its first start', async context => {
  const world = await engineWorld(context);
  await world.session.answer({ mindPath: world.mindPath, modules: ['security', 'copy'], lyra: true, share: true });
  const file = path.join(world.session.localDirectory(), 'additionals.json');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { format: 'onem1nd-additionals-v1', machine: 'TESTBOX', status: 'recorded-only', knowledge: ['security', 'copy'], ollama: true, lyra: true, share: true });
  assert.equal(path.dirname(file), world.session.localDirectory(), 'beside setup-draft.json, outside the M1ND');
  assert.equal(path.relative(world.mindPath, file).startsWith('..'), true);
  // Everything off is recorded as nothing chosen.
  const off = await engineWorld(context);
  await off.session.answer({ mindPath: off.mindPath, modules: [], lyra: false, ollama: false, share: false });
  assert.deepEqual(JSON.parse(await readFile(path.join(off.session.localDirectory(), 'additionals.json'), 'utf8')), { format: 'onem1nd-additionals-v1', machine: 'TESTBOX', status: 'recorded-only', knowledge: [], ollama: false, lyra: false, share: false });
  // The defaults, when the person goes through without touching them.
  const plain = await engineWorld(context);
  await plain.session.answer({ mindPath: plain.mindPath });
  const record = JSON.parse(await readFile(path.join(plain.session.localDirectory(), 'additionals.json'), 'utf8'));
  assert.deepEqual([record.knowledge, record.ollama, record.lyra, record.share], [['security', 'design', 'copy', 'product'], false, false, false]);
});
