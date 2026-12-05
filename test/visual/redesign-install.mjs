import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWizardServer } from '../../gui/server.mjs';
import { stubAclRunner } from '../../engine/service/security.mjs';
import { mindKeyFor } from '../../engine/service/paths.mjs';
import { text } from '../../engine/texts.mjs';
import { Browser, until } from './chrome.mjs';
import { pauseResponse } from './desktop-cover-helpers.mjs';

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)));
  });
}

test('redesigned installation renders the real wizard in both languages and opens only after completion', { timeout: 180000 }, async t => {
  const browser = await Browser.launch();
  t.after(() => browser.close());
  const output = path.resolve('.work/redesign-install');
  await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]]) {
    await t.test(`${language} ${width}x${height}`, async context => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-install-visual-'));
      let server, page, release = () => {};
      context.after(async () => {
        release();
        await page?.close();
        await server?.close();
        await rm(root, { recursive: true, force: true });
      });
      const kitPath = path.join(root, 'kit'), homeDir = path.join(root, 'home'), mindPath = path.join(root, 'new');
      await mkdir(kitPath); await mkdir(homeDir);
      await writeFile(path.join(kitPath, 'package.json'), JSON.stringify({ name: 'onem1nd', version: '1.0.0-beta.1', files: ['rules.md', 'files.md', 'knowledge/'] }));
      await writeFile(path.join(kitPath, 'rules.md'), 'Rules.\n');
      await writeFile(path.join(kitPath, 'files.md'), 'Formats.\n');
      // Additionals lists the kit's knowledge modules as one group row (board 1-3a).
      for (const name of ['security', 'design', 'copy', 'product']) {
        await mkdir(path.join(kitPath, 'knowledge', name), { recursive: true });
        await writeFile(path.join(kitPath, 'knowledge', name, 'INDEX.md'), `module: ${name}\n`);
      }
      const empty = path.join(root, 'empty'), current = path.join(root, 'current'), older = path.join(root, 'older');
      await mkdir(empty);
      for (const [folder, version] of [[current, 'onem1nd 1.0.0-beta.1'], [older, '3.0.0']]) {
        await mkdir(path.join(folder, 'user'), { recursive: true });
        await writeFile(path.join(folder, 'rules.md'), 'Existing rules.\n');
        await writeFile(path.join(folder, 'files.md'), 'Existing formats.\n');
        await writeFile(path.join(folder, 'user', 'VERSION'), version + '\n');
      }
      let starts = 0;
      const gate = new Promise(resolve => { release = resolve; });
      const opened = [];
      server = await createWizardServer({ sessionOptions: { kitPath, mindPath, homeDir, cosmicPath: path.join(root, 'Cosmic'), hostname: 'VISUAL',
        language, env: { PATH: '' }, aclRunner: stubAclRunner(), serviceProtect: false, serviceSetup: true, serviceDryRun: false,
        shortcuts: true, folderIconPlatform: 'win32', shortcutFolders: { desktop: null, startMenu: null }, attribRunner: async () => {},
        serviceRunner: async () => assert.fail('No login registration'), serviceQuery: async () => assert.fail('No login query'),
        serviceStart: async () => { starts += 1; await gate; return { viewerUrl: 'http://127.0.0.1:9/gui/viewer' }; } },
        browseFolder: async () => null, openCompletedViewer: async url => opened.push(url) });
      page = await browser.newPage();
      await page.route(() => true, request => new URL(request.url).hostname === '127.0.0.1' ? 'continue' : 'fail');
      await page.setViewport(width, height, { language });
      await page.navigate(server.url);
      await page.waitFor(() => document.querySelector('#folder-state') && !document.querySelector('#step-form[aria-busy="true"]'));
      assert.equal(await page.eval(() => document.querySelector('.step-count').textContent), text(language, 'stepOfTwo', { step: 1 }));
      assert.equal(await page.eval(() => document.querySelectorAll('.progress li').length), 2);
      assert.equal(await page.eval(() => Boolean(document.querySelector('#migrate-legacy, #relay-plus, #join-mind'))), false);
      // Board 1-1a: the first screen holds the folder and nothing else; the shortcut is chosen on Additionals (1-3a) and the Relay+ note shows only when
      // the install began from Relay+ (1-1h), which this wizard did not.
      assert.equal(await page.eval(() => document.querySelector('#step-title').textContent), text(language, 'wLocationTitle'));
      assert.equal(await page.eval(() => Boolean(document.querySelector('#desktop-shortcut, .relay-plus-notice, .o-shortcut'))), false);
      if (width === 1440 || width === 390) { await settle(page); await page.screenshot(path.join(output, `s4-wizard-step1-${language}-${width}.png`), [width, height]); }
      await page.focus('#mind-path'); await page.press('Tab');
      assert.equal(await page.eval(() => document.activeElement.id), 'browse-folder');
      await page.press('Tab'); assert.equal(await page.eval(() => document.activeElement.id), 'continue-button');
      await page.hover('#step-title'); await settle(page);
      const colors = await page.eval(() => {
        const style = getComputedStyle(document.querySelector('#continue-button'));
        return { background: style.backgroundColor, color: style.color };
      });
      assert.deepEqual(colors, { background: 'rgb(79, 107, 69)', color: 'rgb(230, 235, 230)' });
      for (const [folder, kind, key] of [[mindPath, 'missing', 'wCreated'], [empty, 'empty', 'wFilled'], [current, 'join', 'wJoin'], [older, 'older', 'wRefused']]) { // the words of board 1-1a to 1-1d
        await page.fill('#mind-path', folder); await page.press('Tab');
        await page.waitFor(expected => document.querySelector('#folder-state')?.dataset.kind === expected && document.querySelector('#step-form')?.getAttribute('aria-busy') === 'false', { args: [kind] });
        assert.equal(await page.eval(() => document.querySelector('.o-sn1').textContent), text(language, key));
        assert.equal(await page.eval(() => document.querySelector('#continue-button').disabled), kind === 'older');
        assert.equal(await page.eval(() => document.documentElement.scrollWidth > innerWidth), false);
        await settle(page);
        assert.ok(await page.eval(() => {
          const input = document.querySelector('#mind-path');
          return input.scrollWidth - input.scrollLeft <= input.clientWidth + 1;
        }), 'the end of the selected path is visible');
        await page.screenshot(path.join(output, `${language}-${width}-${kind}.png`), [width, height]);
      }
      await page.fill('#mind-path', mindPath); await page.press('Tab');
      await page.waitFor(() => document.querySelector('#folder-state')?.dataset.kind === 'missing' && !document.querySelector('#continue-button').disabled);
      await page.click('#browse-folder');
      await page.waitFor(() => document.querySelector('#step-form')?.getAttribute('aria-busy') === 'false');
      assert.equal(await page.eval(() => document.querySelector('#mind-path').value), mindPath);
      // Continue opens Additionals (board 1-3a): knowledge modules all on, Ollama and Lyra off, the shortcut on, sharing off; Install starts the service.
      await page.click('#continue-button');
      await page.waitFor(() => document.querySelector('#modules-all') && document.querySelector('#desktop-shortcut'));
      assert.equal(starts, 0);
      assert.equal(await page.eval(() => document.querySelector('#step-title').textContent), text(language, 'wAdditionals'));
      assert.deepEqual(await page.eval(() => ['modules-all', 'local-ollama', 'local-lyra', 'desktop-shortcut', 'share-data'].map(id => document.getElementById(id).checked)), [true, false, false, true, false]);
      assert.equal(await page.eval(() => document.querySelector('#continue-button').textContent), text(language, 'install'));
      await settle(page);
      await page.screenshot(path.join(output, `${language}-${width}-additionals.png`), [width, height]);
      // The Knowledge modules open to their rows, one can be off and the group shows some (board 1-3b).
      await page.click('#modules-toggle');
      await page.waitFor(() => document.querySelectorAll('#modules-list input').length === 4);
      await page.click('#module-copy');
      await page.waitFor(() => document.getElementById('modules-all').indeterminate && !document.getElementById('module-copy').checked);
      await settle(page);
      await page.screenshot(path.join(output, `${language}-${width}-additionals-modules.png`), [width, height]);
      await page.click('#module-copy');
      await page.waitFor(() => document.getElementById('modules-all').checked && !document.getElementById('modules-all').indeterminate);
      await page.click('#modules-toggle');
      // Lyra on ticks Ollama and locks it (board 1-3c); off again frees it.
      await page.click('#local-lyra');
      await page.waitFor(() => document.getElementById('local-ollama').checked && document.getElementById('local-ollama').disabled);
      await settle(page);
      await page.screenshot(path.join(output, `${language}-${width}-additionals-lyra.png`), [width, height]);
      await page.click('#local-lyra');
      await page.waitFor(() => !document.getElementById('local-lyra').checked && !document.getElementById('local-ollama').disabled);
      await page.click('#continue-button');
      await until(() => starts === 1, { message: 'the injected service start' });
      await page.waitFor(() => document.querySelector('[data-progress="start"].busy'));
      assert.equal(opened.length, 0);
      assert.equal(await page.eval(() => document.querySelector('.step-count').textContent), text(language, 'stepOfTwo', { step: 2 }));
      await settle(page);
      assert.ok(await page.eval(() => [...document.querySelectorAll('.progress-time')].every(node => {
        // The rows are padded boxes now (board 1-4b): the duration ends at the row's inner edge.
        const row = node.parentElement.getBoundingClientRect(), time = node.getBoundingClientRect();
        return Math.abs(row.right - parseFloat(getComputedStyle(node.parentElement).paddingRight) - time.right) <= 1;
      })), 'every duration aligns at the end of its row');
      await page.screenshot(path.join(output, `${language}-${width}-progress.png`), [width, height]);
      // The service counts these local change files as it stages and publishes the first sync.
      const staging = path.join(root, 'Cosmic', 'onem1nd-service', mindKeyFor(mindPath, process.platform), 'VISUAL', 'staging');
      for (const [directory, phase] of [['changes', 'staging'], ['acked', 'publishing']]) {
        await mkdir(path.join(staging, directory), { recursive: true });
        await writeFile(path.join(staging, directory, 'visual.json'), '{}');
        await page.waitFor((language, phase, formats) => {
          const row = document.querySelector('[data-progress="start"].busy');
          const bar = row?.querySelector('progress[value]');
          if (!bar || bar.value !== 1) return false;
          const expected = formats[phase].replace('{done}', '1').replace('{total}', bar.max.toLocaleString(language));
          return row.querySelector('.sync-detail')?.textContent === expected;
        }, { args: [language, phase, { staging: text(language, 'syncStaging', { done: '{done}', total: '{total}' }),
          publishing: text(language, 'wPublishing', { done: '{done}', total: '{total}' }) /* board 1-4b: "Publishing to the shared folder: 1 of 2." */ }] });
        await page.screenshot(path.join(output, `${language}-${width}-${phase}.png`), [width, height]);
      }
      release();
      await until(() => opened.length === 1, { message: 'automatic app opening after verified completion' });
      assert.equal(starts, 1);
      assert.equal(await page.eval(() => Boolean(document.querySelector('.setup-summary'))), false);
      await page.waitFor(() => document.querySelector('[data-progress="start"].done') && !document.querySelector('.progress-row:not(.done)'));
      await page.screenshot(path.join(output, `${language}-${width}-complete.png`), [width, height]);
      assert.deepEqual(page.errors, []);
    });
  }
});

test('service start failure offers retry at desktop and phone sizes', { timeout: 240000 }, async t => {
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-install'); await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) for (const [width, height] of [[1440, 900], [390, 844]]) {
    await t.test(language + ' ' + width, async context => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-install-failure-'));
      context.after(() => rm(root, { recursive: true, force: true }));
      const kitPath = path.join(root, 'kit'), homeDir = path.join(root, 'home');
      await mkdir(kitPath); await mkdir(homeDir);
      await writeFile(path.join(kitPath, 'package.json'), JSON.stringify({ name: 'onem1nd', version: '1.0.0-beta.1', files: ['rules.md', 'files.md'] }));
      for (const name of ['rules.md', 'files.md']) await writeFile(path.join(kitPath, name), 'Fixture.\n');
      const browse = pauseResponse(), destination = path.join(root, 'mind');
      let starts = 0;
      const server = await createWizardServer({ browseFolder: async () => {
        await browse.promise;
        throw Object.assign(new Error('browse_unavailable'), { code: 'browse_unavailable' });
      }, openCompletedViewer: async () => { throw new Error('Unavailable'); }, sessionOptions: { kitPath, mindPath: destination, homeDir,
        cosmicPath: path.join(root, 'Cosmic'), hostname: 'VISUAL', language, env: { PATH: '' }, aclRunner: stubAclRunner(),
        serviceProtect: false, serviceSetup: true, serviceDryRun: false, shortcuts: false,
        serviceStart: async () => {
          if (++starts === 1) throw new Error('service_unavailable');
          return { viewerUrl: 'http://127.0.0.1:9/gui/viewer' };
        } } });
      const page = await browser.newPage();
      try {
        await page.route(() => true, request => new URL(request.url).origin === new URL(server.url).origin ? 'continue' : 'fail');
        await page.setViewport(width, height, { language });
        await page.navigate(server.url);
        await page.waitFor(() => document.querySelector('#folder-state')?.dataset.kind === 'missing');
        await page.click('#browse-folder');
        try {
          await page.waitFor(() => document.querySelector('#browse-folder[aria-busy="true"] .button-spinner'));
          await page.screenshot(path.join(output, language + '-' + width + '-browsing.png'), [width, height]);
        } finally { browse.release(); }
        await page.waitFor(() => document.querySelector('#status-message:not([hidden])')?.textContent && !document.querySelector('#browse-folder').disabled);
        await page.screenshot(path.join(output, language + '-' + width + '-browse-failed.png'), [width, height]);
        await page.fill('#mind-path', path.join(kitPath, 'files.md')); await page.press('Tab');
        await page.waitFor(() => document.querySelector('#folder-state[data-kind="invalid"]') && document.querySelector('#continue-button').disabled);
        await page.screenshot(path.join(output, language + '-' + width + '-invalid.png'), [width, height]);
        await page.fill('#mind-path', destination); await page.press('Tab');
        await page.waitFor(() => document.querySelector('#folder-state[data-kind="missing"]') && !document.querySelector('#continue-button').disabled);
        // A pre-existing user file needs a decision before the install may write it.
        await mkdir(destination, { recursive: true });
        await writeFile(path.join(destination, 'files.md'), 'Existing local formats.\n');
        // Continue opens Additionals (board 1-3a); Install then finds the file that already exists (board 1-4c).
        await page.click('#continue-button');
        await page.waitFor(() => document.querySelector('#local-lyra') && document.querySelector('#continue-button:enabled'));
        await page.click('#continue-button');
        await page.waitFor(() => document.querySelector('[data-conflict-path] input[value="keep"]:enabled'));
        await page.screenshot(path.join(output, language + '-' + width + '-conflict.png'), [width, height]);
        await page.click('[data-conflict-path] input[value="keep"]');
        await page.waitFor(() => document.querySelector('[data-conflict-path] input[value="keep"]:checked'));
        await page.screenshot(path.join(output, language + '-' + width + '-keep.png'), [width, height]);
        await page.click('[data-conflict-path] input[value="replace"]');
        await page.waitFor(() => document.querySelector('[data-conflict-path] input[value="replace"]:checked'));
        await page.screenshot(path.join(output, language + '-' + width + '-replace.png'), [width, height]);
        await page.click('#continue-button');
        await page.waitFor(() => document.querySelector('[data-progress="start"].fail') && document.querySelector('.setup-failure') &&
          document.querySelector('#continue-button:not([hidden]):enabled') && document.documentElement.lang === navigator.language.split('-')[0]);
        await settle(page);
        await page.screenshot(path.join(output, language + '-' + width + '-failed.png'), [width, height]);
        await page.click('#continue-button');
        await page.waitFor(() => document.querySelector('[data-progress="open"].done') && document.querySelector('#status-message:not([hidden])')?.textContent &&
          document.querySelector('#continue-button:not([hidden]):enabled'));
        await page.screenshot(path.join(output, language + '-' + width + '-open-failed.png'), [width, height]);
      } finally { await page.close(); await server.close(); }
    });
  }
});
