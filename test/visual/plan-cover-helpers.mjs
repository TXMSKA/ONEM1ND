import { desktopScene, jsonReply } from './desktop-cover-helpers.mjs';
import { startText } from '../../gui/app/start-copy.mjs';

const id = '81200000-0000-4000-8000-000000000001';
const unitId = 'project:shop:executor-shop';
const when = '2026-11-12T09:00:00Z';
const cluster = { id, chatId: id, members: [unitId], title: 'Cart 101', revision: 'c1', deleted: false, parentId: null,
  link: { kind: 'repository', projectId: 'shop' }, createdAt: when, updatedAt: when };
const chat = { id, kind: 'group', title: cluster.title, members: ['root:master', unitId], listed: true, revision: 'c2', createdAt: when, updatedAt: when };
const assignment = { kind: 'unit', unitId, runsIn: { client: 'codex', model: 'gpt-5', effort: 'medium' } };
const roles = Object.fromEntries(['coordinator', 'planner', 'builder', 'reviewer'].map(role => [role, assignment]));
const task = { id: 'project:shop:101', title: 'Cart', state: 'pending', assignment };
const texts = ['Notes', 'Cart', 'Release'].map((title, index) => ({ id: 'a1200000-0000-4000-8000-00000000000' + index, title }));
const pageOf = items => ({ items, total: items.length, nextCursor: null });
const reply = data => jsonReply({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: 'visual', eventCursor: '1', sync: 'local', readAt: when } });

export async function planScenes(t, browser, fixture, output, language) {
  const states = {
    ready: '[data-action="run-plan"]', running: '[data-plan-id] [data-action="stop-plan"]',
    stalled: '[data-action="retry-task"]', no_start: '[data-action="retry-start"]', unread: '[data-action="resend"]',
    completed: '[data-plan-id] > p[role="status"]', stopped: '[data-plan-id] > p[role="status"]', failed: '[data-plan-id] > p[role="status"]',
  };
  for (const [state, selector] of Object.entries(states)) {
    await t.test('cluster plan ' + state + ' ' + language, async context => {
      const plan = { id: 'cart-plan', title: 'Cart', branch: 'plan-cart', clusterId: id, chatId: id, mode: 'execution', roles, revision: 'p1',
        approved: state !== 'ready', tasks: [{ ...task, state: state === 'completed' ? 'done' : state === 'failed' ? 'failed' : state === 'ready' ? 'pending' : 'busy' }] };
      const warning = ['stalled', 'no_start', 'unread'].includes(state);
      let listTexts = false;
      const run = { id: 'cart-run', planId: plan.id, state: ['completed', 'stopped', 'failed'].includes(state) ? state : 'open', revision: 'r1',
        attempts: [{ id: 'a1', role: 'builder', taskId: task.id }], watches: [], alerts: warning ? [{ id: 'alert1', kind: state, attemptId: 'a1', recipientId: unitId, told: [] }] : [] };
      const { page, visible, shot, click, action } = await desktopScene(context, browser, fixture, language, output, { route: async (request, url) => {
        const path = url.pathname;
        if (path === '/api/v1/plans' && request.method === 'POST') return jsonReply({ error: { code: 'service_unavailable' } }, 503);
        if (request.method !== 'GET') return;
        if (path === '/api/v1/tasks') return reply(pageOf([]));
        if (path === '/api/v1/void/texts') return reply(pageOf(listTexts ? texts : []));
        if (path.startsWith('/api/v1/void/texts/')) {
          const index = texts.findIndex(item => path.endsWith('/' + item.id));
          const markdown = Array.from({ length: [0, 2, 51][index] ?? 0 }, (_, i) => '- Cart ' + (i + 1)).join('\n');
          return reply({ document: { pages: [{ [language]: markdown }] } });
        }
        if (path === '/api/v1/groups' || path === '/api/v1/clusters') return reply(pageOf([cluster]));
        if (path === '/api/v1/plans') return reply(pageOf([plan]));
        if (path === '/api/v1/chats/' + id) return reply(chat);
        if (path === '/api/v1/chats/' + id + '/messages') return reply(pageOf([]));
        if (path !== '/api/v1/view' && path !== '/api/v1/chats') return;
        const response = await fetch(url, { headers: request.headers }), payload = await response.json();
        if (!response.ok) return jsonReply(payload, response.status);
        if (path.endsWith('/view')) Object.assign(payload.data, { clusters: [cluster], groups: [cluster], chats: [...(payload.data.chats ?? []), chat],
          plans: [plan], runs: plan.approved ? [run] : [] });
        else if (!url.searchParams.has('archived') || url.searchParams.get('archived') !== 'true') {
          payload.data.items.push(chat); payload.data.total++;
        }
        return jsonReply(payload);
      } });
      await visible('[data-conversation-search]');
      await page.fill('[data-conversation-search]', cluster.title);
      await click('[data-conversation="chat:' + id + '"]');
      await visible('[data-cluster-panel="' + id + '"]');
      if (['completed', 'stopped', 'failed'].includes(state)) {
        const label = startText(language, { completed: 'done', stopped: 'stop', failed: 'failed' }[state]);
        await page.waitFor(expected => document.querySelector('[data-plan-id] > p[role="status"]')?.textContent === expected, { args: [label] });
      }
      await shot('cluster-plan-' + state, selector);
      if (state !== 'ready') return;
      await action('run-plan'); await shot('plan-confirm-run', 'dialog[open][data-confirm-plan]');
      await page.press('Escape');
      await action('start-plan'); await shot('plan-empty', '[data-plan-sheet] [data-plan-empty]');
      await action('add-plan-task'); await shot('plan-add-task', '[data-edit-task="new-2"]');
      await action('remove-plan-task');
      await action('plan-from-void'); await shot('plan-void-empty', 'dialog[open][data-plan-void]');
      await page.press('Escape');
      listTexts = true;
      await action('plan-from-void'); await shot('plan-void-choices', 'dialog[open] [data-text-id]');
      await click('[data-text-id="' + texts[1].id + '"]'); await shot('plan-void-imported', '[data-edit-task] + [data-edit-task]');
      await action('plan-from-void'); await click('[data-text-id="' + texts[2].id + '"]');
      await shot('plan-void-truncated', '[data-plan-draft]:has([data-action="add-plan-task"]:disabled) [role="status"]');
      await action('save-plan'); await shot('plan-save-error', '[data-plan-draft] [role="alert"]');
    });
  }
}
