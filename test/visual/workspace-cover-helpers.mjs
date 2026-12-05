import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deterministicUuid } from '../gui-data.mjs';
import { writeZip } from '../../engine/zip.mjs';
import { jsonReply, pauseResponse } from './desktop-cover-helpers.mjs';

// History and More show only on a conversation that has started (board change P13): a scene that opens an agent's menu marks its chats started.
const started = chat => ({ ...chat, started: true });

function reply(data) {
  return jsonReply({ contract: 'hivem1nd-gui-v3', data, meta: {
    requestId: 'visual', readAt: new Date().toISOString(), eventCursor: 'visual:1', sync: 'local',
  } });
}

async function menuAt(page, selector, empty = false) {
  const point = await page.eval((selector, empty) => {
    const node = document.querySelector(selector);
    const box = node.getBoundingClientRect();
    if (!empty) return [box.left + box.width / 2, box.top + box.height / 2];
    for (let y = box.top + 12; y < box.bottom - 10; y += 16) {
      for (let x = box.left + 12; x < box.right - 10; x += 16) {
        const hit = document.elementFromPoint(x, y);
        if (node.contains(hit) && !hit.closest('.canvas-card, [data-canvas-ui], .canvas-frame-title, [data-room-caption]')) return [x, y];
      }
    }
    throw new Error('No free canvas surface');
  }, selector, empty);
  await page.mouseEvent('mousePressed', ...point, { button: 'right', buttons: 2, clickCount: 1 });
  await page.mouseEvent('mouseReleased', ...point, { button: 'right', clickCount: 1 });
}

export async function captureWorkspaceStates(t, open, language, fixtureRoot) {
  for (const phone of [false, true]) await t.test('conversation list read ' + (phone ? 'phone ' : 'desktop ') + language, async context => {
    const gate = pauseResponse();
    const { page, visible, action, shot } = await open(context, { phone, route: async (request, url) => {
      if (request.method !== 'GET' || url.pathname !== '/api/v1/units') return;
      await gate.promise;
      return jsonReply({ error: { code: 'invalid_page', message: 'List unavailable.' } }, 422);
    } });
    try {
      await visible('[data-conversation-search]'); await page.fill('[data-conversation-search]', 'zz-missing-list');
      await page.waitFor(value => document.querySelector('[data-empty="conversations"]')?.textContent === value,
        { args: [language === 'es' ? 'Cargando la lista.' : 'Loading the list.'] });
      await shot('conversation-list-reading', '[data-empty="conversations"]');
    } finally { gate.release(); }
    await shot('conversation-list-error', '[data-action="retry-conversations"]');
    if (!phone) {
      await action('bar-more'); await shot('more-waiting-badge', '[data-action="context-waiting"] .context-badge');
    }
  });
  await t.test('appearance and content reports ' + language, async context => {
    const look = { id: 'review', name: { en: 'Review', es: 'Revisión' }, tokens: {
      bg: '#121512', panel: '#121512', card: '#121512', card2: '#121512', 'zone-label': '#121512',
      text: '#f5f7f4', body: '#f5f7f4', mute: '#c5ccc4', accent: '#d5e0c8', 'accent-ink': '#121512',
      me: '#121512', 'me-text': '#f5f7f4', error: '#f0b8c2', 'error-ink': '#121512',
    } };
    const archive = writeZip([{ name: 'review.theme.json', bytes: Buffer.from(JSON.stringify({
      id: look.id, name: look.name, onem1nd: { tokens: look.tokens },
    })) }]).toString('base64');
    const gate = pauseResponse();
    let imported = false;
    const { page, action, click, shot, settings, visible } = await open(context, { route: async (request, url) => {
      if (url.pathname === '/api/v1/settings' && request.method === 'PATCH') {
        return reply({ settings: { language, look: JSON.parse(request.body).look }, revision: 'look-1' });
      }
      if (url.pathname === '/api/v1/settings/looks' && request.method === 'POST') {
        await gate.promise;
        if (imported && !JSON.parse(request.body).replace) return jsonReply({ error: { code: 'look_exists', details: { lookId: look.id } } }, 409);
        imported = true;
        return reply({ settings: { language, look: look.id }, looks: [look], revision: 'review-1' });
      }
      if (url.pathname === '/api/v1/settings/looks/' + look.id && request.method === 'DELETE') {
        return reply({ settings: { language, look: 'modern' }, looks: [], revision: 'review-2', fellBack: true });
      }
      if (url.pathname === '/api/v1/settings/content' && request.method === 'PATCH') {
        return jsonReply({ error: { code: 'revision_conflict', message: 'Content changed.' } }, 409);
      }
    } });
    // Settings shows one section at a time (settings tabs): the looks are in Appearance, the Content disclosure is in Advanced.
    await settings();
    await click('[data-settings-tab="appearance"]');
    await visible('[data-action="settings-look-modern"]:enabled');
    for (const id of ['modern', 'high-contrast', 'terminal', 'nocturne', 'nebula', 'txmska', 'coffee-cat', 'ntk']) {
      await action('settings-look-' + id);
      await shot('appearance-' + id, 'html[data-look="' + id + '"] [data-action="settings-look-' + id + '"][aria-pressed="true"]');
    }
    await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
    const choose = async bytes => {
      await action('settings-import-look');
      await page.eval(base64 => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], 'review.zip', { type: 'application/zip' }));
        const input = document.querySelector('input[type=file][accept*=".zip"]');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, bytes);
    };
    await choose(''); await shot('look-invalid', '[data-look-error]');
    await choose(archive);
    try { await shot('look-importing', '[data-look-status="importing"]'); } finally { gate.release(); }
    await shot('look-imported', '[data-look-notice]');
    await choose(archive); await shot('look-duplicate', '[data-look-duplicate]');
    await action('settings-look-replace'); await shot('look-replaced', '[data-look-notice]');
    await action('settings-look-remove'); await shot('look-remove', 'dialog[open]');
    await click('dialog[open] button.primary');
    await shot('look-removed', 'html[data-look="modern"] [data-look-notice]');
    await click('[data-settings-tab="advanced"]');
    await action('settings-tab-content'); await visible('[data-preference-instructions]');
    await page.fill('[data-preference-instructions]', language === 'es' ? 'Revisar el archivo.' : 'Review the file.');
    await action('settings-save-content'); await shot('content-conflict', '[data-action="settings-reload-content"]');
  });

  await t.test('remote report and empty projects ' + language, async context => {
    const { settings, action, click, visible, shot } = await open(context, { route: async (request, url) => {
      if (request.method !== 'GET' || !['/api/v1/machines', '/api/v1/settings/projects', '/api/v1/settings'].includes(url.pathname)) return;
      const original = new URL(url);
      if (original.searchParams.get('machine') === 'REVIEW') original.searchParams.delete('machine');
      const response = await fetch(original, { headers: request.headers }), body = await response.json();
      if (url.pathname.endsWith('/machines')) {
        body.data.items.push({ id: 'REVIEW', answers: false, heartbeatAt: '2026-11-24T12:00:00Z' }); body.data.total++;
      } else if (url.pathname.endsWith('/projects')) body.data.clusterLinks = [];
      else { body.data.settings.language = language; if (url.searchParams.get('machine') === 'REVIEW') body.data.readOnly = true; }
      return jsonReply(body);
    } });
    // The machine picker is in Advanced. The project link list left Settings (settings.mjs renderAdvanced: "Projects left Advanced"; renderProjects is no
    // longer called), so the "projects-empty" capture is not taken.
    await settings(); await click('[data-settings-tab="advanced"]'); await visible('[data-action="settings-startup"]:enabled');
    await action('settings-machine'); await action('settings-machine-REVIEW');
    await shot('settings-remote-readonly', '[data-settings-readonly]');
  });

  for (const phone of [false, true]) await t.test('transcript paging ' + (phone ? 'phone ' : 'desktop ') + language, async context => {
    const gate = pauseResponse();
    const reading = pauseResponse();
    let firstRead = true;
    const id = deterministicUuid('review-history');
    const chat = { id, title: language === 'es' ? 'Revisión' : 'Review', kind: 'group', listed: true, members: ['root:master', 'root:overseer'] };
    const message = index => ({ id: deterministicUuid('history-' + index), fromId: 'root:overseer', authorId: 'root:overseer',
      channel: 'message', timestamp: new Date(Date.UTC(2026, 10, 1, 10, index)).toISOString(), read: true,
      body: (language === 'es' ? 'Se revisó el pedido ' : 'Reviewed order ') + index });
    const { page, click, visible, shot } = await open(context, { phone, route: async (request, url) => {
      if (url.pathname === '/api/v1/chats/' + id + '/messages' && request.method === 'GET') {
        const older = url.searchParams.has('cursor');
        if (!older && firstRead) {
          firstRead = false; await reading.promise;
          return jsonReply({ error: { code: 'invalid_page', message: 'Conversation page could not be read.' } }, 422);
        }
        if (older) await gate.promise;
        return reply({ items: Array.from({ length: older ? 10 : 40 }, (_, i) => message(i + (older ? 0 : 10))), total: 50, nextCursor: older ? null : 'history-1' });
      }
      if (!['/api/v1/chats', '/api/v1/view'].includes(url.pathname) || request.method !== 'GET') return;
      const response = await fetch(url, { headers: request.headers }), body = await response.json();
      if (url.pathname.endsWith('/view')) body.data.chats.push(chat);
      else if (!url.searchParams.has('unitId')) { body.data.items.push(chat); body.data.total++; }
      return jsonReply(body);
    } });
    if (!phone) {
      await visible('[data-conversation-search]');
      await page.fill('[data-conversation-search]', chat.title);
      await shot('conversation-matches', '[data-conversation="chat:' + id + '"]');
    }
    await click('[data-conversation="chat:' + id + '"]');
    try { await shot('chat-first-read', '.transcript[data-chat="' + id + '"] [data-loading="chat"]'); } finally { reading.release(); }
    await shot('chat-read-failed', '.transcript[data-chat="' + id + '"] [data-empty="unread"]');
    await click('[data-action="retry-activity"][data-activity="chat-load:' + id + '"]');
    await visible('[data-message="' + message(49).id + '"]');
    const transcript = '.transcript[data-chat="' + id + '"]';
    try {
      await page.eval(async selector => {
        // Start above the bottom, then approach the top on the currently mounted transcript.
        const scroll = position => {
          const list = document.querySelector(selector);
          list.scrollTop = position;
          list.dispatchEvent(new Event('scroll'));
        };
        scroll(250); await new Promise(resolve => setTimeout(resolve, 400));
        scroll(100); scroll(0);
      }, transcript);
      await shot('chat-reading-earlier', '[data-activity^="older:"]');
    } finally { gate.release(); }
    await shot('chat-earlier-page', '[data-message="' + message(0).id + '"]');
  });

  await t.test('cluster conversation, work, agents and details ' + language, async context => {
    const id = deterministicUuid('cover-cluster'), title = language === 'es' ? 'Documentación' : 'Documentation';
    const cluster = { id, chatId: id, title, parentId: null, members: [], revision: 'cluster-v1', link: { kind: 'none' } };
    const chat = { id, kind: 'group', title, listed: true, members: ['root:master'] };
    const { page, click, action, visible, shot } = await open(context, { route: async (request, url) => {
      if (request.method !== 'GET') return;
      if (url.pathname === '/api/v1/chats/' + id + '/messages') return reply({ items: [], total: 0, nextCursor: null });
      if (url.pathname === '/api/v1/clusters') return reply({ items: [cluster], total: 1, nextCursor: null });
      if (!['/api/v1/view', '/api/v1/chats', '/api/v1/settings/agents'].includes(url.pathname)) return;
      const response = await fetch(url, { headers: request.headers }), body = await response.json();
      if (url.pathname.endsWith('/view')) { body.data.groups = body.data.clusters = [cluster]; body.data.chats.push(chat); }
      else if (url.pathname.endsWith('/agents')) {
        body.data.connectedClients = [{ id: 'codex', connected: true, scopeEnforced: true,
          models: [{ id: 'review', title: 'Review', efforts: ['medium'], modes: [] }] }];
      } else if (!url.searchParams.has('unitId')) { body.data.items.push(chat); body.data.total++; }
      return jsonReply(body);
    } });
    await visible('[data-conversation-search]'); await page.fill('[data-conversation-search]', title);
    await click('[data-conversation="chat:' + id + '"]');
    await shot('cluster-chat', '[data-cluster-panel] .transcript [data-empty="chat"]');
    // A group with a chat is the room panel now (main.mjs roomPanel; board 7-3): its tabs are Chat, Work and Members, its Details are under Members,
    // Add agent is room-add-agent and its menu is room-more (Rename, Move, Archive, Delete).
    await action('room-work'); await shot('cluster-work', '[data-cluster-panel] [data-unit-work]');
    await action('room-members'); await shot('cluster-details-empty', '[data-room-members="0"]');
    await action('room-add-agent'); await shot('cluster-agent', '[data-start-dialog="agent"] [data-action="choose-executor"]');
    await action('choose-custom'); await shot('cluster-agent-custom', '[data-custom-role]');
    await action('create-agent'); await shot('cluster-agent-invalid', '[data-role-error]');
    await action('cancel-agent'); await action('room-more'); await action('context-room-delete');
    await shot('cluster-delete', 'dialog[open]');
  });

  for (const state of ['normal', 'slowing', 'paused', 'error']) await t.test('reported limits ' + state + ' ' + language, async context => {
    const { settings, click, shot } = await open(context, { route: (request, url) => {
      if (url.pathname === '/api/v1/sync') return reply({ state: 'local', limits: { state, retryAt: '2026-11-25T12:00:00Z',
        messages: { used: 20, limit: 100 }, syncBytes: { used: 1000, limit: 100000 } } });
    } });
    await settings(); await click('[data-settings-tab="advanced"]'); await shot('limits-' + state, '[data-settings] [data-limits="' + state + '"]');
  });

  await t.test('canvas resources, cluster form and agent actions ' + language, async context => {
    // The Map draws projects and notes only: a repository card, a board card and a canvas group are not drawn (canvas-model.mjs, board 6-01), so
    // the menus of those cards, Add repository / Add board and the delete-board and disconnect dialogs are not reached from the canvas.
    const cards = ['note'].map(kind => ({ id: deterministicUuid('card-' + kind), kind,
      title: language === 'es' ? 'Revisión' : 'Review', text: kind === 'note' ? 'QA' : '', resourceId: null }));
    const canvas = { cards, connections: [], groups: [] };
    // An agent card stands only inside a project (board 6-01): three of the fixture's agents are held by one project record (select all needs several).
    const project = { id: deterministicUuid('cover-project'), title: 'shop', parentId: null, deleted: false, revision: 'project-1', chatId: null, link: { kind: 'repository', projectId: 'shop' },
      members: ['project:shop:executor-shop', 'env:web:overlord-web', 'root:adjutant'], createdAt: '2026-11-10T09:00:00.000Z', updatedAt: '2026-11-10T09:00:00.000Z' };
    const { page, visible, action, shot } = await open(context, { route: async (request, url) => {
      if (url.pathname === '/api/v1/canvas' && request.method === 'GET') return reply(canvas);
      if (url.pathname === '/api/v1/clusters' && request.method === 'GET') return reply({ items: [project], total: 1, nextCursor: null });
      if (url.pathname === '/api/v1/chats' && request.method === 'GET') {
        const response = await fetch(url, { headers: request.headers }), body = await response.json();
        if (response.ok && Array.isArray(body.data?.items)) body.data.items = body.data.items.map(started);
        return jsonReply(body, response.status);
      }
      if (url.pathname !== '/api/v1/view') return;
      const response = await fetch(url, { headers: request.headers }), body = await response.json();
      body.data.canvas = canvas; body.data.groups = body.data.clusters = [project];
      body.data.chats = (body.data.chats ?? []).map(started); // More shows only on a started conversation (board change P13)
      body.data.projects.push(...['Review', 'Workshop', 'Studio'].map(name => ({ id: name, name, available: true })));
      body.data.editors = [...(body.data.editors ?? []), ...['Review', 'Workshop', 'Studio'].map(title => ({ id: deterministicUuid(title), title, kind: 'blueprint' }))];
      return jsonReply(body);
    } });
    const map = '.map[data-canvas="free"]';
    await visible(map);
    await menuAt(page, map, true); await shot('canvas-background-menu', '[data-canvas-menu] [data-action="context-new-note"]');
    await page.press('Escape');
    for (const card of cards) {
      const selector = '[data-card-ref="' + card.kind + ':' + card.id + '"]';
      await visible(selector); await menuAt(page, selector);
      await visible('[data-canvas-menu] [data-action="context-remove"]');
      await shot('canvas-menu-' + card.kind, '[data-canvas-menu] [data-action="' + (card.kind === 'note' ? 'context-edit' : 'context-open') + '"]');
      await page.press('Escape');
    }
    await menuAt(page, map, true); await action('context-new-cluster');
    // New project is a name and a folder (board 6-02b, 6-02c; clusters.mjs renderClusterForm): the three link choices are gone, a folder written in
    // the field is the link, and Create waits for it. So "cluster-unlinked" is the empty form and "cluster-folder" the form with a folder written;
    // "cluster-repository" is no longer a state of this form.
    await shot('cluster-unlinked', '[data-start-dialog="cluster"] [data-start-field="path"]');
    await page.fill('[data-start-dialog="cluster"] [data-start-field="path"]', 'C:/Projects/Review');
    await shot('cluster-folder', '[data-start-dialog="cluster"] [data-action="create-cluster"]:enabled');
    await action('create-cluster'); await shot('cluster-invalid', 'dialog [data-start-error="invalid_title"]');
    await action('cancel-cluster');
    const agent = '[data-card-ref="agent:project:shop:executor-shop"]';
    await visible(agent);
    await menuAt(page, agent); await shot('canvas-agent-menu', '[data-canvas-menu] [data-action="context-details"]');
    await action('context-details'); await shot('agent-details', '[data-agent-details]:not([hidden]) [data-details-section]');
    await action('agent-more'); await shot('agent-menu', '[data-action="context-agent-rename"]');
    await action('context-agent-rename'); await shot('agent-rename', '[data-alias-input]');
    await page.press('Escape');
    await menuAt(page, agent); await action('context-lead');
    await shot('agent-lead-picker', 'dialog[data-form="selection-lead"] select');
    await action('confirm-form'); await shot('agent-lead-confirm', 'dialog.connection-dialog[open]');
    await page.press('Escape');
    await page.focus(map); await page.selectAll();
    // Several cards picked on the Map are answered by the canvas's own selection bar (map.mjs, board 7-2c): Message, Move and Delete; the middle
    // column no longer draws a selection inspector there (main.mjs: "!desktopMap && selection.length > 1").
    await shot('canvas-selection-inspector', '.canvas-selbar [data-action="canvas-message"]');
    await action('canvas-move'); await shot('canvas-move-selection', 'dialog[data-form="move-agent"] select');
    await action('cancel-form'); await action('canvas-delete');
    await shot('canvas-delete-selection', 'dialog[open][data-delete-many]');
  });

  for (const withCluster of [false, true]) await t.test('one agent report menu ' + withCluster + ' ' + language, async context => {
    const unit = 'project:shop:executor-shop', id = deterministicUuid('only-report-cluster');
    const groups = withCluster ? [{ id, chatId: id, title: 'Shop', revision: 'cluster-1', members: [unit], link: { kind: 'none' } }] : [];
    const { page, visible, action, shot } = await open(context, { route: async (request, url) => {
      if (request.method !== 'GET') return;
      if (url.pathname === '/api/v1/clusters') return reply({ items: groups, total: groups.length, nextCursor: null });
      if (!['/api/v1/view', '/api/v1/units'].includes(url.pathname)) return;
      const response = await fetch(url, { headers: request.headers }), body = await response.json();
      const keep = item => ['root:master', unit].includes(item.id);
      if (url.pathname.endsWith('/view')) {
        body.data.units = body.data.units.filter(keep); body.data.groups = body.data.clusters = groups;
      } else { body.data.items = body.data.items.filter(keep); body.data.total = body.data.items.length; body.data.nextCursor = null; }
      return jsonReply(body);
    } });
    const selector = '[data-card-ref="agent:' + unit + '"]';
    if (!withCluster) {
      // An agent in no project is not drawn on the Map (canvas-model.mjs, board 6-01), so there is no card to open the Set lead menu from: only the
      // Overseer offer of the Map's own menu is captured, and "report-needs-cluster" is not.
      await visible('.map[data-canvas="free"]');
      await menuAt(page, '.map[data-canvas="free"]', true);
      await shot('canvas-offer-overseer', '[data-canvas-menu] [data-action="context-create-overseer"]');
      await page.press('Escape');
      return;
    }
    await visible(selector);
    await menuAt(page, selector); await action('context-lead');
    await shot(withCluster ? 'report-agent-role' : 'report-needs-cluster', '[data-action="' + (withCluster ? 'context-new-executor' : 'context-new-cluster') + '"]');
  });

  for (const phone of [false, true]) await t.test('service setup rows ' + (phone ? 'phone ' : 'desktop ') + language, async context => {
    const { page, click, visible, shot } = await open(context, { phone, route: async (request, url) => {
      if (request.method !== 'GET' || !['/api/v1/view', '/api/v1/units', '/api/v1/settings/agents'].includes(url.pathname)) return;
      const response = await fetch(url, { headers: request.headers }), body = await response.json();
      const ordinary = unit => !['incubator', 'genesis'].includes(unit.role);
      if (url.pathname.endsWith('/view')) body.data.units = body.data.units.filter(ordinary);
      else if (url.pathname.endsWith('/units')) { body.data.items = body.data.items.filter(ordinary); body.data.total = body.data.items.length; }
      else body.data.connectedClients = [];
      return jsonReply(body);
    } });
    for (const role of ['genesis', 'incubator']) {
      const selector = '[data-service-row="' + role + '"]';
      await visible(selector); await shot('service-row-' + role, selector);
      if (phone) continue;
      await click(selector); await visible('[data-start-dialog="agent"] [data-action="open-runs-picker"]:disabled');
      await shot('service-setup-' + role, '[data-start-dialog="agent"] [data-action="connect-agent"]');
      await page.press('Escape');
    }
  });

  for (const kind of ['folder', 'repository']) await t.test('linked cluster details ' + kind + ' ' + language, async context => {
    const gate = pauseResponse(), id = deterministicUuid('linked-' + kind), unit = 'project:shop:executor-shop';
    const title = kind === 'folder' ? 'Studio' : 'Shop QA';
    const cluster = { id, chatId: id, title, revision: 'linked-1', members: [unit], link: { kind, ...(kind === 'repository' ? { projectId: 'shop' } : {}) } };
    const groups = [cluster], chat = { id, kind: 'group', title, listed: true, members: ['root:master', unit] };
    if (kind === 'folder') groups.push({ id: deterministicUuid('nested'), title: 'Shop', parentId: id, members: [], link: { kind: 'repository', projectId: 'shop' } });
    const { page, visible, action, click, shot } = await open(context, { route: async (request, url) => {
      if (request.method !== 'GET') return;
      if (url.pathname === '/api/v1/chats/' + id + '/messages') return reply({ items: [], total: 0 });
      if (url.pathname === '/api/v1/clusters') return reply({ items: groups, total: groups.length });
      if (url.pathname === '/api/v1/clusters/' + id + '/git') return reply({ branch: 'review', dirtyCount: 1, remote: 'origin', lastCommit: { subject: 'Review cart', at: '2026-11-12T12:00:00Z' } });
      if (url.pathname === '/api/v1/clusters/' + id + '/changes') return reply({ items: [{ path: 'cart.md', status: 'M', patch: '-Old\n+New' }], total: 1 });
      if (!['/api/v1/view', '/api/v1/chats', '/api/v1/settings/projects'].includes(url.pathname)) return;
      const response = await fetch(url, { headers: request.headers }), body = await response.json();
      if (url.pathname.endsWith('/view')) { body.data.clusters = body.data.groups = groups; body.data.chats.push(chat); }
      else if (url.pathname.endsWith('/projects')) {
        if (kind === 'folder') await gate.promise;
        body.data.clusterLinks = [{ clusterId: id, title, kind, available: kind === 'repository', localPath: kind === 'repository' ? 'C:/Projects/Shop' : null }];
      } else if (!url.searchParams.has('unitId')) { body.data.items.push(chat); body.data.total++; }
      return jsonReply(body);
    } });
    try {
      await visible('[data-conversation-search]'); await page.fill('[data-conversation-search]', title);
      await click('[data-conversation="chat:' + id + '"]'); await action('room-members'); // the facts of a project's chat are under Members (main.mjs projectDetails)
      if (kind === 'folder') await shot('cluster-folder-reading', '[data-cluster-details] .fact [aria-busy="true"]');
    } finally { gate.release(); }
    if (kind === 'folder') await shot('cluster-folder-missing', '[data-cluster-details] [data-folder-missing]');
    else {
      await shot('cluster-repository-details', '[data-cluster-details] .cluster-remote');
      await action('cluster-changes'); await shot('cluster-repository-changes', 'dialog[open] .cluster-changes pre');
    }
  });

  await t.test('background jobs ' + language, async context => {
    const gate = pauseResponse(); let removed = 0;
    const { action, click, shot } = await open(context, { route: async (request, url) => {
      // More shows only on a started conversation (board change P13): the chats the scene opens are marked started.
      if (request.method === 'GET' && ['/api/v1/chats', '/api/v1/view'].includes(url.pathname)) {
        const response = await fetch(url, { headers: request.headers }), body = await response.json();
        if (response.ok && url.pathname.endsWith('/view')) body.data.chats = (body.data.chats ?? []).map(started);
        else if (response.ok && Array.isArray(body.data?.items)) body.data.items = body.data.items.map(started);
        return jsonReply(body, response.status);
      }
      if (request.method !== 'DELETE' || !url.pathname.startsWith('/api/v1/units/')) return;
      await gate.promise;
      if (++removed === 1) return jsonReply({ error: { code: 'revision_mismatch', message: 'Revision changed.' } }, 409);
      return reply({ changeId: deterministicUuid('scene-undo'), deleted: true });
    } });
    await action('bar-more'); await action('context-activity'); await shot('activity-empty', '[data-queue-panel] .queue-empty');
    await action('close-queue');
    try {
      for (const unit of ['project:shop:executor-shop', 'root:overseer']) {
        await click('[data-conversation="' + unit + '"]');
        await action('agent-more'); await action('context-agent-archive'); // Remove is Archive now (board 4-11a)
        if (unit !== 'root:overseer') await shot('activity-running', '[data-queue-stack] [data-queue-state="running"]');
      }
      await shot('activity-queued', '[data-queue-stack] [data-queue-state="waiting"]');
      await action('bar-more'); await action('context-activity');
    } finally { gate.release(); }
    await shot('activity-failed', '[data-queue-panel] [data-queue-state="failed"]');
    await shot('activity-done', '[data-queue-panel] [data-queue-state="done"]');
  });

  await t.test('source inspection, review and acceptance ' + language, async context => {
    const inspection = pauseResponse(), acceptance = pauseResponse();
    let attempts = 0, accepts = 0;
    const { page, action, click, settings, shot } = await open(context, { route: async (request, url) => {
      if (request.method === 'POST' && url.pathname === '/api/v1/additions/previews') {
        await inspection.promise;
        if (++attempts === 1) return jsonReply({ error: { code: 'source_timeout', message: 'Source unavailable.' } }, 422);
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/additions') {
        await acceptance.promise;
        if (++accepts === 1) return jsonReply({ error: { code: 'scope_changed', message: 'Agent scope changed.' } }, 409);
      }
    } });
    await settings(); await click('[data-settings-tab="advanced"]'); await action('settings-tab-content'); await action('add-content');
    await shot('add-source', 'dialog[open][data-add-stage="source"] #add-link');
    await page.fill('#add-link', 'https://github.com/example/visual-review'); await page.press('Tab');
    try { await shot('add-inspecting', 'dialog[data-add-stage="source"] .add-wait'); } finally { inspection.release(); }
    await shot('add-inspection-error', '.add-error[role="alert"]'); await action('add-continue');
    const candidate = kind => '[data-candidate-id="' + deterministicUuid('addition-candidate-' + kind) + '"]';
    await shot('add-found', candidate('tool') + ' input:disabled');
    await click(candidate('repository') + ' input'); await action('add-continue');
    await shot('add-repository-check', 'dialog[data-add-stage="check"] ' + candidate('repository'));
    await action('add-back'); await click(candidate('repository') + ' input'); await click(candidate('pdf') + ' input'); await action('add-continue');
    await shot('add-scope-required', 'dialog[data-add-stage="check"] [data-action="add-confirm"]:disabled');
    await click('.add-scope input'); await shot('add-scope-selected', 'dialog[data-add-stage="check"] [data-action="add-confirm"]:enabled');
    await action('add-confirm');
    try { await shot('add-accepting', 'dialog[data-add-stage="check"] .add-wait'); } finally { acceptance.release(); }
    await shot('add-accept-failed', 'dialog[data-add-stage="check"] .add-error');
    await action('add-confirm'); await action('add-continue'); await action('add-confirm');
    await shot('add-installed', '[data-addition-id] [data-action="remove-addition"]');
    await click('[data-addition-id] .add-origin');
    await shot('add-update', 'dialog[data-add-stage="source"] .add-choice.is-selected input');
    await action('add-cancel');
    await action('remove-addition'); await shot('add-remove-confirm', 'dialog[open]');
  });

  await t.test('folder dropped into Add ' + language, async context => {
    const folder = await mkdtemp(path.join(fixtureRoot, 'review-source-'));
    await writeFile(path.join(folder, 'readme.md'), 'Cart release evidence\n');
    const { page, settings, action, click, visible, shot } = await open(context);
    await settings(); await click('[data-settings-tab="advanced"]'); await action('settings-tab-content'); await action('add-content');
    await visible('dialog[data-add-stage="source"]');
    const point = await page.eval(() => {
      const rect = document.querySelector('dialog[data-add-stage="source"]').getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    const data = { items: [], files: [folder], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, ...point, data });
    const candidate = '[data-candidate-id="' + deterministicUuid('addition-candidate-docs') + '"]';
    await click(candidate + ' input'); await action('add-continue');
    await shot('add-folder-check', 'dialog[open] [data-dropped-folder]');
  });
}
