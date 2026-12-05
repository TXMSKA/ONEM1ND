import assert from 'node:assert/strict';
import test from 'node:test';
import { BOARD, connectWizard, engineWorld, fire, text, tick } from './setup-wizard-fixture.mjs';

// Board rows 1-1a to 1-1h (.work\board\frames\dev-r1.mjs:85-92): the eight states of step 1, "Install location". Each test names its input,
// reaches the state through the real setup session and wizard server, and reads the words off the wizard's own client in both languages.

const review = async (wizard, folder) => {
  wizard.document.getElementById('mind-path').value = folder;
  await fire(wizard.document.getElementById('mind-path'));
};
const card = (document) => ({ title: text(document, '.o-sn1'), detail: text(document, '.o-sn2'), kind: document.getElementById('folder-state')?.dataset.kind });
const blocked = (document) => document.getElementById('continue-button').disabled;

for (const language of ['en', 'es']) {
  const words = BOARD[language];

  test(`1-1a created (${language}): a folder that does not exist yet says it will be created`, async context => {
    const world = await engineWorld(context, { sessionOptions: { language } });
    const wizard = await connectWizard(context, world);
    const { document } = wizard;
    // The first screen of the installer: the title, "Step 1 of 2", the folder, Browse and Continue, no subtitle and no Relay+ note.
    assert.equal(text(document, '.step-count'), words.step1);
    assert.equal(document.getElementById('step-title').textContent, words.location);
    assert.equal(document.getElementById('step-description').hidden, true);
    assert.equal(text(document, '.folder-field'), `${words.folder}${words.browse}`);
    await review(wizard, world.folders.missing);
    assert.deepEqual(card(document), { title: words.created, detail: null, kind: 'missing' });
    assert.equal(document.getElementById('continue-button').textContent, words.continue);
    assert.equal(blocked(document), false);
    assert.equal(document.querySelector('.relay-plus-notice'), null);
    assert.equal(document.getElementById('desktop-shortcut'), null, 'the shortcut is chosen on the next screen');
  });

  test(`1-1b filled (${language}): a folder that exists and holds no M1ND says the M1ND will be created in it`, async context => {
    const world = await engineWorld(context, { sessionOptions: { language } });
    const wizard = await connectWizard(context, world);
    await review(wizard, world.folders.empty);
    assert.deepEqual(card(wizard.document), { title: words.filled, detail: null, kind: 'empty' });
    assert.equal(blocked(wizard.document), false);
  });

  test(`1-1c join (${language}): a folder that holds this version of the M1ND says this computer will join it`, async context => {
    const world = await engineWorld(context, { sessionOptions: { language } });
    const wizard = await connectWizard(context, world);
    await review(wizard, world.folders.same);
    assert.deepEqual(card(wizard.document), { title: words.join, detail: null, kind: 'join' });
    assert.equal(blocked(wizard.document), false);
  });

  test(`1-1d refused (${language}): a folder that holds another version is refused, with no offer to migrate`, async context => {
    const world = await engineWorld(context, { sessionOptions: { language } });
    const wizard = await connectWizard(context, world);
    await review(wizard, world.folders.other);
    assert.deepEqual(card(wizard.document), { title: words.refused, detail: null, kind: 'older' });
    assert.equal(blocked(wizard.document), true, 'Continue is off');
    assert.equal(wizard.document.getElementById('continue-button').dataset.permanentDisabled, 'true');
    assert.equal(wizard.document.getElementById('migrate-legacy'), null);
    assert.equal(wizard.document.querySelector('.nx-input').className, 'nx-input', 'the path is not marked: the folder is fine, its version is not');
  });

  test(`1-1e not valid (${language}): a path the installer cannot use is refused with its cause and the path marked`, async context => {
    const world = await engineWorld(context, { sessionOptions: { language } });
    const wizard = await connectWizard(context, world);
    await review(wizard, world.folders.unusable); // a filesystem root cannot hold the M1ND
    assert.deepEqual(card(wizard.document), { title: words.invalid, detail: words.invalidDetail, kind: 'invalid' });
    assert.equal(wizard.document.querySelector('.nx-input').className, 'nx-input bad');
    assert.equal(wizard.document.getElementById('mind-path').getAttribute('aria-invalid'), 'true');
    assert.equal(blocked(wizard.document), true);
    // A usable path clears it.
    await review(wizard, world.folders.missing);
    assert.equal(card(wizard.document).title, words.created);
    assert.equal(blocked(wizard.document), false);
  });

  test(`1-1f choosing (${language}): while the folder picker is open Browse shows the spinner and waits`, async context => {
    const world = await engineWorld(context, { sessionOptions: { language } });
    let release = () => {};
    const held = new Promise(resolve => { release = resolve; });
    const wizard = await connectWizard(context, world, { browseFolder: async () => { await held; return world.folders.empty; } });
    const { document } = wizard;
    const browse = document.getElementById('browse-folder');
    assert.equal(browse.textContent, words.browse);
    assert.equal(browse.querySelector('.button-spinner'), null);
    const click = fire(browse, 'click');
    await tick(20);
    assert.ok(browse.querySelector('.button-spinner'), 'the spinner is in the Browse button');
    assert.equal(browse.disabled, true);
    assert.equal(browse.textContent, words.browse);
    assert.equal(card(document).title, words.created, 'the card below stays as it was');
    release();
    await click;
    assert.equal(document.getElementById('browse-folder').querySelector('.button-spinner'), null);
    assert.equal(document.getElementById('mind-path').value, world.folders.empty, 'the chosen folder is reviewed');
    assert.equal(card(document).title, words.filled);
  });

  test(`1-1g picker failed (${language}): a picker that cannot open says so above the folder and the typed path stays`, async context => {
    const world = await engineWorld(context, { sessionOptions: { language } });
    const wizard = await connectWizard(context, world, { browseFolder: async () => { throw Object.assign(new Error('no picker'), { code: 'browse_unavailable' }); } });
    const { document } = wizard;
    await fire(document.getElementById('browse-folder'), 'click');
    const message = document.getElementById('status-message');
    assert.equal(message.hidden, false);
    assert.equal(message.textContent, words.picker);
    assert.equal(document.getElementById('mind-path').value, world.mindPath, 'the typed path stays');
    assert.equal(card(document).title, words.created, 'the folder card is still there');
    assert.equal(blocked(document), false);
  });

  test(`1-1h Relay+ note (${language}): the note shows when the installation was started for Relay+, and only then`, async context => {
    const plain = await connectWizard(context, await engineWorld(context, { sessionOptions: { language } }));
    assert.equal((await plain.call('step')).status, 200);
    assert.equal(plain.document.querySelector('.relay-plus-notice'), null);
    const world = await engineWorld(context, { sessionOptions: { language, originKind: 'relay-plus' } });
    const wizard = await connectWizard(context, world);
    const note = wizard.document.querySelector('.relay-plus-notice');
    assert.equal(note.tag, 'p');
    assert.equal(note.textContent, words.relay);
    assert.equal(card(wizard.document).title, words.created, 'the note sits below the folder card');
    const fields = wizard.document.getElementById('fields');
    assert.equal(fields.children.at(-1), note);
  });
}

test('the engine gives the board its two lines for the one state that needs a cause, and one line for the others', async context => {
  const world = await engineWorld(context);
  const { session, folders } = world;
  const created = await session.getStep();
  assert.deepEqual(created.folderState.card, { title: BOARD.en.created });
  assert.equal(created.relayNote, false);
  assert.equal(created.blocked, false);
  for (const [folder, kind, title, blockedState] of [[folders.empty, 'empty', BOARD.en.filled, false], [folders.same, 'join', BOARD.en.join, false], [folders.other, 'older', BOARD.en.refused, true]]) {
    const step = await session.answer({ mindPath: folder, changeFolder: true });
    assert.equal(step.folderState.kind, kind);
    assert.deepEqual(step.folderState.card, { title });
    assert.equal(step.blocked === true, blockedState);
  }
  const invalid = await session.answer({ mindPath: folders.unusable, changeFolder: true });
  assert.deepEqual(invalid.folderState.card, { title: BOARD.en.invalid, detail: BOARD.en.invalidDetail });
  // The older words of the same states stay on the step for callers that read them.
  assert.equal(invalid.folderState.body, 'Choose an accessible folder without symbolic links.');
});

test('a blocked folder is not accepted when Continue is pressed with an unreviewed path, and an accepted one moves on without a request to install', async context => {
  const world = await engineWorld(context);
  const wizard = await connectWizard(context, world);
  const { document } = wizard;
  document.getElementById('mind-path').value = world.folders.other; // typed, not reviewed yet (no change event)
  await document.getElementById('step-form').listeners.get('submit')[0]({ preventDefault() {} });
  assert.equal(text(document, '.o-sn1'), BOARD.en.refused);
  assert.equal(document.getElementById('step-title').textContent, BOARD.en.location, 'it stays on the folder screen');
  assert.equal(wizard.calls.some(call => call.route === 'install'), false);
  document.getElementById('mind-path').value = world.folders.empty;
  await document.getElementById('step-form').listeners.get('submit')[0]({ preventDefault() {} });
  assert.equal(document.getElementById('step-title').textContent, BOARD.en.additionals);
  assert.equal(wizard.calls.some(call => call.route === 'install'), false);
});
