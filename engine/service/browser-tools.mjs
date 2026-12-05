// The tools of the agents' hidden browser (decision 12 addition, board 4-08): browser_open, browser_click, browser_type, browser_console and
// browser_screenshot. Every agent gets them where it gets ONEM1ND's other tools; the engine of the browser is agent-browser.mjs.
// A screenshot and the console lines are not handed back to the agent as pictures: they go to the chat of the turn as parts of the agent's
// answer (an image part with shot:true and its caption, a console part), and the agent is told what was sent.
import path from 'node:path';
import { CoreError } from './identity.mjs';
import { BrowserError, browserOf, closeBrowser, closeAllBrowsers, killOnExit } from './agent-browser.mjs';

export const BROWSER_TOOLS = Object.freeze(['browser_open', 'browser_click', 'browser_type', 'browser_console', 'browser_screenshot']);
export const SHOTS_PER_TURN = 8;
const CONSOLE_PART_LINES = 40;
const CAPTION_MAX = 120;

const entry = (name, description, properties, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });

// The definitions an agent is given with the other tools of ONEM1ND.
export function browserToolSchemas() {
  const selector = { type: 'string', maxLength: 500, description: 'A CSS selector of what to use.' };
  return [
    entry('browser_open', 'Open an address in your own hidden browser (Microsoft Edge, one per session, closed with it or after 10 minutes unused) and answer its title. Only addresses on this computer and public web pages open, and files inside your own folders. Use it to test what you built: start it, open it, then click, type, read the console and take a screenshot.', {
      address: { type: 'string', maxLength: 2048, description: 'An http or https address, or a file address inside your folders.' } }, ['address']),
    entry('browser_click', 'Click in the page of your browser, on what a selector matches or at a point of the window (1280x800), and answer the page address and title.', {
      selector, x: { type: 'integer', minimum: 0, maximum: 4000 }, y: { type: 'integer', minimum: 0, maximum: 4000 } }),
    entry('browser_type', 'Type text in the page of your browser, into what a selector matches (its text is selected first) or where the focus is, and optionally press Enter.', {
      text: { type: 'string', maxLength: 10000 }, selector, enter: { type: 'boolean', description: 'Press Enter after the text.' } }, ['text']),
    entry('browser_console', 'Read the console of the page: its console messages and the requests it made (as "GET /plants 200"). The lines also go to the person with your answer, as the console of the test.', {
      clear: { type: 'boolean', description: 'Forget the lines after reading them.' } }),
    entry('browser_screenshot', 'Take a screenshot of the page. It goes to the person with your answer, with its caption; it is not given back to you.', {
      caption: { type: 'string', maxLength: CAPTION_MAX, description: 'What the screenshot shows; the page title when left out.' } }),
  ];
}

const yes = value => value === true || value === 'yes';

function refusal(error) {
  if (!(error instanceof BrowserError)) return error;
  const status = error.code === 'address_refused' ? 403 : error.code === 'browser_unavailable' || error.code === 'browser_closed' ? 503 : error.code === 'not_found' ? 404 : 422;
  return new CoreError(status, error.code, error.message);
}

const registryOf = context => {
  if (!context.store.agentBrowsers) { context.store.agentBrowsers = new Map(); killOnExit(context.store.agentBrowsers); }
  return context.store.agentBrowsers;
};

// A part the turn earned for its answer replaces an earlier one of the same console; the shots are kept, at most SHOTS_PER_TURN.
async function earn(context, unitId, part, { replaceConsole = false } = {}) {
  const { notePart } = await import('./turn-answer.mjs');
  const held = context.store.turnParts?.get(unitId);
  if (held && replaceConsole) held.parts = held.parts.filter(item => item.kind !== 'console');
  notePart(context, unitId, part);
}

const shotsHeld = (context, unitId) => (context.store.turnParts?.get(unitId)?.parts ?? []).filter(item => item.kind === 'image' && item.shot === true).length;

// A screenshot takes its place among the eight before it is taken, so two taken together cannot both pass the cap: the place is the count held
// plus the shots under way, and is given back when the shot is sent or fails.
const underWay = context => (context.store.shotsUnderWay ??= new Map());
function reserveShot(context, unitId) {
  const way = underWay(context);
  if (shotsHeld(context, unitId) + (way.get(unitId) ?? 0) >= SHOTS_PER_TURN) return null;
  way.set(unitId, (way.get(unitId) ?? 0) + 1);
  return () => { const left = (way.get(unitId) ?? 1) - 1; if (left > 0) way.set(unitId, left); else way.delete(unitId); };
}

// `agent` is { unitId, sessionId } of the verified session; `inFolders(file)` says whether a file lies inside the agent's folders; `storeAsset`
// is the way a picture is kept among the message assets (the service's own unless a test gives another).
export async function callBrowserTool(context, agent, name, args, { inFolders = async () => false, executable, storeAsset = null } = {}) {
  const directory = path.join(context.paths.localDirectory, 'browser');
  const registry = registryOf(context);
  try {
    const browser = await browserOf(registry, agent.sessionId, { directory, inFolders, executable });
    if (name === 'browser_open') return await browser.navigate(args.address);
    if (name === 'browser_click') return await browser.click(args);
    if (name === 'browser_type') return await browser.type({ text: args.text, selector: args.selector, enter: yes(args.enter) });
    if (name === 'browser_console') {
      const lines = browser.consoleLines({ clear: yes(args.clear) });
      if (lines.length) await earn(context, agent.unitId, { kind: 'console', path: 'console', lines: lines.slice(-CONSOLE_PART_LINES) }, { replaceConsole: true });
      return { lines, sentToPerson: lines.length > 0 };
    }
    if (name === 'browser_screenshot') {
      const release = reserveShot(context, agent.unitId);
      if (!release) return { sentToPerson: false, reason: `At most ${SHOTS_PER_TURN} screenshots go with one answer.` };
      try {
        const shot = await browser.screenshot();
        const asset = await (storeAsset ?? (await import('./chats.mjs')).storeMessageAsset)(context, shot.bytes);
        const caption = (typeof args.caption === 'string' && args.caption.trim() ? args.caption.trim() : shot.title || new URL(shot.url).host).slice(0, CAPTION_MAX);
        await earn(context, agent.unitId, { kind: 'image', path: asset, label: caption, shot: true });
        return { sentToPerson: true, caption, url: shot.url, title: shot.title };
      } finally { release(); }
    }
  } catch (error) { throw refusal(error); }
  throw new CoreError(404, 'not_found', 'The tool does not exist.');
}

// The browser of a session ends with it.
export async function closeSessionBrowser(context, sessionId) {
  const registry = context.store?.agentBrowsers;
  return registry ? closeBrowser(registry, sessionId) : false;
}

export async function closeAllSessionBrowsers(context) {
  const registry = context.store?.agentBrowsers;
  if (registry) await closeAllBrowsers(registry);
}
