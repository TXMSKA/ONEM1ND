import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWizardServer } from '../../gui/server.mjs';
import { stubAclRunner } from '../../engine/service/security.mjs';
import { text } from '../../engine/texts.mjs';
import { Browser, until } from './chrome.mjs';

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
      await writeFile(path.join(kitPath, 'package.json'), JSON.stringify({ name: 'onem1nd', version: '1.0.0-beta.1', files: ['rules.md', 'files.md'] }));
      await writeFile(path.join(kitPath, 'rules.md'), 'Rules.\n');
      await writeFile(path.join(kitPath, 'files.md'), 'Formats.\n');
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
      await page.focus('#mind-path'); await page.press('Tab');
      assert.equal(await page.eval(() => document.activeElement.id), 'browse-folder');
      await page.press('Tab'); assert.equal(await page.eval(() => document.activeElement.id), 'desktop-shortcut');
      await page.press('Tab'); assert.equal(await page.eval(() => document.activeElement.id), 'continue-button');
      await page.hover('#step-title'); await settle(page);
      const colors = await page.eval(() => {
        const style = getComputedStyle(document.querySelector('#continue-button'));
        return { background: style.backgroundColor, color: style.color };
      });
      assert.deepEqual(colors, { background: 'rgb(79, 107, 69)', color: 'rgb(230, 235, 230)' });
      for (const [folder, kind, key] of [[mindPath, 'missing', 'folderWillCreate'], [empty, 'empty', 'folderWillPopulate'], [current, 'join', 'folderWillJoin'], [older, 'older', 'folderOtherVersion']]) {
        await page.fill('#mind-path', folder); await page.press('Tab');
        await page.waitFor(expected => document.querySelector('#folder-state')?.dataset.kind === expected && document.querySelector('#step-form')?.getAttribute('aria-busy') === 'false', { args: [kind] });
        assert.equal(await page.eval(() => document.querySelector('.o-sn1').textContent), text(language, key));
        assert.equal(await page.eval(() => document.querySelector('#continue-button').disabled), kind === 'older');
        assert.equal(await page.eval(() => document.documentElement.scrollWidth > innerWidth), false);
        await settle(page);
        await page.screenshot(path.join(output, `${language}-${width}-${kind}.png`), [width, height]);
      }
      await page.fill('#mind-path', mindPath); await page.press('Tab');
      await page.waitFor(() => document.querySelector('#folder-state')?.dataset.kind === 'missing' && !document.querySelector('#continue-button').disabled);
      await page.click('#browse-folder');
      await page.waitFor(() => document.querySelector('#step-form')?.getAttribute('aria-busy') === 'false');
      assert.equal(await page.eval(() => document.querySelector('#mind-path').value), mindPath);
      await page.click('#continue-button');
      await until(() => starts === 1, { message: 'the injected service start' });
      await page.waitFor(() => document.querySelector('[data-progress="start"].busy'));
      assert.equal(opened.length, 0);
      assert.equal(await page.eval(() => document.querySelector('.step-count').textContent), text(language, 'stepOfTwo', { step: 2 }));
      await settle(page);
      await page.screenshot(path.join(output, `${language}-${width}-progress.png`), [width, height]);
      release();
      await until(() => opened.length === 1, { message: 'automatic app opening after verified completion' });
      assert.equal(starts, 1);
      assert.equal(await page.eval(() => Boolean(document.querySelector('.setup-summary'))), false);
      assert.deepEqual(page.errors, []);
    });
  }
});
