// Task 146 tool: the option inventory read from the running app.
//
// HOOK. chrome.mjs calls install(Page) at its end when QA_INVENTORY=<file> is set; without the flag nothing here is
// loaded and no scene changes. install() wraps Page.init (a click-listener recorder is added to every new document)
// and Page.screenshot (after a capture that writes a file, the DOM is walked and one JSON line is appended to <file>).
// Every redesign-*.mjs scene captures through page.screenshot, so no scene is edited.
//
// CONTENT RULE (by DOM position, nothing else). An element is content, not an option, when it sits inside:
//   message  .bubble, .transcript, .private-transcript, .o-msg that is not an ask card
// F2 follow-up (2026-12-04): .waiting-list > button (the list of what waits on a conversation, in its Details: the ask's own title, "Run the project build 1");
//   a computer's row in the machine menu ([data-action^="settings-machine"]: its name and a fact, "DESKTOP, this device") and the agent list of the lead picker.
//   ask      an ask card's answer rows (.ask-row.opt that is not .ask-ver, [data-ask-item]) and its text
//   widget   [data-widget-control] (a control the widget declared), [data-action^="context-widget-"] (the widget's own
//            menu rows), the widget's frame (its document is read through the DevTools protocol, never walked as options)
//   board    a Map card of kind note/board/text and the card body text ([data-card-ref]), a Void or board body
//   plan     .plan-task, .rm-task (task titles and bodies written by an agent or a person)
//   item     a data row: a conversation, a room member, a Map card, a device or an agent row (its text is a name)
// Added in package F2 (2026-12-03), each a text written by an agent, a person or a fixture, or a line that reads out a fact, not a name the app gave:
//   ask      also the phone's Waiting row (.ph-wrow): its title is the ask's own title or question, a task title or the command asked about,
//            and its second line is who, where and how long ago
//   plan     also a task row of a plan card in the chat (.plan-chat-task) and a Void text offered as a task source ([data-action="plan-void-text"]): a title somebody wrote
//   session  a session's summary line ([data-action="session-summary"], e.g. "Session 1, started at 09:00": a number and a time) and a turn's summary
//            line ([data-action="turn-process"], e.g. "Changed 2 files, ran 3 commands" with "Auto: Medium"): what happened, not a name for an act
//   run      a run chip ([data-action="model-chip"], and [data-action="plan-runs-in"] once it holds a choice): provider, model and effort as the account lists them,
//            read aloud as "Cursor, Fixture Model, High"; the model name is the account's own and fixture data on a capture
//   item     also a group or project title on the Map ([data-project-title]), the folders and repositories of the repository chooser (their box and chevron are
//            named by the folder or repository the Overseer found) and the candidates of the Add dialog (named by what the source holds): the name a person or a source gave
//            and what the attach dialog, the plan's planner list and the mention picker list (a file, a text, an agent), named by the person
//   session  also the line of a session in an agent's Details ("Session on DESKTOP", "Running": a place and a state)
//   run      also the run chip of a new agent ("OpenAI, Review, Medium") and of Details, which read the same way
// Fixture data written in English on a Spanish capture (an agent, a task, a Void text, a model name) is content for the same reason: the fixture, not the app, wrote it.
// Everything else that is clickable is an option and is held to the rule.
//
// CLI:  node test/visual/inventory.mjs build <lines.jsonl> <outDir>     merge the lines into the list files
//       node test/visual/inventory.mjs run [outDir]                     run every scene in both languages, then build

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

// ------------------------------------------------------------------ in-page code

const HOOK_SOURCE = `(() => {
  if (window.__qaHandlers) return;
  const map = new WeakMap(); window.__qaHandlers = map;
  const original = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    try { if (type === 'click' && typeof listener === 'function' && this instanceof Element) { const list = map.get(this) || []; list.push(Function.prototype.toString.call(listener).slice(0, 600)); map.set(this, list); } } catch (error) {}
    return original.call(this, type, listener, options);
  };
})();`;

const CONTENT = {
  message: '.bubble, .transcript, .private-transcript, .o-msg:not(.ask-card), .o-msg:not(.ask-card) *',
  ask: '.ask-card .ask-row.opt:not(.ask-ver), [data-ask-item], .ask-card .ask-title, .ask-card .ask-who, .ask-card .ask-purpose, .ask-card .ask-name, .ph-wrow, .waiting-list > button',
  widget: '[data-widget-control], [data-action^="context-widget-"], iframe',
  board: '[data-card-ref], .canvas-card, [data-resource-body], .canvas-note',
  plan: '.plan-task, .rm-task, .task-row, .plan-chat-task, [data-action="plan-void-text"]',
  item: '.sw-row, .ask-wrow, [data-conversation], [data-room-member-row], [data-unit-id].o-row, .o-row, .o-mem, [data-device-row], [data-agent-row], [data-id].settings-agent-row, [data-project-title], [data-offer-folder], [data-offer-repository], [data-offer-row] .nx-chev, .add-choice input, .attach-dialog [role="option"], .attach-dialog select, [data-plan-draft] select, .rm-pick-item, [data-action^="settings-machine"], [data-form="selection-lead"] select',
  session: '[data-action="session-summary"], .ss-sum-head, [data-action="turn-process"], .session-disclosure > summary',
  run: '[data-action="model-chip"], .hv-chip',
};

// Runs in the page. Returns { lang, width, height, items, containers, contentText }.
function walkPage(args) {
  const { contentSelectors, keepContentText } = args;
  const CAND = 'button, a[href], [role=button], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=radio], [role=option], [role=tab], [role=switch], [role=checkbox], input[type=checkbox], input[type=radio], summary, [data-action], [data-settings-tab]';
  const MENU = '[role=menu], [data-context-menu], .context-menu, .dv-menu, .dv-add-menu';
  const CONTAINER = [MENU, 'dialog', '[role=dialog]', '[role=radiogroup]', '[role=listbox]', '[role=tablist]', '[data-settings-section]', '.ask-card', '[role=tabpanel]', '[data-conversation-panel]', '[data-waiting-panel]', '[data-queue-panel]', '.queue-panel', '.canvas-tools', 'nav', 'aside', 'form', 'section[aria-label]', 'section[aria-labelledby]', 'header', 'footer'].join(', ');
  const SUPPORT_CLASS = /hint|detail|\bdesc|-sub\b|-od\b|\bnote\b|-note\b|help/i;
  const BADGE_CLASS = /badge|count|kbd|shortcut|-time\b|chip/i;
  const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const doc = document, view = window;
  const visible = (node) => {
    if (!node.isConnected || !node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = node.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.right <= 0 || r.bottom <= 0 || r.left >= view.innerWidth || r.top >= view.innerHeight) return false;
    const label = node.closest('label') ?? (node.id ? doc.querySelector(`label[for="${CSS.escape(node.id)}"]`) : null);
    const points = [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.25], [0.5, 0.75]];
    return points.some(([fx, fy]) => {
      const x = Math.min(Math.max(r.left + r.width * fx, 0), view.innerWidth - 1), y = Math.min(Math.max(r.top + r.height * fy, 0), view.innerHeight - 1);
      const hit = doc.elementFromPoint(x, y);
      return hit && (node.contains(hit) || (label && label.contains(hit)));
    });
  };
  const contentSelector = Object.values(contentSelectors).join(', ');
  // A row or card is content as itself (its buttons stay options); text regions (message, plan, ask, widget) hold everything inside them except the app's own action buttons.
  const contentKind = (node) => { if (node.matches('[data-action="plan-runs-in"], [data-action="change-runs-in"], [data-action="open-runs-picker"]') && /,/.test(node.textContent)) return 'run'; for (const [kind, selector] of Object.entries(contentSelectors)) { const hit = node.closest(selector); if (!hit) continue; if (hit === node) return kind; if (['board', 'item'].includes(kind)) continue; if (node.matches('[data-action]:not([data-action^="context-widget-"])') && ['message', 'plan'].includes(kind)) continue; return kind; } return null; };
  const candidates = [...doc.querySelectorAll(CAND)].filter((node) => !node.closest('svg'));
  const interactive = new Set(candidates);
  const items = [];
  const containers = new Map();
  const containerOf = (node) => {
    const holder = node.parentElement?.closest(CONTAINER) ?? null;
    if (!holder) return { cid: 0, kind: 'page', title: '', id: '' };
    if (containers.has(holder)) return containers.get(holder);
    const kind = holder.matches(MENU) ? 'menu' : holder.matches('dialog, [role=dialog]') ? 'dialog' : holder.matches('[role=radiogroup], [role=listbox]') ? 'picker'
      : holder.matches('[role=tablist]') ? 'tabs' : holder.matches('[data-settings-section]') ? 'settings' : holder.matches('.ask-card') ? 'ask' : holder.matches('nav') ? 'nav'
      : holder.matches('.queue-panel, [data-queue-panel], [data-waiting-panel]') ? 'panel' : holder.tagName.toLowerCase();
    let title = norm(holder.getAttribute('aria-label'));
    if (!title && holder.getAttribute('aria-labelledby')) title = norm(holder.getAttribute('aria-labelledby').split(/\s+/).map((id) => doc.getElementById(id)?.innerText).join(' '));
    if (!title) { const heading = holder.querySelector('h1, h2, h3, h4, [role=heading], [class*=title]'); title = norm(heading?.innerText).slice(0, 80); }
    const id = [...holder.attributes].filter((a) => /^data-(device-menu|add-menu|settings-section|conversation-panel|waiting-panel|queue-panel|ask-shape|plan-sheet|canvas-menu|menu)/.test(a.name)).map((a) => `${a.name}=${a.value}`).join(' ');
    const entry = { cid: containers.size + 1, kind, title, id };
    containers.set(holder, entry);
    return entry;
  };
  const textParts = (node) => {
    const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const parts = [];
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const value = norm(text.nodeValue);
      if (!value) continue;
      const parent = text.parentElement;
      if (!parent || parent.closest('svg, [hidden]') || (parent.checkVisibility && !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) continue;
      const block = (() => { let current = parent; while (current && current !== node) { const display = view.getComputedStyle(current).display; if (display !== 'inline' && display !== 'contents') return current; current = current.parentElement; } return node; })();
      parts.push({ value, parent, block, hidden: parent.closest('[aria-hidden=true]') === null ? false : true });
    }
    return parts;
  };
  for (const node of candidates) {
    const hasInner = [...node.querySelectorAll(CAND)].some((inner) => interactive.has(inner));
    const native = node.matches('button, a[href], [role=menuitem], [role=tab], [role=radio], [role=option], [role=checkbox], [role=switch], input, summary, [data-settings-tab]');
    if (hasInner && !native) continue;
    if (!visible(node)) continue;
    const tag = node.tagName.toLowerCase(), explicit = node.getAttribute('role');
    const type = node.getAttribute('type');
    let role = explicit || (tag === 'a' ? 'link' : tag === 'input' ? (type === 'radio' ? 'radio' : 'checkbox') : tag === 'summary' ? 'button' : 'button');
    const inMenu = Boolean(node.closest(MENU)) || /^menuitem/.test(role) || /^context-/.test(node.getAttribute('data-action') ?? '');
    let kind = node.matches('[data-settings-tab]') ? 'section' : role === 'tab' ? 'tab' : inMenu ? 'menu' : /^(radio|option|menuitemradio)$/.test(role) ? 'picker'
      : /^(checkbox|switch|menuitemcheckbox)$/.test(role) ? 'checkbox' : role === 'link' ? 'link' : 'button';
    let label = '', supports = [], source = 'text', badge = '';
    const wrapper = tag === 'input' ? (node.closest('label') ?? (node.id ? doc.querySelector(`label[for="${CSS.escape(node.id)}"]`) : null)) : null;
    if (tag === 'input' && !wrapper) { label = norm(node.getAttribute('aria-label')); source = 'aria'; }
    else {
      const holder = wrapper ?? node;
      const parts = textParts(holder);
      const first = parts.find((p) => !p.parent.closest('[class*=badge],[class*=count]'));
      const mainBlock = first?.block;
      const main = [];
      for (const part of parts) {
        const classes = String(part.parent.className?.baseVal ?? part.parent.className ?? '');
        const supportish = SUPPORT_CLASS.test(classes) || part.parent.closest('[class*=hint],[class*=detail],[id^=context-hint]');
        const badgeish = BADGE_CLASS.test(classes) || part.parent.closest('[class*=badge]') || !/\p{L}/u.test(part.value);
        if (supportish && part.block !== mainBlock) supports.push(part.value);
        else if (badgeish && part.block !== mainBlock) badge += (badge ? ' ' : '') + part.value;
        else if (part.block === mainBlock || part.block === holder) main.push(part.value);
        else supports.push(part.value);
      }
      label = norm(main.join(' '));
      if (wrapper) source = 'label';
      if (!label) { label = norm(node.getAttribute('aria-label') || node.getAttribute('title') || node.querySelector('img[alt]')?.getAttribute('alt')); source = 'aria'; }
    }
    if (!label) continue;
    // A support line also lives next to the option (a hint after the control) or behind aria-describedby.
    const anchor = tag === 'input' ? (node.closest('label') ?? node) : node;
    const next = anchor.nextElementSibling;
    if (next && !next.matches(CAND) && !next.querySelector(CAND) && SUPPORT_CLASS.test(String(next.className)) && next.checkVisibility?.()) supports.push(norm(next.innerText));
    for (const id of (node.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)) { const target = doc.getElementById(id); const value = norm(target?.innerText); if (value && !supports.includes(value) && target.checkVisibility?.()) supports.push(value); }
    const area = contentKind(node);
    const container = containerOf(node);
    const handlers = (view.__qaHandlers?.get(node) ?? []).map((source) => source);
    items.push({
      label, role, kind, source, supports: supports.filter(Boolean), badge, content: area, cid: container.cid,
      view: container.kind + (container.title ? `: ${container.title}` : container.id ? ` (${container.id})` : ''), viewKind: container.kind,
      action: node.getAttribute('data-action') || '', handlers, cls: String(node.className?.baseVal ?? node.className ?? '').slice(0, 80), parent: String(node.parentElement?.className?.baseVal ?? node.parentElement?.className ?? '').slice(0, 80),
      state: node.getAttribute('aria-busy') === 'true' ? 'busy' : node.disabled || node.getAttribute('aria-disabled') === 'true' ? 'disabled' : node.checked || node.getAttribute('aria-checked') === 'true' || node.getAttribute('aria-selected') === 'true' || node.getAttribute('aria-current') ? 'on' : '',
    });
  }
  // <select> options are picker entries.
  for (const select of doc.querySelectorAll('select')) {
    if (!visible(select)) continue;
    const container = containerOf(select);
    for (const option of select.options) {
      const label = norm(option.textContent);
      if (label) items.push({ label, role: 'option', kind: 'picker', source: 'select', supports: [], badge: '', content: contentKind(select), cid: container.cid, view: container.kind + (container.title ? `: ${container.title}` : ''), viewKind: container.kind, action: select.getAttribute('data-action') || '', handlers: [], state: option.selected ? 'on' : '' });
    }
  }
  // Text of content regions (only asked for on Spanish captures): the leaf texts, for the English check.
  const contentText = [];
  if (keepContentText) {
    const roots = [...doc.querySelectorAll(contentSelector)].filter((node) => node.tagName !== 'IFRAME' && visible(node));
    const seen = new Set();
    for (const root of roots) for (const part of textParts(root)) {
      if (seen.has(part.value)) continue;
      seen.add(part.value);
      contentText.push({ text: part.value.slice(0, 240), kind: contentKind(root) });
      if (contentText.length >= 300) break;
    }
  }
  const frames = [...doc.querySelectorAll('iframe')].filter((frame) => visible(frame)).map((frame) => ({ title: frame.getAttribute('title') || '', src: (frame.getAttribute('src') || '').slice(0, 80) }));
  return { lang: doc.documentElement.lang || '', width: view.innerWidth, height: view.innerHeight, items, frames, contentText };
}

// ------------------------------------------------------------------ the hook

async function frameTexts(page) {
  const out = [];
  try {
    const { frameTree } = await page.send('Page.getFrameTree');
    const children = (frameTree.childFrames ?? []).map((entry) => entry.frame);
    for (const frame of children) {
      try {
        const { executionContextId } = await page.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'qa-inventory' });
        const result = await page.send('Runtime.evaluate', { contextId: executionContextId, expression: `(() => { const out = []; const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT); for (let t = walker.nextNode(); t; t = walker.nextNode()) { const v = t.nodeValue.replace(/\\s+/g, ' ').trim(); if (v && !t.parentElement?.closest('script,style')) out.push(v.slice(0, 240)); } return out.slice(0, 120); })()`, returnByValue: true });
        for (const text of result.result?.value ?? []) out.push({ text, kind: 'widget', frame: frame.url?.slice(0, 80) ?? '' });
      } catch { /* a frame that cannot be read is skipped */ }
    }
  } catch { /* no frame tree */ }
  return out;
}

export function install(Page) {
  const file = process.env.QA_INVENTORY;
  if (!file) return;
  const scene = path.basename(process.argv[1] ?? 'unknown').replace(/\.mjs$/, '');
  const init = Page.prototype.init;
  Page.prototype.init = async function patchedInit(...args) {
    const result = await init.apply(this, args);
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK_SOURCE }).catch(() => undefined);
    return result;
  };
  const screenshot = Page.prototype.screenshot;
  Page.prototype.screenshot = async function patchedScreenshot(target, ...rest) {
    const shot = await screenshot.call(this, target, ...rest);
    if (!target) return shot;
    try {
      const name = path.basename(String(target)).replace(/\.png$/, '');
      const nameLanguage = /(?:^|[-_])es(?:[-_.]|$)/.test(name) ? 'es' : /(?:^|[-_])en(?:[-_.]|$)/.test(name) ? 'en' : '';
      const page = await this.eval(walkPage, { contentSelectors: CONTENT, keepContentText: true });
      const frames = await frameTexts(this);
      appendFileSync(file, JSON.stringify({ scene, capture: name, nameLanguage, ...page, contentText: [...page.contentText, ...frames] }) + '\n');
    } catch (error) {
      try { appendFileSync(file, JSON.stringify({ scene, capture: String(target), error: String(error?.message ?? error).slice(0, 300) }) + '\n'); } catch { /* the inventory never fails a scene */ }
    }
    return shot;
  };
}

// ------------------------------------------------------------------ the rules (shared with test/146-inventory.test.mjs)

const read = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const STRING = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60(?:[^\x60\\]|\\.)*\x60)`;
const PAIR = new RegExp(String.raw`(?<![\w$])["']?(\w+)["']?\s*:\s*\[\s*(${STRING})\s*,\s*(${STRING})\s*,?\s*\]`, 'g');
const unquote = (value) => value.slice(1, -1).replace(/\\(.)/g, '$1');
const LITERAL = new RegExp(STRING, 'g');

// Product, role, provider, model, theme and place names: names are never English words and never count as words.
export const NAMES = ['English', 'Español', 'ONEM1ND', 'HIVEM1ND', 'M1ND', 'Overseer', 'Overlord', 'Executor', 'Incubator', 'Genesis', 'Relay', 'Relay+', 'Blueprint', 'Void', 'Claude Code', 'Claude', 'Codex', 'Lyra', 'Cursor',
  'Ollama', 'OpenAI', 'Anthropic', 'Mega', 'MEGA', 'OneDrive', 'Git', 'GitHub', 'JSON', 'Cosmic', 'Quantum', 'Salvia', 'Terminal', 'Nocturne', 'Nebula', 'Waves', 'Toxic', 'Kinetic', 'Modern', 'Chrome', 'Edge', 'Hooks',
  'TXMSKA', 'DESKTOP', 'SCOUT', 'MOTHERSHIP', 'Windows', 'Android', 'iPhone', 'QR', 'API', 'CLI', 'UI', 'URL', 'ID', 'PDF', 'GPU', 'CPU', 'OK', 'Pixel', 'Metegol', 'Lyra', 'Map', 'Mapa', 'Gemini', 'Copilot', 'OpenCode', 'Antigravity'];
const NAME_SET = new Set(NAMES.flatMap((name) => name.toLowerCase().split(/\s+/)));

// English function words that Spanish does not share.
const FUNCTION_WORDS = ['the', 'and', 'or', 'of', 'to', 'with', 'from', 'for', 'on', 'in', 'is', 'are', 'was', 'were', 'not', 'your', 'you', 'this', 'that', 'it', 'be', 'by', 'at', 'an', 'all', 'new', 'more', 'less', 'also', 'but', 'will', 'has', 'have', 'had', 'can', 'could', 'would', 'should', 'when', 'what', 'which', 'who', 'how', 'why', 'there', 'here', 'then', 'than', 'only', 'now', 'after', 'before', 'until', 'while', 'about', 'into', 'over', 'under', 'out', 'up', 'off', 'its', 'their', 'our', 'we', 'they', 'them', 'he', 'she', 'been', 'being', 'does', 'did', 'done', 'just', 'still', 'again', 'any', 'each', 'every', 'both', 'other', 'another', 'some', 'no one', 'nothing', 'please', 'yes', 'run', 'report', 'reports', 'summary', 'approval', 'approved', 'answered', 'check', 'checked', 'build', 'built', 'tests', 'passed', 'failed', 'waiting', 'refresh', 'change', 'choose', 'city', 'forecast', 'weather', 'today', 'tomorrow'];

export const words = (value) => {
  let rest = String(value);
  for (const name of NAMES.filter((item) => item.includes(' '))) rest = rest.replaceAll(name, ' ');
  return rest.replace(/\{\w+\}/g, ' ').split(/\s+/).filter((token) => /\p{L}/u.test(token) && !/\d/.test(token) && !/^[A-Za-z0-9_.-]*[-_.][A-Za-z0-9_.-]*$/.test(token) && !NAME_SET.has(token.toLowerCase().replace(/[^\p{L}+]/gu, ''))).length;
};

let cached = null;
function splitBlock(source, language) {
  const marker = language === 'en' ? /\n  en: \{/ : /\n  es: \{/;
  const index = source.search(marker);
  if (index < 0) return '';
  const rest = source.slice(index + 1);
  const other = language === 'en' ? /\n  es: \{/ : /\n  (?:en|[a-z]{2}): \{|\n\};?\n/;
  const end = rest.slice(5).search(other);
  return end < 0 ? rest : rest.slice(0, end + 5);
}
// The copy tables, read at run time: the English and Spanish values, the templates with {placeholders}, the English-only vocabulary.
export function copy() {
  if (cached) return cached;
  const values = { en: new Set(), es: new Set() };
  const files = readdirSync(path.join(ROOT, 'gui/app')).filter((file) => file.endsWith('.mjs')).map((file) => 'gui/app/' + file).concat(['engine/texts.mjs', 'engine/setup.mjs']);
  const translated = { en: new Set(), es: new Set() }, identical = new Set();
  for (const file of files) {
    const source = read(file);
    for (const match of source.matchAll(PAIR)) {
      const en = unquote(match[2]), es = unquote(match[3]);
      values.en.add(en); values.es.add(es);
      if (en !== es) { translated.en.add(en); translated.es.add(es); } else identical.add(en);
    }
    for (const language of ['en', 'es']) {
      const block = splitBlock(source, language);
      for (const match of block.matchAll(LITERAL)) { const value = unquote(match[0]); values[language].add(value); translated[language].add(value); }
    }
  }
  const tokens = (set) => new Set([...set].flatMap((value) => String(value).replace(/\{\w+\}/g, ' ').toLowerCase().match(/\p{L}{3,}/gu) ?? []));
  const enTokens = tokens(translated.en), esTokens = tokens(translated.es);
  const english = new Set([...enTokens].filter((token) => !esTokens.has(token) && !NAME_SET.has(token)));
  for (const word of FUNCTION_WORDS.flatMap((item) => item.split(' '))) if (!esTokens.has(word) && !NAME_SET.has(word)) english.add(word);
  for (const word of ['a', 'no', 'me', 'he', 'as', 'es', 'son', 'sin', 'del', 'pan', 'dia', 'mes', 'ten', 'red', 'sol', 'son', 'era', 'don', 'ver', 'van', 'fin', 'una', 'uno', 'los', 'las', 'con', 'por', 'mas']) english.delete(word);
  const templates = { en: [], es: [] };
  for (const language of ['en', 'es']) for (const value of values[language]) if (/\{\w+\}/.test(value) && /\p{L}/u.test(value.replace(/\{\w+\}/g, ''))) { // a template with no letter of its own matches everything
    const pattern = new RegExp('^' + value.split(/(\{\w+\})/).map((part) => /^\{\w+\}$/.test(part) ? '(.+?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$');
    templates[language].push({ value, pattern });
  }
  cached = { values, english, templates, identical };
  return cached;
}

// A label counts the words of its template when it matches one ("Add landing-site" counts as "Add {name}").
export function labelWords(label, language) {
  const { templates } = copy();
  for (const { value, pattern } of templates[language] ?? []) if (pattern.test(label)) return words(value);
  return words(label.replace(/\b\d{1,2}[:.]\d{2}\b/g, ' ').replace(/\b\d+(?:[.,]\d+)?\s?%?/g, ' '));
}

export function englishWords(text) {
  const { english } = copy();
  const stripped = String(text).replace(/\{\w+\}/g, ' ');
  return (stripped.match(/\p{L}[\p{L}'’]*/gu) ?? []).filter((token) => english.has(token.toLowerCase().replace(/['’]s$/, '')) && !NAME_SET.has(token.toLowerCase()));
}

// An act key: the data-action with its ids taken out, else the call a click listener makes.
export function actKey(item) {
  const action = String(item.action ?? '').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '#').replace(/[:_-]?\d+/g, '#').replace(/(?:root|agent|unit|card|cluster|group)[:=][^\s]*/g, '#');
  if (action) return 'action:' + action;
  for (const source of item.handlers ?? []) {
    if (/withLoader|busyKey|loader/.test(source)) continue;
    const match = source.match(/\b(?:actions|handlers|ctx|app)\??\.(\w+)/) ?? source.match(/\b(on[A-Z]\w+)\b/);
    if (match) return 'handler:' + match[1];
  }
  return '';
}

// ------------------------------------------------------------------ build the list files

export function mergeLines(jsonl) {
  const lines = readFileSync(jsonl, 'utf8').split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const captures = lines.filter((line) => !line.error);
  const errors = lines.filter((line) => line.error);
  const rows = new Map();
  const fixtures = [];
  const languageOf = (capture) => capture.nameLanguage || (capture.lang === 'es' ? 'es' : 'en');
  const mismatched = [];
  for (const capture of captures) {
    const language = languageOf(capture);
    // Spanish only: the words the same capture shows as content (agent, member, folder and task names). An option whose name carries one of them ("Quitar Docs writer") holds fixture data.
    const known = language === 'es' ? new Set((capture.contentText ?? []).flatMap((block) => String(block.text).toLowerCase().match(/\p{L}{3,}/gu) ?? [])) : null;
    if (capture.nameLanguage && capture.lang && capture.nameLanguage !== capture.lang) mismatched.push(`${capture.scene}/${capture.capture}: name ${capture.nameLanguage}, page ${capture.lang}`);
    for (const item of capture.items ?? []) {
      const content = item.content ?? null;
      const key = [language, content ? 'content' : 'option', item.kind, item.label.replace(/\d{1,2}:\d{2}/g, '{time}').replace(/\d+/g, '{n}')].join('\u0001');
      const row = rows.get(key) ?? { label: item.label, language, kind: item.kind, role: item.role, content: content ? content : null, places: [], fixtureTokens: new Set(), supports: new Set(), acts: new Set(), views: new Set(), sources: new Set(), samples: new Set() };
      row.sources.add(item.source); if (row.samples.size < 4) row.samples.add(item.label);
      if (known) for (const token of (item.label + ' ' + (item.supports ?? []).join(' ')).toLowerCase().match(/\p{L}{3,}/gu) ?? []) if (known.has(token)) row.fixtureTokens.add(token);
      row.places.push({ scene: capture.scene, capture: capture.capture, view: item.view, viewKind: item.viewKind, cid: item.cid, act: actKey(item), state: item.state });
      for (const line of item.supports ?? []) row.supports.add(line);
      const act = actKey(item); if (act) row.acts.add(act);
      row.views.add(item.view);
      rows.set(key, row);
    }
    if (language === 'es') for (const block of capture.contentText ?? []) fixtures.push({ scene: capture.scene, capture: capture.capture, ...block });
  }
  const options = [...rows.values()].map((row) => ({ ...row, supports: [...row.supports], fixtureTokens: [...row.fixtureTokens], acts: [...row.acts], views: [...row.views], sources: [...row.sources], samples: [...row.samples], places: dedupe(row.places) }))
    .sort((a, b) => a.language.localeCompare(b.language) || Number(Boolean(a.content)) - Number(Boolean(b.content)) || a.label.localeCompare(b.label));
  return { captures, errors, options, fixtures, mismatched };
}

// One place per capture, view and act; "n" counts how many entries of that name sit there (two entries with one name in one menu keep n = 2).
const dedupe = (places) => { const seen = new Map(); for (const place of places) { const key = [place.scene, place.capture, place.view, place.cid, place.act].join("|"); const hit = seen.get(key); if (hit) hit.n += 1; else seen.set(key, { ...place, n: 1 }); } return [...seen.values()]; };

// The text as a fixture holds it: whole, else its first or last four words (a template such as "Recorded activity for ${name}.").
function findFixtureLines(text) {
  const clean = text.replace(/["'`\\]/g, ''), tokens = clean.split(/\s+/);
  const needles = [clean.slice(0, 60), tokens.slice(0, 4).join(' '), tokens.slice(0, 3).join(' '), tokens.slice(-4).join(' ')].filter((item, index, list) => item.length >= 10 && list.indexOf(item) === index);
  for (const needle of needles) { const found = searchFixture(needle); if (found.length) return found; }
  return [];
}
const fileCache = new Map();
function searchFixture(needle) {
  const hits = [];
  const roots = ['test', 'engine', 'gui'];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(mjs|js|json|cjs|html|md)$/.test(entry.name) || /inventory/.test(entry.name)) continue;
      if (!fileCache.has(full)) fileCache.set(full, readFileSync(full, 'utf8').split('\n').map((line) => line.replace(/["'`\\]/g, '')));
      const lines = fileCache.get(full);
      for (let index = 0; index < lines.length; index += 1) if (lines[index].includes(needle)) { hits.push(path.relative(ROOT, full).replaceAll('\\', '/') + ':' + (index + 1)); if (hits.length >= 3) return; }
    }
  };
  for (const root of roots) { if (hits.length < 3 && existsSync(path.join(ROOT, root))) walk(path.join(ROOT, root)); }
  return hits;
}

// Content on a Spanish capture that reads as English (two English words, or one with no Spanish word beside it).
export function englishContent(block) {
  if (!/\s/.test(block.text.trim())) return []; // one word is a name
  const found = englishWords(block.text);
  if (found.length >= 2) return found;
  if (found.length === 1 && (block.text.match(/\p{L}+/gu) ?? []).length <= 3) return found;
  return [];
}

export function build(jsonl, outDir) {
  mkdirSync(outDir, { recursive: true });
  const merged = mergeLines(jsonl);
  const options = merged.options;
  writeFileSync(path.join(outDir, 'options-live.json'), JSON.stringify({
    generated: new Date().toISOString(), captures: merged.captures.length, captureErrors: merged.errors.map((e) => `${e.scene}/${e.capture}: ${e.error}`), languageMismatch: merged.mismatched, options,
  }, null, 1));
  const lines = ['# Options read from the running app', '', `Captures walked: ${merged.captures.length}, capture errors: ${merged.errors.length}. Rows: ${options.length} (options ${options.filter((o) => !o.content).length}, content ${options.filter((o) => o.content).length}). One row per distinct option (language, kind, label) with its places.`, '', 'label | lang | kind | support lines | act | places', '--- | --- | --- | --- | --- | ---'];
  for (const row of options) {
    const sample = row.places.slice(0, 3).map((place) => `${place.scene.replace('redesign-', '')}/${place.capture} [${place.view || 'page'}]`).join('; ');
    lines.push([`${row.content ? '(content: ' + row.content + ') ' : ''}${row.label.replaceAll('|', '/')}`, row.language, row.kind, row.supports.map((s) => s.replaceAll('|', '/')).join(' / ') || '-', row.acts.join(', ') || '-', `${row.places.length}: ${sample}${row.places.length > 3 ? '; ...' : ''}`].join(' | '));
  }
  writeFileSync(path.join(outDir, 'options-live.md'), lines.join('\n') + '\n');
  // Spanish captures whose content reads as English, with the fixture that feeds it.
  const groups = new Map();
  for (const block of merged.fixtures) {
    const found = englishContent(block);
    if (!found.length) continue;
    const entry = groups.get(block.text) ?? { text: block.text, kind: block.kind, words: found, captures: [] };
    entry.captures.push(`${block.scene.replace('redesign-', '')}/${block.capture}`);
    groups.set(block.text, entry);
  }
  const out = ['# Spanish captures whose content shows English', '', `Read from the same run. A content block is listed when it holds two English words (or is a short line with one). Fixture = the first source lines holding that text; the interface pass changes the fixture, this tool does not. Blocks: ${groups.size}.`, '', 'content | where it sits | English words | fixture (file:line) | Spanish captures', '--- | --- | --- | --- | ---'];
  for (const entry of [...groups.values()].sort((a, b) => b.captures.length - a.captures.length)) {
    const fixture = findFixtureLines(entry.text);
    out.push([entry.text.replaceAll('|', '/').slice(0, 110), entry.kind ?? '-', [...new Set(entry.words)].slice(0, 5).join(', '), fixture.join(', ') || 'not found in test/, engine/ or gui/', `${entry.captures.length}: ${[...new Set(entry.captures)].slice(0, 3).join('; ')}${entry.captures.length > 3 ? '; ...' : ''}`].join(' | '));
  }
  writeFileSync(path.join(outDir, 'fixtures-en.md'), out.join('\n') + '\n');
  return { captures: merged.captures.length, rows: options.length, englishBlocks: groups.size, errors: merged.errors.length };
}

// ------------------------------------------------------------------ the run

const SCENES = ['ask', 'devices', 'dialogs', 'gestures', 'install', 'map', 'notices', 'onboarding', 'rooms', 'sessions', 'shell'];

function runScene(name, env, outDir) {
  return new Promise((resolve) => {
    const log = path.join(outDir, `run-${name}.log`);
    const child = spawn(process.execPath, ['--require', path.join(outDir, 'paths.cjs'), '--test', '--test-timeout=1800000', path.join(ROOT, 'test/visual', `redesign-${name}.mjs`)], { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (chunk) => { text += chunk; }); child.stderr.on('data', (chunk) => { text += chunk; });
    child.on('exit', (code) => { writeFileSync(log, text); resolve({ name, code, pass: Number(text.match(/^ℹ pass (\d+)/m)?.[1] ?? NaN), fail: Number(text.match(/^ℹ fail (\d+)/m)?.[1] ?? NaN) }); });
  });
}

export async function run(outDir = path.join(ROOT, '.tmp/qa-candidate/146/inventory'), { parallel = 2, scenes = SCENES } = {}) {
  mkdirSync(outDir, { recursive: true });
  const work = path.join(outDir, 'work'), scratch = path.join(outDir, 'scratch');
  mkdirSync(work, { recursive: true }); mkdirSync(scratch, { recursive: true });
  // The scenes write captures to .work/redesign-*, and Chrome needs the flags the sandboxed runs use; both are redirected here.
  writeFileSync(path.join(outDir, 'paths.cjs'), `const path = require('node:path'); const cp = require('node:child_process'); const { syncBuiltinESMExports } = require('node:module');
const resolve = path.resolve; path.resolve = function (...p) { return typeof p[0] === 'string' && p[0].startsWith('.work/redesign-') ? resolve(${JSON.stringify(work)}, ...p) : resolve(...p); };
const spawn = cp.spawn; cp.spawn = function (cmd, args, opts) { if (String(cmd).endsWith('chrome.exe')) args = [...args, '--disable-gpu', '--no-sandbox']; return spawn(cmd, args, opts); };
syncBuiltinESMExports();\n`);
  const lines = path.join(outDir, 'lines.jsonl');
  rmSync(lines, { force: true });
  writeFileSync(lines, '');
  const env = { ...process.env, QA_INVENTORY: lines, TEMP: scratch, TMP: scratch, TMPDIR: scratch };
  const queue = [...scenes], results = [];
  await Promise.all(Array.from({ length: parallel }, async () => { while (queue.length) { const name = queue.shift(); const result = await runScene(name, env, outDir); results.push(result); console.log(`redesign-${name} exit ${result.code} pass ${result.pass} fail ${result.fail}`); } }));
  const summary = build(lines, outDir);
  writeFileSync(path.join(outDir, 'run-summary.json'), JSON.stringify({ results, summary }, null, 1));
  console.log(JSON.stringify(summary));
  return { results, summary };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, first, second] = process.argv.slice(2);
  if (command === 'build') console.log(JSON.stringify(build(path.resolve(first), path.resolve(second ?? path.dirname(first)))));
  else if (command === 'run') await run(first ? path.resolve(first) : undefined, { scenes: process.env.QA_SCENES ? process.env.QA_SCENES.split(',') : SCENES, parallel: Number(process.env.QA_PARALLEL) || 2 });
  else console.log('usage: node test/visual/inventory.mjs build <lines.jsonl> <outDir> | run [outDir]');
}
