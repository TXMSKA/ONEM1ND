// Widgets in the chat and floating in the app, frames 1.1 to 1.4 and 2.1 to 2.10 of the board "ONEM1ND: widgets", at 1440x900 in English on the Salvia look.
//
//   node test/visual/widgets.mjs                     writes chat-options, chat-chosen, chat-controls, chat-states, float-one, float-move,
//                                                    float-min, float-few, float-many, float-controls, own-design, own-design-min and
//                                                    sizes to .tmp/074-captures
//   node test/visual/widgets.mjs --only float-one,sizes   only those frames
//
// The fifteen frames of the permission and export screens (p6-inline-one, p6-inline-five, p6-inline-many, p6-inline-list, p6-inline-refused,
// p6-inline-allowed, p6-float-one, p6-float-five, p6-float-refused, p6-exp-menu-own, p6-exp-menu-plain, p6-exp-menu-float, p6-perm-dialog,
// p6-exp-agent and p6-saved) use packages built from a folder with packFolder, the answers of the person written through the grants route,
// and real right-clicks inside the frame.
//   node test/visual/widgets.mjs --out <dir>
//
// Each frame boots the actual core on a loopback port (a temporary M1ND), writes the widget as a real HTML file into the message
// assets of that M1ND, posts the agent's message through the core with the widget part, and opens the app headless in Chrome. The
// widgets use only the kit classes. The choice in frame 1.2 is made by clicking inside the frame, so it goes through the whole
// path: the widget's send, the focus rule, the person's message with its widget-answer part and the line "Sent from the widget".
// The loading and failed states of frame 1.4 are reached by holding and failing the request for the frame address.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Browser, until } from './chrome.mjs';
import { bootWorld } from './core.mjs';
import { makeContext } from './context.mjs';
import { alignClock, chatsBoot, say, seedChats, startSession, unitToken } from './chats-helpers.mjs';
import { packFolder } from '../../engine/service/widget-package.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VIEWPORT = [1440, 900];
const CHECK = 'M5 12.5l4.5 4.5L19 7';

const OPTIONS_WIDGET = `<style>
.opts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.thumb { position: relative; height: 74px; border-radius: 6px; background: var(--ow-bg); overflow: hidden; }
.thumb i { position: absolute; display: block; border-radius: 3px; background: var(--ow-card2); }
.thumb i.a { background: #4f6b45; }
.opts .ow-option { grid-template-columns: minmax(0, 1fr); }
.ol { margin: 0; color: var(--ow-text); font-size: 12.5px; font-weight: 700; line-height: 16px; }
@media (max-width: 300px) {
  .ol { min-height: 32px; }
  .opts .ow-button { padding-inline: 2px; }
  .opts .chosen { gap: 2px; }
}
.chosen { height: 30px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; color: var(--ow-text); font-size: 12.5px; font-weight: 700; }
.chosen svg { width: 14px; height: 14px; fill: none; stroke: var(--ow-accent); stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
</style>
<div class="opts" id="opts"></div>
<script>
var THUMBS = {
  one: '<i style="left:14px;top:8px;width:72px;height:9px"></i><i style="left:14px;top:22px;width:72px;height:9px"></i><i style="left:14px;top:36px;width:72px;height:9px"></i><i class="a" style="left:14px;top:54px;width:72px;height:12px"></i>',
  two: '<i style="left:8px;top:8px;width:52px;height:9px"></i><i style="left:8px;top:22px;width:52px;height:9px"></i><i style="left:8px;top:36px;width:52px;height:9px"></i><i style="left:66px;top:8px;width:30px;height:40px"></i><i class="a" style="left:66px;top:54px;width:30px;height:12px"></i>',
  steps: '<i class="a" style="left:12px;top:8px;width:22px;height:6px"></i><i style="left:39px;top:8px;width:22px;height:6px"></i><i style="left:66px;top:8px;width:22px;height:6px"></i><i style="left:12px;top:24px;width:76px;height:9px"></i><i style="left:12px;top:38px;width:76px;height:9px"></i><i class="a" style="left:58px;top:54px;width:30px;height:12px"></i>'
};
var OPTIONS = [['one', 'A', 'One column'], ['two', 'B', 'Two columns'], ['steps', 'C', 'Steps']];
var chosen = null;
function draw() {
  var root = document.getElementById('opts');
  root.innerHTML = '';
  OPTIONS.forEach(function (option) {
    var card = document.createElement('div');
    card.className = 'ow-option' + (chosen === option[1] ? ' on' : '');
    card.innerHTML = '<div class="thumb">' + THUMBS[option[0]] + '</div><div><p class="ol">' + option[1] + '. ' + option[2] + '</p></div>';
    if (chosen === option[1]) {
      var mark = document.createElement('span');
      mark.className = 'chosen';
      mark.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${CHECK}"></path></svg>Chosen';
      card.appendChild(mark);
    } else {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'ow-button' + (chosen ? ' quiet' : '');
      button.textContent = 'Choose';
      button.addEventListener('click', function () {
        chosen = option[1];
        onem1nd.send('Option ' + option[1] + ', ' + option[2]);
        draw();
      });
      card.appendChild(button);
    }
    root.appendChild(card);
  });
}
draw();
</script>
`;

const CONTROLS_WIDGET = `<style>
.form { display: grid; gap: 12px; }
.val { min-width: 40px; color: var(--ow-text); font-size: 13px; line-height: 18px; text-align: right; }
.line { display: flex; align-items: center; gap: 10px; }
</style>
<div class="form">
  <div class="ow-field"><span class="ow-label">Corner radius</span><span class="line"><input id="radius" type="range" class="ow-slider" min="0" max="30" value="12"><span class="val" id="value">12 px</span></span></div>
  <div class="ow-field"><span class="ow-label">Shipping estimate</span><span><input type="checkbox" class="ow-toggle" checked aria-label="Shipping estimate"></span></div>
  <div class="ow-field"><span class="ow-label">Density</span><span><span class="ow-seg"><button type="button">Compact</button><button type="button" class="on">Comfortable</button></span></span></div>
  <div class="ow-field"><span class="ow-label">Coupon label</span><input class="ow-input" value="Promo code" aria-label="Coupon label"></div>
  <div class="ow-row"><button type="button" class="ow-button quiet">Reset</button><button type="button" class="ow-button">Apply</button></div>
</div>
<script>
document.getElementById('radius').addEventListener('input', function (event) { document.getElementById('value').textContent = event.target.value + ' px'; });
</script>
`;

// The agent's message with a widget: the file goes into the message assets of the M1ND, as the copy of an attached file does,
// and the message names it.
async function widgetMessage(ctx, chat, agent, { body, html, label, id, height }) {
  const { world } = ctx;
  const name = `${randomUUID()}.html`;
  const directory = path.join(world.mind, 'user', 'relay', 'assets');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, name), html);
  ctx.advance(1500);
  await world.call('POST', `/chats/${chat.id}/messages`, { body, attachments: [{ kind: 'widget', path: name, label, widget: { id, display: 'inline', height } }] }, { credential: unitToken(world, agent) });
  return name;
}

const person = async (ctx, chat, body) => { ctx.advance(1500); await say(ctx.world, chat.id, body); };
const agentSays = async (ctx, chat, agent, body) => { ctx.advance(1500); await say(ctx.world, chat.id, body, unitToken(ctx.world, agent)); };

const rowOf = agent => `[data-conversation="${agent.id}"]`;

// The app opens on the Overseer; the agent's row of the conversation list opens its chat.
async function open(ctx, agent, messages) {
  await ctx.page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await alignClock(ctx);
  await ctx.open({ overseerExists: true });
  await ctx.visible(rowOf(agent), { timeout: 30000 });
  await ctx.page.click(rowOf(agent));
  await ctx.page.waitFor(count => document.querySelectorAll('.chat-panel .transcript [data-message]').length >= count, { args: [messages], timeout: 30000, message: 'the conversation of the agent' });
}

// The widget of the message is shown: its box says ready and its frame has the height the widget reported.
const frameReady = (ctx, index = 0) => ctx.page.waitFor(n => {
  const box = document.querySelectorAll('.chat-panel .transcript .w-inline')[n];
  const frame = box?.querySelector('iframe');
  return box?.getAttribute('data-widget-state') === 'ready' && frame && frame.getBoundingClientRect().height > 60;
}, { args: [index], timeout: 30000, message: 'the widget to be ready' });

// ---- floating widgets, frames 2.1 to 2.10
//
// The widgets are real documents built with the kit, in the sizes of the board. A message of the agent carries them as floating parts.
// Frames 2.1 and 2.3 open the window the way an agent's message does while the app is open and then move it with the pointer. The
// others put the windows where the board has them by saving the open set in the page's storage before it loads, which is what the
// app does itself between sessions, and the message that carries the widgets is then history, which opens nothing.
const BOARD_CART = `<style>
html, body { height: 100%; }
.page { display: grid; grid-template-columns: minmax(0, 1fr) 132px; gap: 10px; height: 100%; box-sizing: border-box; }
.col { display: grid; align-content: start; gap: 8px; padding: 10px; border-radius: 10px; background: var(--ow-bg); }
.h { margin: 0; color: var(--ow-text); font-size: 14px; font-weight: 700; line-height: 18px; }
.f { height: 26px; border: 1px solid var(--ow-line); border-radius: 7px; background: var(--ow-card); }
.sum { display: grid; align-content: start; gap: 8px; padding: 10px; border-radius: 10px; background: var(--ow-card); }
.line { display: flex; justify-content: space-between; margin: 0; color: var(--ow-body); font-size: 12px; line-height: 16px; }
.line.t { color: var(--ow-text); font-weight: 700; font-size: 13px; }
.pay { height: 30px; display: grid; place-items: center; border-radius: 8px; background: #4f6b45; color: #e6ebe6; font-size: 12.5px; font-weight: 700; }
</style>
<div class="page"><div class="col"><p class="h">Checkout</p><span class="f"></span><span class="f"></span><span class="f"></span><span class="f" style="width:60%"></span></div>
<div class="sum"><p class="line"><span>Items</span><span>42.00</span></p><p class="line"><span>Shipping</span><span>6.00</span></p><p class="line t"><span>Total</span><span>48.00</span></p><span class="pay">Pay</span></div></div>
<script>onem1nd.bar('Total 48.00');</script>
`;

const boardLog = es => `<style>
html, body { height: 100%; }
.log { display: grid; gap: 4px; font-family: Consolas, monospace; font-size: 12.5px; line-height: 18px; color: var(--ow-body); }
.log p { margin: 0; white-space: pre; }
.ok { color: #6aa56a; }
.wa { color: #a180a3; }
</style>
<div class="log"><p><span class="ok">ok</span>  ${es ? 'total del carrito, 18 pruebas' : 'cart total, 18 tests'}</p><p><span class="ok">ok</span>  ${es ? 'reglas de envío, 9 pruebas' : 'shipping rules, 9 tests'}</p><p><span class="wa">..</span>  ${es ? 'cupones, en curso' : 'coupon codes, running'}</p><p>    ${es ? 'impuestos por región, en cola' : 'tax by region, queued'}</p><p>    ${es ? 'correo del recibo, en cola' : 'receipt mail, queued'}</p></div>
<script>onem1nd.bar('${es ? '27 de 31' : '27 of 31'}');</script>
`;

const board_timer = text => `<style>
html, body { height: 100%; }
.big { display: grid; place-items: center; height: 100%; color: var(--ow-text); font-size: 34px; font-weight: 700; line-height: 40px; }
</style>
<div class="big">${text}</div>
<script>onem1nd.bar('${text}');</script>
`;

const board_note = text => `<style>html, body { height: 100%; } p { margin: 0; color: var(--ow-body); font-size: 13px; line-height: 18px; }</style><p>${text}</p><script>onem1nd.bar(${JSON.stringify(text)});</script>`;

const CART_CONTROLS = [{ id: 'desktop', kind: 'toggle', icon: 'desktop', selected: true }, { id: 'phone', kind: 'toggle', icon: 'phone' }, { id: 'reload', kind: 'button', icon: 'refresh' }];
const LOG_CONTROLS = [{ id: 'pause', kind: 'button', icon: 'pause', text: 'Pause' }, { id: 'clear', kind: 'button', icon: 'clear', text: 'Clear' }, { id: 'show', kind: 'select', icon: 'filter', text: 'All', options: ['All', 'Errors', 'Warnings'] }];
const LOG_CONTROLS_ES = [{ id: 'pause', kind: 'button', icon: 'pause', text: 'Pausar' }, { id: 'clear', kind: 'button', icon: 'clear', text: 'Limpiar' }, { id: 'show', kind: 'select', icon: 'filter', text: 'Todo', options: ['Todo', 'Errores', 'Advertencias'] }];

// The player draws everything itself: its own title row, its own minimized bar, and the three buttons it declares to the app.
const PLAYER = `<style>
html, body { height: 100%; margin: 0; overflow: hidden; background: transparent; font-family: var(--ow-font); }
button { font: inherit; cursor: pointer; }
.full { box-sizing: border-box; width: 340px; padding: 14px; border-radius: 22px; background: #efe6da; color: #3a2a22; box-shadow: 0 22px 48px rgba(0, 0, 0, 0.5); }
.top { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; cursor: grab; }
.name { font-size: 13px; font-weight: 700; line-height: 16px; letter-spacing: 0.04em; color: #6b4f40; }
.sp { flex: 1; }
.wb { width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 50%; background: #e2d5c5; color: #3a2a22; }
.wb svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.wins { display: flex; gap: 6px; }
.art { position: relative; height: 150px; border-radius: 16px; background: #3e5a6b; overflow: hidden; }
.art i { position: absolute; display: block; border-radius: 50%; }
.meta { display: grid; gap: 2px; margin: 12px 2px 10px; }
.t { font-size: 17px; font-weight: 700; line-height: 22px; color: #2c1f19; }
.a { font-size: 13px; line-height: 18px; color: #6b4f40; }
.prog { position: relative; height: 4px; margin: 0 2px; border-radius: 2px; background: #d8c8b6; }
.prog b { position: absolute; left: 0; top: 0; bottom: 0; width: 38%; border-radius: 2px; background: #3a2a22; }
.times { display: flex; justify-content: space-between; margin: 6px 2px 0; font-size: 12px; line-height: 16px; color: #6b4f40; }
.ctl { display: flex; align-items: center; justify-content: center; gap: 18px; margin-top: 8px; }
.cb { width: 40px; height: 40px; display: grid; place-items: center; border: 0; border-radius: 50%; background: transparent; color: #3a2a22; }
.cb.main { width: 54px; height: 54px; background: #3a2a22; color: #efe6da; }
.cb svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.bar { box-sizing: border-box; width: 330px; height: 48px; display: none; align-items: center; gap: 10px; padding: 0 8px; border-radius: 999px; background: #efe6da; color: #3a2a22; box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45); cursor: grab; }
.bar .cb.main { width: 34px; height: 34px; }
.bar .cb.main svg { width: 14px; height: 14px; }
.bar .t { font-size: 13.5px; line-height: 18px; }
.bar .a { font-size: 12px; line-height: 16px; }
.bar .txt { display: grid; flex: 1; min-width: 0; }
html[data-ow-state="minimized"] .full { display: none; }
html[data-ow-state="minimized"] .bar { display: flex; }
</style>
<div class="full" id="full">
<div class="top" id="top"><span class="name">FOCUS RADIO</span><span class="sp"></span><span class="wins"><button class="wb" id="min" aria-label="Minimize"><svg viewBox="0 0 24 24"><path d="M6 12h12"/></svg></button><button class="wb" id="det" aria-label="Detach"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 13v7H4V6h7"/></svg></button><button class="wb" id="close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></span></div>
<div class="art"><i style="left:-30px;top:70px;width:200px;height:200px;background:#5d7f8f"></i><i style="left:170px;top:30px;width:70px;height:70px;background:#e9c46a"></i><i style="left:120px;top:96px;width:260px;height:260px;background:#2f4756"></i></div>
<div class="meta"><span class="t">Low tide</span><span class="a">Harbor Lights</span></div>
<div class="prog"><b></b></div><div class="times"><span>1:24</span><span>3:41</span></div>
<div class="ctl"><button class="cb" aria-label="Previous"><svg viewBox="0 0 24 24"><path d="M18 6 9 12l9 6zM6 6v12"/></svg></button><button class="cb main" aria-label="Pause"><svg viewBox="0 0 24 24"><path d="M9 6v12M15 6v12"/></svg></button><button class="cb" aria-label="Next"><svg viewBox="0 0 24 24"><path d="M6 6l9 6-9 6zM18 6v12"/></svg></button></div>
</div>
<div class="bar" id="bar"><button class="cb main" aria-label="Pause"><svg viewBox="0 0 24 24"><path d="M9 6v12M15 6v12"/></svg></button><span class="txt"><span class="t">Low tide</span><span class="a">Harbor Lights</span></span><span class="wins"><button class="wb" id="rest" aria-label="Restore"><svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg></button><button class="wb" id="det2" aria-label="Detach"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 13v7H4V6h7"/></svg></button><button class="wb" id="close2" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></span></div>
<script>
var q = function (id) { return document.getElementById(id); };
onem1nd.controls({ minimize: q('min'), close: q('close'), detach: q('det') });
onem1nd.dragHandle(q('top'));
onem1nd.dragHandle(q('bar'));
q('rest').addEventListener('click', function () { onem1nd.restore(); });
q('close2').addEventListener('click', function () { onem1nd.close(); });
q('det2').addEventListener('click', function () { onem1nd.detach(); });
</script>
`;

const FLOAT_OPTIONS = { display: 'floating', detachable: true };
const cartWidget = (extra = {}) => ({ id: 'cart-preview', label: 'Cart preview', html: BOARD_CART, widget: { ...FLOAT_OPTIONS, width: 460, height: 330, controls: CART_CONTROLS, ...extra } });
const logWidget = (extra = {}, es = false) => ({ id: 'test-run', label: es ? 'Pruebas' : 'Test run', html: boardLog(es), widget: { display: 'floating', width: 440, height: 230, controls: es ? LOG_CONTROLS_ES : LOG_CONTROLS, ...extra } });
const timerWidget = { id: 'timer', label: 'Timer', html: board_timer('18:42'), widget: { ...FLOAT_OPTIONS, width: 230, height: 150 } };
const colourWidget = { id: 'colour-check', label: 'Colour check', html: board_note('3 of 4 pass'), widget: { display: 'floating', width: 300, height: 140 } };
const playerWidget = { id: 'player', label: 'Focus radio', html: PLAYER, widget: { ...FLOAT_OPTIONS, chrome: 'own', width: 340, height: 372, barWidth: 330, barHeight: 48 } };

// One message of the agent that carries the widgets as floating parts. The files go into the message assets of the M1ND.
async function floatingMessage(ctx, chat, agent, body, list) {
  const { world } = ctx;
  const directory = path.join(world.mind, 'user', 'relay', 'assets');
  await mkdir(directory, { recursive: true });
  const parts = [];
  const names = {};
  for (const item of list) {
    const name = `${randomUUID()}.html`;
    await writeFile(path.join(directory, name), item.html);
    names[item.id] = name;
    parts.push({ kind: 'widget', path: name, label: item.label, widget: { id: item.id, ...item.widget } });
  }
  ctx.advance(1500);
  await world.call('POST', `/chats/${chat.id}/messages`, { body, attachments: parts }, { credential: unitToken(world, agent) });
  return names;
}

// The windows the page remembers: what the app writes to its storage when the person has them open, here before the page loads.
async function remember(ctx, windows) {
  const items = windows.map(({ item, x, y, minimized = false, barText = '' }) => ({
    chatId: ctx.chat.id, assetId: ctx.names[item.id], id: item.id, label: item.label, widget: item.widget, x, y, minimized, detached: false, barText,
  }));
  const source = `try { localStorage.setItem('onem1nd.widgets.v1', ${JSON.stringify(JSON.stringify({ v: 1, items }))}); } catch {}`;
  await ctx.page.send('Page.addScriptToEvaluateOnNewDocument', { source });
}

// What the desktop app adds to the page: the detach button shows only when it is there.
const desktopStub = ctx => ctx.page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.hivem1nd = { widgets: { detach() {}, attach() {}, close() {}, onEvent() {} } };' });

const windowsReady = (ctx, count) => ctx.page.waitFor(n => {
  const nodes = [...document.querySelectorAll('[data-widget-layer] [data-widget-window]')];
  return nodes.length === n && nodes.every(node => node.getAttribute('data-widget-load') === 'ready');
}, { args: [count], timeout: 30000, message: 'the floating widgets to be ready' });

const OPENED = ['Keep the cart preview open while the total is built.', 'The cart preview is open as a floating window. It follows the build.'];

// A window that opens on arrival, then is dragged by its title bar to where the board draws it.
const arrival = (target, { hold = false } = {}) => ({
  messages: 1,
  async seed(ctx, { chat, a }) { ctx.chat = chat; ctx.agent = a; await person(ctx, chat, OPENED[0]); },
  async before(ctx) { await desktopStub(ctx); },
  async reach(ctx) {
    ctx.names = await floatingMessage(ctx, ctx.chat, ctx.agent, OPENED[1], [cartWidget()]);
    await ctx.page.waitFor(() => document.querySelectorAll('.chat-panel .transcript [data-message]').length >= 2, { timeout: 30000, message: 'the message of the agent' });
    await windowsReady(ctx, 1);
    const box = await ctx.page.rect('[data-widget-window]');
    // The first window of a session opens at the top right of the work area.
    const bar = { x: box.x + 150, y: box.y + 20 };
    const moved = await ctx.page.drag([bar.x, bar.y], [bar.x + target[0] - box.x, bar.y + target[1] - box.y], { hold });
    if (hold) ctx.keepPointer = true;
    return moved;
  },
});

const remembered = (talk, windows, { messages = 2, desktop = true, after = null } = {}) => ({
  messages,
  async seed(ctx, { chat, a }) {
    ctx.chat = chat;
    await person(ctx, chat, talk[0]);
    ctx.names = await floatingMessage(ctx, chat, a, talk[1], windows.map(entry => entry.item));
  },
  async before(ctx) {
    if (desktop) await desktopStub(ctx);
    await remember(ctx, windows);
  },
  async reach(ctx) {
    await windowsReady(ctx, windows.length);
    await after?.(ctx);
  },
});

const MANY = [['Cart preview', 'Total 48.00'], ['Test run', '27 of 31'], ['Timer', '18:42'], ['Colour check', '3 of 4 pass'], ['Release notes', 'Draft'], ['Shipping table', '12 regions'], ['Coupon list', '5 active'], ['Page speed', '1.2 s'], ['Error log', '2 new'], ['Mail preview', 'Receipt'], ['Stock levels', 'Updated 08:58'], ['Search terms', 'Top 20']];
const bars = MANY.map(([label, text], index) => ({
  item: { id: `bar-${index}`, label, html: board_note(text), widget: { display: 'floating', width: 300, height: 140, detachable: index % 3 !== 1 } },
  x: 720 + (index % 2) * 350, y: 96 + Math.floor(index / 2) * 52, minimized: true, barText: text,
}));


// ---- packages: asking for the internet, refusing it, the right-click menu, permissions and export (the board's p6 frames)
//
// A package is built the way an agent's folder is: index.html and manifest.json (and a file of padding where a size is wanted) are
// written into a folder of the temporary M1ND and packed with packFolder, which checks them. The file goes among the message assets
// and the part is posted as a stored part, with the hash and the permissions the package and its manifest give. What the person
// answered is written through the grants route with the desktop's credential. A widget cannot reach the internet from here, so the
// widget that has been allowed is a second page of the same widget that shows its data, never a request.
const FORECAST_REASON = 'To get the forecast for the days you ask for.';
const RADIO_REASON = 'To play the stations you pick.';
const DAYS = [['Tue', '21°', '#e9c46a'], ['Wed', '19°', '#9aa59a'], ['Thu', '17°', '#5d7f8f']];

const forecastHtml = ({ online, items }) => `<style>
.wx { display: grid; gap: 10px; }
.t { display: flex; justify-content: space-between; gap: 8px; margin: 0; color: var(--ow-text); font-size: 13px; font-weight: 700; line-height: 18px; }
.u { color: var(--ow-mute); font-weight: 400; font-size: 12px; }
.d { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.c { display: grid; justify-items: center; gap: 6px; padding: 10px 6px; border-radius: 10px; background: var(--ow-card); color: var(--ow-body); font-size: 12.5px; line-height: 16px; }
.c b { color: var(--ow-text); font-size: 18px; line-height: 22px; }
.c i { width: 22px; height: 22px; border-radius: 50%; }
</style>
<div class="wx"><p class="t"><span>Lisbon, 3 days</span><span class="u">${online ? 'Updated 09:00' : 'No forecast without the internet'}</span></p>
<div class="d">${DAYS.map(([day, degrees, colour]) => `<div class="c"><span>${day}</span><i style="background:${online ? colour : 'var(--ow-card2)'}"></i><b>${online ? degrees : '-'}</b></div>`).join('')}</div></div>
${items ? `<script>onem1nd.menu([{ id: 'refresh', text: 'Refresh', icon: 'refresh' }, { id: 'city', text: 'Change city', icon: 'search' }]);</script>` : ''}
`;

const radioHtml = ({ online, items }) => `<style>
html, body { height: 100%; }
.r { display: grid; grid-template-columns: 96px minmax(0, 1fr); grid-template-rows: auto auto; column-gap: 14px; row-gap: 12px; align-items: center; }
.art { position: relative; width: 96px; height: 96px; border-radius: 12px; background: #3e5a6b; overflow: hidden; }
.art i { position: absolute; left: 46px; top: 18px; width: 30px; height: 30px; border-radius: 50%; background: #e9c46a; }
.rt { margin: 0; color: var(--ow-text); font-size: 15px; font-weight: 700; line-height: 20px; }
.ra { margin: 0; color: var(--ow-mute); font-size: 12.5px; line-height: 17px; }
.rc { grid-column: 1 / -1; display: flex; justify-content: center; gap: 14px; }
.cb { height: 28px; min-width: 28px; display: inline-flex; align-items: center; justify-content: center; padding: 0 6px; border: 0; border-radius: 8px; background: transparent; color: var(--ow-body); }
.cb.main { width: 40px; height: 40px; border-radius: 50%; background: #4f6b45; color: #e6ebe6; }
.cb svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
</style>
<div class="r"><div class="art"><i></i></div><div><p class="rt">${online ? 'Morning jazz' : 'No station without the internet'}</p><p class="ra">${online ? 'Harbor FM' : 'Allow the stations to listen'}</p></div>
<div class="rc"><button type="button" class="cb" aria-label="Previous"><svg viewBox="0 0 24 24"><path d="M18 6 9 12l9 6zM6 6v12"/></svg></button><button type="button" class="cb main" aria-label="${online ? 'Pause' : 'Play'}"><svg viewBox="0 0 24 24"><path d="${online ? 'M9 6v12M15 6v12' : 'M8 5v14l11-7z'}"/></svg></button><button type="button" class="cb" aria-label="Next"><svg viewBox="0 0 24 24"><path d="M6 6l9 6-9 6zM18 6v12"/></svg></button></div></div>
${items ? `<script>onem1nd.menu([{ id: 'favorite', text: 'Add to favorites', icon: 'plus' }]);</script>` : ''}
`;

const siteList = names => names.map(name => `https://${name}`);
const ONE_SITE = ['forecast.example.com'];
const FIVE_SITES = ['forecast.example.com', 'radar.example.org', '*.tiles.example.net', 'alerts.example.org:8443', 'stations.example.com'];
const EIGHT_SITES = [...FIVE_SITES.slice(0, 4), 'stations.example.com', 'tiles.example.net', 'uv.example.org', 'tides.example.com', 'pollen.example.org'].slice(0, 8);
const RADIO_ONE = ['stream.example.fm'];
const RADIO_FIVE = ['stream.example.fm', 'cdn.example.fm', 'covers.example.org', 'lyrics.example.net', 'stations.example.com:8443'];
const RADIO_THREE = ['stream.example.fm', 'cdn.example.fm', 'covers.example.org'];

const forecastPackage = (sites, options = {}) => ({
  id: 'forecast', label: 'Forecast', widget: { display: 'inline', height: 130 },
  package: { html: forecastHtml(options), permissions: sites.length ? { network: siteList(sites), networkReason: FORECAST_REASON } : undefined, padTo: options.padTo ?? null },
});
const radioPackage = (sites, options = {}) => ({
  id: 'radio', label: 'Radio', widget: { display: 'floating', width: 440, height: 250, detachable: true },
  package: { html: radioHtml(options), permissions: { network: siteList(sites), networkReason: RADIO_REASON }, padTo: null },
});

// The folder an agent would give, packed and checked. A size to reach adds a file of bytes that no one reads, as a bundled sound would.
async function buildPackage(world, item) {
  const { package: given } = item;
  const folder = path.join(world.mind, 'package-src', item.id);
  await rm(folder, { recursive: true, force: true });
  await mkdir(given.padTo ? path.join(folder, 'assets') : folder, { recursive: true });
  const manifest = { format: 'onem1nd-widget-1', name: item.label, id: item.id, ...item.widget, ...(given.permissions ? { permissions: given.permissions } : {}) };
  await writeFile(path.join(folder, 'index.html'), given.html);
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
  let built = await packFolder(folder);
  if (given.padTo) {
    // Bytes nobody reads, stored as a bundled font would be, so the file reaches the size asked: what a probe adds is the entry's own overhead.
    const pad = size => writeFile(path.join(folder, 'assets', 'bundled.woff2'), randomBytes(size));
    const base = built.bytes.length;
    await pad(1000);
    const overhead = (await packFolder(folder)).bytes.length - base - 1000;
    await pad(Math.max(1, given.padTo - base - overhead));
    built = await packFolder(folder);
  }
  return built;
}

const assetsOf = world => path.join(world.mind, 'user', 'relay', 'assets');

// The stored part of a package the agent attached, as the service stores it.
async function storePackage(ctx, item, kind = 'widget') {
  const built = await buildPackage(ctx.world, item);
  const name = `${randomUUID()}.m1w`;
  await mkdir(assetsOf(ctx.world), { recursive: true });
  await writeFile(path.join(assetsOf(ctx.world), name), built.bytes);
  const part = { kind, path: name, label: built.manifest.name, widget: { id: item.id, ...item.widget }, ...(kind === 'widget-file' ? { size: built.bytes.length } : {}), package: true, permissions: built.manifest.permissions, hash: built.hash };
  return { name, part, hash: built.hash, size: built.bytes.length };
}

const grant = (ctx, id, sites) => ctx.world.call('PUT', `/widgets/grants/${ctx.hashes[id]}`, { network: siteList(sites) });

// The widgets of one message: a single-file widget as floatingMessage writes it, a package as storePackage does.
async function widgetsMessage(ctx, chat, agent, body, items) {
  ctx.hashes ??= {};
  const parts = [];
  const names = {};
  for (const item of items) {
    if (item.package) {
      const stored = await storePackage(ctx, item);
      names[item.id] = stored.name;
      ctx.hashes[item.id] = stored.hash;
      parts.push(stored.part);
    } else {
      const name = `${randomUUID()}.html`;
      await mkdir(assetsOf(ctx.world), { recursive: true });
      await writeFile(path.join(assetsOf(ctx.world), name), item.html);
      names[item.id] = name;
      parts.push({ kind: 'widget', path: name, label: item.label, widget: { id: item.id, ...item.widget } });
    }
  }
  ctx.advance(1500);
  await ctx.world.call('POST', `/chats/${chat.id}/messages`, { body, attachments: parts }, { credential: unitToken(ctx.world, agent) });
  return names;
}

const FORECAST_TALK = ['Show the forecast for the three days in Lisbon.', 'The forecast for the three days.'];
const RADIO_TALK = ['Open a radio for the afternoon, as a window.', 'The radio is open as a floating window.'];

const askShown = ctx => ctx.page.waitFor(() => document.querySelector('.chat-panel .transcript .w-inline [data-widget-access]'), { timeout: 30000, message: 'what is shown under the widget' });

// The widget in a message, one answer of the service: asking (nothing stored), refused (an empty list) or allowed (every site).
const inlineAsk = (sites, { state = 'ask', items = false, plain = false, after = null } = {}) => ({
  messages: 2,
  async seed(ctx, { chat, a }) {
    ctx.chat = chat;
    ctx.agent = a;
    await person(ctx, chat, FORECAST_TALK[0]);
    const item = plain ? { id: 'forecast', label: 'Forecast', html: forecastHtml({ online: true, items }), widget: { display: 'inline', height: 130 } } : forecastPackage(sites, { online: state === 'allowed', items });
    ctx.names = await widgetsMessage(ctx, chat, a, FORECAST_TALK[1], [item]);
    if (!plain && state === 'refused') await grant(ctx, 'forecast', []);
    if (!plain && state === 'allowed') await grant(ctx, 'forecast', sites);
  },
  async reach(ctx) {
    await frameReady(ctx);
    if (state === 'ask' || state === 'refused') await askShown(ctx);
    await after?.(ctx);
  },
});

// A right-click on a point of the page: the frame takes the focus with the press, and the kit posts the menu when the click ends. Every
// frame of this script is a page of its own in one browser, and the app takes a right-click only while its page has the focus; so the page
// is brought to the front and given the focus first, and what an earlier frame left in the browser does not decide whether this one counts.
async function rightClick(page, x, y) {
  await page.send('Page.bringToFront');
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.waitFor(() => document.hasFocus(), { timeout: 15000, message: 'the page has the focus' });
  await page.mouseEvent('mouseMoved', x, y);
  await page.mouseEvent('mousePressed', x, y, { button: 'right', buttons: 2, clickCount: 1 });
  await page.mouseEvent('mouseReleased', x, y, { button: 'right', buttons: 0, clickCount: 1 });
}

const menuShown = ctx => ctx.page.waitFor(() => document.querySelector('.context-menu [data-action^="context-widget-"]'), { timeout: 30000, message: 'the right-click menu' });

// Right-click at `at` (where the board has the menu), moved to the nearest point inside the frame of the widget.
const menuAt = (selector, at) => async ctx => {
  const box = await ctx.page.rect(selector);
  await rightClick(ctx.page, Math.min(Math.max(at[0], box.x + 6), box.x + box.w - 6), Math.min(Math.max(at[1], box.y + 6), box.y + box.h - 6));
  await menuShown(ctx);
};

// Floating package windows come back from the page's storage; the strip and the menu need the package's hash, which the message of the chat gives.
const floatingPackage = (item, { state = 'ask', sites, x = 760, y = 120, after = null, desktop = true, signed = false } = {}) => ({
  messages: 2,
  async seed(ctx, { chat, a }) {
    ctx.chat = chat;
    await person(ctx, chat, RADIO_TALK[0]);
    ctx.names = await widgetsMessage(ctx, chat, a, RADIO_TALK[1], [item]);
    if (state === 'refused') await grant(ctx, item.id, []);
    if (state === 'allowed') await grant(ctx, item.id, sites);
    if (state === 'partly') await grant(ctx, item.id, sites.slice(0, 2));
  },
  async before(ctx) {
    await ctx.page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.hivem1nd = { widgets: { detach() {}, attach() {}, close() {}, reload: async () => true, onEvent() { return () => {}; }${signed ? ", save: async (request) => ({ saved: true, name: request.name + '.m1w', id: 'a'.repeat(32) }), reveal: async () => true" : ''} } };` });
    await remember(ctx, [{ item: { id: item.id, label: item.label, widget: item.widget }, x, y }]);
  },
  async reach(ctx) {
    await windowsReady(ctx, 1);
    if (state === 'ask' || state === 'refused') await ctx.page.waitFor(() => document.querySelector('[data-widget-layer] [data-widget-strip] [data-widget-access]'), { timeout: 30000, message: 'what is shown under the window' });
    await after?.(ctx);
  },
});

export function floatingControlsFrame(language) {
  const es = language === 'es';
  const talk = es
    ? ['Mostrá las pruebas durante la preparación del carrito.', 'Las pruebas están abiertas. Pausar detiene la salida, Limpiar la vacía y Todo permite elegir qué se muestra.']
    : ['Show the test run while the cart is built.', 'The test run is open. Pause stops the output, Clear empties it and All picks what is shown.'];
  return remembered(talk, [{ item: logWidget({ width: 600, height: 380 }, es), x: 730, y: 110 }]);
}

export const frames = {
  'chat-options': {
    messages: 2,
    async seed(ctx, { chat, a }) {
      await person(ctx, chat, 'Show three options for the checkout page.');
      await widgetMessage(ctx, chat, a, { body: 'Three options for the checkout page.', html: OPTIONS_WIDGET, label: 'Checkout options', id: 'checkout-options', height: 160 });
    },
    async reach(ctx) { await frameReady(ctx); },
  },
  'chat-chosen': {
    messages: 2,
    async seed(ctx, { chat, a }) {
      await person(ctx, chat, 'Show three options for the checkout page.');
      await widgetMessage(ctx, chat, a, { body: 'Three options for the checkout page.', html: OPTIONS_WIDGET, label: 'Checkout options', id: 'checkout-options', height: 160 });
      ctx.chat = chat;
      ctx.agent = a;
    },
    async reach(ctx) {
      await frameReady(ctx);
      // The person clicks Choose under option B, inside the frame.
      // The frame has the height its widget reported and the chat has stopped moving, so the point below is on the button.
      let last = '';
      const box = await until(async () => {
        const rect = await ctx.page.rect('.chat-panel .transcript .w-inline iframe');
        const key = JSON.stringify(rect);
        const steady = rect && key === last;
        last = key;
        return steady ? rect : null;
      }, { timeout: 15000, interval: 250, message: 'the widget to stop moving' });
      await ctx.page.click([box.x + box.w / 2, box.y + box.h - 24]);
      await ctx.page.waitFor(() => document.querySelector('.chat-panel .transcript [data-widget-answer]') && [...document.querySelectorAll('.chat-panel .transcript [data-message]')].some(node => node.textContent === 'Option B, Two columns'),
        { timeout: 30000, message: 'the answer of the widget in the chat' });
      await agentSays(ctx, ctx.chat, ctx.agent, 'Two columns it is. The summary stays on the right while the form scrolls.');
      await ctx.visible('.chat-panel .transcript [data-message]', { text: 'Two columns it is.' });
    },
  },
  'chat-controls': {
    messages: 2,
    async seed(ctx, { chat, a }) {
      await person(ctx, chat, 'The cart summary should be adjustable here.');
      await widgetMessage(ctx, chat, a, { body: 'The cart summary, with the values it uses now.', html: CONTROLS_WIDGET, label: 'Cart summary', id: 'cart-summary', height: 220 });
    },
    async reach(ctx) { await frameReady(ctx); },
  },
  'chat-states': {
    messages: 4,
    async seed(ctx, { chat, a }) {
      await person(ctx, chat, 'Compare the two price layouts.');
      ctx.failed = await widgetMessage(ctx, chat, a, { body: 'Price layouts side by side.', html: OPTIONS_WIDGET, label: 'Price layouts', id: 'price-layouts', height: 160 });
      await person(ctx, chat, 'Try again with the totals only.');
      ctx.loading = await widgetMessage(ctx, chat, a, { body: 'The totals, side by side.', html: OPTIONS_WIDGET, label: 'Totals', id: 'totals', height: 160 });
    },
    // The request for the first address fails and the one for the second is held, so the first widget has failed and the second loads.
    async before(ctx) {
      let release;
      const held = new Promise(resolve => { release = resolve; });
      ctx.defer(() => release());
      const mints = name => request => request.method === 'POST' && request.url.includes(`/widgets/${name}/frame`);
      await ctx.page.route(request => mints(ctx.failed)(request) || mints(ctx.loading)(request), request => (request.url.includes(ctx.failed) ? 'fail' : held.then(() => 'continue')));
    },
    async reach(ctx) {
      await ctx.page.waitFor(() => {
        const boxes = [...document.querySelectorAll('.chat-panel .transcript .w-inline')];
        return boxes.length === 2 && boxes[0].getAttribute('data-widget-state') === 'failed' && boxes[1].getAttribute('data-widget-state') === 'loading';
      }, { timeout: 30000, message: 'one widget failed and one loading' });
    },
  },
  'float-one': arrival([760, 130]),
  'float-move': arrival([860, 380], { hold: true }),
  // 2.2: the pointer rests on Detach and the tooltip says where it goes.
  'float-detach': remembered(OPENED, [{ item: cartWidget(), x: 760, y: 130 }], {
    async after(ctx) {
      ctx.keepPointer = true;
      await ctx.page.hover('[data-widget-action="detach"]');
      await ctx.page.waitFor(() => document.querySelector('.w-layer .w-tip')?.textContent === 'Detach to the desktop', { timeout: 15000, message: 'the tooltip of Detach' });
    },
  }),
  'float-min': remembered(OPENED, [{ item: cartWidget(), x: 760, y: 130, minimized: true, barText: 'Total 48.00' }]),
  'float-few': remembered(OPENED, [
    { item: cartWidget({ width: 420, height: 300 }), x: 660, y: 96 },
    { item: logWidget(), x: 900, y: 440 },
    { item: timerWidget, x: 1090, y: 96, minimized: true, barText: '18:42' },
    { item: colourWidget, x: 1090, y: 146, minimized: true, barText: '3 of 4 pass' },
  ]),
  'float-many': remembered(OPENED, [...bars, { item: logWidget({ width: 560, height: 330 }), x: 760, y: 420 }]),
  'float-controls': floatingControlsFrame('en'),
  'own-design': remembered(['Make a small player for focus music, in its own style.', 'The player is open. It uses its own look and keeps minimize, detach and close.'], [{ item: playerWidget, x: 900, y: 120 }]),
  'own-design-min': remembered(['Make a small player for focus music, in its own style.', 'The player is open. It uses its own look and keeps minimize, detach and close.'], [{ item: playerWidget, x: 900, y: 120, minimized: true }]),
  sizes: remembered(['A timer for the focus block, and the cart preview larger.', 'The timer is small and the cart preview takes the canvas.'], [
    { item: timerWidget, x: 700, y: 92 },
    { item: cartWidget({ width: 730, height: 540 }), x: 690, y: 262 },
  ]),
  // ---- asking for the internet, in a message and in a window
  'p6-inline-one': inlineAsk(ONE_SITE),
  'p6-inline-five': inlineAsk(FIVE_SITES),
  'p6-inline-many': inlineAsk(EIGHT_SITES),
  'p6-inline-list': inlineAsk(EIGHT_SITES, {
    async after(ctx) {
      await ctx.page.click('.chat-panel .transcript .w-inline [data-action="widget-more-sites"]');
      await ctx.page.waitFor(() => document.querySelector('.chat-panel .transcript .w-inline .w-sitelist'), { timeout: 15000, message: 'the list of all the sites' });
    },
  }),
  'p6-inline-refused': inlineAsk(ONE_SITE, { state: 'refused' }),
  'p6-inline-allowed': inlineAsk(ONE_SITE, { state: 'allowed' }),
  'p6-float-one': floatingPackage(radioPackage(RADIO_ONE, { online: false }), { sites: RADIO_ONE }),
  'p6-float-five': floatingPackage(radioPackage(RADIO_FIVE, { online: false }), { sites: RADIO_FIVE, y: 100 }),
  'p6-float-refused': floatingPackage(radioPackage(RADIO_ONE, { online: false }), { sites: RADIO_ONE, state: 'refused' }),
  // ---- the right-click menu
  'p6-exp-menu-own': inlineAsk(ONE_SITE, { state: 'allowed', items: true, after: menuAt('.chat-panel .transcript .w-inline iframe', [448, 636]) }),
  'p6-exp-menu-plain': inlineAsk([], { state: 'allowed', plain: true, after: menuAt('.chat-panel .transcript .w-inline iframe', [448, 636]) }),
  'p6-exp-menu-float': floatingPackage(radioPackage(RADIO_ONE, { online: true, items: true }), { sites: RADIO_ONE, state: 'allowed', after: menuAt('[data-widget-window] iframe', [924, 214]) }),
  'p6-perm-dialog': floatingPackage(radioPackage(RADIO_THREE, { online: true }), {
    sites: RADIO_THREE, state: 'partly',
    async after(ctx) {
      await menuAt('[data-widget-window] iframe', [924, 214])(ctx);
      await ctx.page.click('.context-menu [data-action="context-widget-permissions"]');
      await ctx.page.waitFor(() => document.querySelector('dialog.w-perm-dialog[open] [role="switch"]'), { timeout: 30000, message: 'the permissions dialog' });
    },
  }),
  // The agent gives the widget as a file: the forecast, with a size the board draws (24 KB), after a message that shows it allowed.
  'p6-exp-agent': {
    messages: 4,
    async seed(ctx, { chat, a }) {
      ctx.chat = chat;
      ctx.hashes = {};
      await person(ctx, chat, FORECAST_TALK[0]);
      const stored = await storePackage(ctx, forecastPackage(ONE_SITE, { online: true, padTo: 24000 }));
      ctx.hashes.forecast = stored.hash;
      ctx.advance(1500);
      await ctx.world.call('POST', `/chats/${chat.id}/messages`, { body: FORECAST_TALK[1], attachments: [stored.part] }, { credential: unitToken(ctx.world, a) });
      await grant(ctx, 'forecast', ONE_SITE);
      await person(ctx, chat, 'Export the forecast widget.');
      ctx.advance(1500);
      await ctx.world.call('POST', `/chats/${chat.id}/messages`, { body: 'Here it is.', attachments: [{ ...stored.part, kind: 'widget-file', size: stored.size }] }, { credential: unitToken(ctx.world, a) });
    },
    async reach(ctx) {
      await frameReady(ctx);
      await ctx.page.waitFor(() => document.querySelector('.chat-panel .transcript [data-widget-file]'), { timeout: 30000, message: 'the card of the widget file' });
    },
  },
  // Export through the menu, in the desktop shell: the notice says where the file went.
  'p6-saved': floatingPackage(radioPackage(RADIO_ONE, { online: true, items: true }), {
    sites: RADIO_ONE, state: 'allowed', signed: true,
    async after(ctx) {
      await menuAt('[data-widget-window] iframe', [924, 214])(ctx);
      await ctx.page.click('.context-menu [data-action="context-widget-export"]');
      await ctx.page.waitFor(() => document.querySelector('.w-toast')?.textContent.includes('was saved in Downloads.'), { timeout: 30000, message: 'the notice of the saved file' });
      await ctx.page.hover([20, 20]);
    },
  }),
};

// ---- detached widgets over the desktop, frames 3.1 and 3.2
//
// The page of a detached window is the real page, served by the real core, with a stub of the preload that gives it the spec the main
// process would. The window is transparent, so each one is captured on its own with a transparent background, at the size the desktop
// app gives its window (the container and 24 px on every side), and then put at its place on a drawn desktop, as the screen would.
const MARGIN = 24;
const DESK_CSS = `html, body { margin: 0; width: 1440px; height: 900px; overflow: hidden; background: #2b3138; font-family: "Atkinson Hyperlegible", system-ui, sans-serif; }
.d-desk { position: absolute; inset: 0; background: #2b3138; }
.d-app { position: absolute; display: flex; flex-direction: column; border-radius: 10px; background: #1f2328; box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45); overflow: hidden; }
.d-tb { height: 34px; display: flex; align-items: center; padding: 0 14px; background: #2a2f35; color: #c9d1d9; font-size: 12.5px; font-weight: 700; }
.d-code { display: grid; gap: 7px; padding: 16px 18px; }
.d-code i { display: block; height: 10px; border-radius: 5px; background: #39414a; }
.d-task { position: absolute; left: 0; right: 0; bottom: 0; height: 48px; display: flex; align-items: center; justify-content: center; gap: 10px; background: #1b1f24; }
.d-task i { display: block; width: 32px; height: 32px; border-radius: 8px; background: #363d45; }
.d-task i.on { background: #4f6b45; }
img { position: absolute; display: block; }`;
const OTHER_APP = `<div class="d-app" style="left:60px;top:50px;width:900px;height:760px"><div class="d-tb">Code editor</div><div class="d-code">${[70, 52, 64, 40, 58, 76, 34, 60, 48, 66, 30, 54, 72, 44, 62, 38, 56, 50].map(w => `<i style="width:${w}%"></i>`).join('')}</div></div>`;
const TASKBAR = '<div class="d-task"><i></i><i class="on"></i><i></i><i></i><i></i></div>';
const MANY_BARS = [0, 2, 3, 4, 7, 9].map(index => bars[index].item);

export const deskFrames = {
  'desk-one': [
    { item: cartWidget(), x: 760, y: 120 },
    { item: timerWidget, x: 1060, y: 720, minimized: true, barText: '18:42' },
  ],
  'desk-many': [
    { item: playerWidget, x: 1040, y: 70 },
    ...MANY_BARS.map((item, i) => ({ item, x: 1060, y: 560 + i * 48, minimized: true, barText: bars.find(entry => entry.item === item).barText })),
  ],
};

// The size of the container as the app works it out, which is also what the main process gives the window.
const containerOf = ({ item, minimized }) => {
  const w = item.widget;
  if (w.chrome === 'own') return minimized ? { width: w.barWidth ?? 330, height: w.barHeight ?? 48 } : { width: w.width, height: w.height };
  return minimized ? { width: 330, height: 40 } : { width: w.width, height: w.height };
};

async function windowPicture(browser, world, given, container) {
  const page = await browser.newPage();
  try {
    await page.setViewport(container.width + 2 * MARGIN, container.height + 2 * MARGIN, { language: 'en' });
    const stub = `window.onem1ndWidgetWindow = (() => { const given = ${JSON.stringify(given)}; const none = () => {}; return { spec: async () => given, attach: none, close: none, minimize: none, restore: none, send: none, bar: none, move: none, resize: none, hit: none, controlState: none }; })();`;
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: stub });
    await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await page.navigate(`${world.origin}/app/widget-window.html`);
    await page.waitFor(() => document.querySelector('[data-widget-window][data-widget-load="ready"]'), { timeout: 30000, message: 'the detached widget to be ready' });
    // The widget has shown itself; its first paint is given a moment to settle.
    await page.waitFor(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))), { timeout: 5000, message: 'a settled frame' });
    const { bytes } = await page.screenshot(null, [container.width + 2 * MARGIN, container.height + 2 * MARGIN]);
    const problems = page.errors.slice();
    return { bytes, problems };
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function captureDesk(name, windows, { browser, outDir }) {
  let world = null, ctx = null, page = null;
  try {
    world = await bootWorld({ language: 'en', look: 'modern', ...chatsBoot });
    ctx = makeContext({ task: { viewport: VIEWPORT, reference: name, language: 'en', look: 'modern' }, world, page: null, browser, spec: {} });
    const seeded = await seedChats(world);
    await startSession(world, seeded.a, { busy: false });
    ctx.chat = seeded.chat;
    const names = await floatingMessage(ctx, seeded.chat, seeded.a, 'The widgets are open.', windows.map(entry => entry.item));
    const pictures = [];
    for (const entry of windows) {
      const container = containerOf(entry);
      const widget = entry.item.widget;
      // What the main process gives the window page for its spec: the checked spec of the detach, a margin, and the state.
      const minted = await world.call('POST', `/chats/${seeded.chat.id}/widgets/${names[entry.item.id]}/frame`, {});
      const given = {
        id: entry.item.id, chatId: seeded.chat.id, assetId: names[entry.item.id], label: entry.item.label, width: widget.width, height: widget.height,
        chrome: widget.chrome ?? 'default', controls: widget.controls ?? [], barText: entry.barText ?? '', minimized: entry.minimized === true,
        barWidth: widget.barWidth ?? 330, barHeight: widget.barHeight ?? 48, size: container, frameUrl: `${world.origin}${minted.url}`, look: {}, language: 'en', margin: MARGIN,
      };
      const { bytes, problems } = await windowPicture(browser, world, given, container);
      if (problems.length) console.log(`page errors in ${entry.item.id}: ${problems.join(' ; ')}`);
      pictures.push(`<img alt="" style="left:${entry.x - MARGIN}px;top:${entry.y - MARGIN}px" src="data:image/png;base64,${bytes.toString('base64')}">`);
    }
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${DESK_CSS}</style></head><body><div class="d-desk"></div>${OTHER_APP}${pictures.join('')}${TASKBAR}</body></html>`;
    page = await browser.newPage();
    await page.setViewport(VIEWPORT[0], VIEWPORT[1], { language: 'en' });
    await page.navigate(`data:text/html;charset=utf-8;base64,${Buffer.from(html).toString('base64')}`);
    await page.waitFor(() => [...document.images].every(image => image.complete), { timeout: 15000, message: 'the pictures of the windows' });
    const file = path.join(outDir, `${name}.png`);
    const shot = await page.screenshot(file, VIEWPORT);
    console.log(`CAPTURED ${file} ${shot.width}x${shot.height} ${shot.bytes.length} bytes`);
    return { name, file, errors: [] };
  } catch (error) {
    console.error(`FAILED ${name}: ${error.message}`);
    throw error;
  } finally {
    await ctx?.cleanup().catch(() => undefined);
    await page?.close().catch(() => undefined);
    await world?.close().catch(() => undefined);
  }
}

async function capture(name, spec, { browser, outDir }) {
  let world = null, page = null, ctx = null;
  try {
    world = await bootWorld({ language: 'en', look: 'modern', ...chatsBoot });
    page = await browser.newPage();
    await page.setViewport(VIEWPORT[0], VIEWPORT[1], { language: 'en' });
    ctx = makeContext({ task: { viewport: VIEWPORT, reference: name, language: 'en', look: 'modern' }, world, page, browser, spec: {} });
    const seeded = await seedChats(world);
    // A started session, so the chat shows its messages and not the setup of a session that has not begun.
    await startSession(world, seeded.a, { busy: false });
    await spec.seed(ctx, seeded);
    await spec.before?.(ctx);
    await open(ctx, seeded.a, spec.messages);
    await spec.reach(ctx);
    await ctx.finish();
    const file = path.join(outDir, `${name}.png`);
    const shot = await page.screenshot(file, VIEWPORT);
    const problems = page.errors.slice();
    console.log(`CAPTURED ${file} ${shot.width}x${shot.height} ${shot.bytes.length} bytes${problems.length ? ` | page errors: ${problems.join(' ; ')}` : ''}`);
    return { name, file, errors: problems };
  } catch (error) {
    // A picture of where the frame stopped, and what the page reported, so a failed run says why.
    if (page) await page.screenshot(path.join(outDir, `${name}-failed.png`), VIEWPORT).catch(() => undefined);
    const rows = await page?.eval(() => [...document.querySelectorAll('[data-conversation]')].map(node => node.getAttribute('data-conversation'))).catch(() => null);
    if (rows) console.error(`rows: ${rows.join(' | ')}`);
    console.error(`FAILED ${name}: ${error.message}${page?.errors.length ? ` | page errors: ${page.errors.join(' ; ')}` : ''}`);
    throw error;
  } finally {
    await ctx?.cleanup().catch(() => undefined);
    await page?.close().catch(() => undefined);
    await world?.close().catch(() => undefined);
  }
}

export async function main() {
  const at = process.argv.indexOf('--out');
  const filter = process.argv.indexOf('--only');
  const only = filter >= 0 ? process.argv[filter + 1].split(',') : null;
  const outDir = path.resolve(at >= 0 ? process.argv[at + 1] : path.join(ROOT, '.tmp', '074-captures'));
  await mkdir(outDir, { recursive: true });
  const browser = await Browser.launch();
  const results = [];
  try {
    for (const [name, spec] of Object.entries(frames)) if (!only || only.includes(name)) results.push(await capture(name, spec, { browser, outDir }));
    for (const [name, windows] of Object.entries(deskFrames)) if (!only || only.includes(name)) results.push(await captureDesk(name, windows, { browser, outDir }));
  } finally {
    await browser.close();
  }
  console.log(`captured ${results.length} of ${Object.keys(frames).length + Object.keys(deskFrames).length}, Chrome ${browser.version}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error); process.exit(1); });
}
