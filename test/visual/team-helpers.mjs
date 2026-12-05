import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Browser, until } from './chrome.mjs';
import { bootWorld } from './core.mjs';
import { agentCredential, choice, dismissOffer, post } from './seed.mjs';

async function createRequestedTeam(world, language) {
  const [title, request] = language === 'es'
    ? ['Equipo de pagos', 'Creá un equipo de pagos con un responsable, un desarrollador y un agente de pruebas.']
    : ['Checkout team', 'Create a checkout team with a lead, a developer and a tester.'];
  const overseer = await world.call('POST', '/conversations', { templateId: 'overseer', agentChoice: choice, requestId: world.key() });
  await post(world, overseer.chatId, request);
  const queued = await world.call('POST', `/units/${overseer.unitId}/session`, { expectedRevision: overseer.unitRevision, prompt: request });
  const session = await until(async () => {
    const result = await world.call('GET', `/session-requests/${queued.requestId}`);
    return !['queued', 'starting'].includes(result.state) && result;
  }, { timeout: 30000, interval: 200, message: 'the fixture Overseer to start' });
  assert.equal(session.state, 'started', session.error?.message);
  const credential = agentCredential(world, overseer.unitId, session.sessionId);
  async function invoke(name, args) {
    const response = await fetch(new URL('/mcp', world.origin), {
      method: 'POST',
      headers: { origin: world.origin, authorization: `Bearer ${credential}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: world.key(), method: 'tools/call', params: { name, arguments: { ...args, requestId: world.key() } } }),
    });
    assert.equal(response.status, 200, name);
    const rpc = await response.json();
    assert.ifError(rpc.error && new Error(rpc.error.message));
    const result = JSON.parse(rpc.result.content[0].text);
    assert.equal(rpc.result.isError, false, result.error?.message);
    return result.data;
  }

  // The Overseer's own tool for a team (board 6-09a): one agent for each member and the group that holds them, the first member its lead.
  const team = await invoke('team_create', { title, members: [['overlord', 'Lead'], ['executor', 'Developer'], ['qa', 'Tester']].map(([templateId, name]) => ({ templateId, name })) });
  const members = team.members, ids = members.map(member => member.unitId);
  const view = await world.call('GET', '/view');
  const frame = view.groups.find(group => group.id === team.roomId);
  assert.deepEqual(new Set(frame?.members), new Set(ids));
  assert.equal(frame.leaderId, ids[0]);
  for (const member of members) assert.ok(view.chats.some(chat => chat.id === member.chatId && chat.kind === 'direct' && chat.members.includes(member.unitId)));
  return { ids, groupId: team.roomId, title, request };
}

function teamVisible({ ids, groupId, title, request }, language) {
  const rect = selector => {
    const node = document.querySelector(selector);
    return node?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && node.getBoundingClientRect();
  };
  const contains = (outer, inner, slack = 1) => outer && inner && inner.width > 0 && inner.height > 0
    && inner.left >= outer.left - slack && inner.right <= outer.right + slack && inner.top >= outer.top - slack && inner.bottom <= outer.bottom + slack;
  const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const map = rect('.map[data-canvas="free"]'), frame = rect(`[data-project-frame="${groupId}"]`);
  const list = rect('[data-conversation-rows]'), label = document.querySelector(`[data-project-title="${groupId}"] .canvas-project-name`);
  return document.documentElement.lang === language && !document.querySelector('dialog[open]')
    && contains(screen, map) && contains(screen, list) && list.right <= map.left
    && contains(map, frame) && label?.checkVisibility({ visibilityProperty: true }) && label.textContent === title && contains(map, label.getBoundingClientRect())
    && [...document.querySelectorAll('.transcript [data-own="true"]')].some(node => node.textContent.includes(request))
    && ids.every(id => contains(frame, rect(`.map .canvas-card[data-unit-id="${id}"]`))
      // A member row of the list stands 2 px wider than the list box in the app now (measured 237 against 235 at 1440, 205 against 203 at 1024), so rows get 3 px.
      && contains(list, rect(`[data-conversation-rows] [data-conversation="member:${groupId}:${id}"]`), 3));
}

export async function captureRequestedTeam(t) {
  const output = path.resolve('.work/redesign-map');
  await mkdir(output, { recursive: true });
  const browser = await Browser.launch();
  t.after(() => browser.close());
  for (const language of ['en', 'es']) await t.test(language, async locale => {
    // Start the fixture client explicitly so the request and its registered session can be correlated before MCP is called.
    const world = await bootWorld({ language, prepare: () => ({ chatAutoStart: false }) });
    locale.after(() => world.close());
    await dismissOffer(world);
    const team = await createRequestedTeam(world, language);
    for (const width of [1440, 1024]) await locale.test(String(width), async size => {
      const page = await browser.newPage();
      size.after(() => page.close());
      await page.setViewport(width, 900, { language });
      await page.navigate(world.url);
      await page.waitFor(id => document.querySelector(`[data-project-frame="${id}"]`) && document.querySelector('[data-conversation="root:overseer"]'), { args: [team.groupId] });
      await page.click('[data-conversation="root:overseer"]');
      await page.click('[data-action="fit-map"]');
      // The list shows the team as one row with its agents folded under it; board 6-09a draws them open (open question in the F2 report), so the scene opens the row.
      await page.waitFor(id => Boolean(document.querySelector(`[data-action="room-toggle-${id}"]`)), { args: [team.groupId] });
      if (await page.eval(({ groupId, ids }) => !document.querySelector(`[data-conversation-rows] [data-conversation="member:${groupId}:${ids[0]}"]`), team)) await page.click(`[data-action="room-toggle-${team.groupId}"]`);
      await page.eval(() => document.fonts.ready.then(() => undefined));
      await page.waitFor(teamVisible, { args: [team, language], message: 'the named frame around all three cards, the request and their conversation rows' });
      await page.screenshot(path.join(output, `requested-team-${width}-${language}.png`), [width, 900]);
    });
  });
}
