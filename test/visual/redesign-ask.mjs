import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createGuiFixture } from '../gui-fixture.mjs';
import { Browser } from './chrome.mjs';
import { captureState } from './state-helpers.mjs';
import { planScenes } from './plan-cover-helpers.mjs';
import { desktopScene, pauseResponse } from './desktop-cover-helpers.mjs';

// B21a: the one ask card in every shape, the queue, the record lines and Waiting with none, one and many (board row 11, frames
// 11.12 to 11.27), at 1440x900 and 1024x768 in English and Spanish. The page talks to the GUI fixture; the asks, the tasks and the
// records it reads are answered here so each shape can be shown. Chrome runs headless and every request stays on the fixture's origin.

const AGENT = 'project:shop:executor-shop', PENDING = 'e80a0bf9-8fb4-4d64-9527-04524c9a2ecf';
const META = { requestId: 'visual', readAt: '2026-11-11T12:00:00.000Z', eventCursor: '1', sync: 'local' };
const envelope = data => ({ fulfill: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: META }) } });
const page0 = items => ({ items, total: items.length, nextCursor: null, issues: [] });
const at = minutes => new Date(Date.parse('2026-11-11T09:00:00.000Z') + minutes * 60000).toISOString();

const PLACES = [
  { id: 'i1', name: 'pricing', parent: 'C:\\Users\\you\\Web\\shop', path: 'C:\\Users\\you\\Web\\shop\\pricing', kind: 'folder', files: 214, bytes: 3250585 },
  { id: 'i2', name: 'pricing', parent: 'C:\\Users\\you\\Web\\shop-2024', path: 'C:\\Users\\you\\Web\\shop-2024\\pricing', kind: 'folder', files: 188, bytes: 3040870 },
  { id: 'i3', name: 'Invoices 2025', parent: 'C:\\Users\\you\\Documents', path: 'C:\\Users\\you\\Documents\\Invoices 2025', kind: 'folder', files: 1120, bytes: 432013312 },
  { id: 'i4', name: 'docs', parent: 'C:\\Users\\you\\Web\\shop', path: 'C:\\Users\\you\\Web\\shop\\docs', kind: 'folder', files: 46, bytes: 1258291 },
];
const ask = (shape, extra) => ({ id: `ask:${shape}`, askId: `${shape}-0000-4000-8000-000000000000`.slice(0, 36), kind: 'ask', shape, state: 'pending', unitId: AGENT, machine: 'DESKTOP', since: at(12), position: 1, count: 1, behind: 0, ...extra });
const approvalItem = { id: PENDING, approvalId: PENDING, kind: 'approval', action: 'process.run', display: 'npm run build', unitId: AGENT, machine: 'DESKTOP', state: 'pending', since: at(12), shape: 'approve', position: 1, count: 1, behind: 0 };
const CHOOSE = ask('choose', { title: 'Which rounding should the cart use?', purpose: 'The plan is written for the one chosen.',
  options: [{ id: 'o1', label: 'Round each line, then add', detail: 'Matches the invoices' }, { id: 'o2', label: 'Add, then round the total', detail: 'Matches the payment provider' }, { id: 'o3', label: 'Keep both and report the difference', detail: 'Shown under the total until one is chosen' }] });
const PICK = ask('pick', { title: '', purpose: 'To compare the pricing rules with the 2024 shop.', items: PLACES, omitted: [{ path: 'C:\\Users\\you\\.ssh', reason: 'secret' }] });
const TYPE = ask('type', { title: 'Title for the launch post', purpose: 'Used as the heading and the name of the page.', placeholder: '' });
const READING = { ...PICK, id: 'ask:reading', state: 'reading', items: [{ ...PLACES[0], read: 166 }, { ...PLACES[1], read: 0 }, PLACES[2], { ...PLACES[3], read: 46 }], answer: { decision: 'grant', itemIds: ['i4', 'i1', 'i2'] }, granted: ['i4', 'i1', 'i2'], progress: { files: 212, bytes: 3565158, totalFiles: 448, totalBytes: 7549746 } };
const REVIEW_TASK = { id: 'project:shop:004', number: '004', title: 'Cart total in euros', status: 'review', reviewable: true, toId: AGENT, fromId: 'root:overseer', date: at(20), request: 'Compute the cart total in euros.', report: 'src/cart/total.js +18 -6\nsrc/cart/total.test.js +41 -0\nsrc/cart/format.js +3 -3\n18 cart tests passed.', requirements: [], approvedBy: null, undoAvailable: false };
const JOIN = { id: 'join:j1', kind: 'join', shape: 'join', state: 'pending', unitId: 'root:overseer', machine: 'STUDIO', since: at(12), expiresAt: at(22), enrollmentId: 'j1', verification: '482913', binding: 'b', position: 1, count: 1, behind: 0 };
const RECORDS = [
  { kind: 'approval', who: AGENT, machine: 'DESKTOP', what: 'npm run build', askedAt: at(12), answeredAt: at(14), answer: { decision: 'approve-always' } },
  { kind: 'review', who: AGENT, machine: 'DESKTOP', what: 'Cart total in euros', askedAt: at(20), answeredAt: at(24), answer: { decision: 'send-back', text: 'Keep the old rounding for invoices.' } },
  { kind: 'review', who: AGENT, machine: 'DESKTOP', what: 'Cart total in euros', askedAt: at(31), answeredAt: at(35), answer: { decision: 'accept' } },
];
const queue = (items, recent = []) => ({ items, total: items.length, conversations: new Set(items.map(item => item.unitId)).size, byUnit: {}, recent });

// Each scene: what /asks, the pending approvals, the tasks and the records answer, the conversation to open and the card to wait for.
const SCENES = {
  'review-awaiting-lead': { asks: queue([]), tasks: [{ ...REVIEW_TASK, reviewable: false }], open: AGENT, wait: '.ask-card [data-action="accept"]:disabled' }, // the card keeps Accept disabled and draws no reason line under it (rule of 2026-11-26)
  approve: { asks: queue([approvalItem]), approvals: true, open: AGENT, wait: `.ask-card[data-approval="${PENDING}"]` },
  choose: { asks: queue([CHOOSE]), open: AGENT, wait: '.ask-card[data-ask-shape="choose"]' },
  pick: { asks: queue([PICK]), open: AGENT, wait: '.ask-card[data-ask-shape="pick"]' },
  review: { asks: queue([{ id: 'review:t', taskId: REVIEW_TASK.id, kind: 'review', shape: 'review', unitId: AGENT, machine: 'DESKTOP', state: 'pending', since: at(20), position: 1, count: 1, behind: 0 }]), tasks: [REVIEW_TASK], open: AGENT, wait: '.ask-card[data-ask-shape="review"]' },
  type: { asks: queue([TYPE]), open: AGENT, wait: '.ask-card[data-ask-shape="type"]' },
  join: { asks: queue([JOIN]), open: 'root:overseer', wait: '.ask-card[data-ask-shape="join"]' },
  progress: { asks: queue([], [READING]), open: AGENT, wait: '.ask-card[data-ask-state="reading"]' },
  result: { asks: queue([], [{ ...READING, state: 'done', progress: { files: 448, bytes: 7549746, totalFiles: 448, totalBytes: 7549746 } }]), open: AGENT, wait: '.ask-card[data-ask-state="done"]' },
  stopped: { asks: queue([], [{ ...READING, state: 'stopped' }]), open: AGENT, wait: '.ask-card[data-ask-state="stopped"]' },
  queue: { asks: queue([{ ...approvalItem, count: 3, behind: 2 }, { ...CHOOSE, position: 2, count: 3 }, { ...TYPE, position: 3, count: 3 }]), approvals: true, open: AGENT, wait: '.ask-stack' },
  record: { asks: queue([]), records: RECORDS, open: AGENT, wait: '.ask-record' },
  'waiting-none': { asks: queue([]), waiting: true },
  'waiting-one': { asks: queue([approvalItem]), approvals: true, waiting: true },
  'waiting-many': { asks: queue([{ ...approvalItem, count: 3, behind: 2 }, { ...CHOOSE, unitId: 'env:web:overlord-web', machine: 'DESKTOP', since: at(15) }, { ...PICK, unitId: 'root:overseer', machine: 'LAPTOP', since: at(17), count: 2, behind: 1 },
    { ...JOIN, since: at(25), position: 2, count: 2 }, { ...CHOOSE, position: 2, count: 3, since: at(30) }, { ...TYPE, position: 3, count: 3, since: at(31) }]), approvals: true, waiting: true },
};

const WORDS = {
  en: { choose: 'Choose', notNow: 'Not now', readAll: 'Read all', stop: 'Stop', retry: 'Retry', send: 'Send', approve: 'Approve', none: 'Nothing waits on you.', behind: '2 more asks wait behind this one', join: 'STUDIO asks to join this M1ND' },
  es: { choose: 'Elegir', notNow: 'Ahora no', readAll: 'Leer todo', stop: 'Detener', retry: 'Reintentar', send: 'Enviar', approve: 'Aprobar', none: 'No hay nada pendiente de respuesta.', behind: 'Quedan 2 solicitudes más detrás de esta', join: 'STUDIO pide unirse a esta M1ND' },
};

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 80));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function openScene(browser, fixture, scene, { language, width, height }) {
  const page = await browser.newPage();
  await page.setViewport(width, height, { language });
  await page.route(() => true, async request => {
    const url = new URL(request.url);
    if (url.origin !== fixture.origin) return 'fail';
    const { pathname, searchParams } = url;
    if (request.method !== 'GET') return 'continue';
    if (pathname === '/api/v1/asks') return envelope(scene.asks);
    if (pathname === '/api/v1/ask-records') return envelope({ items: searchParams.get('unitId') === AGENT ? scene.records ?? [] : [], total: (scene.records ?? []).length });
    if (pathname === '/api/v1/approvals' && searchParams.get('state') === 'pending' && !scene.approvals) return envelope(page0([]));
    if (pathname === '/api/v1/approvals' && searchParams.get('state') === 'expired') return envelope(page0([]));
    if (pathname === '/api/v1/tasks' && searchParams.get('unitId') === AGENT) return envelope(page0(scene.tasks ?? []));
    if (pathname === '/api/v1/viewer' || pathname === '/api/v1/settings') {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      if (pathname.endsWith('/viewer')) payload.data.language = language; else if (payload.data.settings) payload.data.settings.language = language;
      return { fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } };
    }
    return 'continue';
  });
  await page.navigate(fixture.desktopUrl);
  await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')));
  await page.waitFor(() => Boolean(document.querySelector('[data-action="new-conversation"]')));
  if (scene.open) {
    await page.waitFor(id => Boolean(document.querySelector(`[data-conversation="${id}"]`)), { args: [scene.open] });
    // A click that lands while the first data arrive can be drawn over; the row is clicked again until the conversation shows the ask.
    for (let attempt = 1; ; attempt++) {
      await page.click(`[data-conversation="${scene.open}"]`);
      try { await page.waitFor(selector => Boolean(document.querySelector(selector)), { args: [scene.wait], timeout: 20000 }); break; }
      catch (error) { if (attempt === 3) throw error; }
    }
    await page.eval(selector => document.querySelector(selector).scrollIntoView({ block: 'center' }), scene.wait);
  }
  if (scene.waiting) {
    const pill = await page.eval(() => Boolean(document.querySelector('[data-action="waiting"]')));
    if (pill) await page.click('[data-action="waiting"]');
    else { await page.click('[data-action="bar-more"]'); await page.waitFor(() => Boolean(document.querySelector('[data-action="context-waiting"]'))); await page.click('[data-action="context-waiting"]'); }
    await page.waitFor(() => Boolean(document.querySelector('.ask-waiting')), { timeout: 30000 });
  }
  await settle(page);
  return page;
}

// Nothing in an ask card or in Waiting is cut, spills out of its box or overlaps its neighbour, and every card stays inside the
// conversation column.
const layoutProblems = page => page.eval(() => {
  const problems = [];
  const column = document.querySelector('[data-conversation-panel]')?.getBoundingClientRect() ?? document.querySelector('.inspector')?.getBoundingClientRect();
  for (const root of document.querySelectorAll('.ask-card:not([hidden]), .ask-waiting, .ask-record')) {
    if (root.closest('[hidden]')) continue;
    const box = root.getBoundingClientRect();
    if (column && (box.left < column.left - 1 || box.right > column.right + 1)) problems.push(`${root.className} leaves its column`);
    for (const node of root.querySelectorAll('*')) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || node.closest('[hidden]')) continue;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.right > box.right + 1 || rect.left < box.left - 1) problems.push(`${node.tagName}.${node.className?.baseVal ?? node.className} spills out of ${root.className}`);
      const clips = style.textOverflow === 'ellipsis' || style.overflow === 'hidden';
      if (!clips && node.children.length === 0 && node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0) problems.push(`${node.tagName}.${node.className?.baseVal ?? node.className} is cut: ${node.textContent.slice(0, 40)}`);
    }
    // A figure or a total never breaks over two lines, and the place a row names keeps its distinguishing end.
    for (const node of root.querySelectorAll('.ask-total > span, .p-prog > span, .ask-n, .p-count, .ask-wb')) {
      const rect = node.getBoundingClientRect(), line = parseFloat(getComputedStyle(node).lineHeight) || 16;
      if (rect.height > line * 1.5) problems.push(`${node.className || node.parentElement.className} wraps over two lines: ${node.textContent}`);
    }
    for (const node of root.querySelectorAll('.ask-row.pick .ask-is')) if (node.scrollWidth > node.clientWidth + 1) problems.push(`a place is cut: ${node.textContent}`);
    // The from-line: the agent name may shorten, the machine name never does, and the count and the time keep their place.
    for (const who of root.querySelectorAll('.ask-who')) {
      const machine = who.querySelector('.ask-on'), line = who.parentElement.getBoundingClientRect(), mine = who.getBoundingClientRect();
      if (!machine) { if (who.scrollWidth > who.clientWidth + 1) problems.push(`the from-line cuts the machine name: ${who.textContent}`); continue; }
      const m = machine.getBoundingClientRect();
      if (machine.scrollWidth > machine.clientWidth + 1 || m.right > mine.right + 1 || getComputedStyle(machine).textOverflow === 'ellipsis') problems.push(`the from-line cuts the machine name: ${machine.textContent}`);
      for (const other of who.parentElement.querySelectorAll('.ask-count, .ask-time')) {
        const o = other.getBoundingClientRect();
        if (o.left < mine.right - 1 || o.right > line.right + 1 || other.scrollWidth > other.clientWidth + 1) problems.push(`the from-line moves ${other.className}`);
      }
    }
    const buttons = [...root.querySelectorAll('button')].filter(node => node.getBoundingClientRect().width && !node.closest('[hidden]'));
    for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
      const a = buttons[i].getBoundingClientRect(), b = buttons[j].getBoundingClientRect();
      if (buttons[i].contains(buttons[j]) || buttons[j].contains(buttons[i])) continue;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push(`buttons overlap: ${buttons[i].textContent} / ${buttons[j].textContent}`);
    }
  }
  return problems;
});

test('B21a the ask in every shape, the queue, the records and Waiting, in English and Spanish at two sizes', { timeout: 1800000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-ask'); await mkdir(output, { recursive: true });
  if (!process.env.ASK_SCENES || process.env.ASK_SCENES.split(',').includes('waiting-loading')) {
    for (const language of ['en', 'es']) await t.test('loading pending asks ' + language, async context => {
      const gate = pauseResponse();
      try {
        const { click, shot } = await desktopScene(context, browser, fixture, language, output, { route: async (request, url) => {
          if (request.method === 'GET' && url.pathname === '/api/v1/asks') { await gate.promise; return envelope(queue([])); }
        } });
        await click('.shell[data-boot="ready"] [data-action="waiting"]');
        await shot('waiting-loading', '[data-waiting-panel] [data-list-progress]');
      } finally { gate.release(); }
    });
  }
  if (!process.env.ASK_SCENES || process.env.ASK_SCENES.split(',').includes('plan')) {
    for (const language of ['en', 'es']) await planScenes(t, browser, fixture, output, language);
  }
  // The first page of a fresh fixture warms its caches; no capture is taken from it.
  await (await openScene(browser, fixture, SCENES.approve, { language: 'en', width: 1440, height: 900 })).close();
  for (const [width, height] of [[1440, 900], [1024, 768]]) for (const language of ['en', 'es']) {
    const words = WORDS[language];
    await t.test(`${width}x${height} ${language}`, async () => {
      for (const [name, scene] of Object.entries(SCENES)) {
        if (process.env.ASK_SCENES && !process.env.ASK_SCENES.split(',').includes(name)) continue;
        const page = await openScene(browser, fixture, scene, { language, width, height });
        try {
          await page.screenshot(path.join(output, `${name}-${width}-${language}.png`), [width, height]);
          assert.deepEqual(await layoutProblems(page), [], `${name} ${width} ${language}`);
          const seen = await page.eval(() => document.querySelector('.ask-waiting')?.textContent ?? [...document.querySelectorAll('.ask-card:not([hidden]), .ask-stack, .ask-record')].map(node => node.textContent).join(' | '));
          // Board 12-4 "Every kind" (dev-r11.mjs:124) draws Send / Enviar on the choose card, next to Not now / Ahora no.
          if (name === 'choose') assert.ok(seen.includes(words.notNow) && seen.includes(words.send) && await page.eval(() => Boolean(document.querySelector('.ask-card[data-ask-shape="choose"] [data-action="ask-choose"]'))), seen);
          if (name === 'pick') assert.ok(seen.includes(words.readAll), seen);
          if (name === 'type') assert.ok(seen.includes(words.send), seen);
          if (name === 'progress') assert.ok(seen.includes(words.stop), seen);
          if (name === 'stopped') assert.ok(seen.includes(words.retry), seen);
          if (name === 'join') assert.ok(seen.includes(words.join), seen);
          if (name === 'queue') assert.ok(seen.includes(words.behind), seen);
          if (name === 'waiting-none') assert.ok(seen.includes(words.none), seen);
          if (name === 'waiting-many') assert.equal(await page.eval(() => document.querySelectorAll('.ask-wrow').length), 3);
          if (name === 'review') assert.deepEqual(await page.eval(() => {
            const problems = [], card = document.querySelector('.ask-card[data-ask-shape="review"]'), top = node => node?.getBoundingClientRect().top;
            const scope = document.querySelector('[data-conversation-panel]') ?? document;
            if (scope.querySelector('[data-task-detail]')) problems.push('the old task detail is still drawn under the card');
            for (const node of scope.querySelectorAll('*')) if (!node.children.length && node.getClientRects().length && /Desconocido|Unknown/.test(node.textContent)) problems.push(`an unknown value is shown: ${node.className} ${node.textContent.slice(0, 60)}`);
            if (card.querySelectorAll('[data-review-file]').length !== 3) problems.push('the files changed are not in the card');
            if (!card.querySelector('[data-review-checks]')) problems.push('the checks line is not in the card');
            const note = card.querySelector('[data-note]'), back = card.querySelector('[data-action="send-back"]'), accept = card.querySelector('[data-action="accept"]');
            if (!note || top(note) >= top(back)) problems.push('the note is not above the buttons');
            if (!back || !accept || Math.abs(top(back) - top(accept)) > 1) problems.push('Send back and Accept are not on one row');
            if (card.querySelector('[data-review-checks]') && top(card.querySelector('[data-review-checks]')) >= top(note)) problems.push('the checks line is not above the note');
            if (!card.contains(note) || !card.contains(accept)) problems.push('the controls leave the card');
            return problems;
          }), [], `${name} ${width} ${language} review shape`);
          if (name === 'progress') assert.deepEqual(await page.eval(() => ['done', 'run', 'wait'].map(state => document.querySelectorAll(`.ask-card .p-step.${state}`).length)), [1, 1, 1], `${name} ${width} ${language} one place in each state`);
          assert.deepEqual(page.errors, [], `${name} errors`);
          const capture = (suffix, selector, actions) => captureState(page, output, suffix, width, height, language, selector, actions);
          if (name === 'choose') await capture('choice-selected', '[data-option="o2"][aria-checked="true"]', { clicks: ['[data-option="o2"]'] });
          if (name === 'type') await capture('answer-entered', '[data-action="ask-send"]:enabled', { field: '[data-ask-answer]', value: language === 'es' ? 'Publicación' : 'Release' });
          if (name === 'pick') {
            await capture('pick-some', '[data-ask-total="3"]', { clicks: ['[data-ask-item="i3"]'] });
            await capture('pick-none', '[data-ask-total="0"]', { clicks: ['[data-ask-item="i1"]', '[data-ask-item="i2"]', '[data-ask-item="i4"]'] });
          }
          if (name === 'review') await capture('review-with-note', '[data-note]:not(:placeholder-shown)', { field: '[data-note]', value: language === 'es' ? 'Revisar los totales.' : 'Check the totals.' });
          if (name === 'review') await capture('review-send-back', 'dialog[open][data-irreversible="true"]', { clicks: ['[data-action="send-back"]:enabled'] });
          assert.deepEqual(page.errors, [], `${name} follow-up errors`);
        } finally { await page.close(); }
      }
    });
  }
});
