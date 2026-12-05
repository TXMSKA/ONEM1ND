import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSetupSession } from '../engine/setup.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';

const notices = {
  en: 'Relay+ is turned on later in Settings, under Account.',
  es: 'Relay+ se activa después en Ajustes, en Cuenta.',
};

for (const [language, notice] of Object.entries(notices)) {
  test(`the ${language} wizard explains Relay+ and completes a local install`, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 's4-wizard-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const kitPath = path.join(root, 'kit'), mindPath = path.join(root, 'mind'), homeDir = path.join(root, 'home');
    await mkdir(kitPath);
    await mkdir(homeDir);
    await writeFile(path.join(kitPath, 'package.json'), JSON.stringify({ name: 'onem1nd', version: '1.0.0', files: ['rules.md', 'files.md'] }));
    for (const name of ['rules.md', 'files.md']) await writeFile(path.join(kitPath, name), 'Fixture.\n');
    const relayPlusControl = t.mock.fn(() => assert.fail('Setup contacted Relay+'));
    const session = await createSetupSession({ kitPath, mindPath, homeDir, cosmicPath: path.join(root, 'Cosmic'),
      hostname: 'TESTBOX', language, env: { PATH: '' }, oneScreenInstall: true, aclRunner: stubAclRunner(),
      shortcuts: true, folderIconPlatform: 'win32', shortcutFolders: { desktop: null, startMenu: null },
      attribRunner: async () => {}, relayPlusControl });

    const step = await session.getStep();
    assert.equal(step.relayPlusNotice, notice);
    assert.deepEqual(step.fields.map(field => field.id), ['mindPath', 'desktopShortcut']);
    assert.equal(step.values.desktopShortcut, true);
    const progress = await session.answer({ mindPath, ...(language === 'es' ? { relayPlus: false } : {}) });
    assert.equal(progress.id, 'service');
    assert.equal(progress.relayPlusNotice, undefined);
    await session.answer({ confirm: true });
    assert.equal((await session.install()).completed, true);
    const ready = await session.getStep();
    assert.equal(ready.id, 'ready');
    assert.equal(ready.relayPlusNotice, undefined);
    assert.equal(relayPlusControl.mock.callCount(), 0);
  });
}
