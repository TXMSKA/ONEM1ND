// What the person allowed a widget package to reach, kept by the service in <mind>/user/gui/widget-grants.json by the hash
// of the package file: { format, grants: [{ hash, name, network: [...granted], at, by }] }. A package whose bytes change has
// another hash and asks again. Only the person (desktop or phone) reads or changes it; an agent never does.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CoreError, canonicalJson } from './identity.mjs';
import { commitChange, readBytes, revisionOf } from './store.mjs';
import { widgetNetwork } from './message-parts.mjs';

export const WIDGET_GRANTS_FILE = 'user/gui/widget-grants.json';
export const WIDGET_GRANTS_FORMAT = 'onem1nd-widget-grants-1';
const HASH = /^[0-9a-f]{64}$/;

function absolute(context) {
  return path.join(context.paths.mind, ...WIDGET_GRANTS_FILE.split('/'));
}

const never = (reason) => { throw new Error(reason); };

function entryOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !HASH.test(value.hash) || typeof value.name !== 'string') return null;
  let network;
  try { network = widgetNetwork(value.network, never); } catch { return null; }
  if (typeof value.at !== 'string' || typeof value.by !== 'string') return null;
  return { hash: value.hash, name: value.name, network, at: value.at, by: value.by };
}

// The grants on disk. A file that cannot be read as a grants file is `corrupt`: it grants nothing and is never written over.
export async function readGrants(context) {
  const bytes = await readBytes(context.store, absolute(context));
  if (!bytes) return { grants: [], revision: null, corrupt: false };
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (value?.format !== WIDGET_GRANTS_FORMAT || !Array.isArray(value.grants)) throw new Error('format');
    const grants = value.grants.map(entryOf);
    if (grants.some((grant) => grant === null)) throw new Error('entry');
    return { grants, revision: revisionOf(bytes), corrupt: false };
  } catch {
    return { grants: [], revision: revisionOf(bytes), corrupt: true };
  }
}

// The sites granted to a package by its hash; none when there is no answer yet.
export async function grantedNetwork(context, hash) {
  const { grants } = await readGrants(context);
  return grants.find((grant) => grant.hash === hash)?.network ?? [];
}

// What the person answered for a package: `decided` is true when a record exists for the hash, whatever it holds (a record
// with no site means they were asked and said no); `granted` is the sites of that record, none when there is no record.
export async function grantAnswer(context, hash) {
  const { grants } = await readGrants(context);
  const record = grants.find((grant) => grant.hash === hash);
  return { decided: record !== undefined, granted: record?.network ?? [] };
}

export async function listWidgetGrants(context) {
  const { grants } = await readGrants(context);
  return { grants };
}

function person(context) {
  return context.principal?.audience === 'phone' ? 'phone' : 'desktop';
}

// Stores the grants. The change is announced on the event stream as `widget.access.changed` with only the package's hash (the
// stream shows it to the person's own credentials, never to an agent), so every page that shows the widget mints a new address. An
// address answers only while its list of granted sites is the stored one, checked on every request (`servePackage` in chats.mjs),
// so no file answers under an old policy whatever order two writes finish in.
async function write(context, current, grants, body, hash) {
  const record = { format: WIDGET_GRANTS_FORMAT, grants };
  const bytes = Buffer.from(`${canonicalJson(record)}\n`);
  await commitChange(context, {
    id: randomUUID(),
    entries: [{ resource: WIDGET_GRANTS_FILE, recordPath: absolute(context), beforeRevision: current.revision, afterBytes: bytes }],
    events: [{ name: 'widget.access.changed', data: { hash } }],
    response: { status: 200, body },
  });
  const { endWidgetFrames } = await import('./chats.mjs');
  endWidgetFrames(hash, grants.find((item) => item.hash === hash)?.network ?? []);
}

function checkHash(hash) {
  if (typeof hash !== 'string' || !HASH.test(hash)) throw new CoreError(404, 'not_found', 'The widget package does not exist.');
}

// The package parts of messages shown in a chat that carry this hash. A part is shown only through a message of a chat that
// exists: the check mintWidgetFrame makes (loadChat, then the message belongs to that chat).
async function shownPackages(context, hash) {
  const { readProjection } = await import('./projection.mjs');
  const { loadChat } = await import('./chats.mjs');
  const readable = new Map();
  const canRead = async (chatId) => {
    if (!readable.has(chatId)) readable.set(chatId, loadChat(context, chatId).then(() => true, () => false));
    return readable.get(chatId);
  };
  const parts = [];
  for (const message of (await readProjection(context)).messages) {
    const ids = new Set(message.chatIds ?? []);
    const inPath = /\/chats\/([^/]+)\//.exec(message.path ?? '');
    if (inPath) ids.add(inPath[1]);
    let shown = false;
    for (const id of ids) if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(id) && await canRead(id)) { shown = true; break; }
    if (!shown) continue;
    for (const part of message.attachments ?? []) {
      if (part?.kind === 'widget' && part.package === true && part.hash === hash) parts.push(part);
    }
  }
  return parts;
}

// Sets the sites the person allows a package: `{ network: [...] }`, every site declared by a widget part with that hash that
// is shown in a chat. An empty list records that the person said no.
export async function putGrant(context, hash, input) {
  checkHash(hash);
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => key !== 'network') || !Object.hasOwn(input, 'network')) {
    throw new CoreError(422, 'invalid_body', 'A grant needs a network list and nothing else.');
  }
  const network = widgetNetwork(input.network, (reason) => { throw new CoreError(422, 'invalid_body', reason); });
  const parts = await shownPackages(context, hash);
  if (parts.length === 0) throw new CoreError(422, 'widget_not_shown', 'No chat shows a widget package with that hash.');
  const declared = new Set(parts.flatMap((part) => part.permissions?.network ?? []));
  for (const site of network) {
    if (!declared.has(site)) throw new CoreError(422, 'site_not_declared', 'The widget package does not declare that network site.');
  }
  const current = await readGrants(context);
  if (current.corrupt) throw new CoreError(409, 'corrupt_resource', 'The widget grants file cannot be read.');
  const grant = { hash, name: parts[0].label ?? '', network, at: new Date(context.now()).toISOString(), by: person(context) };
  const grants = current.grants.some((item) => item.hash === hash)
    ? current.grants.map((item) => (item.hash === hash ? grant : item))
    : [...current.grants, grant];
  await write(context, current, grants, grant, hash);
  return grant;
}

export async function deleteGrant(context, hash) {
  checkHash(hash);
  const current = await readGrants(context);
  if (current.corrupt) throw new CoreError(409, 'corrupt_resource', 'The widget grants file cannot be read.');
  if (!current.grants.some((item) => item.hash === hash)) throw new CoreError(404, 'not_found', 'There is no grant for that widget package.');
  await write(context, current, current.grants.filter((item) => item.hash !== hash), { hash }, hash);
  return { hash };
}
