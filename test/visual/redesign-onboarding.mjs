import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createGuiFixture } from '../gui-fixture.mjs';
import { Browser } from './chrome.mjs';
import { jsonReply, pauseResponse } from './desktop-cover-helpers.mjs';

// B07: the first open (one agent choice inside the Overseer conversation) and the offers after Start (repositories and accounts as action
// cards in the same conversation), at 1440x900 and 1024x768 in English and Spanish. The service the page talks to is the GUI fixture with
// a few answers replaced on their way: a computer with no Overseer yet, the agents found on it, 26 repositories in 3 folders and one
// extra account. Nothing here opens a window: Chrome runs headless and every request stays on the fixture's origin.

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

const META = { requestId: 'visual', readAt: '2026-11-11T12:00:00.000Z', eventCursor: '1', sync: 'local' };
const keep = (response, payload) => ({ fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } });
const envelope = (data, status = 200) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: META }) } });

const model = (id, title, modes = []) => ({ id, title, connected: true, scopeEnforced: true, boundary: 'confined', models: [{ id: 'strong', title: 'Strong', efforts: id === 'lyra' ? [] : ['high'], modes }],
  quota: { known: false, remainingPercent: null, period: null }, context: { known: false, compact: false } });

function discoveryOffer() {
  const sizes = [['Web', 12], ['Games', 8], ['Tools', 6]];
  return { id: 'offer-visual', revision: 'visual-revision', dismissed: false, groups: sizes.map(([title, count], folder) => ({ id: `folder-${folder}`, title, path: null,
    repositories: Array.from({ length: count }, (_, index) => ({ id: `repository-${folder}-${index}`, name: `${title.toLowerCase()}-${index + 1}`, projectId: null, remote: null, worktrees: [] })) })) };
}

async function onboardingPage(browser, fixture, { language, width, height, started = false, agents, offer = discoveryOffer(), intercept }) {
  const page = await browser.newPage();
  await page.setViewport(width, height, { language });
  const state = { started, answered: false, accounts: false };
  // Pages share one browser profile; each starts as a first open of its own.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { for (const key of Object.keys(localStorage)) if (key.startsWith('hivem1nd:overseer:') || key.startsWith('hivem1nd:onboarding:')) localStorage.removeItem(key); } catch {}" });
  await page.route(() => true, async request => {
    const url = new URL(request.url);
    if (![fixture.origin].includes(url.origin)) return 'fail';
    const { pathname } = url;
    const reply = await intercept?.(request, pathname);
    if (reply) return reply;
    if (request.method === 'POST' && pathname === '/api/v1/overseer') {
      state.started = true;
      const unit = await (await fetch(`${fixture.origin}/api/v1/units/root:overseer`, { headers: request.headers })).json();
      return envelope(unit.data, 201);
    }
    if (request.method === 'POST' && pathname.startsWith('/api/v1/discovery/offers/')) { state.answered = true; return envelope({ clusters: [], dismissed: true }); }
    if (request.method === 'POST' && pathname.startsWith('/api/v1/settings/accounts/')) { state.accounts = true; return envelope({ machine: 'visual', confirmed: true, pending: [], clients: { claude: [], codex: [] } }); }
    if (request.method !== 'GET') return 'continue';
    if (pathname === '/api/v1/settings/agents') {
      const response = await fetch(request.url, { headers: request.headers }), real = await response.json();
      return keep(response, { ...real, data: { ...real.data, ...(agents ?? { connectedClients: [model('claude', 'Claude Code'), model('codex', 'Codex'), model('lyra', 'Lyra', ['normal'])], items: [{ id: 'cursor', found: true }, { id: 'lyra', found: true }] }) } });
    }
    if (pathname === '/api/v1/settings/projects') {
      const response = await fetch(request.url, { headers: request.headers }), real = await response.json();
      return keep(response, { ...real, data: { ...real.data, discoveryOffer: state.answered ? { ...offer, dismissed: true } : offer } });
    }
    if (pathname === '/api/v1/settings/accounts') return envelope({ machine: 'visual', confirmed: state.accounts, pending: state.accounts ? [] : [{ client: 'codex', label: 'work', home: 'C:\\Users\\alex\\.codex-work' }], clients: { claude: [], codex: [] } });
    if (pathname === '/api/v1/viewer' || pathname === '/api/v1/settings') {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      if (pathname.endsWith('/viewer')) payload.data.language = language; else if (payload.data.settings) payload.data.settings.language = language;
      return keep(response, payload);
    }
    if (!['/api/v1/view', '/api/v1/layout', '/api/v1/units', '/api/v1/chats', '/api/v1/clusters', '/api/v1/groups'].includes(pathname)) return 'continue';
    const response = await fetch(request.url, { headers: request.headers });
    if (!response.ok) return 'continue';
    const payload = await response.json();
    const units = items => items.filter(unit => state.started ? ['master', 'overseer'].includes(unit.role) : unit.role === 'master');
    const chats = items => state.started ? items.filter(chat => chat.kind === 'direct' && chat.members.includes('root:overseer')) : [];
    if (pathname.endsWith('/view')) {
      payload.data.units = units(payload.data.units ?? []); payload.data.chats = chats(payload.data.chats ?? []);
      payload.data.groups = payload.data.clusters = []; payload.data.layout = { ...payload.data.layout, nodes: {} };
    } else if (pathname.endsWith('/layout')) payload.data.layout = { ...payload.data.layout, nodes: {} };
    else if (pathname.endsWith('/units')) { payload.data.items = units(payload.data.items ?? []); payload.data.total = payload.data.items.length; payload.data.nextCursor = null; }
    else if (pathname.endsWith('/chats')) { payload.data.items = chats(payload.data.items ?? []); payload.data.total = payload.data.items.length; payload.data.nextCursor = null; }
    else { payload.data.items = []; payload.data.total = 0; payload.data.nextCursor = null; }
    return keep(response, payload);
  });
  await page.navigate(fixture.desktopUrl);
  await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')));
  await settle(page);
  return page;
}

// Everything the conversation column draws stays inside it, and nothing reaches past the window.
async function assertInsideChat(page, selector) {
  const outside = await page.eval(inside => {
    const chat = document.querySelector('[data-conversation-panel]').getBoundingClientRect();
    return [...document.querySelectorAll(inside)].filter(node => { const rect = node.getBoundingClientRect(); return rect.width > 0 && (rect.left < chat.left - 0.5 || rect.right > chat.right + 0.5); }).length;
  }, selector);
  assert.equal(outside, 0, `${selector} reaches past the conversation`);
  assert.equal(await page.eval(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.eval(() => document.querySelectorAll('dialog[open], [data-start-dialog]').length), 0, 'no window is open');
}

test('B07 first open and the offers after Start, in English and Spanish at two sizes', { timeout: 240000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-onboarding'); await mkdir(output, { recursive: true });
  const words = { en: { start: 'Start', title: 'Agent for the Overseer', add: 'Add all 26', state: 'Not started' }, es: { start: 'Iniciar', title: 'Agente del Overseer', add: 'Agregar los 26', state: 'Sin iniciar' } };
  for (const [width, height] of [[1440, 900], [1024, 768]]) for (const language of ['en', 'es']) {
    await t.test(`first open ${width}x${height} ${language}`, async context => {
      const page = await onboardingPage(browser, fixture, { language, width, height }); context.after(() => page.close());
      await page.waitFor(() => Boolean(document.querySelector('[data-onboarding-pick]')));
      assert.equal(await page.eval(() => document.querySelector('.o-pick-t').textContent), words[language].title);
      assert.equal(await page.eval(() => document.querySelector('[data-action="start-overseer"]').textContent), words[language].start);
      assert.equal(await page.eval(() => document.querySelector('.o-cs').textContent), words[language].state);
      assert.deepEqual(await page.eval(() => [...document.querySelectorAll('[data-onboarding-option]')].map(node => [node.dataset.onboardingOption, node.getAttribute('aria-checked'), node.getAttribute('aria-disabled')])),
        [['claude', 'true', null], ['codex', 'false', null], ['cursor', 'false', 'true'], ['lyra', 'false', null]]);
      assert.equal(await page.eval(() => document.querySelector('[data-conversation="onboarding:overseer"]').getAttribute('aria-selected')), 'true');
      await assertInsideChat(page, '[data-onboarding] *');
      await page.screenshot(path.join(output, `first-open-${width}-${language}.png`), [width, height]);
      assert.deepEqual(page.errors, []); assert.deepEqual(page.failedRequests, []);
    });
    await t.test(`offers after Start ${width}x${height} ${language}`, async context => {
      const page = await onboardingPage(browser, fixture, { language, width, height }); context.after(() => page.close());
      await page.waitFor(() => Boolean(document.querySelector('[data-onboarding-pick]')));
      await page.click('[data-action="start-overseer"]');
      await page.waitFor(() => Boolean(document.querySelector('[data-offer="repositories"]')) && Boolean(document.querySelector('[data-offer="account"]')), { timeout: 20000 });
      // The conversation is captured once its messages are drawn, not while they load.
      await page.waitFor(() => Boolean(document.querySelector('.transcript article.bubble, .transcript [data-empty]')), { timeout: 30000 });
      await settle(page);
      assert.equal(await page.eval(() => document.querySelector('[data-action="offer-add-all"]').textContent), words[language].add);
      assert.equal(await page.eval(() => document.querySelectorAll('[data-onboarding-offers] .o-btn').length), 5);
      await assertInsideChat(page, '[data-onboarding-offers] *');
      assert.equal(await page.eval(() => { const rect = document.querySelector('[data-onboarding-offers]').getBoundingClientRect(), chat = document.querySelector('[data-conversation-panel]').getBoundingClientRect(); return rect.bottom <= chat.bottom && rect.top >= chat.top; }), true);
      await page.screenshot(path.join(output, `offer-${width}-${language}.png`), [width, height]);
      if (width === 1440) {
        // Board 3-2b: Choose opens a modal with the three folders, collapsed, and "Add 26" ("Agregar 26"); a folder opens to its repositories (3-2c).
        await page.click('[data-action="offer-choose"]');
        await page.waitFor(() => Boolean(document.querySelector('[data-offer-dialog]')) && document.querySelectorAll('[data-offer-row="folder"]').length === 3, { timeout: 30000 });
        await settle(page);
        assert.equal(await page.eval(() => document.querySelector('[data-action="offer-add-selected"]').textContent), language === 'en' ? 'Add 26' : 'Agregar 26');
        assert.equal(await page.eval(() => document.querySelectorAll('[data-offer-repository]').length), 0, 'the folders start closed');
        await page.screenshot(path.join(output, `choose-folders-${width}-${language}.png`), [width, height]);
        for (const folder of ['folder-0', 'folder-1', 'folder-2']) await page.click(`[data-action="expand-${folder}"]`);
        await page.waitFor(() => document.querySelectorAll('[data-offer-repository]').length === 26, { timeout: 30000 });
        await settle(page);
        await page.screenshot(path.join(output, `choose-${width}-${language}.png`), [width, height]);
      }
      assert.deepEqual(page.errors, []); assert.deepEqual(page.failedRequests, []);
    });
  }
  await t.test('reopened after the answers, no card is left', async context => {
    const page = await onboardingPage(browser, fixture, { language: 'en', width: 1440, height: 900, started: true }); context.after(() => page.close());
    await page.waitFor(() => Boolean(document.querySelector('[data-offer="repositories"]')));
    await page.click('[data-action="offer-not-now"]');
    await page.waitFor(() => !document.querySelector('[data-offer="repositories"]'));
    await page.click('[data-action="account-skip"]');
    await page.waitFor(() => !document.querySelector('[data-offer="account"]'));
    assert.equal(await page.eval(() => document.querySelectorAll('[data-onboarding-pick]').length), 0);
    assert.deepEqual(page.errors, []);
  });
});

test('first-open choices, pending writes and their outcomes', { timeout: 600000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-onboarding'); await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) {
    async function withPage(label, options, visit) {
      await t.test(language + ' ' + label, async context => {
        const page = await onboardingPage(browser, fixture, { language, width: 1440, height: 900, ...options });
        context.after(() => page.close());
        const shot = async (name, selector) => {
          await page.waitFor((selector, language) => {
            if (document.documentElement.lang !== language) return false;
            const node = document.querySelector(selector);
            if (!node?.getClientRects().length) return false;
            node.scrollIntoView({ block: 'nearest' });
            const rect = node.getBoundingClientRect();
            return rect.top < innerHeight && rect.bottom > 0;
          }, { args: [selector, language], message: name });
          await settle(page);
          await page.screenshot(path.join(output, name + '-1440-' + language + '.png'), [1440, 900]);
        };
        const click = async action => {
          const selector = '[data-action="' + action + '"]';
          await page.waitFor(s => Boolean(document.querySelector(s)), { args: [selector] });
          await page.click(selector);
        };
        await visit(shot, click);
      });
    }
    for (const [name, items, condition] of [
      ['no-provider-found', [], '[data-onboarding="no-provider"] [data-action="connect-agent"]'], // board 3-1: one centered line and one button
      ['no-provider-connected', [{ id: 'cursor', found: true }], '[data-onboarding-pick]:has([data-available="false"]) [data-onboarding-empty]'],
    ]) await withPage(name, { agents: { connectedClients: [], items } }, shot => shot(name, condition));

    const group = discoveryOffer().groups[0];
    const offer = { ...discoveryOffer(), groups: [{ ...group, repositories: group.repositories.slice(0, 2) }] };
    for (const [name, endpoint, action, busy, failure] of [
      ['start', '/api/v1/overseer', 'start-overseer', '[data-action="start-overseer"][aria-busy="true"]', '[data-onboarding-error]'],
      ['repository', '/api/v1/discovery/offers/', 'offer-add-all', '[data-action="offer-add-all"]:disabled', '[data-offer="repositories"] [data-offer-error="failed"]'],
      ['account', '/api/v1/settings/accounts/', 'account-add', '[data-action="account-add"]:disabled', '[data-offer="account"] [data-offer-error="failed"]'],
    ]) {
      const gate = pauseResponse();
      await withPage(name, { started: name !== 'start', offer, intercept: async (request, pathname) => {
        if (request.method !== 'POST' || !pathname.startsWith(endpoint)) return;
        await gate.promise;
        return jsonReply({ error: { code: 'service_unavailable' } }, 503);
      } }, async (shot, click) => {
        try {
          await click(action);
          await shot(name + '-busy', busy);
        } finally { gate.release(); }
        await shot(name + '-failed', failure);
      });
    }

    await withPage('selection and answer records', { started: true, offer }, async (shot, click) => {
      await click('offer-choose');
      await click('expand-folder-0');
      await click('offer-repository-repository-0-0');
      await shot('repositories-partial', '[data-offer-list]:has(input:checked):has(input:not(:checked))');
      await click('offer-repository-repository-0-1');
      await shot('repositories-none', '[data-action="offer-add-selected"]:disabled');
      await click('offer-repository-repository-0-1'); await click('offer-add-selected');
      await shot('one-repository-added', '[data-offer-note="repositoryAddedOne"]');
      await click('account-add'); await shot('account-added', '[data-offer-note="accountAdded"]');
    });
    await withPage('bulk and skipped answer records', { started: true, offer }, async (shot, click) => {
      await click('offer-add-all'); await shot('repositories-added', '[data-offer-note="repositoriesAddedIn"]');
      await click('account-skip'); await shot('account-skipped', '[data-offer-note="accountSkipped"]');
    });
    await withPage('stale offer', { started: true, offer, intercept: (request, pathname) => {
      if (request.method === 'POST' && pathname.startsWith('/api/v1/discovery/offers/')) return jsonReply({ error: { code: 'revision_conflict' } }, 409);
    } }, async (shot, click) => {
      await click('offer-add-all');
      await shot('refreshed-offer', '[data-offer-note="offerStale"]');
    });
  }
});
