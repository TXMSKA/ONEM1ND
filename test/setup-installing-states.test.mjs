import assert from 'node:assert/strict';
import test from 'node:test';
import { BOARD, connectWizard, engineWorld, fire, openWizard, submit, text } from './setup-wizard-fixture.mjs';

// Board rows 1-4a to 1-4f (.work\board\frames\dev-r1.mjs:110-134): the installing screens. Each is reached from a stated progress or error value:
// the progress rows and the sync counts the engine reports, a file that already exists, a service that did not start, a finished
// install, and an app that did not open. The values of 1-4a and 1-4b are stated (the engine's own counting is tested in setup-progress);
// 1-4c to 1-4f come out of the real setup session and wizard server.

const stoppedService = async () => { throw new Error('The service did not start.'); };
const runningService = async () => ({ viewerUrl: 'http://127.0.0.1:9/gui/viewer' });
const installOptions = (serviceStart, language) => ({ language, serviceSetup: true, serviceDryRun: false, serviceStart,
  serviceRunner: async () => assert.fail('No login registration'), serviceQuery: async () => assert.fail('No login query') });

async function uiFor(context, language) {
  const wizard = await connectWizard(context, await engineWorld(context, { sessionOptions: { language } }));
  return (await (await wizard.call('step')).json()).data.ui;
}
// The step the engine sends while it installs, from stated rows: [state, seconds, sync].
function installing(language, ui, rows, extra = {}) {
  const ids = ['folder', 'registration', 'start', 'open'];
  const labels = BOARD[language].rows;
  return { id: 'service', number: 2, total: 2, language, title: BOARD[language].installing, description: '', fields: [], values: {}, done: false, result: null, back: false, busy: true,
    action: BOARD[language].retry, languages: [], preview: { conflicts: [] }, failure: null, ui,
    progress: rows.map(([state, seconds, sync], index) => ({ id: ids[index], label: labels[index], state, elapsedSeconds: seconds ?? null, ...(sync ? { sync } : {}) })), ...extra };
}
const listed = (document) => document.getElementById('fields').children[0].children.map(item => ({ state: item.className.replace('progress-row ', ''), copy: item.textContent }));
// Runs the wizard on a busy step and reads the page once while it waits for the next read of the step, which ends the wait.
async function whileInstalling(step, language, ended = {}) {
  const holder = {};
  let seen = null, reads = 0;
  await openWizard(step, {
    step: async () => {
      if (++reads === 1) return { data: step };
      seen ??= { document: holder.document, title: holder.document.getElementById('step-title').textContent, screen: holder.document.getElementById('step-card').dataset.screen,
        rows: listed(holder.document), fields: holder.document.getElementById('fields'), opening: holder.document.getElementById('fields').querySelector('.opening'), continueHidden: holder.document.getElementById('continue-button').hidden,
        back: { hidden: holder.document.getElementById('back-button').hidden, text: holder.document.getElementById('back-button').textContent } };
      return { data: { ...step, busy: false, ...ended } };
    },
  }, { holder });
  assert.ok(seen, `the page was read while installing (${language})`);
  return seen;
}

for (const language of ['en', 'es']) {
  const words = BOARD[language];

  test(`1-2 opening (${language}): files downloading from OneDrive, the count, the bar, the folder and Cancel`, async context => {
    const ui = await uiFor(context, language);
    const step = installing(language, ui, [], { opening: { done: 12, total: 148, path: 'C:\\Users\\ana\\ONEM1ND' } });
    const seen = await whileInstalling(step, language, { opening: undefined });
    assert.equal(seen.screen, 'opening');
    const opening = seen.opening;
    assert.equal(opening.querySelector('h2').textContent, words.downloading);
    assert.equal(opening.querySelectorAll('p')[0].textContent, words.files);
    assert.deepEqual([opening.querySelector('.sync-bar').value, opening.querySelector('.sync-bar').max], [12, 148]);
    assert.equal(opening.querySelector('.opening-path').textContent, 'C:\\Users\\ana\\ONEM1ND');
    assert.deepEqual([seen.back.hidden, seen.back.text], [false, words.cancel]);
    assert.equal(seen.continueHidden, true);
  });

  test(`1-4a installing (${language}): two steps done, the service starting with its bar at the first fifth, the last waiting`, async context => {
    const ui = await uiFor(context, language);
    const step = installing(language, ui, [['done', 1], ['done', 1], ['busy', 1, { phase: 'preparing', done: 0, total: null, detail: words.preparing }], ['todo']]);
    const seen = await whileInstalling(step, language);
    assert.equal(seen.title, words.installing);
    assert.equal(seen.screen, 'installing', 'no step count: the installing screens carry none');
    assert.deepEqual(seen.rows.map(row => row.state), ['done', 'done', 'busy', 'todo']);
    assert.ok(seen.rows.every((row, index) => row.copy.startsWith(words.rows[index])), 'the four steps are the board\'s');
    assert.equal(seen.rows[0].copy, `${words.rows[0]}1 s`);
    assert.equal(seen.rows[2].copy, `${words.rows[2]}1 s${words.preparing}`);
    const bar = seen.fields.querySelector('.sync-bar');
    assert.equal(bar.value, undefined, 'without a count the bar is not filled by a number (it shows its first fifth)');
    assert.equal(seen.fields.querySelectorAll('.sync-bar').length, 1, 'only the running row has a bar');
    assert.equal(seen.continueHidden, true, 'no action while it installs');
  });

  test(`1-4b writing the files (${language}): the bar follows files published out of the total, in the board's words`, async context => {
    const ui = await uiFor(context, language);
    const step = installing(language, ui, [['done', 1], ['done', 1], ['busy', 2, { phase: 'publishing', done: 1, total: 2, detail: 'engine words' }], ['todo']]);
    const seen = await whileInstalling(step, language);
    const bar = seen.fields.querySelector('.sync-bar');
    assert.deepEqual([bar.value, bar.max], [1, 2]);
    assert.equal(seen.fields.querySelector('.sync-detail').textContent, words.publishing, 'the board sentence, not the engine one');
    assert.equal(seen.rows[2].copy, `${words.rows[2]}2 s${words.publishing}`);
    // While files are still being prepared the engine's own sentence shows, with its count.
    const staging = installing(language, ui, [['done', 1], ['done', 1], ['busy', 3, { phase: 'staging', done: 5, total: 10, detail: 'Preparing files for synchronization: 5 of about 10.' }], ['todo']]);
    const during = await whileInstalling(staging, language);
    assert.equal(during.fields.querySelector('.sync-detail').textContent, 'Preparing files for synchronization: 5 of about 10.');
    assert.deepEqual([during.fields.querySelector('.sync-bar').value, during.fields.querySelector('.sync-bar').max], [5, 10]);
  });

  test(`1-4c a file already exists (${language}): the path, the sentence, Keep existing or Replace, and Continue only once chosen`, async context => {
    const world = await engineWorld(context, { sessionOptions: installOptions(runningService, language) });
    await world.session.answer({ mindPath: world.folders.exists, changeFolder: true });
    const step = await world.session.answer({ mindPath: world.folders.exists });
    const conflict = step.preview.conflicts.find(item => item.path === path_(world.folders.exists, 'rules.md'));
    assert.equal(conflict.headline, words.exists, 'the engine words the conflict as the board does');
    assert.deepEqual(step.progress.map(row => row.state), ['todo', 'todo', 'todo', 'todo']);
    assert.deepEqual(step.progress.map(row => row.label), words.rows, 'the four steps are the board\'s');
    const wizard = await connectWizard(context, world);
    const { document } = wizard;
    assert.equal(document.getElementById('step-title').textContent, words.installing);
    assert.deepEqual(listed(document).map(row => row.state), ['todo', 'todo', 'todo', 'todo']);
    const card = document.querySelector('.conflict-card');
    assert.equal(card.querySelector('legend').textContent, conflict.path);
    assert.equal(card.querySelector('p').textContent, words.exists);
    assert.deepEqual(card.querySelectorAll('span').map(item => item.textContent), [words.keep, words.replace]);
    assert.equal(wizard.calls.some(call => call.route === 'install'), false, 'nothing starts before a choice');
    const button = document.getElementById('continue-button');
    assert.equal(button.textContent, words.continue);
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, true, 'Continue is off until the file has a choice');
    assert.equal(button.dataset.permanentDisabled, 'true');
    const [keep] = card.querySelectorAll('input');
    keep.checked = true; fire(keep);
    assert.equal(button.disabled, false);
    await submit(document);
    const install = wizard.calls.find(call => call.route === 'install');
    assert.deepEqual(install.body, { confirm: true, conflicts: { [conflict.path]: 'keep' } });
  });

  test(`1-4d the service did not start (${language}): its step fails, the card says what happens next, and Retry is offered`, async context => {
    const world = await engineWorld(context, { sessionOptions: installOptions(stoppedService, language) });
    await world.session.answer({ mindPath: world.mindPath });
    await world.session.answer({ confirm: true });
    assert.equal((await world.session.install()).completed, false);
    const failed = await world.session.getStep();
    assert.deepEqual(failed.failure.card, { title: words.serviceFailed, detail: words.serviceFailedDetail });
    assert.deepEqual(failed.progress.map(row => row.state), ['done', 'done', 'fail', 'todo']);
    const wizard = await connectWizard(context, world);
    const { document } = wizard;
    assert.deepEqual(listed(document).map(row => row.state), ['done', 'done', 'fail', 'todo']);
    assert.equal(text(document, '.setup-failure strong'), words.serviceFailed);
    assert.equal(text(document, '.setup-failure p'), words.serviceFailedDetail);
    assert.equal(document.querySelector('.setup-failure').getAttribute('role'), 'alert');
    assert.equal(document.getElementById('continue-button').textContent, words.retry);
    assert.equal(document.getElementById('continue-button').hidden, false);
    assert.equal(document.getElementById('continue-button').disabled, false);
    assert.equal(document.getElementById('status-message').textContent, '', 'the raw request error is not shown above the card');
  });

  test(`1-4e installed (${language}): the title, the line about another device, every step done, and the app opens by itself`, async context => {
    const opened = [];
    const world = await engineWorld(context, { sessionOptions: installOptions(runningService, language) });
    await world.session.answer({ mindPath: world.mindPath });
    await world.session.answer({ confirm: true });
    assert.equal((await world.session.install()).completed, true);
    const wizard = await connectWizard(context, world, { openCompletedViewer: async url => { opened.push(url); } });
    const { document } = wizard;
    assert.equal(document.getElementById('step-title').textContent, words.running);
    assert.equal(document.getElementById('step-description').textContent, words.addDevice);
    assert.deepEqual(listed(document).map(row => row.state), ['done', 'done', 'done', 'done']);
    assert.deepEqual(listed(document).map(row => row.copy.replace(/\d+ s$/, '')), words.rows);
    assert.equal(document.getElementById('continue-button').hidden, true, 'no action: the app opens by itself');
    assert.equal(document.querySelector('.setup-failure'), null);
    assert.equal(document.getElementById('status-message').textContent, '');
    assert.deepEqual(opened, ['http://127.0.0.1:9/gui/viewer']);
  });

  test(`1-4f the app did not open (${language}): one line above the steps, all done, and Open Map to try again`, async context => {
    let attempts = 0;
    const world = await engineWorld(context, { sessionOptions: installOptions(runningService, language) });
    await world.session.answer({ mindPath: world.mindPath });
    await world.session.answer({ confirm: true });
    assert.equal((await world.session.install()).completed, true);
    const wizard = await connectWizard(context, world, { openCompletedViewer: async () => { if (++attempts === 1) throw new Error('the browser would not start'); } });
    const { document } = wizard;
    assert.equal(document.getElementById('step-title').textContent, words.running);
    assert.deepEqual(listed(document).map(row => row.state), ['done', 'done', 'done', 'done']);
    const message = document.getElementById('status-message');
    assert.equal(message.hidden, false);
    assert.equal(message.textContent, words.notOpened, 'the board\'s words, not the failure of the request');
    assert.equal(document.getElementById('continue-button').hidden, false);
    assert.equal(document.getElementById('continue-button').textContent, words.openMap);
    await submit(document);
    assert.equal(attempts, 2, 'Open Map tries again');
    assert.equal(message.hidden, true);
  });
}

test('the service failing for a port in use keeps its own sentence and the board\'s second line', async context => {
  const world = await engineWorld(context, { sessionOptions: installOptions(async () => { throw Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:49321'), { code: 'EADDRINUSE', port: 49321 }); }, 'en') });
  await world.session.answer({ mindPath: world.mindPath });
  await world.session.answer({ confirm: true });
  await world.session.install();
  const { card } = (await world.session.getStep()).failure;
  assert.equal(card.title, 'The service did not start: port 49321 is used by another program.');
  assert.equal(card.detail, BOARD.en.serviceFailedDetail);
});

test('a page whose step has none of the new words shows the engine\'s own (older steps stay readable)', async () => {
  const step = { id: 'service', number: 2, total: 2, language: 'en', title: 'Installing', description: '', fields: [], values: {}, busy: false, action: 'Retry', languages: [], preview: { conflicts: [] },
    failure: { headline: 'Stopped', body: 'Try again.' }, ui: { documentTitle: 'x', stepOfTwo: 'Step {step} of 2', back: 'Back', progressFail: 'Failed' },
    progress: [{ id: 'start', label: 'Starting the service', state: 'fail', elapsedSeconds: 1 }] };
  const { document } = await openWizard(step, {});
  assert.equal(text(document, '.setup-failure strong'), 'Stopped');
  assert.equal(text(document, '.setup-failure p'), 'Try again.');
});

function path_(folder, name) { return `${folder}${folder.endsWith('\\') || folder.endsWith('/') ? '' : process.platform === 'win32' ? '\\' : '/'}${name}`; }
