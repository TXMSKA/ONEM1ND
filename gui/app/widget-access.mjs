// What the person is asked about a widget package, and what they can do with it: the request for the internet under a widget, the
// line that says it runs without, the menu a right-click opens, the dialog that gives access back, and the file a widget exports
// to. A message, a floating window and the app's side of a detached widget all draw these from here, so none of it is written twice.
// Every text a widget or a manifest gives is set as plain text; nothing here builds markup from a string.
import { fetchFile, perform, request as send } from "./api.mjs";
import { announce, element, hasIcon, icon, labelDialog, trapFocus } from "./components.mjs";
import { openContextMenu } from "./hierarchy.mjs";
import { formatNumber, text } from "./i18n.mjs";
import { checkedMenuItems } from "./widgets.mjs";

export const CHIPS_MAX = 5;
export const MORE_MAX = 99;
export const NOTICE_MS = 6000;
export const BLOB_RELEASE_MS = 10_000;
export const PACKAGE_EXT = ".m1w";

const HASH = /^[0-9a-f]{64}$/;

// ---- the state of a package's request for the internet

// none: not a package, or no site declared. ask: the person has not answered. refused: answered, and nothing is granted. allowed:
// something is granted.
export function accessOf(minted) {
  const sites = minted && minted.package === true ? minted.permissions?.network : null;
  if (!Array.isArray(sites) || !sites.length) return "none";
  if (minted.decided !== true) return "ask";
  return Array.isArray(minted.granted) && minted.granted.length ? "allowed" : "refused";
}

export const declaredSites = (minted) => (accessOf(minted) === "none" ? [] : minted.permissions.network.filter((site) => typeof site === "string"));

// A site as the person reads it: without the https:// every declared site starts with.
export const siteName = (site) => String(site).replace(/^https:\/\//, "");

const sameSites = (left, right) => left.length === right.length && left.every((site) => right.includes(site));

// The reason the author gave, in the app's language, else English: a sentence as it is, or one of the sentences of an object.
export function reasonText(reason, language) {
  if (typeof reason === "string") return reason.trim();
  if (reason && typeof reason === "object") {
    const given = reason[language] ?? reason.en;
    if (typeof given === "string") return given.trim();
  }
  return "";
}

const lowerFirst = (value) => (value ? value.charAt(0).toLowerCase() + value.slice(1) : value);

const within = (root, target) => {
  for (let node = target; node; node = node.parentNode) if (node === root) return true;
  return false;
};

const connected = (node) => node.isConnected !== false;

// ---- the request, and the line that replaces it

// The widget's name in bold, what it needs, and the reason with its first letter lowered.
function sentence(document, { language, name, reason, bold }) {
  const tail = ` ${text(language, "widgetNeedsInternet")}${reason ? ` ${lowerFirst(reason)}` : ""}`;
  return bold ? [element(document, "b", { text: name }), tail] : [`${name}${tail}`];
}

// The request under a widget: one sentence, the sites as chips (five, then +N up to +99 that opens the whole list), Not now and Allow.
export function renderAsk(document, { language, name, reason, sites, flat = false, readOnly = false, onAllow, onNotNow }) {
  const t = (key, values) => text(language, key, values);
  const all = (Array.isArray(sites) ? sites : []).filter((site) => typeof site === "string");
  const shown = all.slice(0, CHIPS_MAX);
  const rest = Math.min(all.length - shown.length, MORE_MAX);
  const chips = element(document, "div", { class: "w-chips", "data-widget-chips": "true" },
    ...shown.map((site) => element(document, "span", { class: "w-chip", text: siteName(site) })));
  const root = element(document, "div", { class: `w-ask${flat ? " flat" : ""}`, "data-widget-access": "ask" },
    element(document, "div", { class: "w-ask-t" }, icon(document, "globe"), element(document, "p", {}, ...sentence(document, { language, name, reason, bold: true }))),
    chips);
  const hold = readOnly ? { disabled: "" } : {};
  let list = null;
  let more = null;

  const closeList = () => {
    if (!list) return;
    list.remove();
    list = null;
    document.removeEventListener?.("pointerdown", outside, true);
    document.removeEventListener?.("keydown", keys, true);
    more?.setAttribute("aria-expanded", "false");
  };
  function outside(event) {
    if (!connected(root)) { closeList(); return; }
    if (list && !within(list, event.target) && !within(more, event.target)) closeList();
  }
  function keys(event) {
    if (!connected(root)) { closeList(); return; }
    if (event.key !== "Escape") return;
    event.preventDefault?.();
    event.stopPropagation?.();
    closeList();
    more?.focus?.();
  }
  const openList = () => {
    if (list) return;
    list = element(document, "div", { class: "w-sitelist", role: "dialog", "aria-label": t("widgetSitesCount", { count: all.length }), "data-widget-sites": "true" },
      element(document, "p", { class: "w-sitelist-t", text: t("widgetSitesCount", { count: all.length }) }),
      element(document, "ul", {}, ...all.map((site) => element(document, "li", { text: siteName(site) }))));
    chips.append(list);
    more.setAttribute("aria-expanded", "true");
    document.addEventListener?.("pointerdown", outside, true);
    document.addEventListener?.("keydown", keys, true);
  };
  if (rest > 0) {
    more = element(document, "button", { type: "button", class: "w-chip more", "aria-label": t("widgetMoreSites"), title: t("widgetMoreSites"), "aria-expanded": "false",
      "data-action": "widget-more-sites", text: `+${rest}` });
    more.addEventListener("click", () => (list ? closeList() : openList()));
    chips.append(more);
  }

  const notNow = element(document, "button", { type: "button", class: "w-sbtn quiet", "data-action": "widget-not-now", text: t("widgetNotNow"), ...hold });
  const allow = element(document, "button", { type: "button", class: "w-sbtn", "data-action": "widget-allow", text: t("widgetAllow"), ...hold });
  notNow.addEventListener("click", () => { if (!readOnly) onNotNow?.(); });
  allow.addEventListener("click", () => { if (!readOnly) onAllow?.(); });
  root.append(element(document, "div", { class: "w-ask-a" }, notNow, allow));
  Object.defineProperty(root, "closeList", { value: closeList, enumerable: false });
  return root;
}

// The line that stands where the request was once the person said not now: it runs without the internet, and Change asks again.
export function renderRefused(document, { language, flat = false, readOnly = false, onChange }) {
  const change = element(document, "button", { type: "button", class: "w-link", "data-action": "widget-change", text: text(language, "widgetChange"), ...(readOnly ? { disabled: "" } : {}) });
  change.addEventListener("click", () => { if (!readOnly) onChange?.(); });
  return element(document, "div", { class: `w-off${flat ? " flat" : ""}`, "data-widget-access": "refused" },
    icon(document, "nonet"), element(document, "span", { text: text(language, "widgetNoInternet") }), change);
}

// ---- what is stored, and who is told

const watchers = new Map();

function subscribe(hash, listener, getMark) {
  if (typeof listener !== "function") return () => {};
  const mark = typeof getMark === "function" ? getMark : null;
  const subscription = { listener, mark, hash: undefined, stop };
  // Unmarked callbacks share one registration per hash.
  const key = mark ? subscription : listener;
  const existing = watchers.get(hash)?.get(key);
  if (existing) return existing.stop;

  // null hears every read for an unidentified package. undefined switches the listener off.
  function setHash(next) {
    if (next === subscription.hash) return;
    if (subscription.hash !== undefined) {
      const previous = watchers.get(subscription.hash);
      previous.delete(key);
      if (!previous.size) watchers.delete(subscription.hash);
    }
    subscription.hash = next;
    if (next === undefined) return;
    let group = watchers.get(next);
    if (!group) { group = new Map(); watchers.set(next, group); }
    group.set(key, subscription);
  }

  function stop() { setHash(undefined); }
  if (mark) stop.setHash = setHash;
  setHash(hash);
  return stop;
}

// A function marks each read at send time.
export function onAccessChange(hash, listener, mark = null) {
  return typeof hash === "string" ? subscribe(hash, listener, mark) : () => {};
}

// Until a package frame learns its hash, it needs the complete list from each read.
export function onUnknownPackage(listener, mark) {
  return subscribe(null, listener, mark);
}

// Every frame that shows a package asks to hear what the person allows it. One function reads what is stored and tells each of them,
// whatever the cause: the page's own change, another page's, the phone's, or a stream that was cut and came back.
let reading = null;
let waiting = null;

const sitesOf = (record) => (Array.isArray(record?.network) ? record.network.filter((site) => typeof site === "string") : []);

async function readGrants(request) {
  const result = typeof request === "function" ? await request("GET", "/widgets/grants") : await send(request, "GET", "/widgets/grants");
  const grants = result?.data?.grants ?? result?.grants;
  if (!Array.isArray(grants)) throw new Error("The grants could not be read.");
  return grants;
}

async function tell(request, hashes) {
  const scope = new Set(hashes ?? watchers.keys());
  if (watchers.has(null)) scope.add(null);
  const recipients = [];
  for (const hash of scope) {
    const group = watchers.get(hash);
    if (!group) continue;
    for (const subscription of group.values()) recipients.push({ hash, subscription });
  }
  if (!recipients.length) return;
  for (const recipient of recipients) {
    const { mark } = recipient.subscription;
    if (mark) {
      try { recipient.value = mark(); } catch { recipient.failed = true; }
    }
  }
  let grants;
  try { grants = await readGrants(request); } catch { return; }
  const changes = new Map();
  for (const hash of scope) {
    if (hash === null) continue;
    const record = grants.find((item) => item?.hash === hash);
    const change = { hash, network: sitesOf(record), decided: record !== undefined };
    changes.set(hash, change);
  }
  for (const { hash, subscription, value, failed } of recipients) {
    if (failed || subscription.hash === undefined) continue;
    const { listener, mark } = subscription;
    try {
      const change = changes.get(hash);
      const answer = hash === null || hash !== subscription.hash ? structuredClone(grants) : { ...change, network: [...change.network] };
      if (mark) listener(answer, value);
      else listener(answer);
    } catch { /* One frame failing does not keep the others from hearing. */ }
  }
}

// Reads what the person allowed (`GET /widgets/grants`, once) and tells every subscriber of each hash, or of every hash that has
// subscribers when `hashes` is not given: the sites of its record, and `decided: false` when there is none. One call runs at a time;
// a call that arrives meanwhile is run once, after it, for everything asked meanwhile. A read that fails changes nothing: the next
// call tries again. `request` is the api, or a function that makes the call and gives its answer.
export function reconcileAccess(request, hashes) {
  const scope = Array.isArray(hashes) ? hashes.filter((hash) => typeof hash === "string" && HASH.test(hash)) : null;
  if (!reading) return run(request, scope);
  if (!waiting) {
    waiting = { request, all: false, hashes: new Set(), done: null };
    waiting.done = new Promise((resolve) => { waiting.resolve = resolve; });
  }
  waiting.request = request;
  if (scope === null) waiting.all = true;
  else for (const hash of scope) waiting.hashes.add(hash);
  return waiting.done;
}

async function run(request, scope) {
  reading = true;
  try {
    await tell(request, scope).catch(() => {});
  } finally {
    reading = null;
  }
  if (!waiting) return;
  const next = waiting;
  waiting = null;
  await run(next.request, next.all ? null : [...next.hashes]).then(next.resolve, next.resolve);
}

// Stores the sites the person allows for a package: none is a refusal. On an error the notice says so and nothing changes. Once the
// service has it, every frame of the package is told what is stored now.
export async function setAccess(api, hash, network, context = {}) {
  if (typeof hash !== "string" || !HASH.test(hash) || !Array.isArray(network)) return false;
  const sites = [...new Set(network.filter((site) => typeof site === "string"))];
  try {
    await perform(api, { method: "PUT", path: "/widgets/grants/:hash", params: { hash }, body: { network: sites } });
  } catch {
    if (context.document) showWidgetNotice(context.document, { language: context.language, message: text(context.language ?? "en", "widgetAccessFailed"), tone: "error" });
    return false;
  }
  await reconcileAccess(api, [hash]);
  return true;
}

// ---- the notice: one at a time, gone after six seconds or on its own close

let notice = null;

export function closeWidgetNotice() {
  if (!notice) return;
  const { node, timer, view } = notice;
  notice = null;
  try { view?.clearTimeout?.(timer); } catch { /* The page is gone. */ }
  node.remove?.();
}

export function showWidgetNotice(document, { language = "en", message, action = null, tone = "result" }) {
  closeWidgetNotice();
  const view = document.defaultView;
  const error = tone === "error";
  const node = element(document, "div", { class: `w-toast${error ? " error" : ""}`, "data-widget-notice": tone }, icon(document, error ? "alert" : "check"), element(document, "span", { text: message }));
  if (action) {
    node.append(element(document, "button", { type: "button", class: "w-link", "data-action": "widget-notice-action", text: action.label, onclick: () => { closeWidgetNotice(); action.run?.(); } }));
  }
  const label = text(language, "widgetClose");
  node.append(element(document, "button", { type: "button", class: "w-toast-x", "data-action": "widget-notice-close", "aria-label": label, title: label, onclick: () => closeWidgetNotice() }, icon(document, "close")));
  document.body.append(node);
  try { announce(document.body, message); } catch { /* The notice is still drawn without a live region. */ }
  const timer = view?.setTimeout?.(() => { if (notice?.node === node) closeWidgetNotice(); }, NOTICE_MS);
  notice = { node, timer, view };
  return node;
}

// ---- the right-click menu

// At the point of the click: the widget's own items, a rule when there are any, Permissions only for a package that declares
// sites, and Export to a file, always last. Returns what openContextMenu returns.
export function openWidgetMenu(document, { x = 0, y = 0, language, items = [], permissions = false, pointer = true, onItem, onPermissions, onExport }) {
  const t = (key) => text(language, key);
  const own = checkedMenuItems(items);
  const entries = own.map((item) => ({
    id: `widget-${item.id}`, label: item.text, ...(item.icon && hasIcon(item.icon) ? { glyph: item.icon } : {}), run: () => onItem?.(item.id),
  }));
  let rule = own.length > 0;
  if (permissions === true) {
    entries.push({ id: "widget-permissions", label: t("widgetPermissions"), glyph: "globe", rule, run: () => onPermissions?.() });
    rule = false;
  }
  entries.push({ id: "widget-export", label: t("widgetExport"), glyph: "download", rule, run: () => onExport?.() });
  // The canvas menu's look (final-map.css) and the pointer: a right click leaves the focus on the menu, not on its first entry.
  const opened = openContextMenu(document, { x, y, items: entries, label: t("widgetMenu"), pointer });
  opened?.menu?.setAttribute?.("data-canvas-menu", "true");
  return opened;
}

// ---- the permissions dialog

// The reason, one row per declared site with a switch, Take back all and Done. Nothing is stored until Done, which hands over the
// sites that are on; Escape or a press on the backdrop closes it and stores nothing.
export function openPermissions(document, { language, name, reason, sites, granted = [], readOnly = false, onDone }) {
  const t = (key, values) => text(language, key, values);
  const declared = (Array.isArray(sites) ? sites : []).filter((site) => typeof site === "string");
  const state = new Map(declared.map((site) => [site, Array.isArray(granted) && granted.includes(site)]));
  const invoker = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "dialog o-dialog w-perm-dialog";
  dialog.setAttribute("data-widget-permissions", "true");
  const heading = element(document, "h2", { class: "o-dt", text: t("widgetPermissionsTitle", { name }) });
  labelDialog(dialog, heading);
  const rows = element(document, "div", { class: "w-grants", "data-widget-grants": "true" });
  const toggles = new Map();
  const paint = (site) => {
    const toggle = toggles.get(site);
    const on = state.get(site) === true;
    toggle.setAttribute("aria-checked", String(on));
    toggle.className = `w-toggle${on ? "" : " off"}`;
  };
  for (const site of declared) {
    const toggle = element(document, "button", {
      type: "button", class: "w-toggle", role: "switch", "aria-checked": "false", "aria-label": siteName(site), "data-site": site, ...(readOnly ? { disabled: "" } : {}),
    }, element(document, "i", {}));
    toggles.set(site, toggle);
    paint(site);
    toggle.addEventListener("click", () => {
      if (readOnly) return;
      state.set(site, !state.get(site));
      paint(site);
    });
    rows.append(element(document, "div", { class: "w-grant" }, element(document, "span", { class: "w-gs", text: siteName(site) }), toggle));
  }
  const takeBack = element(document, "button", { type: "button", class: "btn ghost o-btn quiet", "data-action": "widget-take-back", text: t("widgetTakeBackAll"), ...(readOnly ? { disabled: "" } : {}) });
  takeBack.addEventListener("click", () => {
    if (readOnly) return;
    for (const site of declared) { state.set(site, false); paint(site); }
  });
  const done = element(document, "button", { type: "button", class: "btn primary o-btn", "data-action": "widget-done", text: t("widgetDone") });
  done.addEventListener("click", () => {
    const on = declared.filter((site) => state.get(site) === true);
    dialog.close();
    if (!readOnly) onDone?.(on);
  });
  dialog.append(heading, element(document, "p", { class: "w-dsub", text: sentence(document, { language, name, reason, bold: false })[0] }), rows,
    element(document, "div", { class: "dialog-actions o-acts" }, takeBack, done));
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (invoker && invoker !== document.body) invoker.focus?.();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault?.(); dialog.close(); } else trapFocus(dialog, event);
  });
  // A press on the backdrop is a press on the dialog itself, outside its own box.
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect?.();
    const outside = box && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      ? event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom : true;
    if (outside) dialog.close();
  });
  document.body.append(dialog);
  dialog.showModal();
  (readOnly ? done : toggles.values().next().value ?? done).focus?.();
  return dialog;
}

// ---- the strip under a widget: the request, or the line, or nothing

// One per widget. `options`: api, name and hash (each a value or a function that gives it), flat, language(), readOnly() and onDraw(), told after every drawing so a window can
// measure what it grew by. `update(minted)` draws what the answer says; Change shows the request again and stores nothing.
export function createAccessStrip(document, options) {
  const node = element(document, "div", { class: `w-strip${options.flat ? " flat" : ""}`, "data-widget-strip": "true" });
  let last = null;
  let asking = false;
  let pending = false;
  let child = null;
  let drawnWith = null;
  const read = (value) => (typeof value === "function" ? value() : value);
  const language = () => options.language?.() ?? "en";
  const readOnly = () => options.readOnly?.() === true;
  const context = () => ({ document, language: language() });

  const store = async (network) => {
    if (pending) return;
    pending = true;
    let stored = false;
    try { stored = await setAccess(read(options.api), read(options.hash), network, context()); } finally { pending = false; }
    // The answer reopened with Change is over once it is stored, even when it is the one already on record.
    if (stored && asking) { asking = false; draw(); }
  };

  function draw() {
    child?.closeList?.();
    node.textContent = "";
    child = null;
    drawnWith = `${language()}:${readOnly()}`;
    const state = last ? accessOf(last) : "none";
    const flat = options.flat === true;
    if (state === "ask" || (state === "refused" && asking)) {
      child = renderAsk(document, {
        language: language(), name: read(options.name), reason: reasonText(last.permissions?.networkReason, language()), sites: declaredSites(last), flat, readOnly: readOnly(),
        onAllow: () => { void store(declaredSites(last)); }, onNotNow: () => { void store([]); },
      });
    } else if (state === "refused") {
      child = renderRefused(document, { language: language(), flat, readOnly: readOnly(), onChange: () => { asking = true; draw(); } });
    }
    if (child) node.append(child);
    options.onDraw?.(Boolean(child));
  }

  return {
    node,
    shown: () => Boolean(child),
    state: () => (last ? accessOf(last) : "none"),
    // `settled` is a new answer from the service: whatever the person was looking at is over.
    update(minted, { settled = false } = {}) {
      last = minted ?? null;
      if (settled) asking = false;
      draw();
    },
    redraw: draw,
    // Drawn again only when what it was drawn with has changed: the language, or whether the page may change settings.
    sync() { if (drawnWith !== `${language()}:${readOnly()}`) draw(); },
    dispose() { child?.closeList?.(); node.remove?.(); },
  };
}

// ---- the menu and what it opens, for any widget that has a frame

// `subject`: document, api, chatId, assetId, label, name, hash, language(), readOnly(), desktop() (the desktop's widgets bridge or
// null), mint() (a fresh answer from the service), access() (the answer in hand) and select(id) (a choice of the widget's own).
// With a line, mint(op) waits on the operation, holdsFile(assetId) checks ownership and access(assetId) selects a matching fallback.
export function openWidgetActions(subject, { x, y, items }) {
  const language = subject.language();
  const permissions = Boolean(subject.hash) && accessOf(subject.access()) !== "none";
  return openWidgetMenu(subject.document, {
    x, y, language, items, permissions,
    onItem: (id) => subject.select?.(id),
    onPermissions: () => { void showPermissions(subject); },
    onExport: () => { void exportWidget(subject); },
  });
}

// The dialog for a widget, with what is granted now: the answer in hand may be old, so it is asked for again first.
export async function showPermissions(subject) {
  const { line } = subject;
  if (!line) {
    let minted = subject.access();
    try { minted = await subject.mint(); } catch { /* Use the answer in hand. */ }
    return drawPermissions(subject, subject.name, subject.hash, minted);
  }

  async function ask(op) {
    subject.owedDialog = null;
    const { assetId, name, hash } = subject;
    if (!subject.holdsFile(assetId)) return;
    let minted = subject.access(assetId);
    if (!minted && line.has("version")) {
      // Let the version settle this file first so a refused dialog mint has a matching fallback.
      line.push("dialog", ask);
      return;
    }
    try { minted = await subject.mint(op); } catch { /* Keep the answer in hand for this file. */ }
    if (!op.live || !subject.holdsFile(assetId)) {
      // The request survives an overtaken wait. Its next turn follows the work already on the line.
      if (subject.holdsFile(subject.assetId) && (op.live || !line.has("dialog"))) line.push("dialog", ask);
      return;
    }
    // A failed mint with nothing in hand for this file leaves the dialog owed: the next answer the entry takes for its file asks it again.
    if (!minted) { subject.owedDialog = ask; return; }
    drawPermissions(subject, name, minted?.hash ?? hash, minted);
  }
  return line.push("dialog", ask);
}

function drawPermissions(subject, name, hash, minted) {
  if (!hash || accessOf(minted) === "none") return null;
  const language = subject.language();
  const sites = declaredSites(minted);
  const granted = (Array.isArray(minted.granted) ? minted.granted : []).filter((site) => sites.includes(site));
  return openPermissions(subject.document, {
    language, name, reason: reasonText(minted.permissions?.networkReason, language), sites, granted, readOnly: subject.readOnly(),
    onDone: (on) => { if (!sameSites(on, granted)) void setAccess(subject.api, hash, on, { document: subject.document, language: subject.language() }); },
  });
}

export function exportWidget(subject) {
  return saveWidgetFile({
    api: subject.api, document: subject.document, chatId: subject.chatId, assetId: subject.assetId, label: subject.label, language: subject.language(), desktop: subject.desktop(),
  });
}

// ---- export: the widget as one file in Downloads

// The file name the service gave, else one made from the widget's label.
export function exportName(disposition, label) {
  const given = /filename="?([^";]+)"?/i.exec(String(disposition ?? ""))?.[1]?.trim();
  if (given) return given.slice(0, 120);
  const base = String(label ?? "").replace(/[^A-Za-z0-9 _-]/g, "").trim().slice(0, 60) || "widget";
  return `${base}${PACKAGE_EXT}`;
}

// Reads the package of a widget shown in a chat and saves it. In the desktop shell it goes straight into Downloads and the notice
// offers Show in folder; in a browser it is the browser's own download. A failure shows the notice that says so. Returns whether
// the file was saved.
export async function saveWidgetFile({ api, request, document, chatId, assetId, label, language = "en", desktop = null }) {
  const source = api ?? request;
  const t = (key, values) => text(language, key, values);
  const fail = () => { showWidgetNotice(document, { language, message: t("widgetSaveFailed"), tone: "error" }); return false; };
  let file;
  try {
    file = await fetchFile(source, { url: `/api/v1/chats/${encodeURIComponent(chatId)}/widgets/${encodeURIComponent(assetId)}/package`, contentType: "application/zip" });
  } catch { return fail(); }
  if (desktop && typeof desktop.save === "function") {
    let result;
    try { result = await desktop.save({ name: String(label ?? ""), bytes: file.bytes }); } catch { return fail(); }
    if (!result || result.saved !== true || typeof result.name !== "string") return fail();
    showWidgetNotice(document, {
      language, message: t("widgetSaved", { file: result.name }),
      action: typeof desktop.reveal === "function" && result.id ? { label: t("widgetShowInFolder"), run: () => { try { void Promise.resolve(desktop.reveal(result.id)).catch(() => {}); } catch { /* Nothing to show. */ } } } : null,
    });
    return true;
  }
  const name = exportName(file.disposition, label);
  const make = source.createObjectURL ?? globalThis.URL?.createObjectURL?.bind(globalThis.URL);
  const release = source.revokeObjectURL ?? globalThis.URL?.revokeObjectURL?.bind(globalThis.URL);
  if (!make) return fail();
  let address;
  try {
    address = make(new Blob([file.bytes], { type: "application/zip" }));
    source.blobs?.add?.(address);
    const link = element(document, "a", { href: address, download: name, rel: "noopener" });
    document.body.append(link);
    link.click();
    link.remove();
  } catch {
    if (address) { source.blobs?.delete?.(address); release?.(address); }
    return fail();
  }
  // The browser reads the address once the download starts, so it is let go a little later.
  document.defaultView?.setTimeout?.(() => { source.blobs?.delete?.(address); release?.(address); }, BLOB_RELEASE_MS);
  showWidgetNotice(document, { language, message: t("widgetSaved", { file: name }) });
  return true;
}

// ---- the card of a widget file an agent gave

const SIZE_KB = 1000;
const SIZE_MB = 1_000_000;

// The size as the app writes numbers: whole kilobytes, or megabytes with one decimal.
export function sizeText(language, bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size < 0) return "";
  if (size >= SIZE_MB) return `${formatNumber(language, Math.round(size / (SIZE_MB / 10)) / 10)} MB`;
  return `${formatNumber(language, Math.max(1, Math.round(size / SIZE_KB)))} KB`;
}

export function renderFileCard(document, { language, label, size, onSave }) {
  const name = `${String(label ?? "").trim() || "widget"}${PACKAGE_EXT}`;
  const detail = text(language, "widgetFileKind", { size: sizeText(language, size) });
  const card = element(document, "button", { type: "button", class: "w-file", "data-widget-file": "true", title: name },
    icon(document, "doc"), element(document, "span", {}, element(document, "b", { text: name }), element(document, "small", { text: detail })));
  card.addEventListener("click", () => onSave?.());
  return card;
}
