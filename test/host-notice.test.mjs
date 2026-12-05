import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { APP_USER_MODEL_ID, noticeToastXml } from '../gui/electron.mjs';
import { systemNotice } from '../gui/app/notices.mjs';
import { hostFixture } from './host-fixture.mjs';

// The notification of the computer, board 11-2a..d (dev-r11.mjs:40-43): from ONEM1ND, a title, one line, an Open button.
const NAMES = { en: { builder: 'Builder', reviewer: 'Reviewer', designer: 'Designer' }, es: { builder: 'Desarrollo', reviewer: 'Revisión', designer: 'Diseño' } };
const WORDS = {
  en: { done: 'Builder finished', failed: 'Reviewer failed', needs: 'Builder needs you', group: '3 notices from Plants', groupBody: 'Designer finished, Reviewer failed, Builder needs you.', open: 'Open' },
  es: { done: 'Desarrollo terminó', failed: 'Revisión falló', needs: 'Desarrollo necesita respuesta', group: '3 avisos de Plantas', groupBody: 'Diseño terminó, Revisión falló, Desarrollo necesita respuesta.', open: 'Abrir' },
};
const detail = { en: { done: 'The watering list is ready in Plants.', failed: 'Cursor is signed out.', needs: 'Permission to push: git push origin main' },
  es: { done: 'La lista de riego está lista en Plantas.', failed: 'Cursor no tiene sesión iniciada.', needs: 'Permiso para publicar cambios: git push origin main' } };

const item = (language, kind, who, id) => ({ id, kind, who: NAMES[language][who], project: language === 'es' ? 'Plantas' : 'Plants', detail: detail[language][kind], target: `session:${id}` });
const single = (language, kind, who) => systemNotice({}, [item(language, kind, who, `${kind}-1`)], { inFront: false, language });

for (const language of ['en', 'es']) {
  test(`the four notices carry the board's words in ${language}`, async t => {
    const host = await hostFixture(t);
    const cases = [['done', 'builder'], ['failed', 'reviewer'], ['needs', 'builder']];
    for (const [kind, who] of cases) {
      const { notice } = single(language, kind, who);
      assert.equal(await host.invoke('hivem1nd:notify', host.viewer(), notice), true);
      const shown = host.calls.notifications.at(-1);
      assert.equal(shown.options.title, WORDS[language][kind], kind);
      assert.equal(shown.options.body, detail[language][kind], kind);
      assert.match(shown.options.toastXml, new RegExp(`<action content="${WORDS[language].open}"`), 'the Open button');
      assert.match(shown.options.toastXml, new RegExp(`<text>${WORDS[language][kind]}</text><text>`), 'the title first, then one line');
      assert.equal(shown.shownCount, 1);
    }
    const items = [item(language, 'done', 'designer', 'a'), item(language, 'failed', 'reviewer', 'b'), item(language, 'needs', 'builder', 'c')];
    const { notice } = systemNotice({}, items, { inFront: false, language });
    assert.equal(notice.grouped, true);
    await host.invoke('hivem1nd:notify', host.viewer(), notice);
    const shown = host.calls.notifications.at(-1);
    assert.equal(shown.options.title, WORDS[language].group);
    assert.equal(shown.options.body, WORDS[language].groupBody);
    assert.match(shown.options.toastXml, new RegExp(`<action content="${WORDS[language].open}"`));
  });
}

test('items from different projects are grouped without a project name; more than three end with "And N more."', () => {
  const items = ['a', 'b', 'c', 'd'].map((id, index) => ({ id, kind: 'done', who: id.toUpperCase(), project: index % 2 ? 'Plants' : 'Shop' }));
  const { notice } = systemNotice({}, items, { inFront: false, language: 'en' });
  assert.equal(notice.title, '4 notices in ONEM1ND');
  assert.equal(notice.body, 'A finished, B finished, C finished. And 1 more.');
});

test('a notice from the app in front is not shown, and asks without a kind keep their words', () => {
  assert.equal(systemNotice({}, [item('en', 'done', 'builder', 'x')], { inFront: true, language: 'en' }).notice, null);
  const ask = systemNotice({}, [{ id: 'a1', who: 'Shop developer 1', what: 'Run a command', title: 'Shop developer 1', detail: 'npm run build' }], { inFront: false });
  assert.equal(ask.notice.title, 'Shop developer 1');
});

test('Open and a click send the target and bring the window back, once', async t => {
  const host = await hostFixture(t);
  const { notice } = single('en', 'needs', 'builder');
  await host.invoke('hivem1nd:notify', host.viewer(), notice);
  const shown = host.calls.notifications.at(-1), window = host.window();
  shown.emit('click');
  shown.emit('action');
  assert.deepEqual(window.sent, [['hivem1nd:notice-open', 'session:needs-1']], 'the target, once');
  assert.equal(window.shown >= 1 && window.focused >= 1, true);
  await host.invoke('hivem1nd:notify', host.viewer(), single('en', 'done', 'builder').notice);
  host.calls.notifications.at(-1).emit('action');
  assert.deepEqual(window.sent.at(-1), ['hivem1nd:notice-open', 'session:done-1'], 'the Open button sends it as well');
});

test('a second notice replaces the first', async t => {
  const host = await hostFixture(t);
  await host.invoke('hivem1nd:notify', host.viewer(), single('en', 'done', 'builder').notice);
  const [first] = host.calls.notifications;
  await host.invoke('hivem1nd:notify', host.viewer(), single('en', 'failed', 'reviewer').notice);
  assert.equal(first.closed, 1, 'the first is closed');
  assert.equal(host.calls.notifications.length, 2);
  first.emit('click');
  assert.deepEqual(host.window().sent, [], 'a replaced notice opens nothing');
});

test('a caller that is not the viewer shows nothing', async t => {
  const host = await hostFixture(t);
  await assert.rejects(async () => host.invoke('hivem1nd:notify', host.stranger(), single('en', 'done', 'builder').notice), /verified local Map/);
  assert.equal(host.calls.notifications.length, 0);
});

test('hidden mode shows no notice and no tray', async t => {
  const host = await hostFixture(t, { argv: ['--hidden'] });
  assert.equal(await host.invoke('hivem1nd:notify', host.viewer(), single('en', 'done', 'builder').notice), false);
  assert.equal(host.calls.notifications.length, 0);
  assert.equal(host.calls.trays.length, 0);
});

test('outside Windows the button is an Electron action, and the toast text is escaped', async t => {
  const host = await hostFixture(t, { platform: 'linux' });
  await host.invoke('hivem1nd:notify', host.viewer(), single('en', 'done', 'builder').notice);
  const options = host.calls.notifications.at(-1).options;
  assert.deepEqual(options.actions, [{ type: 'button', text: 'Open' }]);
  assert.equal(options.toastXml, undefined);
  assert.equal(noticeToastXml({ title: 'A & <B>', body: '"x"', action: 'Open' }).includes('<text>A &amp; &lt;B&gt;</text><text>&quot;x&quot;</text>'), true);
});

test('on Windows the app names itself with the appId of the installer configuration; elsewhere it sets none', async t => {
  const yml = await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8');
  assert.equal(yml.match(/^appId:\s*(\S+)/m)[1], APP_USER_MODEL_ID, 'electron-builder.yml and the host use the same id');
  const windows = await hostFixture(t);
  assert.deepEqual(windows.calls.userModelIds, [APP_USER_MODEL_ID]);
  const linux = await hostFixture(t, { platform: 'linux' });
  assert.deepEqual(linux.calls.userModelIds, []);
});
