import { retryDurableOperation, listDurableDirectory, durableFileFailure, readDurableFile } from '../relan/durable-files.mjs';
import { PRODUCT_VERSION } from '../version.mjs';
import { generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverAgents, discoverContent, discoverProjects, loadAdapters } from '../discovery.mjs';
import { OWNED_RULE_MODES, autoRuleLine, prepareContentAgentAssets } from '../install.mjs';
import { machineRecordPath, machineSettingsPath, readMachineRecord, serializeMachineRecord } from '../records.mjs';
import { parseRoutes } from '../relay/store.mjs';
import { CoreError, canonicalJson, hashBytes, isUuid, parseUnitId, uuidV8, validateMachineName } from './identity.mjs';
import { answersFor, readProjection, readSessions } from './projection.mjs';
import { assertNoLinks } from './paths.mjs';
import { atomicWrite, bindProjects, checkRevision, commitChange, prepareChangeUndo, readBytes, revisionOf, withLocalChanges, withLocks } from './store.mjs';
import { clusterEntry, clusterEvents, clusterOwner, mappingKey, prepareRepositoryClusters, rawClusters, readClusterMappings, resolveClusterLink } from './clusters.mjs';
import { directoryIdentity, pathKey, readRepositoryIdentity } from './cluster-git.mjs';
import { EVENT_NAMES, publishDomainEvents } from './events.mjs';
import { protectLocalFile } from './security.mjs';
import { probeClients, reloadReviewedClient } from './adapters.mjs';
import { ACCOUNT_CLIENTS, DEFAULT_ACCOUNT, accountEnv, accountKey, accountHome, accountList, accountsView, addAccount, confirmDetected, isSignedOut, readAccounts, removeAccount, restoreProvider, signInProvider, signOutProvider, skipDetected } from './accounts.mjs';
import { KEY_PROVIDERS, addKey, apiKeysPath, keyForLaunch, keyProbes, keyView, listKeys, readKeys, removeKey, replaceKey, usableKeys, validateKeyName } from './api-keys.mjs';
import { createLocalModels } from './local-models.mjs';
import { LOCAL_PROGRAMS, foundByFind, nextLocalChoice, readLocalChoice, recordProblem, startProgram, writeLocalChoice } from './local-choice.mjs';
import { discoverLyra, readLyraLocal } from './lyra.mjs';
import { INSTALL_PROGRAMS, foundInFolders, installPublic, installRunning, startInstall } from './local-install.mjs';
import { createVaultKeyProvider } from '../relay-plus/vault.mjs';
import { launchBoundary, validateRunsIn } from './runs-in.mjs';
import { readUnitState, stateHeader, stateRunsIn } from './state.mjs';
import { configureOwnedService } from './install.mjs';
import { attachLooks } from './looks.mjs';
import { applyClientConfigChanges, buildClientConfig, clientConfigPaths, readConfigBytes, restoreClientConfig } from '../relay/config.mjs';

// The Settings contract is registered here so the existing bus also serves it.
for (const name of ['machine.settings.changed', 'settings.content.changed']) {
  if (!EVENT_NAMES.includes(name)) EVENT_NAMES.push(name);
}

const CONTENT_PATH = 'user/gui/content.json';
const SECTIONS = ['agents', 'permissions', 'projects', 'service'];
const DEFAULT_PREFERENCES = { addressStyle: 'impersonal', additionalInstructions: '', keepExistingPreferencesFirst: true, updateChecks: 'off' };
const CLIENT_IDS = { 'claude-code': 'claude', vscode: 'copilot' };

function fail(status, code, message) { throw new CoreError(status, code, message); }
function bytes(value) { return Buffer.from(`${canonicalJson(value)}\n`); }
function revision(value) { return hashBytes(bytes(value)); }
function stamp(context) { return new Date(context.now()).toISOString(); }

// One client's report in the shape Settings keeps and the pickers read; null when the client is not connected with a model.
function clientReport(id, report) {
  if (!report || report.id !== id || report.connected !== true) return null;
  if (!['claude', 'codex', 'cursor', 'lyra'].includes(id) || !Array.isArray(report.models)) return null;
  const models = report.models.filter(model => text(model.id, 256) && model.id && text(model.title, 256)
    && Array.isArray(model.efforts) && model.efforts.every(value => text(value, 64))
    && Array.isArray(model.modes) && model.modes.every(value => ['fast', 'normal', 'thinking'].includes(value)))
    .slice(0, 256).map(model => ({ id: model.id, title: model.title, efforts: [...model.efforts], modes: [...model.modes] }));
  if (!models.length) return null;
  const known = id !== 'lyra' && report.quota?.known === true && Number.isFinite(report.quota.remainingPercent)
    && report.quota.remainingPercent >= 0 && report.quota.remainingPercent <= 100;
  const boundary = launchBoundary({ ...report, id, connected: true });
  return { id, title: text(report.title, 128) ? report.title : id, connected: true, models,
    quota: { remainingPercent: known ? report.quota.remainingPercent : null, period: known && text(report.quota.period, 128) ? report.quota.period : null, known },
    scopeEnforced: boundary === 'confined', boundary, context: { known: report.context?.known === true, compact: report.context?.compact === true } };
}

// One probe of a program with one saved key: the program's report for that key (models, quota, boundary) or null. It is kept per store
// until the key is saved again, replaced or removed (api-keys.mjs drops it), so a read of Settings never asks the program again; a probe
// that found nothing is asked again after thirty seconds. The key goes to the program's environment (Claude) or login (Codex) only.
function probeKey(context, adapter, id, key) {
  const cache = keyProbes(context), hit = cache.get(key.id);
  if (hit && (!hit.settled || hit.report || Date.now() - hit.at < 30000)) return hit.promise;
  const entry = { at: Date.now(), settled: false, report: null };
  entry.promise = (async () => {
    let release = null;
    try {
      const value = await keyForLaunch(ownerOf(context), id, key.id, { release: give => { release = give; } });
      if (!value) return null;
      return clientReport(id, await adapter.describe?.({ localDirectory: context.paths?.localDirectory, store: context.store, accountHome: null, accountKey: value }));
    } catch { return null; } finally { release?.(); }
  })().then(report => { entry.settled = true; entry.report = report; return report; });
  cache.set(key.id, entry);
  return entry.promise;
}

// What ONEM1ND can use now. An account ONEM1ND was signed out of (Settings > Agents, Sign out) and a local program ONEM1ND turned off
// are left out, whatever the program itself says; the program is not touched. With `keys` (the default), each saved, accepted key of a
// provider is one more account of that provider, on the models one probe of the program with that key found: a key is its own way in,
// whether or not the subscription is signed in or ONEM1ND signed out of it. This is what a launch on a key line is checked against.
// The report Settings publishes to the shared folder asks for `keys: false`: key names stay on this computer.
export async function connectedClients(context, { keys = true } = {}) {
  const reports = [];
  const adapters = context.adapters ?? context.settingsOwner?.adapters ?? {};
  const describe = (adapter, accountHome) => Promise.resolve().then(() => adapter.describe?.({ localDirectory: context.paths?.localDirectory, store: context.store, ...(accountHome === undefined ? {} : { accountHome }) })).catch(() => null);
  const kept = Boolean(context.paths?.localDirectory && context.store);
  const record = kept ? await readAccounts(context) : null;
  const local = kept ? await readLocalChoice(context) : { lyra: true, ollama: true };
  for (const [id, adapter] of Object.entries(adapters)) {
    if (id === 'lyra' && !local.lyra) continue;
    const out = record && isSignedOut(record, id, DEFAULT_ACCOUNT);
    const report = out ? null : clientReport(id, await describe(adapter, ACCOUNT_CLIENTS.includes(id) ? null : undefined));
    // The accounts of a client beyond the default one, each with its own models and quota, whether or not the default account is in: each
    // account is signed out on its own. The client's own fields stay the default account's.
    const extras = ACCOUNT_CLIENTS.includes(id) && record ? record.accounts[id].filter(extra => !isSignedOut(record, id, extra.id)) : [];
    const found = (await Promise.all(extras.map(async extra => ({ extra, one: clientReport(id, await describe(adapter, extra.home)) })))).filter(item => item.one);
    const accounts = found.map(({ extra, one }) => ({ id: extra.id, label: extra.label, connected: true, models: one.models, quota: one.quota }));
    // With no default account of its own the client is there for its other accounts and keys only: it offers no model of its own.
    const bare = other => ({ ...other, models: [], quota: { remainingPercent: null, period: null, known: false } });
    let base = report ?? (found[0] ? bare(found[0].one) : null);
    if (keys && record && KEY_PROVIDERS[id]) {
      for (const key of await usableKeys(context, id).catch(() => [])) {
        const probed = await probeKey(context, adapter, id, key);
        if (!probed?.models.length) continue;
        accounts.push({ id: key.id, label: key.name.slice(0, 64), connected: true, models: probed.models, quota: probed.quota });
        // With no default account of its own the client is there for its keys only: it offers no model of its own.
        base ??= bare(probed);
      }
    }
    if (!base) continue;
    reports.push(accounts.length ? { ...base, accounts } : base);
  }
  return reports;
}

export async function prepareDefaultRunsIn(context, choice) {
  if (context.principal?.audience !== 'desktop' || context.principal.capabilities && !context.principal.capabilities.includes('settings.write')) fail(403, 'forbidden', 'Changing the default requires Settings authority.');
  const clients = await connectedClients(context);
  validateRunsIn(choice, clients);
  if (!launchBoundary(clients.find(client => client.id === choice.client))) fail(409, 'scope_unavailable', 'The default needs a verified native boundary.');
  const file = path.join(context.paths.localDirectory, 'default-runs-in.json');
  await assertNoLinks(file);
  const before = await readBytes(context.store, file);
  return { resource: 'default-runs-in', recordPath: file, beforeRevision: revisionOf(before), afterBytes: bytes({ machine: context.paths.machine, runsIn: choice }), private: true };
}

export async function defaultRunsIn(context) {
  const file = path.join(context.paths.localDirectory, 'default-runs-in.json');
  await assertNoLinks(file);
  const source = await readBytes(context.store, file);
  const record = source ? JSON.parse(source) : null;
  if (!record) return null;
  if (record.machine !== context.paths.machine) fail(409, 'machine_unavailable', 'The default belongs to another machine.');
  return stateRunsIn(Buffer.from(`runs-in: ${canonicalJson(record.runsIn)}\n`));
}
// The three choices of the installer's Additionals (knowledge modules, Ollama and Lyra, sharing data with Cosmic), kept on this
// machine beside default-runs-in.json. They are read and shown; turning Lyra or Ollama on, and what sharing does, wait for a decision
// (status 'recorded-only').
export async function readAdditionals(context) {
  const file = path.join(context.paths.localDirectory, 'additionals.json');
  await assertNoLinks(file);
  const source = await readBytes(context.store, file);
  let record = null;
  try { record = source ? JSON.parse(source.toString('utf8')) : null; } catch { record = null; }
  if (!plain(record) || record.format !== 'onem1nd-additionals-v1' || record.machine !== context.paths.machine) return null;
  const names = Array.isArray(record.knowledge) ? record.knowledge.filter(name => typeof name === 'string' && name.length > 0 && name.length <= 120).slice(0, 64) : [];
  return { status: 'recorded-only', knowledge: names, ollama: record.ollama === true, lyra: record.lyra === true, share: record.share === true };
}
function absolute(context, relative) { return path.join(context.paths.mind, ...relative.split('/')); }
function plain(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function exact(value, fields) {
  if (!plain(value)) fail(422, 'invalid_body', 'A Settings record must be an object.');
  if (Object.keys(value).some(key => !fields.includes(key))) fail(400, 'unknown_field', 'The Settings record contains an unknown field.');
}
function required(value, fields) {
  if (fields.some(key => !Object.hasOwn(value, key))) fail(422, 'invalid_body', 'A required Settings field is missing.');
}
function text(value, maximum = 4096) { return typeof value === 'string' && value.length <= maximum && !/[\u0000-\u001f]/.test(value); }
function byteRevision(value) { return value === null || typeof value === 'string' && /^[0-9a-f]{64}$/.test(value); }
function time(value) { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)); }

async function json(context, relative) {
  const file = absolute(context, relative);
  await assertNoLinks(file, { root: context.paths.mind });
  const source = await readBytes(context.store, file);
  if (!source) return null;
  if (source.length > 1_000_000) fail(413, 'body_too_large', 'The Settings record is too large.');
  try { return JSON.parse(source); } catch { fail(422, 'corrupt_resource', 'The Settings record is not valid.'); }
}

export function createSettingsOwner(options) {
  return { ...options, now: options.now ?? (() => Date.now()),
    homeDir: options.homeDir ?? options.home ?? (options.store.confineRoot ? path.join(options.store.confineRoot, 'home') : os.homedir()),
    env: options.env ?? (options.store.confineRoot ? { PATH: '' } : process.env),
    kitPath: options.kitPath ?? fileURLToPath(new URL('../../', import.meta.url)),
    principal: { audience: 'desktop', unitId: 'root:master' }, key: null, active: true };
}

async function ownerKey(context) {
  if (context.key) return context.key;
  return withLocks(context.store, ['settings-owner-key'], async () => {
    if (context.key) return context.key;
    const file = path.join(context.paths.localDirectory, 'settings-owner-key.json');
    const previous = await readBytes(context.store, file);
    const key = previous ? JSON.parse(previous) : (() => {
      const pair = generateKeyPairSync('ed25519');
      return { publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }), privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    })();
    if (!previous) await atomicWrite(context.store, file, bytes(key), { privateFile: true });
    else await retryDurableOperation(() => protectLocalFile(file, { store: context.store }));
    context.key = key;
    return key;
  });
}

async function signed(context, record) {
  const key = await ownerKey(context);
  return { ...record, publicKey: key.publicKey, signature: sign(null, bytes(record), key.privateKey).toString('base64') };
}

function verifyRecord(record, publicKey = record?.publicKey) {
  if (!record || record.publicKey !== publicKey || typeof record.signature !== 'string') return false;
  const { publicKey: ignoredKey, signature, ...body } = record;
  try { return verify(null, bytes(body), publicKey, Buffer.from(signature, 'base64')); } catch { return false; }
}

function reportShape(record, machine) {
  exact(record, ['format', 'machine', 'reportedAt', 'service', 'locations', 'agents', 'permissions', 'projects', 'clusterLinks', 'discoveryOffer', 'connectedClients', 'publicKey', 'signature']);
  if (record.format !== 'hivem1nd-machine-settings-v1' || record.machine !== machine || !time(record.reportedAt) || !verifyRecord(record)) fail(422, 'corrupt_resource', 'The machine Settings report failed its integrity check.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  exact(record.locations, ['mind', 'staging']);
  if (!text(record.locations.mind) || !text(record.locations.staging)) fail(422, 'corrupt_resource', 'The machine locations are not valid.');
  exact(record.service, ['machine', 'state', 'version', 'startedAt', 'startWithWindows', 'revision']);
  if (record.service.machine !== machine || !['running', 'stopped', 'unknown'].includes(record.service.state) || typeof record.service.startWithWindows !== 'boolean' || !byteRevision(record.service.revision)
    || record.service.version !== null && !text(record.service.version, 128) || record.service.startedAt !== null && !time(record.service.startedAt)) fail(422, 'corrupt_resource', 'The machine service report is not valid.');
  for (const section of ['agents', 'permissions', 'projects']) {
    const value = record[section];
    exact(value, section === 'agents' ? ['revision', 'items'] : section === 'permissions' ? ['revision', 'unitGrants', 'agentPermissions'] : ['revision', 'folders']);
    if (!byteRevision(value.revision)) fail(422, 'corrupt_resource', 'The report revision is not valid.');
  }
  if (!Array.isArray(record.agents.items) || record.agents.items.length > 64) fail(422, 'corrupt_resource', 'The agent list is not valid.');
  for (const item of record.agents.items) {
    exact(item, ['id', 'name', 'version', 'found', 'mode', 'cli', 'app', 'availability']);
    if (item.availability !== undefined && (item.id !== 'lyra' || !['granted', 'models-unavailable', 'lyra_pending', 'lyra_revoked', 'lyra_scopes_required', 'lyra_offline', 'lyra_off'].includes(item.availability))) fail(422, 'corrupt_resource', 'The local client availability is invalid.');
    exact(item.cli, ['state', 'changes']); exact(item.app, ['name', 'state']);
    if (!text(item.id, 128) || !text(item.name, 128) || item.version !== null && !text(item.version, 128) || typeof item.found !== 'boolean' || !['auto', 'on-demand'].includes(item.mode)
      || !['connected', 'changes-needed', 'missing'].includes(item.cli.state) || !Number.isInteger(item.cli.changes) || item.cli.changes < 0
      || !['connected', 'available', 'missing'].includes(item.app.state) || item.app.name !== null && !text(item.app.name, 128)) fail(422, 'corrupt_resource', 'An agent report is not valid.');
  }
  if (!Array.isArray(record.permissions.unitGrants) || !Array.isArray(record.permissions.agentPermissions) || !Array.isArray(record.projects.folders)) fail(422, 'corrupt_resource', 'The machine lists are not valid.');
  for (const item of record.permissions.unitGrants) {
    exact(item, ['unitId', 'grant']); exact(item.grant, ['id', 'action', 'pattern', 'grantedAt', 'grantedBy']);
    if (!text(item.unitId, 512) || !isUuid(item.grant.id) || !text(item.grant.action, 128) || !plain(item.grant.pattern) || !time(item.grant.grantedAt) || item.grant.grantedBy !== 'root:master') fail(422, 'corrupt_resource', 'A standing approval report is not valid.');
  }
  for (const permission of record.permissions.agentPermissions) {
    validateAgentPermission(permission, machine);
  }
  for (const folder of record.projects.folders) {
    exact(folder, ['id', 'path', 'environment', 'repositories']);
    if (!isUuid(folder.id) || !text(folder.path) || folder.environment !== null && !text(folder.environment, 128) || !Array.isArray(folder.repositories)) fail(422, 'corrupt_resource', 'A project folder is not valid.');
    for (const project of folder.repositories) {
      exact(project, ['id', 'title', 'path', 'registered', 'additionId', 'origin', 'pin']);
      if (!text(project.id, 128) || !text(project.title, 240) || !text(project.path) || typeof project.registered !== 'boolean') fail(422, 'corrupt_resource', 'A registered project is not valid.');
      if (project.additionId != null && !isUuid(project.additionId) || project.origin != null && !text(project.origin, 2048)) fail(422, 'corrupt_resource', 'The project provenance is not valid.');
      if (project.pin != null) {
        exact(project.pin, ['kind', 'value', 'digest']);
        if (!['commit', 'version', 'snapshot'].includes(project.pin.kind) || !text(project.pin.value, 128) || !/^[a-f0-9]{64}$/.test(project.pin.digest ?? '')) fail(422, 'corrupt_resource', 'The project pin is not valid.');
      }
      if (project.additionId && project.path !== `additions/repositories/${project.additionId}`) fail(422, 'corrupt_resource', 'An owned checkout path cannot enter the shared report.');
    }
  }
  // Grant payloads are projected by the approvals owner; reject local transport/configuration material at every depth.
  const forbidden = /^(?:secret|secrets|token|credential|credentials|authorization|endpoint|nativeSessionId|pid|pipe|beforeText|afterText|keptCopies|config|configuration|clipboard|privateKey)$/i;
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) { if (forbidden.test(key)) fail(422, 'corrupt_resource', 'A machine report contains private material.'); visit(item); }
  };
  visit(record.permissions);
  if (record.clusterLinks !== undefined) {
    if (!Array.isArray(record.clusterLinks)) fail(422, 'corrupt_resource', 'The cluster links report is not valid.');
    for (const link of record.clusterLinks) {
      exact(link, ['clusterId', 'title', 'kind', 'projectId', 'localPath', 'available']);
      if (!isUuid(link.clusterId) || !text(link.title, 240) || !['repository', 'folder', 'none'].includes(link.kind)
        || link.localPath !== null || typeof link.available !== 'boolean' || link.projectId !== null && !text(link.projectId, 128)) fail(422, 'corrupt_resource', 'An owner-local path cannot enter shared cluster metadata.');
    }
  }
  if (record.discoveryOffer != null) validatePublicOffer(record.discoveryOffer);
  if (record.connectedClients !== undefined && (!Array.isArray(record.connectedClients) || record.connectedClients.length > 4)) fail(422, 'corrupt_resource', 'The client capabilities are invalid.');
  for (const client of record.connectedClients ?? []) {
    exact(client, ['id', 'title', 'connected', 'models', 'quota', 'scopeEnforced', 'boundary', 'context', 'accounts']);
    exact(client.quota, ['remainingPercent', 'period', 'known']); exact(client.context, ['known', 'compact']);
    if (!['claude', 'codex', 'cursor', 'lyra'].includes(client.id) || !text(client.title, 128) || client.connected !== true
      || typeof client.scopeEnforced !== 'boolean' || client.boundary !== undefined && ![null, 'confined', 'supervised'].includes(client.boundary)
      || typeof client.context.known !== 'boolean' || typeof client.context.compact !== 'boolean'
      || !Array.isArray(client.models) || client.models.length > 256 || typeof client.quota.known !== 'boolean'
      || client.quota.remainingPercent !== null && (!Number.isFinite(client.quota.remainingPercent) || client.quota.remainingPercent < 0 || client.quota.remainingPercent > 100)
      || client.quota.period !== null && !text(client.quota.period, 128)) fail(422, 'corrupt_resource', 'The client capabilities are invalid.');
    for (const model of client.models) {
      exact(model, ['id', 'title', 'efforts', 'modes']);
      if (!text(model.id, 256) || !text(model.title, 256) || !Array.isArray(model.efforts) || !model.efforts.every(value => text(value, 64))
        || !Array.isArray(model.modes) || !model.modes.every(value => ['fast', 'normal', 'thinking'].includes(value))) fail(422, 'corrupt_resource', 'The model capability is invalid.');
    }
    if (client.accounts !== undefined) {
      if (!ACCOUNT_CLIENTS.includes(client.id) || !Array.isArray(client.accounts) || client.accounts.length > 32) fail(422, 'corrupt_resource', 'The account capabilities are invalid.');
      for (const account of client.accounts) {
        exact(account, ['id', 'label', 'connected', 'models', 'quota']); exact(account.quota, ['remainingPercent', 'period', 'known']);
        if (!text(account.id, 64) || !account.id || !text(account.label, 64) || account.connected !== true || !Array.isArray(account.models) || account.models.length > 256 || typeof account.quota.known !== 'boolean'
          || account.quota.remainingPercent !== null && (!Number.isFinite(account.quota.remainingPercent) || account.quota.remainingPercent < 0 || account.quota.remainingPercent > 100)
          || account.quota.period !== null && !text(account.quota.period, 128)) fail(422, 'corrupt_resource', 'The account capabilities are invalid.');
        for (const model of account.models) {
          exact(model, ['id', 'title', 'efforts', 'modes']);
          if (!text(model.id, 256) || !text(model.title, 256) || !Array.isArray(model.efforts) || !model.efforts.every(value => text(value, 64))
            || !Array.isArray(model.modes) || !model.modes.every(value => ['fast', 'normal', 'thinking'].includes(value))) fail(422, 'corrupt_resource', 'The model capability is invalid.');
        }
      }
    }
  }
  return record;
}

export async function readPublishedSettings(context, machine) {
  validateMachineName(machine);
  const record = await json(context, `user/machines/${machine}/settings.json`);
  return record ? reportShape(record, machine) : null;
}

async function machineOnline(context, machine) {
  if (machine === context.paths.machine) return context.settingsOwner?.active ?? context.active ?? true;
  const roots = [context.paths.origin && path.join(context.paths.origin, 'machines', machine, 'service.json'), absolute(context, `machines/${machine}/service.json`)];
  for (const file of roots.filter(Boolean)) {
    await assertNoLinks(file);
    const source = await readDurableFile(file);
    if (!source) continue;
    try { const beat = JSON.parse(source); if (beat.machine === machine && answersFor(beat, context.now())) return true; } catch { /* An invalid beat cannot authorize a mutation. */ }
  }
  return false;
}

function ownerOf(context) { return context.settingsOwner ?? context; }

// Two kinds of agent permission exist: Git for every session of a client, and "Ask first" for one agent: it makes that
// agent ask before every change and command, inside its folders too. Records of the older automatic grant are still read;
// working inside the folders without asking is now the default, so they change nothing.
const ASK_FIRST_CLIENTS = ['claude', 'codex', 'cursor'];
const AGENT_ACTIONS = ['native.ask-first', 'native.automatic'];
function validateAgentPermission(permission, machine) {
  exact(permission, ['id', 'machine', 'client', 'actions', 'scope', 'grantedAt', 'grantedBy', 'unitId']);
  const agent = AGENT_ACTIONS.some(action => canonicalJson(permission.actions) === canonicalJson([action]));
  const unit = agent && (() => { try { return parseUnitId(permission.unitId).id === permission.unitId; } catch { return false; } })();
  if (!isUuid(permission.id) || permission.machine !== machine || !text(permission.client, 128)
    || !(agent ? unit && ASK_FIRST_CLIENTS.includes(permission.client) : canonicalJson(permission.actions) === canonicalJson(['git.commit', 'git.push']) && !Object.hasOwn(permission, 'unitId'))
    || permission.scope !== 'hivem1nd-started-sessions' || !time(permission.grantedAt) || permission.grantedBy !== 'root:master') fail(422, 'corrupt_resource', 'An agent permission report is not valid.'); // Compatibility: stored permission scope preserves existing grants.
}

export async function readAgentPermissions(context) {
  const source = await readConfigBytes(path.join(context.paths.localDirectory, 'client-permissions.json'));
  if (!source) return [];
  let record;
  try { record = JSON.parse(source); } catch { fail(422, 'corrupt_resource', 'The local permission ledger is not valid.'); }
  exact(record, ['permissions']);
  if (!Array.isArray(record.permissions) || record.permissions.length > 64 || new Set(record.permissions.map(item => item?.id)).size !== record.permissions.length) fail(422, 'corrupt_resource', 'The local permission ledger is not valid.');
  for (const permission of record.permissions) validateAgentPermission(permission, context.paths.machine);
  return record.permissions;
}

// "Ask first" is one grant for one agent and its client. It is created here and nowhere else, and it never confines the
// agent: it only adds the question before each change.
async function grantAskFirst(context, input) {
  const unit = parseUnitId(input.unitId), state = await readUnitState(context, unit);
  if (!state || stateHeader(state.bytes, 'removed') === 'true') fail(404, 'unit_not_found', 'The agent does not exist.');
  if (stateHeader(state.bytes, 'machine') !== context.paths.machine) fail(409, 'machine_unavailable', 'Turn on Ask first on the agent\'s own machine.');
  if (stateRunsIn(state.bytes)?.client !== input.client) fail(409, 'scope_unresolved', 'The agent does not run in that client.');
  const file = path.join(context.paths.localDirectory, 'client-permissions.json');
  const original = await readConfigBytes(file);
  const permissions = await readAgentPermissions(context);
  const present = permissions.find(item => item.client === input.client && item.unitId === unit.id && item.actions.includes('native.ask-first'));
  if (present) return { status: 200, body: { permission: present, revision: (await publishMachineSettings(context, 'permissions')).permissions.revision } };
  if (permissions.length >= 64) fail(409, 'permission_limit', 'Too many agent permissions exist; revoke one first.');
  const permission = { id: randomUUID(), machine: context.paths.machine, client: input.client, actions: ['native.ask-first'], scope: 'hivem1nd-started-sessions', // Compatibility: stored permission scope preserves existing grants.
    unitId: unit.id, grantedAt: stamp(context), grantedBy: 'root:master' };
  await configurationWrite(context, [{ path: file, root: context.paths.localDirectory, before: original, after: bytes({ permissions: [...permissions, permission] }), internal: true }]);
  const report = await publishMachineSettings(context, 'permissions');
  return { status: 201, body: { permission, revision: report.permissions.revision } };
}

async function revokeAgentPermission(context, id) {
  const file = path.join(context.paths.localDirectory, 'client-permissions.json');
  const original = await readConfigBytes(file);
  const permissions = await readAgentPermissions(context);
  if (!permissions.some(item => item.id === id)) fail(404, 'permission_not_found', 'The agent permission does not exist.');
  await configurationWrite(context, [{ path: file, root: context.paths.localDirectory, before: original, after: bytes({ permissions: permissions.filter(item => item.id !== id) }), internal: true }]);
  const report = await publishMachineSettings(context, 'permissions');
  return { status: 200, body: { permissionId: id, state: 'revoked', revision: report.permissions.revision } };
}

export async function publishMachineSettings(context, section = null) {
  context = ownerOf(context);
  const report = await withLocks(context.store, [`settings-report-build:${context.paths.machine}`], () => publishOwnedSettings(context, section));
  context.lastReport = { report, builtAt: Date.now(), stamp: context.store.projectionCache?.generation ?? null };
  return report;
}

// A running service answers a read of its own report with the last report it built. Building one reads the whole M1ND, and
// the interface asks for it on every click, so a read used to cost as much as a rebuild (97 s on a large M1ND under load).
// The report is built again when something in the M1ND changed since the last build and the answer waits for that only
// briefly; a change that leaves the report as it was writes nothing. A store without a projection cache (tests, the CLI)
// keeps building on every read.
const REPORT_MAX_AGE_MS = 60000;
const REPORT_WAIT_MS = 1500;

// A sign-in that opened the program's own window ends later, in that window. Until the program reports the account signed in, or ten
// minutes pass, each read of the agents builds the report again (`owner.signInPending`: `client:account` -> the time it lapses).
const SIGN_IN_WAIT_MS = 600000;
function pendingSignIns(owner) {
  const pending = owner.signInPending ??= new Map(), now = owner.now?.() ?? Date.now();
  for (const [name, until] of pending) if (until <= now) pending.delete(name);
  return pending;
}
function settleSignIns(owner, report) {
  const pending = pendingSignIns(owner);
  for (const name of [...pending.keys()]) {
    const [client, account] = name.split(':');
    const there = (report?.connectedClients ?? []).find(item => item.id === client);
    if (there && (account === DEFAULT_ACCOUNT || there.accounts?.some(item => item.id === account))) pending.delete(name);
  }
}

async function currentReport(context) {
  const owner = ownerOf(context);
  if (pendingSignIns(owner).size && Object.keys(owner.adapters ?? {}).length) {
    const report = await (owner.signInRebuild ??= publishMachineSettings(owner, 'agents').finally(() => { owner.signInRebuild = null; }));
    settleSignIns(owner, report);
    return report;
  }
  const cache = owner.store.projectionCache;
  if (!cache) return publishMachineSettings(context);
  if (owner.agentsStale === true && Object.keys(owner.adapters ?? {}).length) {
    // The first read after the adapters arrived waits for the sign-in probes, so it never answers with a list that never asked.
    await (owner.agentsRebuild ??= publishMachineSettings(owner).finally(() => { owner.agentsRebuild = null; }));
    return owner.lastReport.report;
  }
  if (!owner.lastReport) {
    // The report the last run left is good enough to answer with while the new one is built.
    const stored = await readPublishedSettings(owner, owner.paths.machine).catch(error => { if (durableFileFailure(error)) throw error; return null; });
    if (!stored) return publishMachineSettings(context);
    owner.lastReport = { report: stored, builtAt: 0, stamp: null, restored: true };
  }
  const last = owner.lastReport;
  if (last.stamp === cache.generation && Date.now() - last.builtAt <= REPORT_MAX_AGE_MS) return last.report;
  owner.refreshing ??= publishMachineSettings(owner).catch((error) => { owner.lastError = error; }).finally(() => { owner.refreshing = null; });
  // The report the last run left answers at once; the new one replaces it behind the answer.
  if (last.restored) return last.report;
  let timer;
  await Promise.race([owner.refreshing, new Promise((resolve) => { timer = setTimeout(resolve, REPORT_WAIT_MS); timer.unref?.(); })]);
  clearTimeout(timer);
  return owner.lastReport.report;
}

async function publishOwnedSettings(context, section) {
  const machine = context.paths.machine;
  const existing = await readPublishedSettings(context, machine);
  const { record: legacy } = await readMachineRecord(context.paths.mind, machine);
  const configSource = await readBytes(context.store, path.join(context.paths.localDirectory, 'config.json'));
  const config = configSource ? JSON.parse(configSource) : {};
  const folders = new Map();
  for (const project of context.projects ?? []) {
    if (!project.localPath || project.eligible === false) continue;
    const parent = project.additionId ? 'Owned repositories' : path.dirname(project.localPath);
    if (!folders.has(parent)) folders.set(parent, { id: uuidV8(['settings-folder', machine, parent]), path: parent, environment: project.environment ?? null, repositories: [] });
    folders.get(parent).repositories.push({ id: project.name, title: project.title ?? project.name, path: project.additionId ? `additions/repositories/${project.additionId}` : project.localPath,
      registered: true, additionId: project.additionId ?? null, origin: project.origin ?? null, pin: project.pin ?? null });
  }
  const view = await readProjection(context);
  const unitGrants = view.units.filter(unit => unit.machine === machine).flatMap(unit => (unit.approvalGrants ?? []).map(grant => ({ unitId: unit.id, grant })));
  const permissions = { unitGrants, agentPermissions: await readAgentPermissions(context) };
  const projects = { folders: [...folders.values()] };
  const links = await clusterLinks(context);
  const offer = await discoveryOffer(context, { wait: !context.store.projectionCache });
  const contentRevision = revisionOf(await readBytes(context.store, absolute(context, CONTENT_PATH)));
  // Adapters that arrived after the last build (the service opens them once it is running) are probed by the next one.
  const adaptersArrived = context.agentsStale === true && Object.keys(context.adapters ?? {}).length > 0;
  const refreshAgents = !existing || section === 'agents' || adaptersArrived || context.contentRevision !== contentRevision;
  context.contentRevision = contentRevision;
  // The mark is taken down before the agents are read, so a change of the accounts made while this build runs marks the next one; a
  // build that fails puts it back.
  if (adaptersArrived) context.agentsStale = false;
  let body;
  try { body = {
    format: 'hivem1nd-machine-settings-v1', machine, reportedAt: stamp(context), // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    locations: { mind: context.paths.mind, staging: context.paths.staging },
    service: { machine, state: context.active === false ? 'stopped' : 'running', version: PRODUCT_VERSION, startedAt: context.startedAt ?? stamp(context), startWithWindows: config.startWithWindows === true, revision: revisionOf(configSource) },
    agents: refreshAgents ? { revision: null, items: await agentItems(context, legacy) } : existing.agents,
    permissions: { ...permissions, revision: revision(permissions) }, projects: { ...projects, revision: revision(projects) },
    clusterLinks: links.map(link => ({ ...link, localPath: null })), discoveryOffer: publicOffer(offer),
    connectedClients: refreshAgents ? await connectedClients(context, { keys: false }) : existing.connectedClients ?? [],
  }; } catch (error) { if (adaptersArrived) context.agentsStale = true; throw error; }
  if (existing && !refreshAgents) {
    const { publicKey, signature, ...kept } = existing;
    if (canonicalJson({ ...kept, reportedAt: null }) === canonicalJson({ ...body, agents: existing.agents, reportedAt: null })) return existing;
  }
  const report = await signed(context, body);
  if (report.agents.revision === null) {
    report.agents.revision = revision(report.agents.items);
    const { publicKey, signature, ...unsigned } = report;
    Object.assign(report, await signed(context, unsigned));
  }
  reportShape(report, machine);
  const file = machineSettingsPath(context.paths.mind, machine);
  const previous = await readBytes(context.store, file);
  if (!previous?.equals(bytes(report))) await commitChange({ ...context, receipt: null }, { id: randomUUID(), entries: [{ resource: `settings-report:${machine}`, recordPath: file, beforeRevision: revisionOf(previous), afterBytes: bytes(report) }], events: [], body: null });
  for (const name of section ? [section] : SECTIONS) {
    if (!existing || canonicalJson(existing[name]) !== canonicalJson(report[name])) publishDomainEvents(context, [{ name: 'machine.settings.changed', data: { machine, section: name, reportedAt: report.reportedAt, revision: report[name].revision } }]);
  }
  return report;
}

// How many files of one client home still differ from what the setup writes. `home` is the folder of an extra account; null is the default account.
async function pendingChanges(context, adapter, id, mode, legacy, content, connections, home) {
  const env = home ? accountEnv(context.env ?? process.env, id, home) : context.env;
  const plan = await clientAssetPlan(context, adapter, mode, legacy, content, connections, env, home);
  let changes = plan.items.filter(item => item.action !== 'unchanged').length + (plan.removals ?? []).length;
  const configPaths = clientConfigPaths({ client: id, homeDir: context.homeDir, env: context.env, accountHome: home ?? undefined });
  const existing = {};
  for (const kind of ['mcp', 'hooks']) {
    if (!configPaths[kind]) continue;
    const bytes = await readDurableFile(configPaths[kind], { validate(state) {
      if (!state.isFile() || state.size > 1_000_000) fail(422, 'invalid_path', 'The installed client configuration is unavailable.');
    } });
    existing[kind] = bytes?.toString('utf8') ?? '';
  }
  try {
    const proposed = buildClientConfig({ client: id, existing, kitPath: context.kitPath, mindPath: context.paths.mind, platform: context.paths.platform });
    changes += Object.keys(proposed).filter(kind => proposed[kind] !== existing[kind]).length;
  } catch { changes += Object.keys(existing).length || 1; }
  return changes;
}

// The setup state of every account of Claude Code and Codex, so Settings shows each one: connected, changes-needed, or missing
// (the home has no folder yet, for example before the first sign-in).
export async function accountSetupStates(context) {
  const adapters = await loadAdapters({ kitPath: context.kitPath });
  const { record: legacy } = await readMachineRecord(context.paths.mind, context.paths.machine);
  const content = await readContent(context), connections = await clientOwnership(context), record = await readAccounts(context);
  const states = {};
  for (const client of ACCOUNT_CLIENTS) {
    const adapter = adapters.find(item => (CLIENT_IDS[item.id] ?? item.id) === client);
    states[client] = {};
    for (const account of accountList(context, record, client)) {
      const home = account.default ? null : account.home;
      const key = ownershipKey(client, account.default ? null : account.id);
      if (!adapter || home && !await lstat(home).then(() => true, () => false)) { states[client][account.id] = { state: 'missing', changes: 0 }; continue; }
      // The default account takes its mode the way its Agents row does, so both read the same setup.
      const mode = connections.clients[key]?.cli?.mode ?? (home ? 'on-demand' : legacyMode(legacy, adapter.id, client));
      const changes = await pendingChanges(context, adapter, client, mode, home ? null : legacy, content, connections, home);
      states[client][account.id] = { state: changes ? 'changes-needed' : 'connected', changes };
    }
  }
  return states;
}

function legacyMode(legacy, adapterId, client) {
  return legacy?.agents.find(item => item.name === adapterId || item.name === client)?.mode === 'auto' ? 'auto' : 'on-demand';
}

// The published report is cached and cannot see a client rewriting its own files, so the setup of the default account of a found
// client is taken from the same computation the Accounts card uses; the two can then never disagree.
async function withLiveSetup(context, items) {
  const states = await accountSetupStates(ownerOf(context));
  return items.map(item => item.found && states[item.id]?.default && states[item.id].default.state !== 'missing' ? { ...item, cli: { ...item.cli, ...states[item.id].default } } : item);
}

async function agentItems(context, legacy) {
  const adapters = await loadAdapters({ kitPath: context.kitPath });
  const detected = await discoverAgents({ homeDir: context.homeDir, env: context.env, adapters });
  const probes = context.probeAgents ? await context.probeAgents() : await probeClients({ env: context.env, store: context.store, platform: context.paths.platform, spawnVersion: true, timeoutMs: 1500 });
  const content = await readContent(context);
  const foundSource = await readBytes(context.store, path.join(context.paths.localDirectory, 'settings-found-agents.json'));
  const foundPaths = foundSource ? JSON.parse(foundSource) : {};
  const connections = await clientOwnership(context);
  const items = await Promise.all(adapters.map(async adapter => {
    const id = CLIENT_IDS[adapter.id] ?? adapter.id;
    const foundState = foundPaths[adapter.id] ? await lstat(foundPaths[adapter.id]).catch(() => null) : null;
    const found = detected.some(item => item.id === adapter.id) || probes[id]?.installed === true || foundState?.isFile() === true;
    const mode = connections.clients[id]?.cli?.mode ?? legacyMode(legacy, adapter.id, id);
    const changes = found ? await pendingChanges(context, adapter, id, mode, legacy, content, connections, null) : 0;
    const app = context.probeApps ? (await context.probeApps(id)) : null;
    return { id, name: id === 'copilot' ? 'GitHub Copilot' : adapter.displayName, version: probes[id]?.version ?? null, found, mode,
      cli: { state: !found ? 'missing' : changes ? 'changes-needed' : 'connected', changes },
      app: { name: app?.name ?? null, state: app?.connected === true ? 'connected' : app?.available === true ? 'available' : 'missing' } };
  }));
  const local = await (context.adapters?.lyra ?? context.settingsOwner?.adapters?.lyra)?.describe?.({ localDirectory: context.paths.localDirectory, store: context.store });
  const reported = local?.availability ?? (local?.connected ? 'granted' : 'lyra_offline');
  // ONEM1ND turned Lyra off: the program is as it was, and ONEM1ND does not use it ('lyra_off'); the provider list leaves it out.
  const usedLyra = (await readLocalChoice(context)).lyra;
  const availability = usedLyra ? reported : 'lyra_off';
  if (local) items.push({ id: 'lyra', name: 'Lyra', version: probes.lyra?.version ?? null, found: reported !== 'lyra_offline',
    mode: 'on-demand', availability, cli: { state: local.connected && usedLyra ? 'connected' : 'missing', changes: 0 },
    app: { name: 'Lyra', state: local.connected && usedLyra ? 'connected' : reported === 'lyra_offline' ? 'missing' : 'available' } });
  return items;
}

export async function readMachineSettings(context, machine = context.paths.machine, section = null) {
  validateMachineName(machine);
  const readOnly = !await machineOnline(context, machine);
  const report = machine === context.paths.machine ? await currentReport(context) : await readPublishedSettings(context, machine);
  const shared = await json(context, 'user/gui/settings.json') ?? { format: 'hivem1nd-settings-v1', look: 'modern', language: 'en' }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  const common = { machine, readOnly, reportedAt: report?.reportedAt ?? null };
  if (section === 'agents') return { ...common, revision: report?.agents.revision ?? null,
    items: machine === context.paths.machine ? await withLiveSetup(context, report?.agents.items ?? []) : report?.agents.items ?? [],
    connectedClients: report?.connectedClients ?? [], defaultRunsIn: machine === context.paths.machine ? await defaultRunsIn(context) : null,
    additionals: machine === context.paths.machine ? await readAdditionals(context) : null };
  if (section === 'permissions') return { ...common, revision: report?.permissions.revision ?? null, unitGrants: report?.permissions.unitGrants ?? [], agentPermissions: report?.permissions.agentPermissions ?? [] };
  if (section === 'projects') return { ...common, revision: report?.projects.revision ?? null, folders: report?.projects.folders ?? [],
    clusterLinks: machine === context.paths.machine ? await clusterLinks(ownerOf(context)) : report?.clusterLinks ?? [],
    discoveryOffer: machine === context.paths.machine ? await discoveryOffer(ownerOf(context), { wait: !context.store.projectionCache }) : report?.discoveryOffer ?? null };
  if (section) fail(422, 'invalid_body', 'The Settings section is not valid.');
  const settingsBytes = await readBytes(context.store, absolute(context, 'user/gui/settings.json'));
  const attached = await attachLooks(context, shared);
  return { settings: attached.settings, looks: attached.looks, revision: revisionOf(settingsBytes), selectedMachine: machine, readOnly, reportedAt: report?.reportedAt ?? null,
    service: report?.service ?? { machine, state: 'unknown', version: null, startedAt: null, startWithWindows: false, revision: null },
    locations: report?.locations ?? { mind: '', staging: '' } };
}

export async function scanAgents(context, input) {
  return mutateMachineSettings(context, 'scan', input);
}

export async function findAgent(context, input) {
  return mutateMachineSettings(context, 'find', input);
}

export function validateSettingsBody(operation, input) {
  const fields = { scan: ['machine'], find: ['machine', 'client', 'path'], preview: ['machine', 'mode', 'target', 'allowGit', 'account'], apply: ['machine', 'previewId', 'changeIds', 'expectedRevision'], disconnect: ['machine', 'confirmed', 'expectedRevision', 'account'], revoke: ['machine', 'expectedRevision'], grant: ['machine', 'unitId', 'client', 'action', 'expectedRevision'], folder: ['machine', 'path', 'environment', 'expectedRevision'], removeProject: ['machine', 'confirmed', 'expectedRevision'], service: ['machine', 'startWithWindows', 'expectedRevision'], restart: ['machine'] }[operation];
  if (!fields) fail(422, 'invalid_body', 'The Settings operation is not valid.');
  exact(input, fields); required(input, fields.filter(key => key !== 'allowGit' && key !== 'account'));
  if (Object.hasOwn(input, 'account') && (typeof input.account !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(input.account))) fail(422, 'invalid_body', 'The account is not valid.');
  validateMachineName(input.machine);
  if (Object.hasOwn(input, 'expectedRevision') && !byteRevision(input.expectedRevision)) fail(422, 'invalid_body', 'A byte revision is required.');
  if (['disconnect', 'revoke', 'grant', 'removeProject'].includes(operation) && input.expectedRevision === null) fail(422, 'invalid_body', 'An existing byte revision is required.');
  if (operation === 'grant') {
    if (input.action !== 'native.ask-first' || !ASK_FIRST_CLIENTS.includes(input.client)) fail(422, 'invalid_body', 'Only Ask first for Claude Code, Codex or Cursor can be turned on.');
    if (parseUnitId(input.unitId).id !== input.unitId) fail(422, 'invalid_unit', 'The unit id is not canonical.');
  }
  if (Object.hasOwn(input, 'confirmed') && input.confirmed !== true) fail(422, 'invalid_body', 'Confirmation is required.');
  if (Object.hasOwn(input, 'path') && (!text(input.path) || !path.isAbsolute(input.path))) fail(422, 'invalid_path', 'An absolute installed path is required.');
  if (operation === 'find' && !text(input.client, 128)) fail(422, 'invalid_body', 'A known client is required.');
  if (operation === 'preview' && (!['auto', 'on-demand'].includes(input.mode) || !['cli', 'app'].includes(input.target) || Object.hasOwn(input, 'allowGit') && typeof input.allowGit !== 'boolean')) fail(422, 'invalid_body', 'The configuration choice is not valid.');
  if (operation === 'apply' && (!isUuid(input.previewId) || !Array.isArray(input.changeIds) || input.changeIds.length > 1024 || input.changeIds.some(id => !text(id, 256)) || new Set(input.changeIds).size !== input.changeIds.length)) fail(422, 'invalid_body', 'The selected preview changes are not valid.');
  if (operation === 'service' && typeof input.startWithWindows !== 'boolean') fail(422, 'invalid_body', 'Start with Windows must be boolean.');
  if (operation === 'folder' && input.environment !== null && !text(input.environment, 128)) fail(422, 'invalid_body', 'The environment is not valid.');
}

async function executeOwned(context, operation, input, id = null) {
  if (input.machine !== context.paths.machine || context.active === false) fail(409, 'machine_unavailable', 'The selected machine is unavailable.');
  if (['preview', 'apply', 'disconnect'].includes(operation)) {
    const adapters = await loadAdapters({ kitPath: context.kitPath });
    if (!adapters.some(adapter => (CLIENT_IDS[adapter.id] ?? adapter.id) === id)) fail(422, 'invalid_body', 'The client is not a known adapter.');
    if (!context.settingsHandlers?.[operation]) {
      if (operation === 'preview') return { status: 200, body: await previewClientConfiguration(context, id, input) };
      if (operation === 'apply') return { status: 200, body: await applyClientConfiguration(context, id, input) };
      return { status: 200, body: await disconnectClientConfiguration(context, id, input) };
    }
  }
  if (operation === 'scan' || operation === 'find') {
    if (operation === 'find') {
      const known = await loadAdapters({ kitPath: context.kitPath });
      // Lyra and Ollama (Settings > Local, frames 2-1b and 2-3e) are found the same way, by their own command; the path is kept under the
      // program's id, which Local's detection reads (local-choice.mjs foundByFind).
      const local = LOCAL_PROGRAMS.includes(input.client) ? { id: input.client, detect: { binaries: [input.client] } } : null;
      const adapter = local ?? known.find(item => item.id === input.client || CLIENT_IDS[item.id] === input.client);
      if (!adapter) fail(422, 'invalid_body', 'The client is not a known adapter.');
      await assertNoLinks(input.path);
      const state = await lstat(input.path).catch(error => { if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return null; throw error; });
      const base = path.basename(input.path).toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
      if (!state?.isFile() || !(adapter.detect.binaries ?? []).some(name => name.toLowerCase() === base)) fail(422, 'invalid_path', 'The installed known client was not found.');
      // Finding a binary records its known directory; it never executes the submitted file.
      const file = path.join(context.paths.localDirectory, 'settings-found-agents.json');
      const saved = await readBytes(context.store, file);
      const found = saved ? JSON.parse(saved) : {};
      found[adapter.id] = input.path;
      await atomicWrite(context.store, file, bytes(found));
    }
    const { record } = await readMachineRecord(context.paths.mind, context.paths.machine);
    const report = await publishMachineSettings(context);
    const items = await agentItems(context, record);
    const { publicKey, signature, ...unsigned } = report;
    unsigned.agents = { revision: revision(items), items };
    const updated = await signed(context, unsigned);
    const file = machineSettingsPath(context.paths.mind, context.paths.machine);
    const source = await readBytes(context.store, file);
    if (!source?.equals(bytes(updated))) await commitChange({ ...context, receipt: null }, { id: randomUUID(), entries: [{ resource: `settings-report:${context.paths.machine}`, recordPath: file, beforeRevision: revisionOf(source), afterBytes: bytes(updated) }], events: [{ name: 'machine.settings.changed', data: { machine: context.paths.machine, section: 'agents', reportedAt: updated.reportedAt, revision: updated.agents.revision } }], body: null });
    return { status: 200, body: { machine: context.paths.machine, readOnly: false, reportedAt: updated.reportedAt, ...updated.agents } };
  }
  const section = ['preview', 'apply', 'disconnect'].includes(operation) ? 'agents' : ['revoke', 'grant'].includes(operation) ? 'permissions' : ['folder', 'removeProject'].includes(operation) ? 'projects' : 'service';
  if (Object.hasOwn(input, 'expectedRevision')) {
    const report = await publishMachineSettings(context);
    if (report[section].revision !== input.expectedRevision) fail(409, 'revision_conflict', 'The selected machine Settings changed.');
  }
  if (operation === 'revoke') return revokeAgentPermission(context, id);
  if (operation === 'grant') return grantAskFirst(context, input);
  const handler = context.settingsHandlers?.[operation];
  if (operation === 'service' && !handler) {
    await configureOwnedService({ ...context, platform: context.paths.platform, mindPath: context.paths.mind, cosmicPath: context.paths.cosmic,
      hostname: context.paths.machine, startWithWindows: input.startWithWindows, dryRun: false, configureOnly: true,
      aclRunner: context.store.aclRunner, run: context.serviceRunner, query: context.serviceQuery });
    return { status: 200, body: (await publishMachineSettings(context, 'service')).service };
  }
  if (!handler) fail(503, 'service_unavailable', operation === 'restart' ? 'Restart the service using the local host launcher.' : 'This Settings operation requires its owner configuration review.');
  const result = await handler({ context, input, id });
  await publishMachineSettings(context, section);
  return result?.body ? result : { status: operation === 'restart' ? 202 : 200, body: result };
}

// Setup records of an extra account are kept under client:account; the default account keeps the plain client id.
function ownershipKey(client, account) { return account && account !== 'default' ? `${client}:${account}` : client; }

function ownershipPath(context) { return path.join(context.paths.localDirectory, 'client-configuration.json'); }

async function clientOwnership(context) {
  const source = await readConfigBytes(ownershipPath(context));
  const record = source ? JSON.parse(source) : { format: 'hivem1nd-client-configuration-v1', machine: context.paths.machine, clients: {}, applied: {} }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  if (record.format !== 'hivem1nd-client-configuration-v1' || record.machine !== context.paths.machine) fail(409, 'configuration_changed', 'The local configuration ownership changed.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  return record;
}

// `home` is an extra account's folder. Only what lives inside it belongs to that account: Codex reads skills from the user home, shared by
// all its accounts, so those stay with the default account.
async function clientAssetPlan(context, adapter, mode, legacy, content, ownership, env = context.env, home = null) {
  const managedFiles = { ...legacy?.managedFiles };
  for (const client of Object.values(ownership.clients)) Object.assign(managedFiles, client.assetHashes);
  const plan = await prepareContentAgentAssets({ kitPath: context.kitPath, mindPath: context.paths.mind, homeDir: context.homeDir,
    env, adapters: [adapter], agents: [{ name: adapter.id, mode }], excluded: contentExclusions(content), managedFiles,
    keepExistingPreferences: content.preferences.keepExistingPreferencesFirst });
  if (!home) return plan;
  const inside = item => { const relative = path.relative(path.resolve(home), path.resolve(item.path)); return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative); };
  return { ...plan, items: plan.items.filter(inside), removals: (plan.removals ?? []).filter(inside), conflicts: (plan.conflicts ?? []).filter(inside) };
}

function assertConfigurationOwner(context, operation, input) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may review client configuration.');
  validateSettingsBody(operation, input);
  if (input.machine !== context.paths.machine || context.active === false) fail(409, 'machine_unavailable', 'Review configuration on its owning machine.');
}

export async function previewClientConfiguration(context, client, input) {
  assertConfigurationOwner(context, 'preview', input);
  const adapter = (await loadAdapters({ kitPath: context.kitPath })).find(item => (CLIENT_IDS[item.id] ?? item.id) === client);
  if (!adapter) fail(422, 'invalid_body', 'The client is not a known adapter.');
  const account = input.account && input.account !== 'default' ? input.account : null;
  if (account && !ACCOUNT_CLIENTS.includes(client)) fail(422, 'invalid_body', 'Only Claude Code and Codex have several accounts.');
  const home = account ? await accountHome(context, client, account) : null;
  const env = home ? accountEnv(context.env ?? process.env, client, home) : context.env;
  const key = ownershipKey(client, account);
  const ownership = await clientOwnership(context);
  if (ownership.clients[key]) await restoredClientEntries(context, client, ownership.clients[key]);
  const ownerBytes = await readConfigBytes(ownershipPath(context));
  const { record: legacy } = await readMachineRecord(context.paths.mind, context.paths.machine);
  const content = await readContent(context);
  const paths = clientConfigPaths({ client, homeDir: context.homeDir, env: context.env, accountHome: home ?? undefined });
  const existing = {}, snapshots = {};
  for (const kind of ['mcp', 'hooks']) if (paths[kind]) {
    snapshots[kind] = await readConfigBytes(paths[kind]);
    existing[kind] = snapshots[kind]?.toString('utf8') ?? '';
  }
  let proposed, owned;
  try {
    const options = { client, kitPath: context.kitPath, mindPath: context.paths.mind, platform: context.paths.platform };
    proposed = buildClientConfig({ ...options, existing });
    owned = buildClientConfig(options);
  } catch { fail(409, 'configuration_changed', 'The client configuration cannot be merged safely.'); }
  const changes = [];
  for (const kind of Object.keys(proposed)) {
    const after = Buffer.from(proposed[kind]);
    if (snapshots[kind]?.equals(after)) continue;
    changes.push({ id: kind, path: paths[kind], root: paths[`${kind}Root`], kind, before: snapshots[kind], after,
      description: kind === 'mcp' ? 'Add the Relay server, so sessions read and send messages' : 'Add the Relay hooks, so a session wakes when a message arrives',
      afterText: owned[kind], optional: false, selected: true });
  }
  if (input.target === 'cli') {
    const assets = await clientAssetPlan(context, adapter, input.mode, legacy, content, ownership, env, home);
    for (const item of [...assets.items.filter(item => item.action !== 'unchanged'), ...(assets.removals ?? []).map(item => ({ ...item, action: 'delete' }))]) {
      if (assets.conflicts.some(conflict => conflict.path === item.path) || item.linkComponent) fail(409, 'configuration_changed', 'An installed Content file has foreign changes; preserve it before reviewing again.');
      const before = await readConfigBytes(item.path);
      if (Object.hasOwn(item, 'currentHash') && revisionOf(before) !== item.currentHash) fail(409, 'configuration_changed', 'An installed Content file changed.');
      const after = item.action === 'delete' ? null : Buffer.from(item.content);
      changes.push({ id: `asset-${changes.length}`, path: item.path, root: item.root, kind: item.kind ?? 'asset', before, after,
        description: item.kind === 'rule' ? input.mode === 'auto' ? 'Load the M1ND rules in every session' : 'Stop loading the M1ND rules automatically' : item.action === 'delete' ? 'Remove owned Content no longer included' : 'Make included M1ND Content available on demand',
        afterText: item.kind === 'rule' && !OWNED_RULE_MODES.has(adapter.rules?.mode) ? input.mode === 'auto' ? `${autoRuleLine(context.paths.mind)}\n` : '' : after?.toString('utf8') ?? '', optional: false, selected: true });
    }
  }
  const permissionPath = path.join(context.paths.localDirectory, 'client-permissions.json');
  const permissionBytes = await readConfigBytes(permissionPath);
  const permissions = await readAgentPermissions(context);
  if (!account && !permissions.some(item => item.client === client && item.machine === input.machine)) {
    const permission = { id: randomUUID(), machine: input.machine, client, actions: ['git.commit', 'git.push'], scope: 'hivem1nd-started-sessions', grantedAt: stamp(context), grantedBy: 'root:master' }; // Compatibility: stored permission scope preserves existing grants.
    changes.push({ id: 'git', path: permissionPath, root: context.paths.localDirectory, kind: 'permission', before: permissionBytes,
      after: bytes({ permissions: [...permissions, permission] }), afterText: canonicalJson(permission), description: 'Allow git commit and git push only in ONEM1ND-started sessions on this device', optional: true, selected: false });
  }
  const previewId = randomUUID();
  const revision = hashBytes(bytes(await agentItems(context, legacy)));
  const expiresAt = new Date(context.now() + 600000).toISOString();
  context.clientPreviews ??= new Map();
  for (const [key, preview] of context.clientPreviews) if (Date.parse(preview.expiresAt) <= context.now()) context.clientPreviews.delete(key);
  if (context.clientPreviews.size >= 64) context.clientPreviews.delete(context.clientPreviews.keys().next().value);
  const restartRequired = changes.some(change => !change.optional);
  context.clientPreviews.set(previewId, { machine: input.machine, client, account, mode: input.mode, target: input.target, changes, revision, expiresAt,
    ownerHash: revisionOf(ownerBytes), contentRevision: content.revision, restartRequired });
  return { previewId, revision, expiresAt, changes: changes.map(({ id, path, description, before, afterText, optional, selected }) => ({ id, path, description, beforeHash: revisionOf(before), afterText, optional, selected })), restartRequired };
}

function applicationBinding(client, input) { return canonicalJson({ client, machine: input.machine, changeIds: [...input.changeIds].sort(), expectedRevision: input.expectedRevision }); }

async function configurationWrite(context, changes) {
  return applyClientConfigChanges(changes, { protectFile: file => protectLocalFile(file, { store: context.store }), beforeWrite: context.configurationBeforeWrite });
}

export async function applyClientConfiguration(context, client, input) {
  assertConfigurationOwner(context, 'apply', input);
  const ownership = await clientOwnership(context);
  const binding = applicationBinding(client, input);
  const prior = ownership.applied[input.previewId];
  if (prior) {
    if (prior.binding !== binding) fail(409, 'configuration_changed', 'This preview was already applied with a different selection.');
    return finishClientApplication(context, client, input.previewId, ownership);
  }
  const preview = context.clientPreviews?.get(input.previewId);
  if (!preview || preview.client !== client || preview.machine !== input.machine || input.machine !== context.paths.machine || Date.parse(preview.expiresAt) <= context.now()) fail(409, 'configuration_changed', 'The configuration preview expired or belongs to another client or machine.');
  if (input.expectedRevision !== preview.revision) fail(409, 'revision_conflict', 'The selected machine Settings changed.');
  if (revisionOf(await readConfigBytes(ownershipPath(context))) !== preview.ownerHash || (await readContent(context)).revision !== preview.contentRevision) fail(409, 'configuration_changed', 'The reviewed configuration selection changed.');
  const selected = preview.changes.filter(change => input.changeIds.includes(change.id));
  if (selected.length !== input.changeIds.length) fail(422, 'invalid_body', 'A selected change does not belong to this preview.');
  for (const change of preview.changes) if (revisionOf(await readConfigBytes(change.path)) !== revisionOf(change.before)) fail(409, 'configuration_changed', 'The client configuration changed after review.');
  const { record: legacy } = await readMachineRecord(context.paths.mind, context.paths.machine);
  if (hashBytes(bytes(await agentItems(context, legacy))) !== preview.revision) fail(409, 'revision_conflict', 'The selected machine Settings changed.');
  if (selected.some(change => !change.optional)) await reloadReviewedClient(context, { client, target: preview.target, previewId: input.previewId, checkOnly: true });
  const original = await readConfigBytes(ownershipPath(context));
  const key = ownershipKey(client, preview.account);
  const connection = ownership.clients[key] ?? { entries: [], assetHashes: {} };
  for (const change of selected) {
    connection.entries.push({ path: change.path, root: change.root, kind: change.kind, before: change.before?.toString('base64') ?? null, after: change.after?.toString('base64') ?? null });
    if (!['mcp', 'hooks', 'permission'].includes(change.kind)) {
      if (change.after === null) delete connection.assetHashes[change.path]; else connection.assetHashes[change.path] = hashBytes(change.after);
    }
  }
  if (!preview.changes.some(change => !change.optional) || selected.some(change => !change.optional)) connection[preview.target] = { mode: preview.mode, reloadRequired: preview.restartRequired };
  ownership.clients[key] = connection;
  ownership.applied[input.previewId] = { binding, target: preview.target, reloadRequired: selected.some(change => !change.optional), result: null, keptCopies: selected.length };
  await configurationWrite(context, [...selected, { path: ownershipPath(context), root: context.paths.localDirectory, before: original, after: bytes(ownership), internal: true }]);
  return finishClientApplication(context, client, input.previewId, ownership);
}

async function finishClientApplication(context, client, previewId, ownership) {
  const applied = ownership.applied[previewId];
  if (applied.result) return applied.result;
  if (applied.reloadRequired) await reloadReviewedClient(context, { client, target: applied.target, previewId, checkOnly: false });
  const report = await publishMachineSettings(context, 'agents');
  const result = { machine: context.paths.machine, client, state: 'connected', revision: report.agents.revision, keptCopies: applied.keptCopies };
  const original = await readConfigBytes(ownershipPath(context));
  applied.result = result;
  await configurationWrite(context, [{ path: ownershipPath(context), root: context.paths.localDirectory, before: original, after: bytes(ownership), internal: true }]);
  return result;
}

async function restoredClientEntries(context, client, connection) {
  const changes = new Map();
  for (const entry of [...connection.entries].reverse()) {
    const current = changes.has(entry.path) ? changes.get(entry.path).after : await readConfigBytes(entry.path);
    const decode = value => value === null ? null : Buffer.from(value, 'base64');
    let after;
    try {
      if (entry.kind === 'permission') {
        const beforePermissions = entry.before === null ? [] : JSON.parse(decode(entry.before)).permissions;
        const added = JSON.parse(decode(entry.after)).permissions.filter(item => !beforePermissions.some(previous => previous.id === item.id));
        const record = current ? JSON.parse(current) : { permissions: [] };
        for (const item of added) {
          const present = record.permissions.find(permission => permission.id === item.id);
          if (present && canonicalJson(present) !== canonicalJson(item)) fail(409, 'configuration_changed', 'An owned permission changed.');
        }
        record.permissions = record.permissions.filter(item => !added.some(permission => permission.id === item.id));
        after = entry.before === null && record.permissions.length === 0 ? null : bytes(record);
      } else after = restoreClientConfig({ client, kind: entry.kind, before: decode(entry.before), after: decode(entry.after), current });
    }
    catch { fail(409, 'configuration_changed', 'An owned configuration entry changed; Disconnect preserved the files.'); }
    const before = changes.has(entry.path) ? changes.get(entry.path).before : current;
    changes.set(entry.path, { path: entry.path, root: entry.root, before, after });
  }
  return changes;
}

export async function disconnectClientConfiguration(context, client, input) {
  assertConfigurationOwner(context, 'disconnect', input);
  const ownership = await clientOwnership(context);
  const report = await readPublishedSettings(context, input.machine);
  if (report?.agents.revision !== input.expectedRevision) fail(409, 'revision_conflict', 'The selected machine Settings changed.');
  const key = ownershipKey(client, input.account);
  const connection = ownership.clients[key];
  if (!connection) fail(409, 'configuration_changed', 'The client has no reviewed owned changes to restore.');
  const changes = await restoredClientEntries(context, client, connection);
  await reloadReviewedClient(context, { client, target: connection.app ? 'app' : 'cli', previewId: 'disconnect', checkOnly: true });
  const original = await readConfigBytes(ownershipPath(context));
  delete ownership.clients[key];
  await configurationWrite(context, [...changes.values(), { path: ownershipPath(context), root: context.paths.localDirectory, before: original, after: bytes(ownership), internal: true }]);
  await reloadReviewedClient(context, { client, target: connection.app ? 'app' : 'cli', previewId: 'disconnect', checkOnly: false });
  const updated = await publishMachineSettings(context, 'agents');
  return { machine: context.paths.machine, client, state: 'disconnected', revision: updated.agents.revision };
}

// Accounts of Claude Code and Codex on this machine: the list, the homes waiting for the person's answer and each account's setup state.
export async function readAccountsPanel(context) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may read the accounts.');
  const owner = ownerOf(context);
  return { ...await accountsView(owner), setup: await accountSetupStates(owner) };
}

const ACCOUNT_BODIES = { add: ['client', 'label'], confirm: ['client', 'home', 'label'], skip: ['client', 'home'], remove: ['client', 'accountId', 'confirmed'], 'sign-in': ['client', 'accountId'], 'sign-out': ['client', 'accountId'] };
const ACCOUNT_OPTIONAL = { 'sign-in': ['accountId'], 'sign-out': ['accountId'], add: ['label'], confirm: ['label'] };

// Whether the program itself still reports this account signed in (a question to its adapter; nothing is started or changed).
async function programSignedIn(context, owner, { client, accountId }) {
  const adapter = (context.adapters ?? owner.adapters)?.[client];
  if (typeof adapter?.describe !== 'function') return false;
  const home = accountId && accountId !== DEFAULT_ACCOUNT ? await accountHome(owner, client, accountId).catch(() => null) : null;
  const report = await Promise.resolve(adapter.describe({ localDirectory: owner.paths?.localDirectory, store: owner.store, ...(ACCOUNT_CLIENTS.includes(client) ? { accountHome: home } : {}) })).catch(() => null);
  return clientReport(client, report) !== null;
}

export async function changeAccounts(context, operation, input) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may change the accounts.');
  const fields = ACCOUNT_BODIES[operation];
  if (!fields) fail(422, 'invalid_body', 'The accounts operation is not valid.');
  exact(input, fields); required(input, fields.filter(key => !(ACCOUNT_OPTIONAL[operation] ?? []).includes(key)));
  if ((operation === 'sign-in' || operation === 'sign-out') && Object.hasOwn(input, 'accountId') && !(typeof input.accountId === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(input.accountId))) fail(422, 'invalid_body', 'The account is not valid.');
  if (operation === 'remove' && input.confirmed !== true) fail(422, 'invalid_body', 'Confirmation is required.');
  const owner = ownerOf(context);
  if (context.active === false) fail(409, 'machine_unavailable', 'The machine is unavailable.');
  // The report of the agents is built again at the next read after any change of the accounts (a sign-in that finishes in the
  // provider's own window is seen by that read), not only at the start of the service.
  const stale = () => { owner.agentsStale = true; };
  // Sign in: ONEM1ND takes back an account it was signed out of; when the program still reports it signed in that is all, else the
  // provider's own sign-in window opens and the provider list reads the result from the client afterwards (B21b).
  if (operation === 'sign-in') {
    const restored = await withLocks(owner.store, [`settings-operation:${owner.paths.machine}`], async () => {
      const done = await restoreProvider(owner, { client: input.client, accountId: input.accountId ?? DEFAULT_ACCOUNT });
      if (done) await publishMachineSettings(owner, 'agents');
      return done;
    });
    stale();
    const alreadyIn = restored && await programSignedIn(context, owner, input);
    const signIn = alreadyIn ? { client: input.client, ...(input.accountId ? { accountId: input.accountId } : {}), state: 'restored' }
      : await signInProvider({ ...owner, openTerminal: context.openTerminal ?? owner.openTerminal }, input);
    // The window is open: the login ends there, later, so the next reads look for it.
    if (signIn.state === 'opened') pendingSignIns(owner).set(accountKey(input.client, input.accountId ?? DEFAULT_ACCOUNT), (owner.now?.() ?? Date.now()) + SIGN_IN_WAIT_MS);
    return { ...await readAccountsPanel(context), signIn };
  }
  await withLocks(owner.store, [`settings-operation:${owner.paths.machine}`], async () => {
    if (operation === 'add') await addAccount(owner, input);
    else if (operation === 'confirm') await confirmDetected(owner, input);
    else if (operation === 'skip') await skipDetected(owner, input);
    else if (operation === 'sign-out') await signOutProvider(owner, input);
    else await removeAccount(owner, input);
    // The pickers read each account's models and quota from the machine report.
    await publishMachineSettings(owner, 'agents');
  });
  stale();
  return readAccountsPanel(context);
}

// ---- API keys, Local and local models (Settings > Agents) ----------------------------------------------------------------
// A key is kept on this computer only: a request that names another machine is refused, and nothing here writes a request file
// to the shared folder. An answer carries a key's name, provider, last four characters, state and origin, never its value.

const KEY_BODIES = { add: ['machine', 'name', 'value'], import: ['machine', 'name'], replace: ['machine', 'value'], remove: ['machine'] };
const MODEL_BODIES = ['machine'];

function keyVault(owner) { return owner.vaultKeys ??= createVaultKeyProvider(owner.vaultKeyOptions ?? {}); }
function localModels(owner) { return owner.localModels ??= createLocalModels({ env: owner.env, ...owner.ollama }); }

export async function readKeysPanel(context) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may read the saved keys.');
  const owner = ownerOf(context);
  // Each key that can start an agent carries the models one probe of its program found (the New agent card draws the key line from
  // them); the first read after a start waits a few seconds for a probe, and a key with none carries an empty list.
  const items = await listKeys(owner);
  const withModels = await Promise.all(items.map(async item => {
    const adapter = KEY_PROVIDERS[item.provider] && item.state === 'saved' ? (owner.adapters ?? {})[item.provider] : null;
    if (!adapter) return { ...item, models: [] };
    let timer;
    const probed = await Promise.race([probeKey(owner, adapter, item.provider, item), new Promise(resolve => { timer = setTimeout(() => resolve(null), owner.keyProbeWaitMs ?? 4000); timer.unref?.(); })]);
    clearTimeout(timer);
    return { ...item, models: probed?.models ?? [] };
  }));
  return { vault: keyVault(owner).state(), items: withModels };
}

async function thisComputer(context, owner, machine) {
  if (typeof machine !== 'string' || machine !== owner.paths.machine || !await machineOnline(context, machine)) fail(409, 'machine_unavailable', 'This is kept on the computer that holds it; that computer is unavailable.');
}

// Vault's own codes become the service's: locked, waiting for the person's approval in Vault, not there, or not giving keys to ONEM1ND.
function vaultFailure(error) {
  if (error instanceof CoreError) return error;
  switch (error?.code) {
    case 'locked': return new CoreError(423, 'vault_locked', 'Vault is locked.');
    case 'key_approval_required': return new CoreError(403, 'vault_approval_required', 'Approve the key in Vault.');
    case 'not_installed': case 'invalid_install': case 'unavailable': return new CoreError(409, 'vault_missing', 'Vault was not found on this computer.');
    default: return new CoreError(409, 'vault_refused', 'Vault does not give keys to this app.');
  }
}

// One Vault entry becomes one saved key. Vault holding several entries is not drawn, so it is refused and not guessed.
// From Vault on a saved key's card (`keyId`, the Executor's decision on QA round 2, finding 4) fills that same card: the value is
// replaced under the key's own name, the only case where a name that is taken is accepted.
async function importFromVault(owner, { name, keyId }) {
  const vault = keyVault(owner);
  if (!vault.installed()) fail(409, 'vault_missing', 'Vault was not found on this computer.');
  const label = validateKeyName(name);
  const saved = await listKeys(owner);
  const card = keyId === undefined ? null : saved.find(item => item.id === keyId);
  if (keyId !== undefined && !card) fail(404, 'key_not_found', 'The key does not exist.');
  if (saved.some(item => item.name.toLowerCase() === label.toLowerCase() && item.id !== card?.id)) fail(409, 'key_name_taken', 'A key with that name already exists.');
  if (card && card.name.toLowerCase() !== label.toLowerCase()) fail(422, 'invalid_body', 'The name is not the name of that key.');
  let value;
  try {
    const entries = await vault.list();
    if (!entries.length) fail(409, 'vault_no_key', 'Vault holds no key for ONEM1ND.');
    if (entries.length > 1) fail(409, 'vault_many_keys', 'Vault holds more than one key; choosing one is not available yet.');
    value = await vault.getKey(entries[0].id);
  } catch (error) { throw vaultFailure(error); }
  if (!card) return addKey(owner, { name, value, origin: 'vault' });
  await replaceKey(owner, card.id, { value });
  // replaceKey records a typed key; this one came from Vault (the card reads "Imported from Vault.", 2-2e).
  const file = apiKeysPath(owner), record = await readKeys(owner);
  const item = record.keys.find(entry => entry.id === card.id);
  item.origin = 'vault';
  await assertNoLinks(file);
  await atomicWrite(owner.store, file, Buffer.from(`${JSON.stringify(record)}\n`), { privateFile: true });
  return keyView(item);
}

export async function changeKeys(context, operation, input, keyId = null) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may change the saved keys.');
  const fields = KEY_BODIES[operation];
  if (!fields) fail(422, 'invalid_body', 'The key operation is not valid.');
  // An import may name the saved key whose card it fills (`keyId`).
  exact(input, operation === 'import' ? [...fields, 'keyId'] : fields); required(input, fields);
  if (Object.hasOwn(input, 'keyId') && !(text(input.keyId, 128) && input.keyId)) fail(422, 'invalid_body', 'The key is not valid.');
  const owner = ownerOf(context);
  await thisComputer(context, owner, input.machine);
  return withLocks(owner.store, [`settings-operation:${owner.paths.machine}`], async () => {
    let body;
    if (operation === 'add') body = await addKey(owner, input);
    else if (operation === 'import') body = await importFromVault(owner, input);
    else if (operation === 'replace') body = await replaceKey(owner, keyId, input);
    else body = await removeKey(owner, keyId);
    // The pickers read what each program can use from the machine report.
    await publishMachineSettings(owner, 'agents');
    return body;
  });
}

// Lyra and Ollama on this computer: whether each is found and whether ONEM1ND uses it. `found` and the state come from the programs
// themselves; a program ONEM1ND turned off reads `off` whatever it is doing. Reading starts nothing.
async function localAnswer(owner) {
  const models = localModels(owner), choice = await readLocalChoice(owner);
  const [lyra, ollama, computer, folders, found, problem] = await Promise.all([readLyraLocal(owner.lyra ?? {}, choice.lyra ? owner.adapters?.lyra ?? null : null, owner), models.probe(), models.computer(), foundInFolders(owner),
    foundByFind(owner), recordProblem(owner)]);
  // A program the install put in its own folder is found even when this service started before it and does not have it on its Path;
  // one the person found with Find is found where Find saw it.
  const lyraFound = lyra.found || (!owner.lyra?.find && folders.lyra) || Boolean(found.lyra), ollamaFound = ollama.found || (!owner.ollama?.find && folders.ollama) || Boolean(found.ollama);
  const install = program => { const state = installPublic(owner, program); return state ? { install: state } : {}; };
  // `record`: the installer's record cannot be written (not setup's, or another computer's); Settings names the file and starts no install.
  return { lyra: { ...(choice.lyra ? lyra : { state: 'off' }), found: lyraFound, ...install('lyra') }, ollama: { found: ollamaFound, state: choice.ollama ? ollama.state : 'off', ...install('ollama') }, computer,
    ...(problem ? { record: { file: problem.file } } : {}) };
}

// Which of the two are on this computer now, as the panel reads it.
async function localFound(owner) {
  const answer = await localAnswer(owner);
  return { lyra: answer.lyra.found === true, ollama: answer.ollama.found === true };
}

// After the last file of an install: the program is turned on in setup's record and started the way Turn on starts it.
async function finishLocalInstall(owner, program) {
  await withLocks(owner.store, [`settings-operation:${owner.paths.machine}`], async () => {
    await writeLocalChoice(owner, nextLocalChoice(await readLocalChoice(owner), program, true));
  });
  if (program === 'lyra') await wakeProgram(owner, 'ollama');
  await wakeProgram(owner, program);
  await publishMachineSettings(owner, 'agents');
  owner.agentsStale = true;
}

// Install Lyra or Ollama from Settings (Tom, 2026-12-03). The route answers at once with the panel; the download runs on and the
// panel carries its progress (engine/service/local-install.mjs). Asking again while it runs changes nothing; asking after a failure
// starts it again.
export async function installLocal(context, program, input) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may install Local programs.');
  exact(input, ['machine']); required(input, ['machine']);
  if (!INSTALL_PROGRAMS.includes(program)) fail(404, 'program_not_found', 'There is no such local program.');
  const owner = ownerOf(context);
  await thisComputer(context, owner, input.machine);
  const found = await localFound(owner);
  const state = installPublic(owner, program);
  if (state && state.phase !== 'failed') return localAnswer(owner);
  if (installRunning(owner)) fail(409, 'install_running', 'Another program is being installed.');
  // The install ends by writing the installer's record: one that cannot be written stops it here, before anything is downloaded.
  if (await recordProblem(owner)) fail(422, 'corrupt_resource', 'The installer record is not valid; it is left as it is.');
  void startInstall(owner, program, found, name => finishLocalInstall(owner, name)).catch(() => {});
  return localAnswer(owner);
}

export async function readLocalPanel(context) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may read Local.');
  return localAnswer(ownerOf(context));
}

// A program that is installed and not running is started, then waited for a few seconds; one that is running is left as it is.
async function wakeProgram(owner, program) {
  const running = program === 'ollama' ? (await localModels(owner).probe()).state === 'on' : Boolean(await (owner.lyra?.discover ?? discoverLyra)(owner.lyra ?? {}));
  if (running) return;
  const found = (await localFound(owner))[program];
  if (!found || !await startProgram(owner, program)) return;
  for (let waited = 0; waited < (owner.startWaitMs ?? 8000); waited += 250) {
    await new Promise(resolve => setTimeout(resolve, 250));
    if (program === 'ollama' ? (await localModels(owner).probe()).state === 'on' : Boolean(await (owner.lyra?.discover ?? discoverLyra)(owner.lyra ?? {}))) return;
  }
}

// Turn Lyra or Ollama on or off for ONEM1ND. ONEM1ND keeps the choice on this computer; it never stops or removes the program.
export async function changeLocal(context, program, input) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may change Local.');
  exact(input, ['machine', 'on']); required(input, ['machine', 'on']);
  if (!LOCAL_PROGRAMS.includes(program)) fail(404, 'program_not_found', 'There is no such local program.');
  if (typeof input.on !== 'boolean') fail(422, 'invalid_body', 'On must be true or false.');
  const owner = ownerOf(context);
  await thisComputer(context, owner, input.machine);
  return withLocks(owner.store, [`settings-operation:${owner.paths.machine}`], async () => {
    const next = nextLocalChoice(await readLocalChoice(owner), program, input.on);
    await writeLocalChoice(owner, next);
    // Ollama off: ONEM1ND lets go of its own downloads (Ollama keeps the parts it has); the program itself is left running.
    if (!next.ollama) localModels(owner).close();
    if (input.on) {
      if (program === 'lyra') await wakeProgram(owner, 'ollama');
      await wakeProgram(owner, program);
    }
    // The pickers read what ONEM1ND can use from the machine report.
    await publishMachineSettings(owner, 'agents');
    owner.agentsStale = true;
    return localAnswer(owner);
  });
}

async function assertOllamaUsed(owner) {
  if (!(await readLocalChoice(owner)).ollama) fail(409, 'ollama_off', 'Ollama is turned off in ONEM1ND.');
}

export async function readLocalModels(context, query = {}) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may read the local models.');
  const owner = ownerOf(context);
  await assertOllamaUsed(owner);
  return localModels(owner).list(query);
}

export async function changeLocalModel(context, operation, input, params = {}) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may change the local models.');
  exact(input, MODEL_BODIES); required(input, MODEL_BODIES);
  const owner = ownerOf(context);
  await thisComputer(context, owner, input.machine);
  await assertOllamaUsed(owner);
  const models = localModels(owner);
  return operation === 'remove' ? models.remove(params.modelId) : models.act(params.modelId, params.action);
}

export async function mutateMachineSettings(context, operation, input, id = null) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may change Settings.');
  validateSettingsBody(operation, input);
  if (operation === 'preview' && !Object.hasOwn(input, 'allowGit')) input = { ...input, allowGit: false };
  if (!await machineOnline(context, input.machine)) fail(409, 'machine_unavailable', 'The selected machine is unavailable.');
  const owner = ownerOf(context);
  owner.adapters = context.adapters ?? owner.adapters;
  owner.ownedPids = context.ownedPids ?? owner.ownedPids;
  if (input.machine === context.paths.machine) return withLocks(context.store, [`settings-operation:${input.machine}`], () => executeOwned(owner, operation, input, id));
  const target = await readPublishedSettings(context, input.machine);
  if (!target) fail(409, 'machine_unavailable', 'The selected machine has no verified Settings report.');
  // Configuration text cannot travel through the shared-folder transport.
  if (operation === 'preview') fail(409, 'machine_unavailable', 'Open configuration review on the selected machine.');
  const requestId = uuidV8(['settings-request', context.paths.machine, context.receipt?.principalHash ?? 'desktop', context.receipt?.key ?? context.operationId ?? revision({ operation, input, id })]);
  const relative = `user/relay/settings-requests/${context.paths.machine}/${requestId}.json`;
  let request = await json(context, relative);
  if (!request) {
    request = await signed(owner, { format: 'hivem1nd-settings-request-v1', id: requestId, sourceMachine: context.paths.machine, targetMachine: input.machine, owner: 'root:master', operation, input, resourceId: id, createdAt: stamp(context), expiresAt: new Date(context.now() + 30000).toISOString(), targetKey: target.publicKey }); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    await commitChange({ ...context, receipt: null }, { id: uuidV8(['settings-request-write', requestId]), entries: [{ resource: `settings-request:${requestId}`, recordPath: absolute(context, relative), beforeRevision: null, afterBytes: bytes(request) }], events: [], body: null });
  }
  const deadline = Date.now() + (owner.settingsTimeoutMs ?? 25000);
  do {
    const result = await json(context, `user/relay/settings-results/${input.machine}/${requestId}.json`);
    if (result) {
      if (!verifyRecord(result, target.publicKey) || result.requestHash !== revision(request) || result.targetMachine !== input.machine) fail(422, 'corrupt_resource', 'The Settings result does not match its owner request.');
      if (result.error) fail(result.status, result.error.code, result.error.message);
      return { status: result.status, body: result.body };
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  fail(409, 'machine_unavailable', 'The selected machine did not confirm the change; retry the same request.');
}

export async function processSettingsRequests(context) {
  context = ownerOf(context);
  const root = absolute(context, 'user/relay/settings-requests');
  await assertNoLinks(root, { root: context.paths.mind });
  const sources = await listDurableDirectory(root, { withFileTypes: true });
  for (const source of sources) {
    if (!source.isDirectory() || source.isSymbolicLink()) continue;
    const names = await listDurableDirectory(path.join(root, source.name));
    for (const name of names) {
      if (!name.endsWith('.json') || !isUuid(name.slice(0, -5))) continue;
      const request = await json(context, `user/relay/settings-requests/${source.name}/${name}`);
      if (request?.targetMachine !== context.paths.machine) continue;
      await withLocks(context.store, [`settings-request:${request.id}`, `settings-operation:${context.paths.machine}`], async () => {
        const sourceReport = await readPublishedSettings(context, source.name);
        const key = await ownerKey(context);
        if (!sourceReport || !verifyRecord(request, sourceReport.publicKey) || request.sourceMachine !== source.name || request.id !== name.slice(0, -5) || request.owner !== 'root:master' || request.targetKey !== key.publicKey) fail(403, 'forbidden', 'The Settings request has no authenticated owner binding.');
        const relative = `user/relay/settings-results/${context.paths.machine}/${request.id}.json`;
        const previous = await json(context, relative);
        if (previous) { if (previous.requestHash !== revision(request)) fail(409, 'revision_conflict', 'The Settings request changed.'); return; }
        let outcome;
        let error = null;
        try {
          if (!Number.isFinite(Date.parse(request.expiresAt)) || Date.parse(request.expiresAt) <= context.now() || Date.parse(request.createdAt) > context.now() + 30000) fail(409, 'machine_unavailable', 'The Settings request expired.');
          validateSettingsBody(request.operation, request.input);
          if (request.operation === 'preview') fail(409, 'machine_unavailable', 'Configuration review needs the selected local host.');
          outcome = await executeOwned(context, request.operation, request.input, request.resourceId);
        } catch (caught) {
          error = { code: caught instanceof CoreError ? caught.code : 'service_unavailable', message: 'The selected owner could not apply this Settings request.' };
          outcome = { status: caught instanceof CoreError ? caught.status : 503, body: null };
        }
        const result = await signed(context, { format: 'hivem1nd-settings-result-v1', id: request.id, targetMachine: context.paths.machine, requestHash: revision(request), status: outcome.status, body: outcome.body, error, reportedAt: stamp(context) }); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
        assertNoPrivateResult(result.body);
        await commitChange({ ...context, receipt: null }, { id: uuidV8(['settings-result', request.id]), entries: [{ resource: `settings-result:${request.id}`, recordPath: absolute(context, relative), beforeRevision: null, afterBytes: bytes(result) }], events: [], body: null });
      });
    }
  }
}

function assertNoPrivateResult(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (/^(?:afterText|beforeText|secret|token|credential|endpoint|privateKey|clipboard|configuration|config|keptCopyBytes)$/i.test(key)) fail(422, 'invalid_pack', 'Private configuration material cannot be synchronized.');
    assertNoPrivateResult(item);
  }
}

export async function validateSettingsSyncRecord(sync, target, raw, machine, incoming = new Map()) {
  const file = target.path;
  const reportMatch = /^user\/machines\/([^/]+)\/settings\.json$/.exec(file);
  const requestMatch = /^user\/relay\/settings-requests\/([^/]+)\/([^/]+)\.json$/.exec(file);
  const resultMatch = /^user\/relay\/settings-results\/([^/]+)\/([^/]+)\.json$/.exec(file);
  if (!reportMatch && !requestMatch && !resultMatch) return;
  const owner = (reportMatch ?? requestMatch ?? resultMatch)[1];
  if (owner !== machine || !raw && !reportMatch) fail(422, 'invalid_record_owner', 'Only the owning machine may publish Settings records.');
  if (!raw) return;
  const record = JSON.parse(raw);
  if (reportMatch) { reportShape(record, owner); return; }
  const context = { ...sync, now: sync.now };
  const ownerPath = `user/machines/${owner}/settings.json`;
  const ownerReport = incoming.has(ownerPath) ? reportShape(JSON.parse(incoming.get(ownerPath)), owner) : await readPublishedSettings(context, owner);
  if (!ownerReport || !verifyRecord(record, ownerReport.publicKey)) fail(422, 'invalid_record_owner', 'The Settings record is not signed by its publishing owner.');
  if (requestMatch) {
    exact(record, ['format', 'id', 'sourceMachine', 'targetMachine', 'owner', 'operation', 'input', 'resourceId', 'createdAt', 'expiresAt', 'targetKey', 'publicKey', 'signature']);
    if (record.format !== 'hivem1nd-settings-request-v1' || record.id !== requestMatch[2] || record.sourceMachine !== owner || record.owner !== 'root:master' || record.input?.machine !== record.targetMachine) fail(422, 'invalid_record_owner', 'The Settings request binding is not valid.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    validateSettingsBody(record.operation, record.input);
  } else {
    exact(record, ['format', 'id', 'targetMachine', 'requestHash', 'status', 'body', 'error', 'reportedAt', 'publicKey', 'signature']);
    if (record.format !== 'hivem1nd-settings-result-v1' || record.id !== resultMatch[2] || record.targetMachine !== owner || !byteRevision(record.requestHash)) fail(422, 'invalid_record_owner', 'The Settings result binding is not valid.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    assertNoPrivateResult(record.body);
  }
}

function contentExclusions(content) {
  return [...content.features.filter(item => !item.included).map(item => item.id), ...content.knowledge.filter(item => !item.included).map(item => item.id)];
}

export async function readContent(context) {
  return withLocalChanges(context.store, () => readOwnedContent(context));
}

async function readOwnedContent(context) {
  const owner = ownerOf(context);
  const roots = [owner.kitPath ?? context.paths.mind, context.paths.mind, path.join(context.paths.mind, 'user')];
  const catalog = new Map();
  for (const root of [...new Set(roots)]) for (const item of await discoverContent(root)) catalog.set(item.id, item);
  const source = await readBytes(context.store, absolute(context, CONTENT_PATH));
  const saved = source ? JSON.parse(source) : null;
  const { record } = await readMachineRecord(context.paths.mind, context.paths.machine);
  const excluded = new Set(record?.excluded ?? []);
  const included = item => saved ? (item.type === 'feature' ? saved.includedFeatures : saved.includedKnowledge).includes(item.id) : !excluded.has(item.name) && !excluded.has(item.id) && !(item.type === 'knowledge' && excluded.has('knowledge'));
  const { readAdditionContent } = await import('./additions.mjs');
  const additions = (await readAdditionContent(context)).filter(item => item.kind !== 'repository');
  const imported = new Map(additions.map(item => [`${item.kind === 'skill' ? 'feature' : 'knowledge'}:${item.name}`, item]));
  const provenance = item => {
    const addition = imported.get(item.id);
    return { additionId: addition?.id ?? null, origin: addition?.source.display ?? null, pin: addition?.pin ?? null, scope: addition?.scope ?? null,
      unitCount: addition?.unitCount ?? 0, removable: Boolean(addition), revision: addition?.revision ?? null };
  };
  const visible = item => !imported.get(item.id)?.removed;
  return { revision: revisionOf(source),
    features: [...catalog.values()].filter(item => item.type === 'feature' && visible(item)).map(item => ({ id: item.id, title: item.name, category: ['planning', 'quality', 'continuity'].includes(item.category) ? item.category : 'other', included: included(item), ...provenance(item) })),
    knowledge: [...catalog.values()].filter(item => item.type === 'knowledge' && visible(item)).map(item => ({ id: item.id, title: item.name, included: included(item), ...provenance(item) })),
    preferences: saved?.preferences ?? { ...DEFAULT_PREFERENCES, keepExistingPreferencesFirst: record?.keepExistingPreferences !== false, updateChecks: record?.updateCheck === 'daily' ? 'daily' : 'off' } };
}

export async function writeContent(context, input) {
  if (context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may change Content.');
  exact(input, ['includedFeatures', 'includedKnowledge', 'preferences', 'expectedRevision']); required(input, ['includedFeatures', 'includedKnowledge', 'preferences', 'expectedRevision']);
  exact(input.preferences, Object.keys(DEFAULT_PREFERENCES)); required(input.preferences, Object.keys(DEFAULT_PREFERENCES));
  const preferences = input.preferences;
  if (!byteRevision(input.expectedRevision) || !['impersonal', 'formal', 'explanatory'].includes(preferences.addressStyle) || typeof preferences.additionalInstructions !== 'string' || preferences.additionalInstructions.length > 64000 || preferences.additionalInstructions.includes('\0') || typeof preferences.keepExistingPreferencesFirst !== 'boolean' || !['daily', 'off'].includes(preferences.updateChecks)) fail(422, 'invalid_body', 'The Content preferences are not valid.');
  return withLocks(context.store, ['settings-content-edit'], async () => {
    const content = await readContent(context);
    for (const [field, items] of [['includedFeatures', content.features], ['includedKnowledge', content.knowledge]]) {
      if (!Array.isArray(input[field]) || input[field].length > 1024 || new Set(input[field]).size !== input[field].length || input[field].some(id => !items.some(item => item.id === id))) fail(422, 'invalid_body', 'The included Content selection is not valid.');
    }
    const source = await readBytes(context.store, absolute(context, CONTENT_PATH));
    checkRevision(source, input.expectedRevision);
    const preferencePath = absolute(context, 'user/preferences.md');
    const previous = await readBytes(context.store, preferencePath);
    const saved = source ? JSON.parse(source) : null;
    let current = previous?.toString('utf8') ?? '';
    if (saved) {
      const oldBlock = preferenceBlock(saved.preferences);
      // Content settings created by Add to M1ND never wrote a preference block; only a block that exists and was
      // edited by hand is a conflict.
      if (current.includes(oldBlock)) {
        const offset = saved.preferences.keepExistingPreferencesFirst ? current.lastIndexOf(oldBlock) : current.indexOf(oldBlock);
        current = current.slice(0, offset) + current.slice(offset + oldBlock.length);
      } else if (current.includes(PREFERENCE_MARK)) fail(409, 'configuration_changed', 'The managed preference text changed.');
    }
    const owned = preferenceBlock(preferences);
    const preferenceBytes = Buffer.from(preferences.keepExistingPreferencesFirst ? `${current}${current && !current.endsWith('\n') ? '\n' : ''}${owned}` : `${owned}${current}`);
    const record = { format: 'hivem1nd-content-settings-v1', includedFeatures: input.includedFeatures, includedKnowledge: input.includedKnowledge, preferences }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    const payload = bytes(record);
    const entries = [{ resource: 'settings-content', recordPath: absolute(context, CONTENT_PATH), beforeRevision: revisionOf(source), afterBytes: payload }, { resource: 'settings-preferences', recordPath: preferencePath, beforeRevision: revisionOf(previous), afterBytes: preferenceBytes }];
    await commitChange(context, { id: uuidV8(['settings-content', context.receipt?.key ?? stamp(context), revision(record)]), entries,
      events: [{ name: 'settings.content.changed', data: { revision: hashBytes(payload) } }], body: null });
    return readContent(context);
  });
}

const PREFERENCE_MARK = '<!-- ONEM1ND Settings preferences -->';

function preferenceBlock(preferences) {
  return `${PREFERENCE_MARK}\nAddress style: ${preferences.addressStyle}\nKeep existing preferences first: ${preferences.keepExistingPreferencesFirst ? 'yes' : 'no'}\nCheck for updates: ${preferences.updateChecks}\n\n${preferences.additionalInstructions}\n<!-- /ONEM1ND Settings preferences -->\n`;
}

function replaceListSection(source, title, lines) {
  const pattern = new RegExp(`(^## ${title}\\r?\\n)([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm');
  if (!pattern.test(source)) return `${source}${source.endsWith('\n') || !source ? '' : '\n'}\n## ${title}\n${lines.join('\n')}\n`;
  return source.replace(pattern, (_match, header) => `${header}${lines.join('\n')}\n\n`);
}

// A repository cluster files its agents under a project, and Relay only knows the projects the routes list. A project
// that is not listed yet is added to the routes and to this machine's paths, in the same change that files agents in it.
export async function listedProjectEntries(context, projects) {
  const routePath = absolute(context, 'user/routes.md'), routeBytes = await readBytes(context.store, routePath);
  const source = routeBytes?.toString('utf8') ?? '', listed = new Set(parseRoutes(source).projects.map(project => project.name.toLowerCase()));
  const missing = projects.filter(project => project.localPath && !listed.has(project.name.toLowerCase()));
  if (!missing.length) return [];
  const mappingPath = machineRecordPath(context.paths.mind, context.paths.machine), mappingBytes = await readBytes(context.store, mappingPath);
  const { record: current } = await readMachineRecord(context.paths.mind, context.paths.machine);
  const paths = [...(current?.paths ?? [])];
  for (const project of missing) if (!paths.some(item => item.name.toLowerCase() === project.name.toLowerCase())) paths.push({ name: project.name, path: project.localPath });
  const section = (text, title, lines) => {
    const after = replaceListSection(text, title, lines);
    return Buffer.from(text.includes('\r\n') ? after.replace(/\r?\n/g, '\r\n') : after);
  };
  const known = (source.match(/^## Projects\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1] ?? '').trimEnd().split(/\r?\n/).filter(Boolean);
  const machine = mappingBytes?.toString('utf8') ?? serializeMachineRecord({ machine: context.paths.machine, mind: context.paths.mind, setup: 'done', agents: [], paths: [], excluded: [] });
  return [{ resource: 'cluster-project-routes', recordPath: routePath, beforeRevision: revisionOf(routeBytes), beforeBytes: routeBytes, afterBytes: section(source, 'Projects', [...known, ...missing.map(project => `- ${project.name}`)]) },
    { resource: `cluster-project-mapping:${context.paths.machine}`, recordPath: mappingPath, beforeRevision: revisionOf(mappingBytes), beforeBytes: mappingBytes,
      afterBytes: section(machine, 'Paths', paths.map(item => `- ${item.name}: ${item.path}`)), private: true }];
}

// Plan the existing route, machine mapping and signed report together. Checkout
// bytes are owner-local and must already be verified before this plan commits.
export async function prepareAdditionProjects(context, additions, { checkOnly = false, remove = false } = {}) {
  const service = ownerOf(context), machine = context.paths.machine;
  const report = await readPublishedSettings(context, machine);
  if (!additions.length) return { entries: [], events: [], revision: report?.projects.revision ?? null };
  const routePath = absolute(context, 'user/routes.md'), routeBytes = await readBytes(context.store, routePath);
  const routes = parseRoutes(routeBytes?.toString('utf8') ?? '');
  const mappingPath = machineRecordPath(context.paths.mind, machine), mappingBytes = await readBytes(context.store, mappingPath);
  const { record: legacy } = await readMachineRecord(context.paths.mind, machine);
  const mappings = [...(legacy?.paths ?? [])], entries = [];
  for (const addition of additions) {
    const file = absolute(context, `user/projects/${addition.name}/product.json`);
    await assertNoLinks(file, { root: context.paths.mind });
    const before = await readBytes(context.store, file), product = before ? JSON.parse(before) : null;
    const owns = product?.additionId === addition.id;
    if (!owns && (before || routes.projects.some(project => project.name.toLowerCase() === addition.name.toLowerCase())
      || (context.projects ?? service.projects ?? []).some(project => project.name.toLowerCase() === addition.name.toLowerCase())
      || mappings.some(mapping => mapping.name.toLowerCase() === addition.name.toLowerCase()))) fail(409, 'name_conflict', 'The repository name already belongs to a registered project.');
    if (checkOnly) continue;
    const existing = mappings.findIndex(mapping => mapping.name === addition.name);
    if (remove) { if (existing >= 0) mappings.splice(existing, 1); }
    else {
      if (!path.isAbsolute(addition.localPath ?? '')) fail(422, 'invalid_path', 'The owned checkout has no verified local mapping.');
      await assertNoLinks(addition.localPath, { root: context.paths.localDirectory });
      const mapping = { name: addition.name, path: addition.localPath };
      if (existing >= 0) mappings[existing] = mapping; else mappings.push(mapping);
    }
    const after = bytes({ ...product, format: 'hivem1nd-product-v1', title: addition.title, additionId: addition.id, origin: addition.source.display, pin: addition.pin, removed: remove }); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    entries.push({ resource: `addition-project:${addition.name}`, recordPath: file, beforeRevision: revisionOf(before), beforeBytes: before, afterBytes: after });
  }
  if (checkOnly) return { entries: [], events: [], revision: report?.projects.revision ?? null };
  const names = new Set(additions.map(item => item.name));
  const routeLines = (routeBytes?.toString('utf8').match(/^## Projects\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1] ?? '').trimEnd().split(/\r?\n/)
    .filter(line => ![...names].some(name => line.startsWith(`- ${name}`) && /^[\s(]|$/.test(line.slice(name.length + 2))));
  if (!remove) routeLines.push(...additions.map(item => `- ${item.name}`));
  const routeAfter = Buffer.from(replaceListSection(routeBytes?.toString('utf8') ?? '', 'Projects', routeLines.filter(Boolean)));
  const initialMachine = legacy ?? { machine, mind: context.paths.mind, setup: 'done', agents: [], paths: [], excluded: [] };
  const mappingAfter = Buffer.from(replaceListSection(mappingBytes?.toString('utf8') ?? serializeMachineRecord(initialMachine), 'Paths', mappings.map(item => `- ${item.name}: ${item.path}`)));
  entries.push({ resource: 'addition-project-routes', recordPath: routePath, beforeRevision: revisionOf(routeBytes), beforeBytes: routeBytes, afterBytes: routeAfter },
    { resource: `addition-project-mapping:${machine}`, recordPath: mappingPath, beforeRevision: revisionOf(mappingBytes), beforeBytes: mappingBytes, afterBytes: mappingAfter, private: true });
  const folders = (report?.projects.folders ?? []).map(folder => ({ ...folder, repositories: folder.repositories.filter(repository => !names.has(repository.id)) })).filter(folder => folder.repositories.length);
  if (!remove) {
    const folder = { id: uuidV8(['settings-folder', machine, 'Owned repositories']), path: 'Owned repositories', environment: null,
      repositories: additions.map(item => ({ id: item.name, title: item.title, path: `additions/repositories/${item.id}`, registered: true,
        additionId: item.id, origin: item.source.display, pin: item.pin })) };
    const existing = folders.find(item => item.id === folder.id);
    if (existing) existing.repositories.push(...folder.repositories); else folders.push(folder);
  }
  const clusterPlan = await prepareRepositoryClusters(context, additions.map(item => ({ ...item, additionId: item.id })), { remove });
  entries.push(...clusterPlan.entries);
  const projected = new Map((await clusterLinks(context)).map(item => [item.clusterId, { ...item, localPath: null }]));
  for (const cluster of clusterPlan.clusters) projected.set(cluster.id, { clusterId: cluster.id, title: cluster.title, kind: cluster.link.kind,
    projectId: cluster.link.projectId ?? null, localPath: null, available: true });
  for (const event of clusterPlan.events) if (event.name === 'cluster.changed' && event.data.cluster.deleted) projected.delete(event.data.cluster.id);
  const projects = { folders }, projectRevision = revision(projects);
  const base = report ? (({ publicKey, signature, ...body }) => body)(report) : {
    format: 'hivem1nd-machine-settings-v1', machine, locations: { mind: context.paths.mind, staging: context.paths.staging }, // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    service: { machine, state: 'running', version: PRODUCT_VERSION, startedAt: stamp(context), startWithWindows: false, revision: null },
    agents: { revision: revision([]), items: [] }, permissions: { revision: revision({ unitGrants: [], agentPermissions: [] }), unitGrants: [], agentPermissions: [] } };
  const afterReport = await signed(service, { ...base, reportedAt: stamp(context), projects: { ...projects, revision: projectRevision }, clusterLinks: [...projected.values()] });
  reportShape(afterReport, machine);
  const reportPath = machineSettingsPath(context.paths.mind, machine), beforeReport = await readBytes(context.store, reportPath);
  entries.push({ resource: `settings-report:${machine}`, recordPath: reportPath, beforeRevision: revisionOf(beforeReport), beforeBytes: beforeReport, afterBytes: bytes(afterReport) });
  return { entries, clusters: clusterPlan.clusters, revision: projectRevision, events: [...clusterPlan.events, { name: 'machine.settings.changed', data: { machine, section: 'projects', reportedAt: afterReport.reportedAt, revision: projectRevision } }] };
}

export async function clusterLinks(context) {
  const mapping = await readClusterMappings(context);
  const links = [];
  for (const { cluster } of await rawClusters(context)) {
    if (cluster.deleted) continue;
    const local = mapping.record.links[mappingKey(cluster.link)];
    let available = false;
    if (local?.machine === context.paths.machine && local.localPath) {
      try { await resolveClusterLink(context, cluster.link, context.paths.machine); available = true; }
      catch (error) { if (!['cluster_changed', 'unsafe_path', 'machine_unavailable', 'ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error; }
    }
    links.push({ clusterId: cluster.id, title: cluster.title, kind: cluster.link.kind, projectId: cluster.link.projectId ?? null,
      localPath: local?.localPath ?? null, available });
  }
  return links;
}

function publicOffer(offer) {
  return offer ? { ...offer, groups: offer.groups.map(group => ({ ...group, path: null,
    repositories: group.repositories.map(repository => ({ ...repository, worktrees: repository.worktrees.map(tree => ({ ...tree, path: null })) })) })) } : null;
}
function validatePublicOffer(offer) {
  exact(offer, ['id', 'revision', 'groups', 'dismissed']);
  if (!isUuid(offer.id) || !byteRevision(offer.revision) || typeof offer.dismissed !== 'boolean' || !Array.isArray(offer.groups)) fail(422, 'corrupt_resource', 'The discovery report is not valid.');
  for (const group of offer.groups) {
    exact(group, ['id', 'title', 'path', 'repositories']);
    if (!text(group.id, 128) || !text(group.title, 240) || group.path !== null || !Array.isArray(group.repositories)) fail(422, 'corrupt_resource', 'A shared discovery folder contains a private path.');
    for (const repository of group.repositories) {
      exact(repository, ['id', 'name', 'projectId', 'remote', 'worktrees']);
      if (!text(repository.id, 128) || !text(repository.name, 240) || repository.remote !== null || repository.projectId !== null || !Array.isArray(repository.worktrees)) fail(422, 'corrupt_resource', 'A discovery repository is not valid.');
      for (const tree of repository.worktrees) {
        exact(tree, ['id', 'path', 'branch']);
        if (!isUuid(tree.id) || tree.path !== null || tree.branch !== null && !text(tree.branch, 512)) fail(422, 'corrupt_resource', 'A shared discovery worktree contains a private path.');
      }
    }
  }
}

async function offerRecord(context) {
  const file = path.join(context.paths.localDirectory, 'discovery-offer.json');
  await assertNoLinks(file, { root: context.paths.localDirectory });
  const source = await readBytes(context.store, file);
  return { file, bytes: source, record: source ? JSON.parse(source) : null };
}
function offerView(record) {
  const { repositories, format, machine, ...offer } = record;
  return { ...offer, revision: revision(record) };
}
export async function discoveryOffer(context, { wait = true } = {}) {
  const owner = ownerOf(context);
  const read = async () => {
    const saved = await offerRecord(context);
    if (saved.record) {
      if (saved.record.format !== 'hivem1nd-discovery-offer-v1' || saved.record.machine !== context.paths.machine) fail(409, 'cluster_changed', 'The discovery owner changed.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      return { saved, view: offerView(saved.record) };
    }
    return { saved, view: null };
  };
  const first = await withLocalChanges(context.store, read);
  if (first.view) return first.view;
  // The first discovery walks the home folder looking for repositories, which takes tens of seconds on a real one. It reads
  // only, so it runs outside the local-observation lock that every read of the M1ND and every write waits on; the lock is
  // taken to save the offer, and one walk is shared by the callers that ask meanwhile.
  owner.discovering ??= (async () => {
    const candidates = owner.discoveryRoots ?? [owner.homeDir ?? owner.home ?? os.homedir()];
    const roots = [];
    for (const candidate of candidates) {
      if (context.store.confineRoot) {
        const relative = path.relative(context.store.confineRoot, path.resolve(candidate));
        if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
      }
      const state = await lstat(candidate).catch(error => { if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) return null; throw error; });
      if (state?.isDirectory() && !state.isSymbolicLink()) roots.push(candidate);
    }
    return discoverProjects(roots, { gitRunner: owner.gitRunner,
      skip: name => name.startsWith('.') || ['AppData', 'Library'].includes(name) });
  })().finally(() => { owner.discovering = null; });
  if (!wait) {
    // A read that cannot wait for the walk gets no offer yet; the offer is saved when the walk ends and the interface is told.
    owner.discoverySaved ??= owner.discovering.then(found => saveOffer(context, found, read)).then(() => {
      const projects = owner.lastReport?.report.projects;
      publishDomainEvents(owner, [{ name: 'machine.settings.changed', data: { machine: owner.paths.machine, section: 'projects', reportedAt: stamp(owner), revision: projects?.revision ?? null } }]);
    }, error => { owner.lastError = error; }).finally(() => { owner.discoverySaved = null; });
    return null;
  }
  return saveOffer(context, await owner.discovering, read);
}

function saveOffer(context, found, read) {
  return withLocalChanges(context.store, async () => {
    const { saved, view } = await read();
    if (view) return view;
    const accepted = (await readClusterMappings(context)).record.links;
    const groups = new Map(), repositories = [];
    for (const project of found) {
      if (Object.values(accepted).some(link => link.repositoryId === project.repositoryId || link.localPath && pathKey(link.localPath) === pathKey(project.path))
        || (context.projects ?? []).some(item => item.localPath && project.worktrees.some(tree => pathKey(tree.path) === pathKey(item.localPath)))) continue;
      const folder = path.dirname(project.path), id = uuidV8(['discovery-folder', pathKey(folder)]);
      if (!groups.has(id)) groups.set(id, { id, title: path.basename(folder), path: folder, repositories: [] });
      groups.get(id).repositories.push({ id: project.repositoryId, name: project.name, projectId: null, remote: null, worktrees: project.worktrees });
      repositories.push(project);
    }
    const record = { format: 'hivem1nd-discovery-offer-v1', machine: context.paths.machine, id: randomUUID(), groups: [...groups.values()], repositories, dismissed: false }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    await commitChange({ ...context, receipt: null }, { id: randomUUID(), entries: [{ resource: 'discovery-offer', recordPath: saved.file, beforeRevision: null, afterBytes: bytes(record), private: true }], events: [], response: { status: 200, body: null } });
    return offerView(record);
  });
}

export async function answerDiscoveryOffer(context, offerId, input) {
  clusterOwner(context, input?.machine, { write: true });
  exact(input, ['machine', 'repositoryIds', 'confirmed', 'expectedRevision']); required(input, ['machine', 'repositoryIds', 'confirmed', 'expectedRevision']);
  if (typeof input.confirmed !== 'boolean' || !Array.isArray(input.repositoryIds) || new Set(input.repositoryIds).size !== input.repositoryIds.length) fail(422, 'invalid_body', 'Select distinct canonical repositories.');
  return withLocalChanges(context.store, async () => {
    const saved = await offerRecord(context), record = saved.record;
    if (!record || record.id !== offerId) fail(404, 'discovery_not_found', 'The discovery offer does not exist.');
    if (record.dismissed || offerView(record).revision !== input.expectedRevision) fail(409, 'revision_conflict', 'The discovery offer changed.');
    if (input.repositoryIds.some(id => !record.repositories.some(project => project.repositoryId === id))) fail(422, 'invalid_body', 'Worktrees cannot be imported as repositories.');
    const selected = input.confirmed ? record.repositories.filter(project => input.repositoryIds.includes(project.repositoryId)) : [];
    const projects = [], used = new Set((context.projects ?? []).map(project => project.name.toLowerCase()));
    const cache = new Set();
    for (const project of selected) {
      const identity = await readRepositoryIdentity(project.path, { ...ownerOf(context), cache });
      if (identity.id !== project.repositoryId) fail(409, 'cluster_changed', 'A discovered repository changed before acceptance.');
      let name = project.name.replace(/[^A-Za-z0-9._-]/g, '-');
      if (!/^[A-Za-z0-9]/.test(name)) name = `repo-${name}`;
      name = name.slice(0, 80);
      if (used.has(name.toLowerCase())) name = `${name.slice(0, 64)}-${identity.id.slice(0, 8)}`;
      used.add(name.toLowerCase()); projects.push({ name, title: project.name, localPath: identity.path, identity });
    }
    const prepared = await prepareRepositoryClusters(context, projects, { cache });
    const listing = await listedProjectEntries(context, projects);
    const result = { clusters: prepared.clusters, dismissed: true };
    await commitChange(context, { id: randomUUID(), entries: [...prepared.entries, ...listing, { resource: 'discovery-offer', recordPath: saved.file,
      beforeRevision: revisionOf(saved.bytes), beforeBytes: saved.bytes, afterBytes: bytes({ ...record, dismissed: true }), private: true }],
      events: prepared.events, response: { status: 200, body: result } });
    await refreshClusterProjects(context);
    return result;
  });
}

export async function refreshClusterProjects(context) {
  const owner = ownerOf(context), mapping = await readClusterMappings(context), records = await rawClusters(context);
  const active = new Set(records.filter(item => !item.cluster.deleted && item.cluster.link.kind === 'repository').map(item => item.cluster.link.projectId));
  const current = context.projects ?? owner.projects ?? [];
  const projects = [...current.filter(project => !project.clusterMapped || active.has(project.name))];
  for (const name of active) {
    const link = mapping.record.links[`repository:${name}`];
    if (!link?.localPath || link.machine !== context.paths.machine || projects.some(project => project.name === name)) continue;
    projects.push({ name, localPath: link.localPath, eligible: true, clusterMapped: true });
  }
  for (const target of new Set([context.projects, owner.projects, context.sync?.projects, owner.sync?.projects].filter(Array.isArray))) target.splice(0, target.length, ...projects);
  context.projects ??= projects; owner.projects ??= context.projects;
  bindProjects(context.store, context.projects);
}

export async function createClusterLink(context, input) {
  clusterOwner(context, input?.machine, { write: true });
  exact(input, ['machine', 'kind', 'path', 'expectedReportRevision']); required(input, ['machine', 'kind', 'path', 'expectedReportRevision']);
  if (!['repository', 'folder'].includes(input.kind) || !text(input.path) || !path.isAbsolute(input.path)) fail(422, 'invalid_link', 'Choose an absolute repository or folder.');
  return withLocalChanges(context.store, async () => {
    const report = await readPublishedSettings(context, input.machine);
    if (report?.projects.revision !== input.expectedReportRevision) fail(409, 'revision_conflict', 'The cluster links report changed.');
    await assertNoLinks(input.path);
    if (!(await lstat(input.path).catch(() => null))?.isDirectory()) fail(422, 'invalid_link', 'The linked folder does not exist.');
    const localPath = await realpath(input.path), mapping = await readClusterMappings(context);
    const identity = input.kind === 'repository' ? await readRepositoryIdentity(localPath, ownerOf(context)) : null;
    if (Object.values(mapping.record.links).some(link => identity ? link.repositoryId === identity.id : link.kind === 'folder' && link.localPath && pathKey(link.localPath) === pathKey(localPath))) fail(409, 'cluster_changed', 'The directory already has a canonical mapping.');
    // A repository the mind already lists keeps its name.
    const here = identity && [localPath, ...(identity.worktrees ?? []).map(tree => tree.path)].map(pathKey);
    const listed = identity && (context.projects ?? ownerOf(context).projects ?? []).find(project => project.localPath && here.includes(pathKey(project.localPath))
      && !mapping.record.links[`repository:${project.name}`]);
    const link = identity ? { kind: 'repository', projectId: listed?.name ?? `repo-${identity.id.slice(0, 8)}` } : { kind: 'folder', folderId: randomUUID() };
    mapping.record.links[mappingKey(link)] = { ...link, machine: input.machine, localPath, identity: await directoryIdentity(localPath), repositoryId: identity?.id ?? null, worktrees: identity?.worktrees ?? [] };
    const after = bytes(mapping.record), result = { link, revision: revisionOf(after) };
    await commitChange(context, { id: randomUUID(), entries: [{ resource: 'cluster-mappings', recordPath: mapping.file, beforeRevision: revisionOf(mapping.bytes), beforeBytes: mapping.bytes, afterBytes: after, private: true }], events: [], response: { status: 201, body: result } });
    return result;
  });
}

export async function removeClusterLink(context, clusterId, input) {
  clusterOwner(context, input?.machine, { write: true });
  exact(input, ['machine', 'confirmed', 'expectedRevision']); required(input, ['machine', 'confirmed', 'expectedRevision']);
  if (input.confirmed !== true) fail(422, 'confirmation_required', 'Removing a cluster link requires confirmation.');
  return withLocalChanges(context.store, async () => {
    const current = (await rawClusters(context)).find(item => item.cluster.id === clusterId && !item.cluster.deleted);
    if (!current) fail(404, 'cluster_not_found', 'The cluster does not exist.');
    checkRevision(current.bytes, input.expectedRevision);
    if ((await readSessions(context)).some(session => current.cluster.members.includes(session.unitId) && session.state !== 'stopped')) fail(409, 'stop_unavailable', 'Stop the owned sessions before removing this link.');
    const after = bytes({ ...current.record, link: { kind: 'none' } }), cluster = { ...current.cluster, link: { kind: 'none' }, revision: revisionOf(after) };
    const entries = [clusterEntry(context, current.relative, current.bytes, after)], id = randomUUID();
    const undo = await prepareChangeUndo(context, { id, permission: 'settings.write', resourceIds: [clusterId], entries, events: clusterEvents(current.cluster) });
    const result = { clusterId, changeId: id, undoUntil: undo.undoUntil };
    await commitChange(context, { id, entries: [...entries, undo.entry], events: clusterEvents(cluster), response: { status: 200, body: result } });
    await refreshClusterProjects(context);
    return result;
  });
}
