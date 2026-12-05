import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { clientLabel } from '../gui/app/clusters.mjs';
import { DICTIONARIES } from '../gui/app/i18n.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { Browser } from './visual/chrome.mjs';
import { desktopScene, jsonReply } from './visual/desktop-cover-helpers.mjs';
import { createStandIn } from './agents-standin.mjs';

// The words of the old model are gone from what the window draws (package P8). Real Chrome on the GUI fixture, both languages, the
// surfaces of the final window: the list, the conversation, the Map, the bar and its menu, the canvas menu, the project menu, the
// delete question, New project, New conversation and the five Settings tabs. A string is what a node shows or names: its text and its
// `aria-label`, `title` and `placeholder`.
//   - "Session N setup" is the title of the setup card of a session that has not started (board 4-01e, 4-15f), so it may stand there
//     and nowhere else: a started conversation never shows it.
//   - "Group" is the word of the old Map (a named frame), so it is looked for on the Map, in its menus and in its bar.
//   - "Local" is looked for as a provider's name: a string that is only that word.
const EVERYWHERE = /Claude Code|Codex|cluster|hierarchy|jerarqu[ií]a|cl[uú]ster/i;
const ON_THE_MAP = /\bgroup\b|\bgrupo\b|agrupar/i;
const AS_PROVIDER = /^\s*(local|lyra \(local\)|local \(lyra\))\s*$/i;
const SESSION_SETUP = /Session \d+ setup|Configuración de la sesión \d+/;

// Reads every string of what is drawn, with the part of the window it stands in.
const READ = () => {
  const found = [];
  const regionOf = node => node.closest('[data-context-menu]') ? 'menu' : node.closest('[data-canvas-panel], .map, .canvas-selbar') ? 'map' : node.closest('[data-session-setup]') ? 'setup' : 'window';
  for (const node of document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(node.tagName) || !node.getClientRects().length) continue;
    const own = [...node.childNodes].filter(child => child.nodeType === 3).map(child => child.textContent).join(' ').replace(/\s+/g, ' ').trim();
    const region = regionOf(node), titleOfSetup = node.matches('[data-session-setup] .ss-title, [data-session-setup]');
    const at = node.tagName.toLowerCase() + (node.className && typeof node.className === 'string' ? '.' + node.className.split(' ')[0] : '') + ' in ' + ([...node.closest('[data-settings-group], [data-account-client], [data-agent], [data-setup-list], [data-settings-section]')?.attributes ?? []].filter(a => a.name.startsWith('data-')).map(a => a.name + '=' + a.value).join(' ') || '-');
    if (own) found.push({ text: own, region, setupTitle: titleOfSetup, at });
    for (const name of ['aria-label', 'title', 'placeholder']) {
      const value = node.getAttribute(name);
      if (value) found.push({ text: value.replace(/\s+/g, ' ').trim(), region, setupTitle: titleOfSetup, attribute: name });
    }
  }
  return found;
};

function judge(strings, where, language) {
  const bad = [];
  for (const item of strings) {
    const label = `${language} ${where} [${item.region}${item.attribute ? ' ' + item.attribute : ''}] ${item.at}: ${JSON.stringify(item.text)}`;
    const text = item.text;
    if (EVERYWHERE.test(text)) bad.push(label);
    // The heading of the group Local in Settings > Agents (board 2-3) is a group's name, not a provider's: it is the one place the word stands alone.
    else if (AS_PROVIDER.test(text) && !/^h3 in data-settings-group=local$/.test(item.at ?? '')) bad.push(label);
    else if (item.region !== 'window' && item.region !== 'setup' && ON_THE_MAP.test(text)) bad.push(label);
    else if (SESSION_SETUP.test(text) && !item.setupTitle) bad.push(label);
  }
  return bad;
}

test('the provider table never calls a provider "Local", in English or Spanish', () => {
  for (const language of ['en', 'es']) for (const id of ['claude', 'codex', 'cursor', 'ollama', 'lyra']) {
    const name = clientLabel(id, language);
    assert.doesNotMatch(name, AS_PROVIDER, `${language} ${id}`);
    assert.doesNotMatch(name, /Claude Code|Codex/i, `${language} ${id}`);
  }
  for (const language of ['en', 'es']) for (const key of Object.keys(DICTIONARIES[language])) {
    if (/^(provider|client)/i.test(key)) assert.doesNotMatch(DICTIONARIES[language][key], AS_PROVIDER, `${language} ${key}`);
  }
});

// The Map draws an agent only inside a project: the fixture holds its agents in one.
const MEMBERS = ['project:shop:executor-shop', 'env:web:overlord-web', 'project:blog:executor-shop'];
const seed = async context => {
  const dir = path.join(context.tree.user, 'gui', 'groups');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'plants.json'), JSON.stringify({ format: 'hivem1nd-cluster-v1', id: 'plants', chatId: 'plants', title: 'Plants', members: MEMBERS, createdAt: '2026-11-01T09:00:00.000Z', deleted: false, parentId: null, link: { kind: 'folder', path: 'C:\\plants' } }));
};
// A conversation shows History and More once it has started: the chats the fixture serves say so.
const started = async (request, url) => {
  if (request.method !== 'GET' || !/^\/api\/v1\/chats(\/[^/]+)?$/.test(url.pathname)) return null;
  const reply = await fetch(url, { headers: request.headers }), body = await reply.json();
  if (reply.ok) for (const item of body.data?.items ?? [body.data]) if (item && typeof item === 'object') item.started = true;
  return jsonReply(body, reply.status);
};

for (const language of ['en', 'es']) {
  test(`${language}: no old word in a string the window draws`, { timeout: 420000 }, async t => {
    const fixture = await createGuiFixture({ seed }); t.after(() => fixture.close());
    const browser = await Browser.launch(); t.after(() => browser.close());
    // Settings > Agents reads the key and local-model routes (package P11) and two modules the service's static list does not carry yet:
    // the stand-in answers them, so the tab is read with its four groups drawn (package P12). It goes with the stand-in once the routes are in.
    const standIn = createStandIn({ keys: [{ id: 'k1', name: 'Studio', provider: 'claude', last4: '3f9a', state: 'rejected', origin: 'local' }], local: { lyra: { found: true, state: 'pending' }, ollama: { found: true, state: 'on' }, computer: { memoryBytes: 32 * 2 ** 30, graphicsMemoryBytes: 8 * 2 ** 30 } } });
    const scene = await desktopScene({ after() {} }, browser, fixture, language, await mkdtemp(path.join(tmpdir(), 'onem1nd-p8-')), { route: async (request, url) => await standIn.route(request, url) ?? started(request, url) });
    const { page, visible, click, action, settings } = scene;
    const seen = [], bad = [], visited = [];
    const look = async where => {
      visited.push(where);
      const strings = await page.eval(READ);
      seen.push(...strings.map(item => item.text));
      bad.push(...judge(strings, where, language));
      return strings;
    };
    const closeMenus = async () => { await page.press('Escape'); await page.eval(() => document.querySelector('[data-context-menu]')?.remove()); };
    // A press in the first moments can fall on a window that is still drawing itself: it is made again until the menu is there.
    const menuFrom = async open => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await open();
        const found = await page.waitFor(() => Boolean(document.querySelector('[data-context-menu]')), { timeout: 4000 }).then(() => true, () => false);
        if (found) return;
      }
      assert.fail('the menu did not open');
    };
    const rightClick = async (target, at) => {
      const point = await page.point(target, at ? { at } : {});
      await page.mouseEvent('mouseMoved', point.x, point.y);
      await page.mouseEvent('mousePressed', point.x, point.y, { button: 'right', buttons: 2, clickCount: 1 });
      await page.mouseEvent('mouseReleased', point.x, point.y, { button: 'right', buttons: 0, clickCount: 1 });
    };

    // The window as it opens: the list, the conversation, the Map.
    await visible('[data-conversation="root:overseer"]');
    await visible('.map[data-canvas="free"]');
    await page.eval(async () => { await document.fonts.ready; });
    await look('the window');

    // The bar's menu.
    await menuFrom(() => action('bar-more')); await visible('[data-context-menu]');
    await look('the bar menu');
    await closeMenus();

    // The canvas menu, on the empty Map.
    await menuFrom(() => rightClick('.map[data-canvas="free"]', [0.9, 0.9]));
    await visible('[data-context-menu]');
    const canvasMenu = await page.eval(() => [...document.querySelectorAll('[data-context-menu] .context-item')].map(item => item.textContent.trim()));
    assert.ok(canvasMenu.length >= 3, `the canvas menu opened: ${canvasMenu.join()}`);
    await look('the canvas menu');
    await closeMenus();

    // A project: its menu, and the question before it is deleted.
    const head = '[data-project-title]';
    {
      await visible(head);
      await menuFrom(() => rightClick(head));
      await visible('[data-context-menu]');
      await look('the project menu');
      await page.eval(() => document.querySelector('[data-context-menu] [data-action="context-delete"]')?.click());
      await visible('dialog[open], .dialog');
      await look('the delete question');
      await page.eval(() => document.querySelector('dialog[open] [data-action="cancel"], .dialog [data-action="cancel"], dialog[open] .dialog-actions button')?.click());
      await page.eval(() => { for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close?.(); });
    }

    // A conversation's menu.
    await click('[data-conversation="project:shop:executor-shop"]');
    {
      await visible('[data-action="agent-more"]');
      await menuFrom(() => click('[data-action="agent-more"]'));
      await visible('[data-context-menu]');
      await look('the conversation menu');
      await closeMenus();
    }

    // New conversation: the setup card of a session that has not started.
    await click('[data-action="new-conversation"]');
    await visible('[data-session-setup]');
    const setup = await look('New conversation');
    assert.ok(setup.some(item => item.setupTitle && SESSION_SETUP.test(item.text)), 'the card of a session that has not started keeps its title');

    // Settings, each tab.
    await settings();
    await visible('[data-settings-tab], [role="tablist"] button, .settings-rail button');
    const tabs = await page.eval(() => [...document.querySelectorAll('[data-settings-tab]')].map(node => node.getAttribute('data-settings-tab')));
    assert.ok(tabs.length >= 4, `the Settings tabs: ${tabs.join()}`);
    for (const tab of tabs) {
      await page.eval(name => document.querySelector(`[data-settings-tab="${name}"]`)?.click(), tab);
      await page.eval(async () => { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
      await look(`Settings, ${tab}`);
    }

    assert.ok(seen.length > 200, `${seen.length} strings were read`);
    // Every surface was reached: a surface that did not open would pass for clean.
    for (const where of ['the window', 'the bar menu', 'the canvas menu', 'the project menu', 'the delete question', 'the conversation menu', 'New conversation'])
      assert.ok(visited.includes(where), `${where} was not reached (${visited.join(', ')})`);
    assert.ok(visited.filter(where => where.startsWith('Settings, ')).length >= 4, 'the Settings tabs were read');
    assert.deepEqual(bad, []);
  });
}
