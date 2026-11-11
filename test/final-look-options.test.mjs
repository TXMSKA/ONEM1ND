import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { text } from '../gui/app/i18n.mjs';
import { LOOK_OPTIONS } from '../gui/app/settings.mjs';
import { Browser, pngSize } from './visual/chrome.mjs';

const IDS = ['modern', 'high-contrast', 'terminal', 'nocturne', 'nebula', 'txmska', 'coffee-cat', 'ntk'];

test('the look list is Salvia, its alternates, Nocturne, then the older looks', () => {
  assert.deepEqual(LOOK_OPTIONS.map((look) => look.id), IDS);
  assert.deepEqual(LOOK_OPTIONS.map((look) => text('en', look.label)), [
    'Salvia', 'Salvia high contrast', 'Salvia Terminal', 'Nocturne', 'Nebula', 'Waves', 'Toxic', 'Kinetic',
  ]);
  assert.deepEqual(LOOK_OPTIONS.map((look) => text('es', look.label)), [
    'Salvia', 'Salvia alto contraste', 'Salvia Terminal', 'Nocturne', 'Nebula', 'Waves', 'Toxic', 'Kinetic',
  ]);
  assert.equal(new Set(LOOK_OPTIONS.map((look) => look.id)).size, IDS.length);
});

function declaredTokens(css, look) {
  const tokens = new Set();
  for (const block of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    const selectors = block[1].split(',').map((selector) => selector.trim());
    if (!selectors.includes(`[data-look="${look}"]`)) continue;
    for (const property of block[2].matchAll(/(--[\w-]+)\s*:/g)) tokens.add(property[1]);
  }
  return tokens;
}

function channel(value) {
  const hex = value.trim().match(/^#([0-9a-f]{6})$/i);
  if (!hex) return null;
  return [...hex[1].matchAll(/../g)].map((part) => parseInt(part[0], 16));
}

function luminance(rgb) {
  return rgb.map((item) => item / 255).map((item) => (item <= 0.04045 ? item / 12.92 : ((item + 0.055) / 1.055) ** 2.4))
    .reduce((sum, item, index) => sum + item * [0.2126, 0.7152, 0.0722][index], 0);
}

function ratio(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('terminal and nocturne each define every Salvia token', async () => {
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  const required = [...declaredTokens(css, 'high-contrast')];
  assert.ok(required.length > 20);
  for (const look of ['terminal', 'nocturne']) {
    const defined = declaredTokens(css, look);
    for (const token of required) assert.equal(defined.has(token), true, `${look} ${token}`);
  }
});

test('filled text stays at 4.5:1, and at 7:1 in Terminal', async () => {
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  const pairs = [['--accent-ink', '--accent'], ['--me-text', '--me'], ['--error-ink', '--error'], ['--text', '--zone-label'], ['--text', '--card2']];
  for (const look of ['terminal', 'nocturne']) {
    const block = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter((item) => item[1].split(',').map((selector) => selector.trim()).includes(`[data-look="${look}"]`)).map((item) => item[2]).join('\n');
    for (const [ink, fill] of pairs) {
      const foreground = channel(block.match(new RegExp(`${ink}:\\s*([^;]+);`))[1]);
      const background = channel(block.match(new RegExp(`${fill}:\\s*([^;]+);`))[1]);
      assert.ok(foreground && background, `${look} ${ink} on ${fill}`);
      const score = ratio(foreground, background);
      assert.ok(score >= (look === 'terminal' ? 7 : 4.5), `${look} ${ink} on ${fill}: ${score.toFixed(2)}`);
    }
  }
});

test('the approved primary tokens and shared styles are isolated from other looks and imported themes', async () => {
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  const modern = css.match(/:root:not\(\[data-look\]\):not\(\[data-imported\]\), \[data-look="modern"\]:not\(\[data-imported\]\) \{([^}]+)\}/)?.[1];
  assert.ok(modern);
  const ink = channel(modern.match(/--primary-ink:\s*([^;]+);/)[1]);
  for (const key of ['fill', 'hover', 'press']) {
    const fill = channel(modern.match(new RegExp(`--primary-${key}:\\s*([^;]+);`))[1]);
    assert.ok(ratio(ink, fill) >= 4.5, key);
  }
  assert.match(css, /--primary-fill: var\(--accent\);/);
  assert.match(css, /--primary-ink: var\(--accent-ink\);/);
  for (const name of ['o-panel', 'o-row', 'o-msg', 'o-btn', 'o-perm', 'o-check', 'o-opt', 'o-dialog', 'o-field', 'o-select', 'o-menu', 'o-nav']) {
    assert.ok(css.includes(`.${name}`), name);
  }
  assert.match(css, /\.o-btn:not\(\.primary\), \.btn.secondary \{ background: transparent/);
  assert.match(css, /\.o-box:is\(input\):checked/);
  assert.match(css, /\.o-dialog:not\(\[open\]\) \{ display: none/);
});

test('shared components preserve contrast, keyboard access, themes and bounded layouts in headless Chrome', { timeout: 60000 }, async (t) => {
  const root = new URL('../', import.meta.url);
  const server = createServer(async (req, res) => {
    const target = new URL(req.url, 'http://127.0.0.1').pathname;
    if (target === '/') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<!doctype html><html lang="en" data-look="modern"><head><link rel="stylesheet" href="/gui/app/styles.css"></head><body><main id="fixture"></main></body></html>');
      return;
    }
    if (!/^\/gui\/(?:app\/)?[a-z0-9.-]+$/.test(target)) { res.writeHead(404).end(); return; }
    try {
      res.setHeader('content-type', target.endsWith('.css') ? 'text/css' : target.endsWith('.mjs') ? 'text/javascript' : 'font/woff2');
      res.end(await readFile(new URL(target.slice(1), root)));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await Browser.launch();
  t.diagnostic(`Headless browser ${browser.version}`);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport(1440, 900);
  await page.navigate(`http://127.0.0.1:${server.address().port}/`);
  await page.eval(async () => {
    window.components = await import('/gui/app/components.mjs');
    window.copy = await import('/gui/app/i18n.mjs');
    window.startCopy = await import('/gui/app/start-copy.mjs');
    window.looks = await import('/gui/app/looks.mjs');
    const { element, labeledField, showDialog } = window.components;
    const fixture = document.getElementById('fixture');
    fixture.append(element(document, 'button', { id: 'open', type: 'button', class: 'o-btn', text: window.copy.text('en', 'newConversation'),
      onclick: () => showDialog(document, { title: window.copy.text(document.documentElement.lang, 'newConversation'),
        body: window.copy.text(document.documentElement.lang, 'permissionRunCommand'),
        confirm: window.copy.text(document.documentElement.lang, 'approve'), cancel: window.copy.text(document.documentElement.lang, 'deny'),
        onConfirm: async () => { throw new Error(); } }) }));
    const section = element(document, 'section', { class: 'o-panel o-page', id: 'controls' });
    const input = element(document, 'input', { type: 'text', id: 'role', 'aria-describedby': 'extra-hint' });
    section.append(labeledField(document, window.startCopy.startText('en', 'role'), window.startCopy.startText('en', 'executorHint'), input), element(document, 'p', { id: 'extra-hint', text: 'QA' }),
      element(document, 'label', { class: 'o-check' }, element(document, 'input', { type: 'checkbox', class: 'o-box', id: 'always' }),
        element(document, 'span', { id: 'check-label', text: window.copy.text('en', 'alwaysAllowCommand') })),
      element(document, 'div', { class: 'o-acts' },
        element(document, 'button', { id: 'deny', type: 'button', class: 'o-btn', text: window.copy.text('en', 'deny') }),
        element(document, 'button', { id: 'approve', type: 'button', class: 'o-btn primary', text: window.copy.text('en', 'approve') })));
    fixture.append(section);
  });
  const colors = async (selector) => page.eval((target) => {
    const node = document.querySelector(target);
    const style = getComputedStyle(node);
    const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const rgb = value => { context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data]; };
    return { ink: rgb(style.color).slice(0, 3), fill: rgb(style.backgroundColor), radius: style.borderRadius };
  }, selector);
  const capture = async (name) => {
    const { bytes } = await page.screenshot();
    assert.equal(pngSize(bytes).width, page.viewport[0]);
    assert.ok(bytes.length > 1000);
    if (process.env.ONEM1ND_B05_CAPTURES) {
      await mkdir(process.env.ONEM1ND_B05_CAPTURES, { recursive: true });
      await writeFile(path.join(process.env.ONEM1ND_B05_CAPTURES, `${name}.png`), bytes);
    }
  };
  for (const look of IDS) {
    await page.eval(id => new Promise(done => { document.documentElement.dataset.look = id; setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 50); }), look);
    const painted = await colors('#approve');
    assert.ok(ratio(painted.ink, painted.fill.slice(0, 3)) >= (look === 'terminal' ? 7 : 4.5), look);
    assert.equal((await colors('#deny')).fill[3], 0, `${look} secondary is unfilled`);
    if (look === 'modern') {
      assert.deepEqual(painted.ink, [230, 235, 230]);
      assert.deepEqual(painted.fill.slice(0, 3), [79, 107, 69]);
      await page.hover('#approve');
      const hovered = await colors('#approve');
      assert.ok(ratio(hovered.ink, hovered.fill.slice(0, 3)) >= 4.5);
      const point = await page.hover('#approve');
      await page.mouseEvent('mousePressed', point.x, point.y, { button: 'left', buttons: 1 });
      const pressed = await colors('#approve');
      assert.ok(ratio(pressed.ink, pressed.fill.slice(0, 3)) >= 4.5);
      await page.mouseEvent('mouseReleased', point.x, point.y, { button: 'left', buttons: 0 });
    }
    await page.hover('#open');
  }
  await page.eval(() => {
    document.documentElement.dataset.look = 'modern';
    window.looks.applyLookTokens(document.documentElement, { accent: '#d5e0c8', 'accent-ink': '#121512', 'control-radius': '18px', 'radius-card': '22px' });
  });
  const imported = await colors('#approve');
  assert.deepEqual(imported.fill.slice(0, 3), [213, 224, 200]);
  assert.equal(imported.radius, '18px');
  assert.equal((await colors('#deny')).fill[3], 0);
  await page.eval(() => window.looks.applyLookTokens(document.documentElement, null));
  assert.deepEqual((await colors('#approve')).fill.slice(0, 3), [79, 107, 69]);
  const label = await page.eval(() => ({ name: document.getElementById('role').labels[0].textContent,
    describedBy: document.getElementById('role').getAttribute('aria-describedby') }));
  assert.match(label.name, /Role/);
  assert.match(label.describedBy, /^extra-hint field-hint-/);
  await page.eval(() => document.getElementById('always').focus());
  await page.press('Space');
  assert.equal(await page.eval(() => document.getElementById('always').checked), true);
  for (const language of ['en', 'es']) {
    await page.eval(lang => { document.documentElement.lang = lang;
      document.getElementById('open').textContent = window.copy.text(lang, 'newConversation');
      document.querySelector('.o-fl').textContent = window.startCopy.startText(lang, 'role');
      document.querySelector('.o-fh').textContent = window.startCopy.startText(lang, 'executorHint');
      document.getElementById('check-label').textContent = window.copy.text(lang, 'alwaysAllowCommand');
      document.getElementById('approve').textContent = window.copy.text(lang, 'approve');
      document.getElementById('deny').textContent = window.copy.text(lang, 'deny');
    }, language);
    await page.click('#open');
    assert.equal(await page.eval(() => document.activeElement.textContent), text(language, 'deny'));
    await page.press('shift+Tab');
    assert.equal(await page.eval(() => document.activeElement.textContent), text(language, 'approve'));
    assert.notEqual(await page.eval(() => getComputedStyle(document.activeElement).outlineStyle), 'none');
    await page.press('Enter');
    await page.waitFor(() => document.querySelector('[data-dialog-error]'));
    assert.equal(await page.eval(() => document.querySelector('.o-dialog .primary').textContent), text(language, 'retry'));
    assert.equal(await page.eval(() => document.querySelector('[data-dialog-error]').textContent), text(language, 'actionFailed'));
    for (const [width, height] of [[1440, 900], [720, 450], [390, 844]]) {
      await page.setViewport(width, height, { language });
      assert.equal(await page.eval(() => { const r = document.querySelector('.o-dialog').getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }), true);
      await capture(`shared-${language}-${width}`);
    }
    await page.press('Escape');
    await page.waitFor(() => !document.querySelector('dialog'));
    assert.equal(await page.eval(() => document.activeElement.id), 'open');
  }
  await page.setMedia([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  assert.equal(await page.eval(() => getComputedStyle(document.getElementById('approve')).transitionDuration), '0s');
  assert.deepEqual(page.errors, []);
  assert.deepEqual(page.failedRequests, []);
});
