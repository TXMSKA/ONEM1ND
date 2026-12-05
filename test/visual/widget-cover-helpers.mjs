import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Browser } from './chrome.mjs';
import { bootWorld } from './core.mjs';
import { makeContext } from './context.mjs';
import { alignClock, chatsBoot, seedChats, startSession, unitToken } from './chats-helpers.mjs';
import { openPhoneAccess, pairPhoneInPage, presentLikeViewer } from './phone-helpers.mjs';
import { floatingControlsFrame, frames } from './widgets.mjs';
import { createWidgetFiles } from '../../gui/widget-windows-host.mjs';
import { desktopScene, jsonReply } from './desktop-cover-helpers.mjs';

const output = path.resolve('.work/redesign-dialogs');
const inline = '.w-inline[data-widget="forecast"]';
const floating = '[data-widget-window][data-widget-id="radio"]';
const action = id => `[data-action="${id}"]`;

async function widgetScenes(context, browser, language, viewport) {
  const [width, height] = viewport;
  const phone = width === 390;
  const world = await bootWorld({ language, look: 'modern', ...chatsBoot });
  context.after(() => world.close());
  const page = await browser.newPage();
  context.after(() => page.close());
  const ctx = makeContext({ task: { viewport, language, look: 'modern' }, world, page, browser, spec: {} });
  context.after(() => ctx.cleanup());
  const seeded = await seedChats(world);
  await startSession(world, seeded.a, { busy: false });
  await page.setViewport(width, height, { mobile: phone, language });
  await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: world.home });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await alignClock(ctx);
  if (phone) {
    await presentLikeViewer(ctx);
    await openPhoneAccess(ctx);
    await pairPhoneInPage(ctx);
  } else {
    await ctx.open({ overseerExists: true });
  }
  await ctx.visible(`[data-conversation="${seeded.a.id}"]`);
  await page.click(`[data-conversation="${seeded.a.id}"]`);
  await ctx.visible('.chat-panel .transcript');
  await page.waitFor(value => document.documentElement.lang === value, { args: [language] });

  async function shot(name, selector) {
    await ctx.visible(selector, { timeout: 30000 });
    await page.rect(selector);
    await page.waitFor(sel => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
    }, { args: [selector], message: `visible widget state: ${name}` });
    await page.eval(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
    await page.screenshot(path.join(output, `widget-${name}-${width}-${language}.png`), viewport);
  }
  async function menu(selector) {
    const { x, y } = await page.point(selector + ' iframe', { forClick: true });
    await page.mouseEvent('mouseMoved', x, y);
    await page.mouseEvent('mousePressed', x, y, { button: 'right', buttons: 2, clickCount: 1 });
    await page.mouseEvent('mouseReleased', x, y, { button: 'right', buttons: 0, clickCount: 1 });
    await ctx.visible(action('context-widget-export'));
  }
  const scenes = { ...frames, 'float-controls': floatingControlsFrame(language) };
  const seed = key => scenes[key].seed(ctx, seeded);
  const setGrant = (id, sites) => world.call('PUT', `/widgets/grants/${ctx.hashes[id]}`, { network: sites });

  // Mint the agent's real file after the fault route is installed. Holding a mint
  // shows the skeleton; refusing that same request shows the failed state.
  async function failedMint(key, name, selector, attribute) {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const unroute = await page.route(request => request.method === 'POST' && request.url.endsWith('/frame'), () => held);
    try {
      await seed(key);
      await shot(name + '-loading', selector + `[${attribute}="loading"] .w-load`);
      release('fail');
      await shot(name + '-failed', selector + `[${attribute}="failed"] .w-fail`);
    } finally { release('fail'); unroute(); }
  }
  await failedMint('chat-controls', 'inline', '.w-inline[data-widget="cart-summary"]', 'data-widget-state');
  await failedMint('float-controls', 'floating', '[data-widget-window][data-widget-id="test-run"]', 'data-widget-load');
  await page.click('[data-widget-id="test-run"] [data-widget-action="close"]');

  await seed('chat-chosen');
  const choices = '.w-inline[data-widget="checkout-options"]';
  await shot('inline-ready', choices + '[data-widget-state="ready"] iframe');
  await menu(choices);
  await shot('plain-menu', action('context-widget-export'));
  await page.press('Escape');
  // The second option's button occupies the centre of the second column.
  const choice = await page.rect(choices + ' iframe');
  await page.click([choice.x + choice.w / 2, choice.y + choice.h - 24]);
  await shot('inline-answered', '[data-widget-answer]');

  await seed('p6-inline-many');
  const request = inline + ' [data-widget-access="ask"]';
  await shot('sites-ask', request + ' [data-action="widget-more-sites"]');
  await ctx.visible(request + ' [data-action="widget-allow"]' + (phone ? ':disabled' : ':enabled'));
  await page.click(request + ' [data-action="widget-more-sites"]');
  if (!phone) await page.waitFor((first, second) => {
    const a = document.querySelector(`.canvas-card[data-unit-id="${first}"]`)?.getBoundingClientRect();
    const b = document.querySelector(`.canvas-card[data-unit-id="${second}"]`)?.getBoundingClientRect();
    return a?.width && b?.width && (a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
  }, { args: [seeded.a.id, seeded.b.id], message: 'both Executor cards to be visible without overlap' });
  await shot('sites-list', request + ' [data-widget-sites]');
  const sites = await page.eval(sel => [...document.querySelectorAll(sel + ' [data-widget-sites] li')].map(n => 'https://' + n.textContent), request);
  await page.press('Escape');
  if (phone) await setGrant('forecast', []);
  else {
    const restore = await page.route(r => r.method === 'PUT' && r.url.includes('/widgets/grants/'), () => 'fail');
    try {
      await page.click(request + ' [data-action="widget-not-now"]');
      await shot('access-error', '[data-widget-notice="error"]');
    } finally { restore(); }
    await page.click(request + ' [data-action="widget-not-now"]');
  }
  await shot('sites-refused', inline + ' [data-action="widget-change"]' + (phone ? ':disabled' : ':enabled'));
  await menu(inline);
  await shot('package-menu', action('context-widget-permissions'));
  await page.click(action('context-widget-permissions'));
  const dialog = 'dialog[open][data-widget-permissions]';
  await shot('permissions', dialog + ' [role="switch"][aria-checked="false"]' + (phone ? ':disabled' : ':enabled'));
  if (!phone) await page.click(dialog + ' [role="switch"]');
  await page.click(action('widget-done'));
  if (phone) await setGrant('forecast', sites.slice(0, 1));
  await page.waitFor(sel => document.querySelector(sel)?.dataset.widgetState === 'ready' && !document.querySelector(sel + ' [data-widget-access]'), { args: [inline] });
  await shot('sites-allowed', inline + '[data-widget-state="ready"] iframe');
  await menu(inline);
  await page.click(action('context-widget-permissions'));
  await shot('permissions-partial', dialog + ' [role="switch"][aria-checked="true"]' + (phone ? ':disabled' : ':enabled'));
  await page.press('Escape');
  const partialFrame = await page.eval(sel => document.querySelector(sel + ' iframe').src, inline);
  await setGrant('forecast', sites);
  // The service acknowledges the grant before the viewer receives it and mints the replacement frame.
  await page.waitFor((sel, previous) => {
    const frame = document.querySelector(sel + '[data-widget-state="ready"] iframe');
    return frame && frame.src !== previous;
  }, { args: [inline, partialFrame], message: 'the forecast with all granted sites to be ready' });
  await menu(inline);
  await page.click(action('context-widget-permissions'));
  await page.waitFor((sel, count) => document.querySelectorAll(sel + ' [role="switch"][aria-checked="true"]').length === count, { args: [dialog, sites.length] });
  await shot('permissions-all', dialog + ' [role="switch"][aria-checked="true"]');
  await page.press('Escape');

  await seed('p6-exp-agent');
  await shot('package-file', '[data-widget-file]');
  const unroute = await page.route(request => request.method === 'GET' && request.url.endsWith('/package'), () => 'fail');
  try {
    // An earlier notice (the access error) may still be on screen: a new one of the same kind would be taken for it and go with it.
    await ctx.gone('[data-widget-notice]');
    await page.click('[data-widget-file]');
    await shot('save-error', '[data-widget-notice="error"]');
  } finally { unroute(); }
  await page.click('[data-widget-file]');
  await shot('saved', '[data-widget-notice="result"]');

  // The window opens on the agent's live message. Nothing is restored from
  // storage and the browser has no desktop detach bridge.
  await seed('p6-float-five');
  const strip = floating + ' [data-widget-strip]';
  await shot('floating-access', strip + ' [data-widget-access="ask"]');
  if (phone) await setGrant('radio', []);
  else await page.click(strip + ' [data-action="widget-not-now"]');
  await shot('floating-refused', strip + ' [data-widget-access="refused"]');
  await menu(floating);
  await shot('floating-menu', action('context-widget-permissions'));
  await page.press('Escape');
  await setGrant('radio', ['https://stream.example.fm']);
  await page.waitFor(sel => document.querySelector(sel)?.dataset.widgetLoad === 'ready' && !document.querySelector(sel + ' [data-widget-access]'), { args: [floating] });
  await shot('floating-allowed', floating + '[data-widget-load="ready"] iframe');
  await page.click(floating + ' [data-widget-action="minimize"]');
  await shot('floating-minimized', floating + '[data-state="minimized"] [data-widget-action="restore"]');
  await page.click(floating + ' [data-widget-action="restore"]');
  const title = floating + ' [data-widget-title]';
  const bar = await page.rect(title);
  await page.drag([bar.x + 35, bar.y + 15], [bar.x + 45, bar.y + 60], { hold: true });
  await shot('floating-moving', floating + '.lift');
  await page.release();
  await page.click(floating + ' [data-widget-action="close"]');

  async function newForecast(key) {
    const existing = await page.eval(() => [...document.querySelectorAll('.w-inline[data-widget="forecast"]')].map(n => n.dataset.widgetMessage));
    await seed(key);
    const id = await page.waitFor(ids => [...document.querySelectorAll('.w-inline[data-widget="forecast"][data-widget-state="ready"]')].find(n => !ids.includes(n.dataset.widgetMessage))?.dataset.widgetMessage, { args: [existing] });
    return `[data-widget-message="${id}"]`;
  }
  const single = await newForecast('p6-inline-one');
  await shot('one-site', single + ' [data-widget-access="ask"] .w-chip:only-child');
  const five = await newForecast('p6-inline-five');
  await shot('five-sites', five + ' [data-widget-access="ask"] .w-chip:nth-child(5):last-child');
  const ownMenu = await newForecast('p6-exp-menu-own');
  await menu(ownMenu);
  await shot('authored-menu', action('context-widget-refresh'));
  await page.press('Escape');
  await seed('float-controls');
  await shot('floating-controls', '[data-widget-window][data-widget-load="ready"] [data-widget-control][data-kind="select"]');
  const asset = ctx.names['test-run'];
  await world.call('POST', `/chats/${seeded.chat.id}/messages`, {
    body: language === 'es' ? 'Vista del registro' : 'Log view',
    attachments: [{ kind: 'widget', path: asset, label: language === 'es' ? 'Registro' : 'Log',
      widget: { id: 'fallback-log', display: 'floating', chrome: 'own', width: 320, height: 200 } }],
  }, { credential: unitToken(world, seeded.a) });
  await shot('floating-fallback', '[data-widget-id="fallback-log"][data-widget-load="ready"][data-chrome="default"] [data-widget-title]');
  await page.click('[data-widget-id="fallback-log"] [data-widget-action="close"]');
  await seed('own-design');
  await shot('floating-own', '[data-widget-id="player"][data-chrome="own"][data-widget-load="ready"] iframe');
  // The authored player exposes its minimize button 98 px from the right
  // edge of the 340 px panel, inside the first row of its controls.
  const player = await page.rect('[data-widget-id="player"] iframe');
  await page.click([player.x + 244, player.y + 28]);
  await shot('floating-own-minimized', '[data-widget-id="player"][data-chrome="own"][data-state="minimized"]');
}

export async function captureWidgets(t) {
  const browser = await Browser.launch();
  t.after(() => browser.close());
  await mkdir(output, { recursive: true });
  // WIDGET_SCENES=<comma list of test names> runs those subtests only (the same habit as ASK_SCENES and SESSION_SCENES).
  const wanted = name => !process.env.WIDGET_SCENES || process.env.WIDGET_SCENES.split(',').includes(name);
  for (const viewport of [[1440, 900], [390, 844]]) for (const language of ['en', 'es']) {
    if (wanted(`widgets ${viewport[0]} ${language}`)) await t.test(`widgets ${viewport[0]} ${language}`, context => widgetScenes(context, browser, language, viewport));
  }
  for (const language of ['en', 'es']) if (wanted('desktop widget controls ' + language)) await t.test('desktop widget controls ' + language, async context => {
    const world = await bootWorld({ language, look: 'modern', ...chatsBoot });
    context.after(() => world.close());
    const seeded = await seedChats(world);
    await startSession(world, seeded.a, { busy: false });
    const files = createWidgetFiles({ downloads: () => world.home, writeFile, randomToken: () => randomUUID().replaceAll('-', '') });
    // The preload normally transports the file bytes to Electron. Here the
    // same save handler writes inside the fixture and returns its real receipt.
    const bridge = `if (window === top && location.origin === ${JSON.stringify(world.origin)}) window.hivem1nd = {
      widgets: {
        async save({ name, bytes }) {
          const response = await fetch('/visual-widget/save', { method: 'POST', body: JSON.stringify({ name, bytes: Array.from(bytes) }) });
          return response.json();
        },
        reveal() { throw new Error('Unexpected native folder action'); },
        detach() { throw new Error('Unexpected native window action'); }
      }
    };`;
    const scene = await desktopScene(context, browser, { desktopUrl: world.url }, language, output, { bridge, route: async (request, url) => {
      if (request.method !== 'POST' || url.pathname !== '/visual-widget/save') return;
      const { name, bytes } = JSON.parse(request.body);
      return jsonReply(await files.save({ name, bytes: Uint8Array.from(bytes) }));
    } });
    const ctx = makeContext({ task: { language, look: 'modern', viewport: [1440, 900] }, world, page: scene.page, browser, spec: {} });
    await scene.click(`[data-conversation="${seeded.a.id}"]`);
    await scene.visible('.chat-panel .transcript');
    await frames['p6-exp-agent'].seed(ctx, seeded);
    await scene.click('[data-widget-file]');
    await scene.shot('widget-saved-on-desktop', '[data-widget-notice="result"] [data-action="widget-notice-action"]');
    await frames['p6-float-five'].seed(ctx, seeded);
    const detach = floating + '[data-widget-load="ready"] [data-widget-action="detach"]';
    await scene.visible(detach);
    await scene.page.hover(detach);
    await scene.shot('widget-detach-tooltip', '[data-widget-layer] [role="tooltip"]');
  });
}
