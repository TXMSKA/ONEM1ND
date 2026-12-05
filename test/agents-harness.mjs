// Settings > Agents drawn on the small DOM of the canvas tests, with the stand-in for the key and local-model routes behind it (agents-standin.mjs).
// The page is drawn again when it says it changed, as the shell does; `settle()` waits for the reads the first drawing started.
import { createAgentsPage } from '../gui/app/settings-agents.mjs';
import { renderSettings } from '../gui/app/settings.mjs';
import { text } from '../gui/app/i18n.mjs';
import { agentsWorld, createStandIn } from './agents-standin.mjs';
import { createDom, fakeTimers } from './canvas-dom-fixture.mjs';

export function mount({ language = 'en', world = agentsWorld({ providers: [{ id: 'claude', accounts: [{ id: 'default', label: 'Ana' }] }] }), stand = createStandIn(), canWrite = true, machine = 'DESKTOP', localMachine = 'DESKTOP' } = {}) {
  const { document, host } = createDom({ language });
  const timers = fakeTimers();
  const acted = [];
  const draws = { count: 0 };
  let panel = null, page = null, current = world;
  const actions = {
    onFind: agent => acted.push(['find', agent.id]), onProviderSignIn: (id, account) => acted.push(['sign-in', id, account]),
    onAddAccount: (client, name) => acted.push(['add-account', client, name]), onRetry: () => acted.push(['reload']),
  };
  function draw() {
    draws.count += 1;
    panel?.remove();
    panel = renderSettings(document, { tab: 'agents', machine, localMachine, language, canWrite, agents: current.agents, accounts: current.accounts, agentsPage: page,
      permissions: { unitGrants: [], agentPermissions: [] }, projects: { clusterLinks: [] }, locations: {}, service: { state: 'running', machine, version: '1.0.0' } },
    (key, values) => text(language, key, values), actions);
    host.append(panel);
    return panel;
  }
  page = createAgentsPage({ call: stand.call, changed: draw, later: (fn, ms) => timers.set(fn, ms), clear: id => timers.clear(id) });
  const api = {
    document, host, page, stand, timers, acted, draws, actions,
    draw, get panel() { return panel; },
    set world(value) { current = value; },
    async settle() { await page.actions.refresh(); return panel; },
    group: id => panel.querySelector(`[data-settings-group="${id}"]`),
    // A provider row as the person reads it: name, second line, state, button.
    rows(id) {
      return (api.group(id)?.querySelectorAll('.settings-summary-row') ?? []).map(row => {
        const [, identity, status, button] = row.children;
        return { name: identity.children[0].textContent, sub: identity.children[1]?.textContent ?? '', status: status.textContent, button: button?.textContent ?? null, node: row, buttonNode: button ?? null, state: status.className };
      });
    },
    click(node, event = {}) { node.fire('click', { detail: 1, ...event }); },
    type(node, value) { node.value = value; node.fire('input', {}); },
    async flush() { for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setImmediate(resolve)); },
    walk(visit, root = null) { const go = node => { visit(node); for (const child of node.children ?? []) go(child); }; go(root ?? panel); },
  };
  return api;
}
