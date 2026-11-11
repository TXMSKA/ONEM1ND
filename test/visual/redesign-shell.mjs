import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createGuiFixture } from '../gui-fixture.mjs';
import { deterministicUuid } from '../gui-data.mjs';
import { Browser } from './chrome.mjs';

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => undefined)));
  });
}

async function assertBounds(page) {
  assert.equal(await page.eval(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.eval(() => [...document.querySelectorAll('[data-conversation-workspace] > .o-panel')].every(node => {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= innerWidth;
  })), true);
  assert.equal(await page.eval(() => {
    const composer = document.querySelector('.composer-row');
    if (!composer) return true;
    const rect = composer.getBoundingClientRect(), panel = document.querySelector('[data-conversation-panel]').getBoundingClientRect();
    return rect.left >= panel.left && rect.right <= panel.right && rect.top >= panel.top && rect.bottom <= panel.bottom;
  }), true);
}

// The desktop bar of the Map holds the modes, the phone and the menu; the search has the width of New conversation; the canvas lies on dots;
// the zoom bar is one bordered panel with bare buttons.
async function assertShellParts(page) {
  assert.deepEqual(await page.eval(() => ['[data-action="waiting"]', '[data-action="open-notifications"]', '.add-button'].map(selector => Boolean(document.querySelector(`.bar ${selector}`)))), [false, false, false]);
  assert.equal(await page.eval(() => Boolean(document.querySelector('.bar [data-action="open-phone"]')) && document.querySelector('.bar [data-action="bar-more"]').getBoundingClientRect().width > 0), true);
  assert.deepEqual(await page.eval(() => {
    const button = document.querySelector('[data-action="new-conversation"]').getBoundingClientRect(), search = document.querySelector('.o-search').getBoundingClientRect();
    return [Math.round(button.left - search.left), Math.round(button.right - search.right), Math.round(search.height), Boolean(document.querySelector('.o-search .icon'))];
  }), [0, 0, 36, true]);
  assert.deepEqual(await page.eval(() => {
    const map = document.querySelector('.map');
    return [map.getAttribute('data-canvas'), getComputedStyle(map).backgroundImage.includes('radial-gradient'), getComputedStyle(map, '::before').display];
  }), ['free', true, 'none']);
  assert.deepEqual(await page.eval(() => {
    const bar = document.querySelector('.map-zoom'), buttons = [...bar.querySelectorAll('.map-zoom-button')];
    return [getComputedStyle(bar).borderTopWidth, buttons.length, buttons.every(button => getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)')];
  }), ['1px', 4, true]);
}

async function assertEmptyCanvas(page) {
  assert.deepEqual(await page.eval(() => {
    const map = document.querySelector('.map').getBoundingClientRect(), mark = document.querySelector('.canvas-empty-mark').getBoundingClientRect();
    const lines = [...document.querySelectorAll('.canvas-empty p')].map(line => [getComputedStyle(line).fontSize, getComputedStyle(line).color]);
    return { top: Math.round(mark.top - map.top), size: [Math.round(mark.width), Math.round(mark.height)], sizes: lines.map(line => line[0]), muted: lines[1]?.[1] !== lines[0]?.[1], icon: Boolean(document.querySelector('.canvas-empty-mark .icon')) };
  }), { top: 340, size: [52, 52], sizes: ['14px', '14px'], muted: true, icon: true });
}

// With saved positions the shell's Map draws near cards: 196x88, one for each agent, at 100%, apart from each other.
async function assertNearCards(page) {
  await page.click('[data-action="zoom-reset"]'); await settle(page);
  const near = await page.eval(() => {
    const cards = [...document.querySelectorAll('.map .canvas-card[data-kind="agent"]')];
    const boxes = cards.map(card => card.getBoundingClientRect());
    const gaps = boxes.flatMap((a, index) => boxes.slice(index + 1).map(b => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom)));
    return { zoom: document.querySelector('[data-action="zoom-reset"]').textContent, far: document.querySelectorAll('.canvas-card[data-far="true"]').length, count: cards.length,
      sizes: boxes.map(box => [Math.round(box.width), Math.round(box.height)]), gap: Math.min(...gaps), at: cards.map((card, index) => [card.dataset.unitId, Math.round(boxes[index].left), Math.round(boxes[index].top)]),
      parts: cards.map(card => [Boolean(card.querySelector('.canvas-avatar .icon')), Boolean(card.querySelector('.canvas-title strong')?.textContent), Boolean(card.querySelector('.canvas-title small')), Boolean(card.querySelector('.canvas-activity span'))]) };
  });
  assert.equal(near.zoom, '100%'); assert.equal(near.far, 0); assert.ok(near.count >= 6);
  assert.ok(near.sizes.every(([width, height]) => width === 196 && height === 88), JSON.stringify(near.sizes));
  assert.ok(near.gap >= 16, `cards are ${near.gap}px apart ${JSON.stringify(near.at)}`);
  assert.ok(near.parts.every(part => part.every(Boolean)), 'every near card has its mark, name, runtime line and activity line');
}

async function shellPage(browser, fixture, { language = 'en', count = 'several', width = 1440, phone = false } = {}) {
  const page = await browser.newPage();
  await page.setViewport(width, 900, { language });
  await page.route(() => true, async request => {
    if (![fixture.origin, new URL(fixture.phoneUrl).origin].includes(new URL(request.url).origin)) return 'fail';
    const pathname = new URL(request.url).pathname;
    const messages = /^\/api\/v1\/chats\/[^/]+\/messages$/.test(pathname);
    if (phone || request.method !== 'GET' || !messages && !['/api/v1/view', '/api/v1/layout', '/api/v1/units', '/api/v1/chats', '/api/v1/settings', '/api/v1/viewer'].includes(pathname)) return 'continue';
    const response = await fetch(request.url, { headers: request.headers });
    if (!response.ok) return 'continue';
    const payload = await response.json();
    const units = items => count === 0 ? items.filter(unit => unit.role === 'master') : count === 1 ? items.filter(unit => ['master', 'overseer'].includes(unit.role)) : items;
    const chats = items => count === 0 ? [] : count === 1 ? items.filter(chat => chat.kind === 'direct' && chat.members.includes('root:overseer')) : count === 1200
      ? items.concat(Array.from({ length: 1200 }, (_, index) => ({ id: deterministicUuid(`b06-visual-${index}`), kind: 'group', title: `Conversation ${String(index).padStart(4, '0')}`, members: ['root:master', 'root:overseer'], listed: true }))) : items;
    // Every agent card has a saved place: three columns of 196x88 cards with room between them.
    const placed = items => Object.fromEntries(items.filter(unit => !['master', 'overseer'].includes(unit.role)).sort((a, b) => a.id.localeCompare(b.id))
      .map((unit, index) => [unit.id, { x: 40 + index % 3 * 232, y: 40 + Math.floor(index / 3) * 140 }]));
    if (messages) {
      payload.data.items = Array.from({ length: 80 }, (_, index) => ({ id: deterministicUuid(`b06-message-${index}`), channel: 'message',
        ...(index % 3 === 2 ? { authorId: 'root:master', fromId: 'root:master', body: `Is the cart total ready for step ${index}?` } : { authorId: 'root:overseer', fromId: 'root:overseer', body: `Recorded message ${index}. The cart team has a lead and two developers.` }), timestamp: new Date(Date.UTC(2026, 10, 10, 9, index)).toISOString(), read: true }));
      payload.data.total = 80; payload.data.nextCursor = null;
    } else if (pathname.endsWith('/view')) {
      payload.data.units = units(payload.data.units ?? []);
      payload.data.chats = chats(payload.data.chats ?? []);
      if (count === 0 || count === 1) payload.data.groups = payload.data.clusters = [];
      payload.data.layout = { ...payload.data.layout, nodes: placed(payload.data.units) };
    } else if (pathname.endsWith('/layout')) {
      const view = await (await fetch(new URL('/api/v1/view', request.url), { headers: request.headers })).json();
      payload.data.layout = { ...payload.data.layout, nodes: placed(units(view.data.units ?? [])) };
    } else if (pathname.endsWith('/units') || pathname.endsWith('/chats')) {
      payload.data.items = pathname.endsWith('/units') ? units(payload.data.items ?? []) : chats(payload.data.items ?? []);
      payload.data.total = payload.data.items.length; payload.data.nextCursor = null;
    } else if (pathname.endsWith('/viewer')) payload.data.language = language;
    else if (payload.data.settings) payload.data.settings.language = language;
    return { fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } };
  });
  await page.navigate(phone ? fixture.phoneUrl : fixture.desktopUrl);
  await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')));
  await settle(page);
  return page;
}

test('B06 approved conversation shell, responsive columns, long list, locale, retention and reconnect', { timeout: 180000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-shell'); await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) for (const count of [0, 1, 'several', 1200]) await t.test(`${language} ${count}`, async context => {
    const page = await shellPage(browser, fixture, { language, count }); context.after(() => page.close());
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-conversation-workspace]'))), true);
    assert.equal(await page.eval(() => Boolean(document.querySelector('.inspector'))), false);
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-unit-id="root:overseer"]'))), false);
    assert.ok(await page.eval(() => document.querySelectorAll('[data-conversation]').length < 50));
    if (count === 1200) {
      await page.focus('[data-conversation-rows]'); await page.press('End');
      assert.equal(await page.eval(() => document.activeElement.getAttribute('aria-posinset') === document.activeElement.getAttribute('aria-setsize')), true);
    }
    await assertShellParts(page);
    if (count === 0) await assertEmptyCanvas(page);
    if (count === 'several') await assertNearCards(page);
    await assertBounds(page);
    await page.screenshot(path.join(output, `${language}-${count}.png`), [1440, 900]);
    assert.deepEqual(page.errors, []); assert.deepEqual(page.failedRequests, []);
  });
  await t.test('far view draws circles with their names below at a constant size', async context => {
    const page = await shellPage(browser, fixture); context.after(() => page.close());
    await page.click('[data-action="zoom-reset"]');
    for (let step = 0; step < 6 && !(await page.eval(() => document.querySelector('.canvas-card[data-far="true"]'))); step += 1) { await page.click('[data-action="zoom-out"]'); await settle(page); }
    // The cards morph from near to far over a few frames; measure once the morph has ended.
    await page.waitFor(() => [...document.querySelectorAll('.map .canvas-card[data-far="true"]')].every(card => { const box = card.getBoundingClientRect(); return Math.abs(box.width - box.height) < 1; }), { timeout: 5000 });
    await settle(page);
    const far = await page.eval(() => {
      const cards = [...document.querySelectorAll('.map .canvas-card[data-far="true"]')];
      return { count: cards.length, round: cards.every(card => { const box = card.getBoundingClientRect(); return Math.abs(box.width - box.height) < 1 && getComputedStyle(card).borderRadius === '50%'; }),
        below: cards.every(card => card.querySelector('.canvas-far-label').getBoundingClientRect().top >= card.getBoundingClientRect().bottom - 1),
        zoom: Number.parseInt(document.querySelector('[data-action="zoom-reset"]').textContent, 10), width: Math.round(cards[0].getBoundingClientRect().width), label: getComputedStyle(cards[0].querySelector('.canvas-far-label')).fontSize };
    });
    assert.ok(far.count >= 6 && far.round && far.below, JSON.stringify(far)); assert.ok(far.zoom < 70);
    assert.ok(far.width >= 30 && far.width <= 46, `a far circle is ${far.width}px`);
    await page.screenshot(path.join(output, 'far.png'), [1440, 900]);
  });
  for (const [width, language] of [[1024, 'en'], [1024, 'es'], [800, 'en']]) await t.test(`narrow desktop ${width} ${language}`, async context => {
    const page = await shellPage(browser, fixture, { width, language }); context.after(() => page.close());
    await assertBounds(page); await page.screenshot(path.join(output, `desktop-${width}${language === 'en' ? '' : `-${language}`}.png`), [width, 900]);
  });
  await t.test('phone stays restricted even when wide', async context => {
    const page = await shellPage(browser, fixture, { phone: true, width: 1200 }); context.after(() => page.close());
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-conversation-workspace]'))), false);
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-action="new-conversation"]'))), false);
    await page.screenshot(path.join(output, 'phone-wide.png'), [1200, 900]);
  });
  await t.test('draft, selection and scroll survive switching and stream reconnect', async context => {
    const page = await shellPage(browser, fixture); context.after(() => page.close());
    await page.waitFor(() => Boolean(document.querySelector('[data-composer][data-chat]')));
    // The place is kept once the messages are drawn: before that the list cannot be scrolled.
    await page.waitFor(() => { const host = document.querySelector('.transcript'); return host && host.scrollHeight - host.clientHeight > 400; });
    await page.fill('[data-composer]', 'Retain this draft');
    await page.eval(() => {
      const input = document.querySelector('[data-composer]'); input.setSelectionRange(2, 7);
      const host = document.querySelector('.transcript');
      host.scrollTop = 180; host.dispatchEvent(new Event('scroll'));
    });
    await page.click('[data-conversation="project:shop:executor-shop"]');
    await page.waitFor(() => document.querySelector('[data-conversation-header]')?.dataset.conversationHeader === 'project:shop:executor-shop');
    await page.click('[data-conversation="root:overseer"]');
    await page.waitFor(() => document.querySelector('[data-composer]')?.value === 'Retain this draft');
    assert.deepEqual(await page.eval(() => { const input = document.querySelector('[data-composer]'); return [input.selectionStart, input.selectionEnd]; }), [2, 7]);
    assert.equal(await page.eval(() => document.querySelector('.transcript').scrollTop), 180);
    fixture.control.disconnectStreams();
    await page.waitFor(() => Boolean(document.querySelector('[data-service-banner]')));
    await page.waitFor(() => !document.querySelector('[data-service-banner]'), { timeout: 30000 });
    assert.equal(await page.eval(() => document.querySelector('[data-composer]').value), 'Retain this draft');
    await settle(page); await assertBounds(page);
    await page.screenshot(path.join(output, 'retained-reconnected.png'), [1440, 900]);
  });
});
