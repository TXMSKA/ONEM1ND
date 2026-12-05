import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApi, createOperation, request } from '../gui/app/api.mjs';
import { listEntries } from '../gui/app/conversation-list.mjs';
import { listText } from '../gui/app/list-copy.mjs';
import { projectOf, roomListRows } from '../gui/app/room-view.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { Browser } from './visual/chrome.mjs';
import { desktopScene } from './visual/desktop-cover-helpers.mjs';

// The conversation list under project headings (board 7-1a..c): the Overseer first, each project's conversations under its heading,
// then what has no project under "No project". With forty rows the list scrolls; a long name ends in an ellipsis (board 4-13c).

const unit = (id, extra = {}) => ({ id, unit: id.split(':').at(-1), role: 'executor', scope: { kind: 'root' }, ...extra });
const inProject = (id, name) => unit(id, { scope: { kind: 'project', name } });
const row = (item, extra = {}) => ({ id: item.id, kind: 'unit', unit: item, title: item.unit, preview: '', unread: 0, ...extra });
const overseer = row(unit('root:overseer', { role: 'overseer' }));
const headings = entries => entries.filter(entry => entry.kind === 'heading').map(entry => entry.title);
const shape = entries => entries.map(entry => entry.kind === 'heading' ? `# ${entry.title}` : entry.title);

test('the list puts the Overseer first, a heading for each project in the order they appear, and No project last', () => {
  const designer = row(inProject('project:plants:designer', 'plants')), shop = row(inProject('project:shop:cashier', 'shop'));
  const builder = row(inProject('project:plants:builder', 'plants')), researcher = row(unit('root:researcher')), writer = row(unit('root:writer'));
  const entries = listEntries([overseer, designer, shop, researcher, builder, writer], 'en');
  assert.deepEqual(shape(entries), ['overseer', '# Plants', 'designer', 'builder', '# Shop', 'cashier', '# No project', 'researcher', 'writer']);
  assert.deepEqual(shape(listEntries([overseer, designer, shop, researcher, builder, writer], 'es')).filter(name => name.startsWith('#')), ['# Plants', '# Shop', '# Sin proyecto']);
  assert.equal(listText('es', 'noProject'), 'Sin proyecto');
});

test('No project holds the conversations that have none: a chat, a service offer, and a room whose agents work in different places', () => {
  const chat = { id: 'chat:c1', kind: 'chat', title: 'Cart release', preview: '', unread: 0 };
  const service = { id: 'service:incubator', kind: 'service', title: 'Incubator', preview: '', unread: 0 };
  const entries = listEntries([overseer, chat, service], 'en');
  assert.deepEqual(shape(entries), ['overseer', '# No project', 'Cart release', 'Incubator']);
  // with no project at all the list is the Overseer and one heading (board 7-1a)
  assert.deepEqual(headings(listEntries([overseer, row(unit('root:researcher'))], 'en')), ['No project']);
  // an agent of a room follows its room under that room's heading
  const a = inProject('project:plants:a', 'plants'), b = inProject('project:plants:b', 'plants'), c = inProject('project:shop:c', 'shop'), d = inProject('project:shop:d', 'shop');
  const clusters = [{ id: 'g-plants', chatId: 'c-plants', title: 'Plant screens', members: [a.id, b.id], link: { kind: 'none' }, deleted: false },
    { id: 'g-mixed', chatId: 'c-mixed', title: 'Mixed', members: [a.id, c.id], link: { kind: 'none' }, deleted: false }];
  const chats = [{ id: 'c-plants', title: 'Plant screens' }, { id: 'c-mixed', title: 'Mixed' }].map(item => ({ id: `chat:${item.id}`, kind: 'chat', chat: item, title: item.title, preview: '', unread: 0 }));
  const roomed = roomListRows([overseer, ...[a, b, c, d].map(item => row(item)), ...chats], { clusters, units: [a, b, c, d] });
  assert.equal(roomed.find(item => item.title === 'Plant screens').project, 'Plants', 'a room whose agents share a project is listed under it');
  assert.equal(roomed.find(item => item.title === 'Mixed').project, null, 'a room across projects has none');
  assert.deepEqual(shape(listEntries(roomed, 'en')).filter(name => name.startsWith('#')), ['# Shop', '# Plants', '# No project'], 'Shop appears first here (its agent is a row of its own), then the room of Plants');
  assert.equal(projectOf(c, [{ id: 'g-shop', title: 'shop-repo', link: { kind: 'repository', projectId: 'shop' }, members: [c.id] }]), 'Shop repo', 'the folder group names the project');
});

const apiFor = url => { const parsed = new URL(url); return createApi({ location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash }, history: { replaceState() {} }, fetch: globalThis.fetch.bind(globalThis) }); };

test('in the window: headings under the Overseer, forty more rows scroll, and a long name ends in an ellipsis', { timeout: 240000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const api = apiFor(fixture.desktopUrl);
  const members = ['project:shop:executor-shop', 'project:blog:executor-shop'];
  const LONG = 'A very long conversation name that cannot fit', TWENTY_FOUR = 'Exactly twenty four char';
  assert.equal(TWENTY_FOUR.length, 24);
  for (let index = 1; index <= 40; index += 1) {
    const title = index === 7 ? LONG : index === 8 ? TWENTY_FOUR : `Chat ${String(index).padStart(2, '0')}`;
    await request(api, 'POST', '/chats', { operation: createOperation({ method: 'POST', path: '/chats', body: { members, title } }) });
  }
  const scene = await desktopScene({ after() {} }, browser, fixture, 'en', await mkdtemp(path.join(tmpdir(), 'onem1nd-p2-')));
  const { page, visible } = scene;
  await visible('[data-conversation="root:overseer"]');
  await page.waitFor(() => Number(document.querySelector('[data-conversation-rows]')?.getAttribute('data-conversation-rows')) >= 40, { message: 'forty rows', timeout: 60000 });
  const read = () => page.eval(() => {
    const host = document.querySelector('[data-conversation-rows]');
    const kids = [...host.children].filter(node => node.getAttribute('aria-hidden') !== 'true');
    return { count: Number(host.getAttribute('data-conversation-rows')), drawn: kids.filter(node => node.hasAttribute('data-conversation')).length,
      order: kids.map(node => node.hasAttribute('data-list-heading') ? `# ${node.textContent}` : node.getAttribute('data-conversation')),
      scrollHeight: host.scrollHeight, clientHeight: host.clientHeight, overflowY: getComputedStyle(host).overflowY,
      tops: kids.slice(0, 4).map(node => Math.round(node.getBoundingClientRect().top)), heights: kids.slice(0, 4).map(node => Math.round(node.getBoundingClientRect().height)) };
  });
  const first = await read();
  assert.ok(first.count >= 40, `${first.count} rows`);
  assert.equal(first.order[0], 'root:overseer', 'the Overseer stands above every heading');
  assert.ok(first.order.some(entry => entry.startsWith('# ')), 'a heading is drawn');
  assert.ok(first.order.indexOf('# Shop') < first.order.indexOf('# Blog') || !first.order.includes('# Blog'), 'projects keep the order they first appear in');
  assert.ok(first.drawn < first.count, 'only the rows in sight (and a margin) are drawn');
  assert.ok(first.scrollHeight > first.clientHeight * 2 && ['auto', 'scroll'].includes(first.overflowY), 'the list scrolls');
  // rows are 56 px with 4 px under them, the heading 26 px
  const sizes = await page.eval(() => ({ heading: Math.round(document.querySelector('[data-list-heading]').getBoundingClientRect().height), row: Math.round(document.querySelector('[data-conversation]').getBoundingClientRect().height) }));
  assert.deepEqual(sizes, { heading: 26, row: 56 });
  // the scroll mark is the board's: a 12 px lane (4 px line and thumb), so the rows are 194 wide in a 206 wide list
  const lane = await page.eval(() => { const host = document.querySelector('[data-conversation-rows]'); return { lane: host.offsetWidth - host.clientWidth, host: host.offsetWidth, row: Math.round(host.querySelector('[data-conversation]').getBoundingClientRect().width) }; });
  assert.deepEqual(lane, { lane: 12, host: 206, row: 194 });
  // scroll to the end: the last conversation (No project holds them) is drawn with its place announced
  await page.eval(() => { const host = document.querySelector('[data-conversation-rows]'); host.scrollTop = host.scrollHeight; host.dispatchEvent(new Event('scroll')); });
  await page.waitFor(count => { const rows = [...document.querySelectorAll('[data-conversation-rows] [data-conversation]')]; return rows.at(-1)?.getAttribute('aria-posinset') === String(count); }, { args: [first.count], message: 'the last row', timeout: 20000 });
  const end = await page.eval(() => { const host = document.querySelector('[data-conversation-rows]'), rows = [...host.querySelectorAll('[data-conversation]')]; return { scrollTop: host.scrollTop, bottom: Math.round(rows.at(-1).getBoundingClientRect().bottom), hostBottom: Math.round(host.getBoundingClientRect().bottom) }; });
  assert.ok(end.scrollTop > 0 && end.bottom <= end.hostBottom, 'the last row ends inside the list');
  // a name of 24 characters or more: one line, an ellipsis, inside the 56 px row (board 4-13c)
  for (const [term, start] of [['cannot fit', 'A very long'], ['twenty four', 'Exactly twenty']]) {
    await page.fill('[data-conversation-search]', term);
    await page.waitFor(text => [...document.querySelectorAll('.o-row .o-rn')].some(node => node.textContent.startsWith(text)), { args: [start], message: start, timeout: 20000 });
    const long = await page.eval(text => {
      const name = [...document.querySelectorAll('.o-row .o-rn')].find(node => node.textContent.startsWith(text));
      const row = name.closest('.o-row'), style = getComputedStyle(name);
      return { scrollWidth: name.scrollWidth, clientWidth: name.clientWidth, overflow: style.textOverflow, whiteSpace: style.whiteSpace, rowHeight: Math.round(row.getBoundingClientRect().height), headings: document.querySelectorAll('[data-list-heading]').length };
    }, start);
    assert.ok(long.scrollWidth > long.clientWidth, start + ': the name does not fit and is cut');
    assert.equal(long.overflow, 'ellipsis'); assert.equal(long.whiteSpace, 'nowrap'); assert.equal(long.rowHeight, 56);
    assert.equal(long.headings, 0, 'a search lists the rows flat (board 4-13)');
  }
  // no result: only "No matches.", centred, and no button (board 4-13a)
  await page.fill('[data-conversation-search]', 'zzzzzz');
  await page.waitFor(() => document.querySelector('.o-nomatch'), { message: 'No matches.', timeout: 20000 });
  const none = await page.eval(() => { const p = document.querySelector('.o-nomatch'), box = p.getBoundingClientRect(), style = getComputedStyle(p); return { text: p.textContent, align: style.textAlign, size: style.fontSize, clear: Boolean(document.querySelector('[data-action="clear-search"]')), x: Math.round(box.x), w: Math.round(box.width), top: Math.round(box.top - document.querySelector('.o-search').getBoundingClientRect().bottom) }; });
  assert.deepEqual(none, { text: 'No matches.', align: 'center', size: '13px', clear: false, x: 37, w: 190, top: 32 });
});
