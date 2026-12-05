import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deviceRow, deviceText, putOutSpec } from '../gui/app/devices-view.mjs';
import { text } from '../gui/app/i18n.mjs';
import { renderBar } from '../gui/app/main.mjs';
import { roomText } from '../gui/app/room-view.mjs';
import { sessionText } from '../gui/app/session-copy.mjs';
import { startText } from '../gui/app/start-copy.mjs';
import { sweepText } from '../gui/app/stop-all-view.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

// The inspector and the More menu share this private pair in main.
const main = readFileSync(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
const removal = JSON.parse(main.match(/function removalText\b[^}]+?confirm:\s*(\[[^\]]+\])/s)[1]);
const inventory = [
  [text, 'settingsDevices settingsService settingsAlwaysAllowed settingsAgentPermissions settingsClusterLinks settingsKnowledge settingsAddressStyle settingsOnDemand settingsOptional menuDeleteSelected clearSelection canvasSetLead removeFromList settingsCopyPath widgetExport endedWithoutAnswer runTask runChat'],
  [deviceText, 'title waiting hostOn putOut endAccess kindComputer kindPhone pairTitle'],
  [startText, 'menuNewOverlord menuNewExecutor menuNewCustom transcript openEditor'],
  [roomText, 'oneLine fullLines'],
  [sessionText, 'autoTitle worksInNone'],
  [sweepText, 'menuStop menuResume'],
];

// Visible labels in the creation menus.
const menus = [
  ['Map background', startText, 'menuNewAgentMap menuNewCluster menuFit menuOverseer'],
  ['Hierarchy agent', startText, 'menuOpenChat menuConnect menuMove menuNewReport'],
  ['Hierarchy cluster', startText, 'menuRemoveLink'], // Add agent is two words in board 6-03a
  ['Canvas background', text, 'canvasConversation canvasNote canvasGroupNoun canvasRepository canvasBoard canvasFit'],
  ['Canvas removal including notes', text, 'canvasRemove'],
  ['Dropped connection without a cluster', startText, 'menuNeedsCluster'],
];

const oneWord = /^\p{L}[\p{L}\p{M}]*$/u;

for (const [index, language] of ['en', 'es'].entries()) {
  const labels = (lookup, keys) => keys.split(' ').map(key => lookup(language, key));
  const t = key => text(language, key);
  const start = key => startText(language, key);
  const device = key => deviceText(language, key);
  const session = key => sessionText(language, key);
  const pending = count => text(language, count === 1 ? 'waitingOnYouOne' : 'waitingOnYouOther', { count });
  const name = 'North Studio';

  test(language + ' inventory contains one word per label', () => {
    const all = inventory.flatMap(([lookup, keys]) => labels(lookup, keys));
    assert.deepEqual(all.filter(label => !oneWord.test(label)), []);
    assert.equal(text(language, 'finalAgentsOn', { machine: name }), name);
    for (const count of [1, 37]) {
      assert.equal(pending(count).replace(String(count), '').trim(), ['Pending', 'Pendientes'][index]);
    }
    assert.ok(text(language, 'deleteManyTitle', { count: 37 }).includes('37'));
  });

  test(language + ' agent removal uses the agreed word', () => {
    assert.equal(removal[index], ['Remove', 'Quitar'][index]);
  });

  function openBar(waiting, mode = 'map') {
    const { document, host } = createDom({ language });
    document.body = host;
    const app = { root: host, layout: 'desktop', language, mode, store: { capabilities: [] } };
    const bar = renderBar(app, t, { waiting });
    host.append(bar);
    bar.querySelector('[data-action="bar-more"]').fire('click');
    return host.querySelector('[role="menu"]');
  }

  test(language + ' More shows distinct options and preserves the pending count', () => {
    for (const count of [1, 37]) {
      const menu = openBar(count);
      const entries = menu.querySelectorAll('[role="menuitem"]');
      const names = entries.map(item => item.textContent.replace(String(count), '').trim());
      assert.equal(new Set(names).size, entries.length);
      assert.ok(!names.includes(menu.getAttribute('aria-label')));
      assert.equal(menu.querySelector('[data-action="context-phone"]').textContent, ['Pair', 'Emparejar'][index]);
      assert.ok(menu.querySelector('[data-action="context-waiting"]').textContent.includes(String(count)));
    }
  });

  test(language + ' More renders the pending count as a separate badge', () => {
    const pendingItem = openBar(37).querySelector('[data-action="context-waiting"]');
    assert.ok(pendingItem.children.some(child => child.tagName !== '#TEXT' && child.textContent === '37'));
  });

  test(language + ' More on Settings does not offer the current page', () => {
    const options = openBar(0, 'settings').querySelectorAll('[role="menuitem"]');
    assert.ok(options.every(option => option.textContent !== t('settings')));
  });

  for (const [menu, lookup, keys] of menus) {
    test(language + ' ' + menu + ' one-word labels', () => {
      assert.deepEqual(labels(lookup, keys).filter(label => !oneWord.test(label)), []);
    });
  }

  test(language + ' removal and revocation name the device in the dialog and receipt', () => {
    for (const [kind, action, title, doneKey, done] of [
      ['computer', ['Remove', 'Quitar'], ['Remove North Studio?', '¿Quitar North Studio?'], 'putOutDone', ['North Studio removed', 'Se quitó North Studio']],
      ['phone', ['Revoke', 'Revocar'], ['Revoke North Studio?', '¿Revocar North Studio?'], 'accessEnded', ['North Studio revoked', 'Se revocó North Studio']],
    ]) {
      const item = { id: kind, kind, name, state: kind === 'phone' ? 'connected' : 'online' };
      const spec = putOutSpec(language, item);
      assert.equal(deviceRow(item, { language }).menu.at(-1).label, action[index]);
      assert.equal(spec.confirm, action[index]);
      assert.equal(spec.title, title[index]);
      assert.equal(deviceText(language, doneKey, { name }), done[index]);
    }
    assert.equal(device('ended'), ['Access ended', 'Acceso finalizado'][index]);
  });

  test(language + ' options differ from siblings and their menu and page titles', () => {
    const check = (titles, options) => {
      const normalize = label => label.trim().toLocaleLowerCase(language);
      const parents = titles.map(normalize);
      const seen = new Set();
      for (const label of options) {
        const word = normalize(label);
        assert.ok(!parents.includes(word), label + ' repeats ' + titles.join(' / '));
        assert.ok(!seen.has(word), label + ' occurs twice under ' + titles.join(' / '));
        seen.add(word);
      }
    };
    const more = start('moreMenu');
    check([t('settings')], labels(text, 'settingsGeneral settingsAgents settingsProjects settingsContent settingsDevices'));
    check([t('settingsGeneral')], [t('settingsService')]);
    check([t('settingsAgents')], [text(language, 'finalAgentsOn', { machine: name }), t('settingsAlwaysAllowed')]);
    check([t('settingsAlwaysAllowed')], labels(text, 'settingsStanding settingsAgentPermissions'));
    check([t('settingsReview')], [t('settingsOptional')]);
    check([t('settingsAgents')], labels(text, 'settingsAuto settingsOnDemand'));
    check([t('settingsProjects')], [t('settingsClusterLinks')]);
    check([t('settingsContent')], labels(text, 'settingsFeatures settingsKnowledge settingsPreferences'));
    check([t('settingsPreferences')], [t('settingsAddressStyle')]);
    check([t('settingsAddressStyle')], labels(text, 'settingsImpersonal settingsFormal settingsExplanatory'));
    check([device('title'), device('add')], labels(deviceText, 'kindComputer kindPhone'));
    for (const [kind, state] of [['computer', 'online'], ['phone', 'connected']]) {
      const row = deviceRow({ id: kind, kind, name, state }, { language });
      check([device('title'), deviceText(language, 'moreFor', { name })], row.menu.map(item => item.label));
    }
    check([start('mapMenuLabel')], labels(startText, 'menuOverseer menuNewAgentMap menuNewCluster menuFit'));
    const actions = startText(language, 'menuLabel', { name });
    check([actions], [...labels(startText, 'menuOpenChat menuConnect menuMove menuNewReport menuRename menuRemove menuDelete'), ...labels(text, 'startSession stopSession details')]);
    check([actions], labels(startText, 'menuOpen menuNewAgent menuRename menuExpand menuCollapse menuRemoveLink menuDelete'));
    const reporting = startText(language, 'dropMenuLabel', { name });
    check([reporting], labels(startText, 'menuNewOverlord menuNewExecutor menuNewCustom'));
    check([reporting], [start('menuNeedsCluster')]);
    check([text(language, 'finalSelection', { count: 3 })], labels(text, 'menuDeleteSelected clearSelection'));
    check([t('canvasMenuLabel')], [...labels(text, 'canvasConversation canvasNote canvasGroupNoun canvasRepository canvasBoard canvasPaste canvasFit'), start('menuOverseer'), start('menuNewCluster')]);
    for (const repo of ['canvasAddRepository', 'canvasNoRepository']) {
      for (const board of ['canvasAddBoard']) {
        check([t('canvasMenuLabel')], [...labels(text, 'newConversation canvasNewNote canvasNewGroup canvasPaste canvasFitToView'), t(repo), t(board), start('menuOverseer'), start('menuNewCluster')]);
      }
    }
    const card = text(language, 'canvasCardActions', { name });
    check([card], [...labels(text, 'cardOpen canvasSetLead canvasDisconnect startSession stopSession details delete'), start('menuRename')]);
    check([card], labels(text, 'canvasEdit canvasDisconnect canvasRemove'));
    check([card], labels(text, 'cardOpen canvasDisconnect canvasRemove delete'));
    check([more], [start('transcript'), ...labels(text, 'rename pin removeFromList reopenChat'), removal[index]]);
    check([actions, t('settingsProjects')], [start('openEditor'), ...labels(text, 'settingsCopyPath settingsUnlink')]);
    for (const key of ['oneLine', 'fullLines']) check([roomText(language, 'moreMenu')], [roomText(language, key), t('delete')]);
    check([t('widgetMenu')], labels(text, 'widgetPermissions widgetExport'));
    for (const key of ['menuStop', 'menuResume']) {
      check([t('finalMore'), t('map')], [...labels(text, 'details queueTitle settings'), pending(5).replace('5', '').trim(), device('pairTitle'), sweepText(language, key)]);
    }
    check([t('waiting')], [t('endedWithoutAnswer')]);
    check([session('effort')], labels(sessionText, 'autoTitle minimal low medium high xhigh max'));
    check([session('worksIn')], [session('worksInNone')]);
    check([t('runsAs')], labels(text, 'runTask runChat'));
  });
}
