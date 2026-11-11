import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { text } from '../gui/app/i18n.mjs';
import { START_COPY, startText } from '../gui/app/start-copy.mjs';
import { text as setupText } from '../engine/texts.mjs';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'gui', 'app');

test('every literal copy key the desktop shell asks for exists in English and Spanish', () => {
  const used = new Map();
  for (const name of readdirSync(APP).filter(file => file.endsWith('.mjs'))) {
    const source = readFileSync(path.join(APP, name), 'utf8');
    for (const match of source.matchAll(/\btext\(\s*(?:app\.language|language|lang)\s*,\s*["']([A-Za-z0-9_]+)["']/g)) used.set(match[1], name);
  }
  assert.ok(used.size > 50, 'the scan finds the shell copy keys');
  const missing = [];
  for (const [key, file] of used) {
    for (const language of ['en', 'es']) {
      try { text(language, key); } catch { missing.push(`${key} (${language}, ${file})`); }
    }
  }
  assert.deepEqual(missing, []);
});

test('the folder delete questions count one text or board in the singular', async () => {
  const { cardinal } = await import('../gui/app/i18n.mjs');
  for (const [key, en, es] of [['deleteTextFolderScope', '1 text go', '1 texto con'], ['deleteBoardFolderScope', '1 board go', '1 tablero']]) {
    assert.match(cardinal('en', key, 1), new RegExp(en));
    assert.match(cardinal('es', key, 1), new RegExp(es));
    assert.match(cardinal('en', key, 3), /3 (texts|boards) go/);
  }
});

test('the approved shared copy is bilingual and interpolates actual names and counts', () => {
  const variables = { count: 3, folders: 2, name: 'QA', agent: 'Codex', time: '09:00', machine: 'FIXTURE' };
  const keys = ['conversations', 'newConversation', 'canvasEmpty', 'canvasEmptyHint', 'ready', 'waitingForPermission',
    'messageTo', 'permissionRunCommand', 'alwaysAllowCommand', 'cardOpen', 'cardMessage', 'cardPause', 'cardResume', 'cardMore',
    'canvasNewNote', 'canvasNewGroup', 'canvasAddRepository', 'canvasAddBoard', 'canvasPaste', 'canvasFit', 'canvasFitToView',
    'canvasGroup', 'canvasSelectedOne', 'canvasSelectedOther', 'canvasConnectTo', 'settingsAppearance', 'settingsAgentsAccounts',
    'settingsFolderDevices', 'settingsAdvanced', 'settingsAccountName', 'settingsNoAccount', 'settingsSignIn', 'settingsAddAgent',
    'settingsAlwaysAllowed', 'settingsCommandForOne', 'settingsCommandForOther', 'settingsReviewPermissions', 'lastRead', 'serviceRunning'];
  for (const key of keys) {
    const templates = ['en', 'es'].map(language => text(language, key));
    const placeholders = templates.map(value => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort());
    assert.deepEqual(placeholders[0], placeholders[1], key);
    for (const language of ['en', 'es']) assert.doesNotMatch(text(language, key, variables), /\{\w+\}/, key);
  }
  for (const [key, pair] of Object.entries(START_COPY)) {
    assert.equal(pair.length, 2, key);
    assert.ok(pair.every(value => typeof value === 'string' && value.trim()), key);
    assert.deepEqual([...pair[0].matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort(),
      [...pair[1].matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort(), key);
  }
  assert.equal(startText('es', 'sameAsOverseer', variables), 'El mismo que el Overseer, Codex');
  assert.equal(text('es', 'alwaysAllowCommand'), 'Permitir siempre este comando a este agente');
  assert.equal(text('en', 'serviceRunning', variables), 'Service running on FIXTURE');
  assert.equal(text('es', 'lastRead', variables), 'Actualizado a las 09:00');
  for (const language of ['en', 'es']) {
    for (const key of ['stepOfTwo', 'folderWillCreate', 'folderWillCreateHint', 'folderWillPopulate', 'folderWillPopulateHint',
      'folderWillJoin', 'folderWillJoinHint']) assert.ok(setupText(language, key, { step: 1 }));
  }
  assert.equal(setupText('es', 'step2Description'), 'La M1ND guarda los agentes, las conversaciones, los tableros y los textos.');
});
