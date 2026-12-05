// The page an agent serves belongs to the run that served it (board 10-2, edge case E:12.1). Stopping a session ends its whole process
// tree, so a page it served ends with it. The link an agent sends to such a page is a message of the agent, sent while a run was
// open; that message and the runs the conversation has say which run served it, and whether that run has ended.

// An address on this computer: the page is the agent's own server, never a site.
const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$/i;
const ADDRESS = /https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(?::\d{1,5})?(?![\w-]|\.[\w-])(?:[/?#][^\s<>"')\]]*)?/gi;

export function isLoopbackUrl(value) {
  try { const url = new URL(String(value)); return /^https?:$/.test(url.protocol) && LOOPBACK_HOST.test(url.hostname); } catch { return false; }
}

// The addresses on this computer a message names: in its words and in the link parts it carries.
export function loopbackUrls(message) {
  const found = new Set();
  for (const hit of String(message?.body ?? '').matchAll(ADDRESS)) found.add(hit[0].replace(/[.,;:!?]+$/, ''));
  for (const part of Array.isArray(message?.attachments) ? message.attachments : []) if (part?.kind === 'link' && typeof part.path === 'string' && isLoopbackUrl(part.path)) found.add(part.path);
  return [...found];
}

const at = value => { const parsed = Date.parse(value ?? ''); return Number.isFinite(parsed) ? parsed : null; };

const portOf = (value) => { try { const url = new URL(value); return Number(url.port) || (url.protocol === 'https:' ? 443 : 80); } catch { return null; } };

// `messages` are the conversation's, `runs` the runs of the agent, `unitId` the agent. A page goes with a run only when the run itself served it
// (E:12.1): the stop of the session found its processes listening on that port (`run.servedPorts`). An address an agent only mentions, one of
// a service the person or another program runs, stays a plain link. Returns the ids of the messages whose page is gone, the ports of each, and a
// line for each ended run that served a page: { run, at, urls }.
export function servedPages({ messages = [], runs = [], unitId = null } = {}) {
  const ordered = [...runs].filter(run => run && at(run.registeredAt) !== null).sort((left, right) => at(left.registeredAt) - at(right.registeredAt));
  const gone = new Set(), ports = new Map(), served = new Map();
  for (const message of messages) {
    if (unitId && message.fromId !== unitId) continue;
    const when = at(message.timestamp ?? message.date);
    const urls = loopbackUrls(message);
    if (!urls.length || when === null) continue;
    const run = ordered.findLast(item => at(item.registeredAt) <= when);
    if (!run) continue;
    // A run that ended took with it the pages its own processes served; one that is open still serves them.
    const ended = run.state === 'stopped' || run.state === 'failed';
    if (!ended || at(run.endedAt) === null || at(run.endedAt) < when) continue;
    const own = new Set(Array.isArray(run.servedPorts) ? run.servedPorts : []);
    const theirs = urls.filter(url => own.has(portOf(url)));
    if (!theirs.length) continue;
    gone.add(message.id);
    ports.set(message.id, new Set(theirs.map(portOf)));
    const line = served.get(run.id) ?? { run, at: run.endedAt, urls: [] };
    for (const url of theirs) if (!line.urls.includes(url)) line.urls.push(url);
    served.set(run.id, line);
  }
  return { gone, ports, lines: [...served.values()] };
}

// The links of a message drawn from its words, the ones on this computer (on `ports` when they are given), marked as gone.
export function markGone(row, title, ports = null) {
  if (!row) return 0;
  let marked = 0;
  for (const link of row.querySelectorAll?.('a[href]') ?? []) {
    const href = link.getAttribute('href');
    if (!isLoopbackUrl(href) || (ports && !ports.has(portOf(href)))) continue;
    link.classList.add('gone');
    link.setAttribute('data-page-gone', 'true');
    if (title) link.setAttribute('title', title);
    marked += 1;
  }
  return marked;
}

// Whether the page line (board 10-2) is the last line of the conversation of a stopped agent, from the agent's newest run: then Resume is the one
// under it and the "Session stopped" line above the message field does not show.
export function pageLineIsLast({ timeline = [], runs = [], live = null } = {}) {
  const last = timeline.at(-1);
  const newest = [...runs].sort((left, right) => String(left.registeredAt ?? '').localeCompare(String(right.registeredAt ?? ''))).at(-1);
  return live?.kind === 'stopped' && last?.type === 'page' && last.page?.run?.id === newest?.id;
}
