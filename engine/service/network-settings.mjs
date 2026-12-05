import path from 'node:path';
import { CoreError, canonicalJson } from './identity.mjs';
import { lstatDurableFile, readDurableFile, withDurableFileLock, writeDurableFile } from '../relan/durable-files.mjs';

// One service has one local mirror, one optional chosen folder (the medium) and one network identity. The origin kinds that
// older configurations carry (folder, onedrive, relan, relay-plus) are read here and never again by the service itself:
// the configuration file stays as it was written, and this module says what it means today.
export const NETWORK_FORMAT = 'onem1nd-network-v1';
export const ORIGIN_KINDS = Object.freeze(['folder', 'onedrive', 'relan', 'relay-plus']);

const MIND_ID = /^[A-Za-z0-9_-]{1,64}$/;
// How a machine entered its network: `undecided` (a fresh installation that waits for the first open to choose), `create` or `join`.
// A record with no entry belongs to a machine configured before the choice existed and keeps its automatic key.
export const ENTRY_CHOICES = Object.freeze(['undecided', 'create', 'join']);

function same(left, right, platform) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function nested(parent, child, platform) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

// Pure. `mirror` is the folder the service keeps its packs in and always starts from; for every legacy kind it is the origin
// path as it was written, so an existing folder keeps its mirror, its history and its place. `medium` is a second folder the
// person chose, replicated through the folder transport under the same key; only an explicit `medium` makes one.
export function normalizeNetworkSettings(config, { platform = process.platform } = {}) {
  const kind = config?.origin?.kind;
  if (!ORIGIN_KINDS.includes(kind) || typeof config.origin.path !== 'string') {
    throw new CoreError(422, 'invalid_body', 'The service configuration has no supported origin.');
  }
  const mirror = path.resolve(config.origin.path);
  const explicit = config.medium?.path ? path.resolve(config.medium.path) : null;
  const medium = explicit && !same(explicit, mirror, platform) && !nested(explicit, mirror, platform) && !nested(mirror, explicit, platform) ? explicit : null;
  return {
    kind,
    alwaysOn: true,
    mirror,
    medium,
    legacy: kind === 'folder' || kind === 'onedrive',
    relayPlus: { ...(config.relayPlus ?? {}), enabled: kind === 'relay-plus' || config.relayPlus?.enabled === true },
    configuredMindId: config.relayPlus?.mindId ?? null,
  };
}

function stateFile(localDirectory) {
  return path.join(localDirectory, 'network.json');
}

async function readState(localDirectory, store) {
  const file = stateFile(localDirectory);
  const text = await readDurableFile(file, { store, validate(info) {
    if (!info.isFile() || info.size > 4096) throw new CoreError(422, 'unsafe_path', 'The network record must be a small regular file.');
  } });
  if (text === null) return null;
  const value = JSON.parse(text);
  if (value?.format !== NETWORK_FORMAT) throw new CoreError(422, 'invalid_body', 'The network record is not valid.');
  if (value.mindId !== undefined && (typeof value.mindId !== 'string' || !MIND_ID.test(value.mindId))) {
    throw new CoreError(422, 'invalid_body', 'The network record is not valid.');
  }
  if (value.entry !== undefined && !ENTRY_CHOICES.includes(value.entry)) throw new CoreError(422, 'invalid_body', 'The network record is not valid.');
  return value;
}

async function writeState(localDirectory, store, value) {
  const file = stateFile(localDirectory);
  await writeDurableFile(file, Buffer.from(`${canonicalJson(value)}\n`), { store, mode: 0o666, directoryMode: 0o777 });
  store?.writes?.push(file);
}

// Opens the network record of a machine and answers with what the service should use.
export async function openNetworkSettings({ config, platform = process.platform, localDirectory, store } = {}) {
  const settings = normalizeNetworkSettings(config, { platform });
  let state;
  const update = change => withDurableFileLock(stateFile(localDirectory), async () => {
    const previous = await readState(localDirectory, store);
    const next = change(previous);
    if (next !== previous) await writeState(localDirectory, store, next);
    state = next;
    return next;
  });
  // A folder or OneDrive origin keeps working in place, now under the network key; the record says it was read this way.
  await update(current => {
    if (settings.legacy && current?.legacyKind !== settings.kind) return { ...current, format: NETWORK_FORMAT, legacyKind: settings.kind };
    return current;
  });
  if (!state?.mindId && settings.configuredMindId) await update(current => current?.mindId ? current
    : { ...current, format: NETWORK_FORMAT, mindId: settings.configuredMindId });
  return {
    settings,
    // The person's choice between creating a network and joining one. Read synchronously by the member network; `auto` is a
    // record written before the choice existed.
    entry: {
      get: () => state?.entry ?? 'auto',
      async set(choice) {
        if (!ENTRY_CHOICES.includes(choice)) throw new CoreError(422, 'invalid_body', 'The entry choice is not valid.');
        await update(current => ({ ...current, format: NETWORK_FORMAT, entry: choice }));
        return choice;
      },
    },
    // The id Relay+ shares between the computers of one M1ND: the one already in use, else the configured one, else the
    // identity of the network key. It is never a field the person fills in and an id in use never changes.
    mindId(relanId = null) {
      if (state?.mindId) return state.mindId;
      return relanId && MIND_ID.test(relanId) ? relanId : null;
    },
    async rememberKey(relanId) {
      if (state?.mindId || !relanId || !MIND_ID.test(relanId)) return state?.mindId ?? null;
      const next = await update(current => current?.mindId ? current : { ...current, format: NETWORK_FORMAT, mindId: relanId });
      return next.mindId;
    },
  };
}

// Marks a machine installed from scratch as not yet decided, once: a record that already says something, or a machine that
// already holds a network key, is left as it is.
export async function markNetworkUndecided({ localDirectory, store = {} } = {}) {
  return withDurableFileLock(stateFile(localDirectory), async () => {
    if (await lstatDurableFile(path.join(localDirectory, 'relan-key.json'))) return false;
    const state = await readState(localDirectory, store);
    if (state?.entry !== undefined || state?.mindId !== undefined) return false;
    await writeState(localDirectory, store, { ...state, format: NETWORK_FORMAT, entry: 'undecided' });
    return true;
  });
}
