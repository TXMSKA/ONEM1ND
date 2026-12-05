// Package P12, Settings > Agents > Local models: the seven row states of frames 2-4a..c (recommended, too large, downloading, paused,
// installed, failed, and a plain download), the hint with this computer's memory, the search, and the scroll at twenty rows, in
// English and Spanish. Words and sizes: .work/board/frames/dev-r2.mjs:70-92.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CATALOGUE, createStandIn } from './agents-standin.mjs';
import { mount } from './agents-harness.mjs';

const WORDS = {
  en: { group: 'Local models', search: 'Search', recommended: 'Recommended', large: 'Too large', installed: 'Installed', failed: 'Failed', download: 'Download', pause: 'Pause', resume: 'Resume', remove: 'Remove', retry: 'Retry',
    hint: count => `This computer: 32 GB memory, 8 GB graphics memory. ${count}.`, models: count => `${count} models`, one: '1 model', none: 'No matches.', size: '4.7 GB', two: '2.0 GB' },
  es: { group: 'Modelos locales', search: 'Buscar', recommended: 'Recomendado', large: 'Muy grande', installed: 'Instalado', failed: 'Falló', download: 'Descargar', pause: 'Pausar', resume: 'Reanudar', remove: 'Quitar', retry: 'Reintentar',
    hint: count => `Esta computadora: 32 GB de memoria, 8 GB de video. ${count}.`, models: count => `${count} modelos`, one: '1 modelo', none: 'Sin resultados.', size: '4,7 GB', two: '2,0 GB' },
};
const on = (models, extra = {}) => createStandIn({ local: { lyra: { found: true, state: 'on' }, ollama: { found: true, state: 'on' } }, models, ...extra });
async function open(language, stand) { const screen = mount({ language, stand }); screen.draw(); await screen.settle(); return screen; }
const box = screen => screen.group('local-models').querySelector('[data-model-list]');
// A row as the person reads it.
const rows = screen => box(screen).querySelectorAll('.nx-row').map(row => {
  const [, name, end] = row.children;
  return { id: row.getAttribute('data-model'), state: row.getAttribute('data-model-state'), name: name.children[0].textContent, size: name.children[1].textContent,
    tags: end.children.filter(node => /\bnx-tag\b/.test(node.className)).map(node => [node.textContent, / mute$| error$/.exec(node.className)?.[0]?.trim() ?? '']),
    buttons: end.querySelectorAll('button').map(node => node.textContent), nodes: end.querySelectorAll('button'),
    percent: end.children.find(node => /\bnx-pct\b/.test(node.className))?.textContent ?? null, bar: end.querySelector('.nx-prog')?.children[0]?.style.width ?? null, row };
});
const by = (screen, id) => rows(screen).find(row => row.id === id);

for (const language of ['en', 'es']) {
  const w = WORDS[language];

  test(`${language}: 2-4a, few: the group, the search, the hint, a recommended and an installed model`, async () => {
    const screen = await open(language, on([CATALOGUE[0], CATALOGUE[4]]));
    const group = screen.group('local-models');
    assert.equal(group.querySelector('h3').textContent, w.group);
    const search = group.querySelector('.nx-search');
    assert.equal(search.querySelector('input').getAttribute('placeholder'), w.search);
    assert.equal(search.querySelector('input').getAttribute('type'), 'search');
    assert.equal(group.querySelector('[data-models-hint]').textContent, w.hint(2 === 1 ? w.one : w.models(2)));
    const list = rows(screen);
    assert.deepEqual(list.map(row => [row.name, row.size, row.tags, row.buttons]), [
      ['Qwen 2.5 7B', w.size, [[w.recommended, '']], [w.download]],
      ['Llama 3.2 3B', w.two, [[w.installed, '']], [w.remove]],
    ]);
    assert.equal(box(screen).className.includes('scrolls'), false, 'two rows do not scroll');
  });

  test(`${language}: 2-4b, some: recommended, too large, downloading, paused, installed and failed, each with its words and button`, async () => {
    const screen = await open(language, on(CATALOGUE.slice(0, 6)));
    assert.equal(screen.group('local-models').querySelector('[data-models-hint]').textContent, w.hint(w.models(6)));
    const list = rows(screen);
    assert.deepEqual(list.map(row => row.state), ['recommended', 'large', 'downloading', 'paused', 'installed', 'failed']);
    assert.deepEqual(list.map(row => [row.tags, row.buttons, row.percent]), [
      [[[w.recommended, '']], [w.download], null],
      [[[w.large, 'mute']], [], null],
      [[], [w.pause], '62%'],
      [[], [w.resume], '28%'],
      [[[w.installed, '']], [w.remove], null],
      [[[w.failed, 'error']], [w.retry], null],
    ]);
    assert.deepEqual(list.slice(2, 4).map(row => row.bar), ['62%', '28%'], 'the bar is as long as the percent');
    assert.deepEqual(list.map(row => row.size), [w.size, language === 'es' ? '43 GB' : '43 GB', language === 'es' ? '8,1 GB' : '8.1 GB', '14 GB', w.two, language === 'es' ? '9,1 GB' : '9.1 GB'], 'under ten one decimal, from ten whole');
    // The seventh state: a model with nothing said about it has only Download.
    const plain = await open(language, on([CATALOGUE[8]]));
    assert.deepEqual(rows(plain).map(row => [row.state, row.tags, row.buttons]), [['get', [], [w.download]]]);
  });

  test(`${language}: 2-4c, many: twenty models scroll in a box of 660 px with the 4 px mark`, async () => {
    const screen = await open(language, on(CATALOGUE));
    assert.equal(rows(screen).length, 20);
    assert.equal(screen.group('local-models').querySelector('[data-models-hint]').textContent, w.hint(w.models(20)));
    assert.match(box(screen).className, /\bscrolls\b/);
    assert.match(box(screen).className, /\bnx-models\b/);
    const css = readFileSync(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
    assert.match(css, /\.nx-box\.nx-models\.scrolls \{[^}]*max-height: 660px;[^}]*overflow-y: auto/);
    assert.match(css, /\.nx-models::-webkit-scrollbar-track \{[^}]*4px 100%/, 'the 4 px mark of the list');
    // Fourteen rows fit (14 x 47 px = 658 px); the fifteenth makes the box scroll.
    for (const [count, scrolls] of [[14, false], [15, true]]) {
      const some = await open(language, on(CATALOGUE.slice(0, count)));
      assert.equal(/\bscrolls\b/.test(box(some).className), scrolls, `${count} rows`);
    }
  });

  test(`${language}: the search asks for the matches, keeps its caret, and says so when nothing matches`, async () => {
    const stand = on(CATALOGUE);
    const screen = await open(language, stand);
    const field = screen.group('local-models').querySelector('.nx-search').querySelector('input');
    assert.equal(field.getAttribute('data-keep'), 'settings|models-search', 'the shell keeps what is typed in the search');
    screen.type(field, 'qwen');
    assert.equal(rows(screen).length, 20, 'nothing is asked at once: the answer is waited for');
    screen.timers.advance(200);
    await screen.flush();
    assert.deepEqual(stand.seen.filter(item => item.path === '/settings/local-models').at(-1), { method: 'GET', path: '/settings/local-models', body: undefined });
    assert.deepEqual(rows(screen).map(row => row.name), ['Qwen 2.5 7B', 'Qwen 2.5 Coder 7B', 'Qwen 3 8B', 'Qwen 2.5 32B']);
    assert.equal(screen.group('local-models').querySelector('[data-models-hint]').textContent, w.hint(w.models(4)));
    assert.equal(field.isConnected, true, 'the field is the same one: the rows and the hint were drawn in place');
    assert.equal(field.value, 'qwen');
    assert.equal(/\bscrolls\b/.test(box(screen).className), false, 'four rows do not scroll');
    screen.type(field, 'zzz');
    screen.timers.advance(200);
    await screen.flush();
    assert.equal(box(screen).children[0].textContent, w.none);
    assert.equal(screen.group('local-models').querySelector('[data-models-hint]').textContent, w.hint(w.models(0)));
  });

  test(`${language}: each button calls its route: Download, Pause, Resume, Remove and Retry`, async () => {
    const stand = on(CATALOGUE.slice(0, 6));
    const screen = await open(language, stand);
    const press = async (id, label) => { screen.click(by(screen, id).nodes.find(node => node.textContent === label)); await screen.flush(); return stand.seen.at(-1); };
    assert.deepEqual(await press('qwen-2-5-7b', w.download), { method: 'POST', path: '/settings/local-models/qwen-2-5-7b/download', body: { machine: 'DESKTOP' } });
    assert.equal(by(screen, 'qwen-2-5-7b').state, 'downloading', 'the row follows the answer');
    assert.deepEqual(await press('gemma-3-12b', w.pause), { method: 'POST', path: '/settings/local-models/gemma-3-12b/pause', body: { machine: 'DESKTOP' } });
    assert.equal(by(screen, 'gemma-3-12b').state, 'paused');
    assert.deepEqual(await press('mistral-small', w.resume), { method: 'POST', path: '/settings/local-models/mistral-small/resume', body: { machine: 'DESKTOP' } });
    assert.deepEqual(await press('llama-3-2-3b', w.remove), { method: 'DELETE', path: '/settings/local-models/llama-3-2-3b', body: { machine: 'DESKTOP' } });
    assert.equal(by(screen, 'llama-3-2-3b').state, 'get', 'removed: it can be downloaded again');
    assert.deepEqual(await press('phi-4-14b', w.retry), { method: 'POST', path: '/settings/local-models/phi-4-14b/download', body: { machine: 'DESKTOP' } });
  });
}

test('a download is read again every two seconds while the list is on the page, and no longer once it is not', async () => {
  const stand = on(CATALOGUE.slice(0, 3));
  const screen = await open('en', stand);
  const reads = () => stand.seen.filter(item => item.method === 'GET' && item.path === '/settings/local-models').length;
  const before = reads();
  assert.equal(screen.timers.pending, 1, 'a read is waiting for its turn');
  stand.state.models.find(model => model.id === 'gemma-3-12b').percent = 80;
  screen.timers.advance(2000);
  await screen.flush();
  assert.equal(reads(), before + 1);
  assert.equal(by(screen, 'gemma-3-12b').percent, '80%', 'the bar moved in place');
  assert.equal(screen.timers.pending, 1, 'and it keeps reading while something downloads');
  // The tab is left: the list is not on the page, the next turn reads nothing and asks for no other.
  screen.panel.remove();
  screen.timers.advance(2000);
  await screen.flush();
  assert.equal(reads(), before + 1);
  assert.equal(screen.timers.pending, 0);
});

test('with Ollama off there are no models to list: the group is not drawn; turning Ollama on draws it', async () => {
  const stand = createStandIn({ local: { lyra: { found: true, state: 'off' }, ollama: { found: true, state: 'off' } } });
  const screen = await open('en', stand);
  assert.equal(screen.group('local-models'), null);
  screen.click(screen.rows('local')[1].buttonNode);
  await screen.flush();
  assert.ok(screen.group('local-models'));
  assert.equal(rows(screen).length, 20);
});

test('a computer that reports no graphics memory leaves that part of the hint out', async () => {
  const stand = on(CATALOGUE.slice(0, 3), { computer: { memoryBytes: 16 * 2 ** 30, graphicsMemoryBytes: 0 } });
  const screen = await open('en', stand);
  assert.equal(screen.group('local-models').querySelector('[data-models-hint]').textContent, 'This computer: 16 GB memory. 3 models.');
  const one = await open('es', on(CATALOGUE.slice(0, 1)));
  assert.equal(one.group('local-models').querySelector('[data-models-hint]').textContent, 'Esta computadora: 32 GB de memoria, 8 GB de video. 1 modelo.');
});

test('every button of the list is off when the person cannot write', async () => {
  const screen = mount({ language: 'en', stand: on(CATALOGUE.slice(0, 6)), canWrite: false });
  screen.draw(); await screen.settle();
  for (const row of rows(screen)) for (const node of row.nodes) assert.equal(node.disabled, true, `${row.name}: ${node.textContent}`);
  assert.ok(rows(screen).some(row => row.nodes.length), 'there are buttons to be off');
});
