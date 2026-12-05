import assert from 'node:assert/strict';
import test from 'node:test';
import { answerApproval } from '../engine/service/approvals.mjs';

test('a phone cannot create a standing approval before any persistence access', async () => {
  await assert.rejects(answerApproval({ principal: { unitId: 'root:master', audience: 'phone' } },
    '11111111-1111-4111-8111-111111111111', { decision: 'approve-always', expectedRevision: '0'.repeat(64) }),
  (error) => error.status === 403 && error.code === 'phone_read_only');
});

test('B08 a phone sees a permission request as a card with no Always box and no button for a push, and the computer answers both', async () => {
  const { document, nodes } = await import('./add-dom-fixture.mjs');
  const { renderApproval } = await import('../gui/app/inspector.mjs');
  const { text } = await import('../gui/app/i18n.mjs');
  const t = key => text('en', key), buttons = card => nodes(card).filter(node => node.tagName === 'BUTTON').map(node => node.attributes['data-action']);
  const ask = { id: 'ask', state: 'pending', action: 'process.run', display: 'npm run build', alwaysAllowed: true, desktopOnly: false };
  // Board 5-1a: on the computer Always is a button between Deny and Approve; the phone, below, gets neither Always nor a push button.
  assert.deepEqual(buttons(renderApproval(document, ask, t, () => {}, false, true)), ['deny', 'approve-always', 'approve']);
  const phone = renderApproval(document, ask, t, () => {}, false, false);
  assert.deepEqual(buttons(phone), ['deny', 'approve']);
  assert.equal(nodes(phone).filter(node => node.className === 'o-code')[0].textContent, 'npm run build');
  const push = renderApproval(document, { ...ask, action: 'git.push', desktopOnly: true }, t, () => assert.fail('A phone never answers a push.'), false, false);
  assert.deepEqual(buttons(push), []);
  assert.equal(nodes(push).filter(node => node.attributes?.['data-computer-required'])[0].textContent, t('phoneComputerRequired'));
  assert.equal(nodes(push).filter(node => node.className === 'o-perm-t')[0].textContent, t('permissionPush'));
});
