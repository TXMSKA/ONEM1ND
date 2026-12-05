import { createHash } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CoreError } from '../service/identity.mjs';
import { durableFileFailure, readDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { replicate } from '../sync/replicate.mjs';
import { createRelanKey, loadRelanKey, readRelanKeyBytes } from '../relan/keys.mjs';
import { createRelayPlusAccount } from './account.mjs';
import { classifyRelayFailure, syncRetryPolicy } from './client.mjs';
import { keysFile } from './cosmic-keys/index.mjs';
import { createRelayPlusKeys } from './keys.mjs';
import { createApprovalRequester } from './approval.mjs';
import { createVaultPasswordProvider } from './vault.mjs';
import { createRelayPlusFeed, openRelayPlusTransport } from './transport.mjs';

export async function createRelayPlus(options) {
  const { localDirectory, machine, origin } = options;
  const computerId = options.computerId ?? (/^[A-Za-z0-9_-]{1,64}$/.test(machine)
    ? machine : createHash('sha256').update(machine).digest('hex'));
  let bindingChecks = 0;
  let controlRetryUntil = 0;
  const clock = options.now ?? Date.now;
  const account = createRelayPlusAccount({ ...options, computerId, deviceName: machine, beforeRequest: checkServerWait,
    onRetryAfter(until) { controlRetryUntil = Math.max(controlRetryUntil, until); },
    async beforeRefresh() {
      if (!bindingChecks) return;
      // Refresh rotates the saved credentials. Check the remaining local inputs
      // before exchanging the token. Decryption still waits for account binding.
      const ring = await readRelanKeyBytes({ localDirectory, ...secretOptions });
      ring?.fill(0);
      const shared = options.accountKeyStoreFile ?? (options.accountKeyStore ? null : keysFile());
      if (shared) (await readDurableFile(shared))?.fill(0);
    },
  });
  const directory = path.join(localDirectory, 'relay-plus');
  let keys = null, transport = null, feed = null, pending = null, pass = null, approval = null, acceptance = null, signedInAccount = null;
  let lifecycle = Promise.resolve(), synchronizeAgain = false, generation = 0;
  const wait = options.wait ?? ((ms, signal) => delay(ms, undefined, { signal }));
  let acceptanceWatch = null;
  let acceptanceCheck = null, approvalStart = null, approvalRetryAt = 0;
  let changingAccount = false;
  let connectRetry = null, retryFailures = 0, retryingFeed = false;
  let feedWaitUntil = null;
  function serverWaitUntil() {
    const directed = controlRetryUntil > clock() ? controlRetryUntil : 0;
    return Math.max(directed, feedWaitUntil ?? 0, connectRetry?.serverDelay ? connectRetry.due : 0) || null;
  }
  function checkServerWait() {
    const due = serverWaitUntil();
    if (due != null) throw new CoreError(429, 'relay_retry_pending', 'Relay+ is waiting to retry.', {}, new Date(due).toISOString());
  }
  let commits = Promise.resolve();
  const commit = action => {
    const result = commits.then(action);
    commits = result.catch(() => {});
    return result;
  };
  const serialize = action => {
    const operation = lifecycle.then(action);
    lifecycle = operation.catch(() => {});
    return operation;
  };
  let closed = false, authenticationStopped = false, lastSync = null, state = { state: 'signed-out' };
  const keyProvider = id => keys?.keyProvider(id) ?? options.keyProvider?.(id) ?? null;
  const secretOptions = { aclRunner: options.aclRunner, store: options.store };
  const fileOptions = { ...secretOptions, privateFile: true, directoryAcl: true };
  function save(name, value) {
    return writeDurableFile(path.join(directory, name), JSON.stringify(value), fileOptions);
  }
  const onState = value => {
    if (closed || acceptance && !['acceptance-required', 'authentication-required'].includes(value.state)) return;
    state = value;
    if (value.state === 'authentication-required') { authenticationStopped = true; stopConnectRetry(); void feed?.stop().catch(() => {}); }
    if (value.state === 'acceptance-required') holdAcceptance(value);
  };
  function pages() { return { en: account.pages('en'), es: account.pages('es') }; }
  // Use Vault shows while Vault is installed, locked included, until an unlocked Vault answers none for this account.
  const vault = options.vault ?? createVaultPasswordProvider();
  let vaultHiddenFor = null;
  function required(from = keys, extra = {}) {
    const value = from.requiredState;
    const methods = { ...value.methods, ...extra };
    methods.vault = methods.password === true && vaultHiddenFor !== signedInAccount && vault.installed();
    return { ...value, methods, pages: pages() };
  }
  async function useVault(input, currentKeys, settings) {
    const email = (await account.client.request('/v1/me'))?.email;
    if (typeof email !== 'string' || !email) return { vault: 'unavailable' };
    let found;
    try {
      found = await vault.status(email);
      if (found === 'locked') {
        if (!Object.hasOwn(input, 'vaultPassword')) return { vault: 'locked' };
        try { await vault.unlock(input.vaultPassword); }
        catch (error) { if (durableFileFailure(error)) throw error; return { vault: error?.code === 'locked' || error?.code === 'limited' ? 'vault-wrong' : 'unavailable' }; }
        found = await vault.status(email);
      }
    } catch (error) { if (durableFileFailure(error)) throw error; return { vault: 'unavailable' }; }
    if (found === 'none') { vaultHiddenFor = signedInAccount; return { vault: 'none' }; }
    if (found !== 'available') return { vault: 'unavailable' };
    let password;
    try { password = await vault.read(email); }
    catch (error) { if (durableFileFailure(error)) throw error; return { vault: 'unavailable' }; }
    try { await currentKeys.unlockPassword(password, settings); }
    catch (error) {
      if (error?.code === 'key_authentication_failed') return { vault: 'wrong-password' };
      throw error;
    } finally { password = null; }
    return null;
  }
  function holdAcceptance(value) {
    controlRetryUntil = Math.max(controlRetryUntil, serverWaitUntil() ?? 0);
    stopConnectRetry();
    const accountId = value.accountId ?? signedInAccount ?? acceptance?.accountId ?? null;
    const policies = value.policies ?? [];
    const same = acceptance?.accountId === accountId && JSON.stringify(acceptance.policies) === JSON.stringify(policies);
    if (!same) acceptance = { policies, ids: policies.map(item => item?.id).filter(Boolean), accountId, nextCheck: 0, failures: 0 };
    state = { state: 'acceptance-required', code: 'acceptance_required', policies: acceptance.policies, accountId, pages: pages() };
    void feed?.stop().catch(() => {});
  }
  const onError = error => {
    if (closed || ['operation_cancelled', 'sign_in_cancelled', 'relay_retry_pending'].includes(error.code)) return;
    const classified = classifyRelayFailure(error);
    if (classified?.state === 'authentication-required') { authenticationStopped = true; void cancelApproval().catch(() => {}); }
    if (classified?.state === 'acceptance-required') holdAcceptance(classified);
    onState(classified ?? { state: 'offline', code: error.code ?? 'network_unavailable' });
  };
  async function synchronize() {
    if (closed || authenticationStopped || acceptance || connectRetry || serverWaitUntil() !== null || !transport) return;
    synchronizeAgain = true;
    if (pass) return pass;
    const epoch = generation;
    pass = (async () => {
      do {
        synchronizeAgain = false;
        const bootstrap = await account.client.request('/v1/bootstrap');
        if (closed || epoch !== generation || acceptance || authenticationStopped || connectRetry) return;
        transport.setWritable(bootstrap.capabilities.relayPlus === true);
        await replicate({ origin, transport, keyProvider });
        await options.onReplicated?.();
        lastSync = new Date().toISOString();
      } while (synchronizeAgain && !closed && !authenticationStopped && !acceptance && !connectRetry);
    })().catch(error => { if (!closed && epoch === generation) throw error; }).finally(() => { pass = null; });
    return pass;
  }
  async function disconnect() {
    await feed?.stop(); feed = null;
    await pass?.catch(() => {});
    transport = null;
    await commit(() => { keys?.lock(); keys = null; });
  }
  function stopConnectRetry() {
    connectRetry?.controller.abort();
    connectRetry = null;
  }
  function retryConnect(timerElapsed = false) {
    const retry = connectRetry;
    if (!retry || !timerElapsed && serverWaitUntil() !== null) return;
    if (!retry.attempt) {
      const epoch = generation;
      retry.controller.abort();
      retry.attempt = serialize(() => {
        if (connectRetry === retry) return connect(retry);
      }).catch(error => { if (epoch === generation && !closed) onError(error); });
    }
    return retry.attempt;
  }
  function scheduleReconnect(error, epoch, storage = false) {
    if (epoch !== generation || closed || authenticationStopped || acceptance || !signedInAccount || options.enabled !== true) return false;
    const now = clock();
    const remaining = Math.max(0, controlRetryUntil - now, (feedWaitUntil ?? 0) - now);
    let policy = syncRetryPolicy(error, retryFailures, now);
    if (storage) policy = { delay: Math.min(30_000, 2000 * 2 ** Math.min(retryFailures, 4)), serverDelay: 0 };
    if (error.code === 'relay_retry_pending' && remaining > 0 && !connectRetry && feedWaitUntil === null) {
      policy = { delay: remaining, serverDelay: remaining };
    }
    if (!policy) return false;
    policy.serverDelay = Math.max(policy.serverDelay, remaining);
    policy.delay = Math.max(policy.delay, policy.serverDelay);
    if (connectRetry) {
      if (!policy.serverDelay || connectRetry.serverDelay && now + policy.serverDelay <= connectRetry.due) return true;
      policy.delay = Math.max(policy.serverDelay, connectRetry.due - now);
      stopConnectRetry();
    } else retryFailures++;
    const retry = { controller: new AbortController(), storage, serverDelay: policy.serverDelay, due: now + policy.delay };
    connectRetry = retry;
    onError(error);
    void feed?.stop().catch(() => {});
    wait(policy.delay, retry.controller.signal).then(() => {
      if (connectRetry === retry) return retryConnect(true);
    }).catch(failure => { if (!retry.controller.signal.aborted && epoch === generation) onError(failure); });
    return true;
  }
  async function connect(elapsedRetry) {
    const epoch = generation;
    const storageRetry = connectRetry?.storage;
    try {
      if (!elapsedRetry || elapsedRetry !== connectRetry) checkServerWait();
      else if (elapsedRetry.serverDelay && controlRetryUntil <= elapsedRetry.due) controlRetryUntil = 0;
      stopConnectRetry();
      checkServerWait();
      await openConnection(epoch);
      if (!retryingFeed && !connectRetry) retryFailures = 0;
    } catch (error) {
      scheduleReconnect(error, epoch, storageRetry && durableFileFailure(error));
      throw error;
    }
  }
  async function reconnectAfterSignIn() {
    try { await connect(); }
    catch (error) { if (error.code !== 'relay_retry_pending') throw error; }
  }
  async function openConnection(epoch) {
    if (!closed && !acceptance) authenticationStopped = false;
    await disconnect();
    if (closed || epoch !== generation || acceptance || authenticationStopped) return;
    const credentials = await account.credentials();
    if (closed || epoch !== generation || acceptance || authenticationStopped) return;
    if (!credentials) { signedInAccount = null; state = { state: 'signed-out' }; return; }
    signedInAccount = credentials.account_id;
    const binding = createHash('sha256').update(`${credentials.account_id}:${credentials.deviceId}`).digest('hex');
    const mindId = options.mindId;
    if (typeof mindId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(mindId)) {
      throw new CoreError(422, 'mind_id_required', 'Configure the same unique M1ND id on every computer joining this M1ND.');
    }
    // Read the local inputs before binding can refresh credentials or key migration can write.
    const keyState = await readDurableFile(path.join(directory, `keys-${binding}.json`), fileOptions);
    const cursor = options.enabled === true
      ? await readDurableFile(path.join(directory, `cursor-${binding}.json`), fileOptions) : null;
    let bound;
    bindingChecks++;
    try { bound = await account.assertBound(); } finally { bindingChecks--; }
    if (!bound || closed || epoch !== generation || acceptance || authenticationStopped) return;
    if (bound.state === 'authentication-required') { onState(bound); return; }
    keys = createRelayPlusKeys({ client: account.client, deviceId: credentials.deviceId, accountId: credentials.account_id,
      accountKeyStoreFile: options.accountKeyStoreFile,
      accountKeyStore: options.accountKeyStore,
      loadMindKey: () => loadRelanKey({ localDirectory, ...secretOptions }),
      installMindKey: value => createRelanKey({ localDirectory, ...secretOptions }, value),
      mindId, loadState: () => keyState === null ? null : JSON.parse(keyState), saveState: value => save(`keys-${binding}.json`, value) });
    const connectedKeys = keys;
    if (!await connectedKeys.unlock()) {
      if (!closed && epoch === generation && !acceptance && !authenticationStopped) state = required(connectedKeys);
      return;
    }
    if (closed || epoch !== generation || acceptance || authenticationStopped) { connectedKeys.lock(); return; }
    const protectedClient = {
      request(route, settings) {
        if (closed || epoch !== generation || connectRetry) throw new CoreError(409, 'operation_cancelled', 'The account operation was cancelled.');
        if (acceptance) throw new CoreError(403, 'acceptance_required', 'Accept the current policies in the browser.', { policies: acceptance.policies });
        if (authenticationStopped) throw new CoreError(401, 'sign_in_required', 'Sign in to continue.');
        return account.client.request(route, settings);
      },
    };
    const openTransport = () => openRelayPlusTransport({ client: protectedClient, accountId: credentials.account_id,
      computerId, machine, generation: createHash('sha256').update(mindId).digest('hex'),
      keyId: keys.encryption.keyId, mindId, headKey: () => keys.headKey(),
      sealMindKey: () => keys.sealMindKey(), openMindKey: value => keys.openMindKey(value), keyProvider, onState });
    // A new computer imports the existing M1ND key before generating any local key or publishing packs.
    await openTransport().listHeads();
    if (closed || epoch !== generation || acceptance || authenticationStopped) return;
    await connectedKeys.createMindKey();
    if (closed || epoch !== generation || acceptance || authenticationStopped) return;
    if (options.enabled !== true) { state = { state: 'configured', enabled: false }; return; }
    transport = openTransport();
    await options.onKey?.();
    await synchronize();
    if (closed || epoch !== generation || acceptance || authenticationStopped || connectRetry) return;
    feed = createRelayPlusFeed({ client: account.client, now: options.now, loadCursor: () => cursor === null ? null : JSON.parse(cursor),
      async wait(ms, _, { signal }) {
        feedWaitUntil = clock() + ms;
        try { await wait(ms, signal); } finally { feedWaitUntil = null; }
      },
      onFailure(error) {
        if (epoch !== generation || closed) return;
        if (scheduleReconnect(error, epoch)) retryingFeed = true;
        else onError(error);
      },
      saveCursor: value => save(`cursor-${binding}.json`, value),
      applyPage: async (_changes, { signal }) => {
        await synchronize();
        if (!signal.aborted) { retryFailures = 0; retryingFeed = false; }
      },
      rebuild: async (bootstrap, { signal }) => {
        // The recovery snapshot includes every page, including collections absent from retained changes.
        let after = bootstrap.after;
        const requested = new Set();
        while (after) {
          if (requested.has(after)) throw new CoreError(502, 'invalid_response', 'The recovery bootstrap cursor did not advance.');
          requested.add(after);
          after = (await account.client.request(`/v1/bootstrap?after=${encodeURIComponent(after)}`, { signal })).after;
        }
        for (const route of ['/v1/datasets', '/v1/relay/inbox', '/v1/relay/outbox']) {
          after = null;
          do {
            const page = await account.client.request(`${route}?limit=1000${after ? `&after=${encodeURIComponent(after)}` : ''}`, { signal });
            if (page.after && page.after === after) throw new CoreError(502, 'invalid_response', 'The recovery listing cursor did not advance.');
            after = page.after;
          } while (after);
        }
        await synchronize();
      }, onState });
    feed.start().catch(error => {
      if (epoch !== generation || closed) return;
      if (durableFileFailure(error) && scheduleReconnect(error, epoch, true)) retryingFeed = true;
      else onError(error);
    });
  }
  function publicApproval(value, current = approval) {
    const safe = { state: value.state, expiresAt: value.expiresAt ?? null, outcome: value.outcome ?? null, stored: value.stored === true };
    if (current?.offline) safe.offline = true;
    if (typeof value.code === 'string') safe.code = value.code;
    if (value.remote === true || value.remote === false) safe.remote = value.remote;
    return safe;
  }
  async function finishApproval(current, epochAtStart) {
    if (current.finishing) return current.finishing;
    current.finishing = (async () => {
      const wrote = await current.requester.accept(key => current.keys.saveAccount(key));
      if (!wrote) return publicApproval(current.requester.view());
      const code = current.code;
      let consumed = false;
      for (let attempt = 0; attempt < 3 && !consumed; attempt += 1) {
        try { consumed = await current.requester.consume(); }
        catch (error) {
          if (error?.status === 404) { consumed = true; break; }
          if (error.code === 'acceptance_required' || error.status === 401) { onError(error); break; }
          if (attempt === 2) break;
          await wait(Math.max(2000, (error?.retryAfter ?? 1) * 1000));
        }
      }
      if (generation === epochAtStart && !closed && !acceptance) await serialize(connect);
      return { ...state, stored: true, ...(code ? { code } : {}) };
    })();
    try { return await current.finishing; }
    catch (error) { current.finishing = null; throw error; }
  }
  // A network failure or a server fault retries the same step with the same values while the request is live.
  function retryable(error) { return !error?.status || error.status >= 500; }
  function watchApproval(current, epochAtStart) {
    current.task = (async () => {
      let failures = 0;
      while (approval === current && generation === epochAtStart && !closed) {
        let step;
        try { step = await current.requester.inspect(); failures = 0; current.offline = false; }
        catch (error) {
          if ((!retryable(error) && error.status !== 429) || approval !== current || generation !== epochAtStart) throw error;
          failures += 1;
          current.offline = true;
          const backoff = error.status === 429 ? Math.max(2000, (error.retryAfter ?? 2) * 1000)
            : Math.min(30_000, 2000 * 2 ** Math.min(failures, 4));
          const remaining = Math.max(0, (current.requester.view().expiresAt ?? (Date.now() + backoff)) - (options.now ?? Date.now)());
          try { await wait(Math.min(backoff, remaining), current.controller.signal); } catch { return; }
          continue;
        }
        if (approval !== current || generation !== epochAtStart) return;
        if (step.code) current.code = step.code;
        if (step.state === 'approval-approved' || step.outcome === 'approved') {
          await finishApproval(current, epochAtStart);
          return;
        }
        if (['approval-ended', 'approval-inactive'].includes(step.state) || ['expired', 'rejected', 'cancelled', 'consumed', 'ended', 'forgotten', 'conflict'].includes(step.outcome)) return;
      }
    })().catch(error => {
      if (approval === current && generation === epochAtStart && !closed && !current.controller.signal.aborted) onError(error);
    });
  }
  async function cancelApproval() {
    const current = approval;
    if (!current) return { state: 'approval-inactive', remote: false, stored: false };
    approval = null;
    current.controller.abort();
    const result = await current.requester.cancel();
    return { state: 'approval-ended', outcome: 'cancelled', remote: result.remote === true, stored: current.requester.stored === true };
  }
  async function checkAcceptance() {
    if (acceptanceCheck) return acceptanceCheck;
    acceptanceCheck = performAcceptanceCheck().finally(() => { acceptanceCheck = null; });
    return acceptanceCheck;
  }
  async function performAcceptanceCheck() {
    if (!acceptance) return { state: state.state, resumed: state.state !== 'acceptance-required' };
    const blocked = acceptance;
    const epoch = generation;
    const current = () => acceptance === blocked && generation === epoch && !closed;
    const remaining = () => Math.max(blocked.nextCheck, serverWaitUntil() ?? 0) - clock();
    const waiting = ms => ({ ...state, resumed: false, retryAfter: Math.ceil(ms / 1000) });
    const delay = remaining();
    if (delay > 0) return waiting(delay);
    const saved = await account.credentials();
    if (!current() || !saved || saved.account_id !== blocked.accountId) return { state: 'acceptance-required', resumed: false, stopped: true };
    try {
      const me = await account.client.request('/v1/me');
      if (!current() || me?.accountId !== blocked.accountId) return { state: 'acceptance-required', resumed: false, stopped: true };
      blocked.nextCheck = clock() + 2000;
      const requirements = await account.client.request('/v1/legal/requirements');
      const present = new Set((requirements.policies ?? []).map(item => item.id));
      if (!current()) return { state: state.state, resumed: false, stopped: true };
      if (blocked.ids.some(id => present.has(id))) {
        blocked.failures = 0;
        return { state: 'acceptance-required', resumed: false, policies: blocked.policies };
      }
      const bootstrap = await account.client.request('/v1/bootstrap');
      if (!current() || bootstrap?.accountId && bootstrap.accountId !== blocked.accountId) return { state: 'acceptance-required', resumed: false, stopped: true };
    } catch (error) {
      if (!current()) return { state: state.state, resumed: false, stopped: true };
      const now = clock();
      const policy = syncRetryPolicy(error, blocked.failures, now);
      if (policy) {
        blocked.failures++;
        blocked.nextCheck = now + policy.delay;
      } else if (error.code === 'acceptance_required') {
        const next = classifyRelayFailure(error);
        if (next.policies.length) holdAcceptance(next);
        acceptance.failures = 0;
        acceptance.nextCheck = now + 2000;
        return waiting(2000);
      } else if (error.code !== 'relay_retry_pending') throw error;
      return waiting(Math.max(0, remaining()));
    }
    acceptance = null;
    await serialize(connect);
    if (approval && !approval.requester.stored) { approval.keys = keys; watchApproval(approval, generation); }
    return { state: state.state, resumed: true };
  }
  function resumeAcceptance() {
    if (acceptanceWatch) return acceptanceWatch;
    const watchGeneration = generation;
    const controller = new AbortController();
    acceptanceWatch = (async () => {
      while (!controller.signal.aborted && watchGeneration === generation && acceptance) {
        let outcome;
        try { outcome = await checkAcceptance(); }
        catch (error) { onError(error); break; }
        if (outcome.resumed || outcome.stopped) break;
        try { await wait(Math.max(2000, (outcome.retryAfter ?? 0) * 1000), controller.signal); }
        catch { break; }
      }
    })().finally(() => { if (acceptanceWatch?.generation === watchGeneration) acceptanceWatch = null; });
    acceptanceWatch.abort = () => controller.abort();
    acceptanceWatch.generation = watchGeneration;
    return acceptanceWatch;
  }
  // A protected call that Quantum refuses for consent or authentication moves the runtime into that state.
  async function control(input, queued = false, requestGeneration = generation) {
    try { return await controlAction(input, queued, requestGeneration); }
    catch (error) {
      if (error.code !== 'relay_retry_pending' && ['inbox', 'outbox', 'publish', 'delivered', 'read'].includes(input?.action)) scheduleReconnect(error, requestGeneration);
      if (error?.name === 'RelayPlusError' && input?.action !== 'status') {
        const classified = classifyRelayFailure(error);
        if (classified?.state === 'acceptance-required' || classified?.state === 'authentication-required') onError(error);
        const details = classified?.state === 'acceptance-required' ? { policies: classified.policies }
          : classified?.reason ? { reason: classified.reason } : {};
        throw new CoreError(error.status, error.code, 'The account request could not be completed.', details,
          error.retryAfter == null ? null : new Date(error.retryUntil ?? clock() + error.retryAfter * 1000).toISOString());
      }
      throw error;
    }
  }
  async function controlAction(input, queued, requestGeneration) {
    if (closed) throw new CoreError(503, 'service_unavailable', 'Relay+ is closed.');
    if (input.action === 'status') {
      const epoch = generation;
      if (serverWaitUntil() !== null || connectRetry?.storage) return { ...state, sync: state, lastSync, keyReady: keys?.ready === true, signInPending: Boolean(pending) };
      try {
        const current = await account.status();
        if (epoch !== generation || closed) return { ...state, sync: state, lastSync, signInPending: Boolean(pending) };
        if (current.state === 'acceptance-required') holdAcceptance(current);
        if (current.state === 'authentication-required') onState(current);
        if (['ready', 'read-only'].includes(current.state) && connectRetry && !connectRetry.storage) {
          await retryConnect();
          if (epoch !== generation || closed) return { ...state, sync: state, lastSync, signInPending: Boolean(pending) };
        }
        const showPages = current.state === 'acceptance-required' || state.state === 'key-required';
        return { ...current, ...(showPages ? { pages: pages() } : {}), sync: state, lastSync,
          keyReady: keys?.ready === true, signInPending: Boolean(pending) };
      } catch (error) {
        if (durableFileFailure(error)) throw error;
        if (error.code !== 'relay_retry_pending' && epoch === generation && !closed && !scheduleReconnect(error, epoch)) onError(error);
        return { ...state, sync: state, lastSync, signInPending: Boolean(pending) };
      }
    }
    if (input.action === 'check-acceptance') return checkAcceptance();
    if (input.action === 'cancel-sign-in') {
      const matches = input.attemptId && !changingAccount && (pending
        ? pending.attemptId === input.attemptId : await account.ownsSavedAccount(input.attemptId));
      if (!matches || generation !== requestGeneration || closed) {
        return { state: 'sign-in-inactive' };
      }
      const cancellation = pending ? pending.cancel() : true;
      pending = null;
      changingAccount = true;
      const epoch = ++generation;
      stopConnectRetry();
      return serialize(async () => {
        if (await cancellation) { controlRetryUntil = 0; return signOut(); }
        if (epoch === generation && !closed) await reconnectAfterSignIn();
        return { state: 'sign-in-cancelled' };
      }).finally(() => { if (generation === epoch) changingAccount = false; });
    }
    if (input.action === 'cancel-approval') return cancelApproval();
    if (input.action === 'sign-in') {
      if (requestGeneration !== generation) throw new CoreError(409, 'operation_cancelled', 'The account operation was cancelled.');
      await cancelApproval();
      controlRetryUntil = Math.max(controlRetryUntil, feedWaitUntil ?? 0);
      await feed?.stop();
      let current;
      try { current = await account.beginSignIn(); }
      catch (error) {
        if (requestGeneration === generation && !closed && signedInAccount && !authenticationStopped && !acceptance) await reconnectAfterSignIn();
        throw error;
      }
      if (requestGeneration !== generation || closed) { current.abandon(); throw new CoreError(409, 'operation_cancelled', 'The account operation was cancelled.'); }
      pending = current;
      // The listener stays up until the callback, cancel or timeout settles. Status reports that wait.
      const epoch = generation;
      const active = () => pending === current && epoch === generation && !closed;
      current.complete.then(() => {
        if (!active()) return;
        pending = null;
        return serialize(() => {
          if (epoch !== generation || closed) return;
          acceptance = null;
          return reconnectAfterSignIn();
        });
      }, error => {
        if (!active()) return;
        if (error.code === 'sign_in_cancelled' && error.fields.signedOut) {
          return serialize(() => { if (active()) return signOut(); });
        }
        if (!signedInAccount) { onError(error); return; }
        return serialize(() => { if (active() && !acceptance && !authenticationStopped) return reconnectAfterSignIn(); });
      }).catch(error => { if (epoch === generation && !closed) onError(error); })
        .finally(() => { if (pending === current) pending = null; });
      return { state: 'sign-in-pending', attemptId: current.attemptId, url: current.url };
    }
    if (input.action === 'sign-out') return signOut();
    if (input.action === 'approve') throw new CoreError(422, 'approval_retired', 'Approval from this app is no longer available.');
    // Protected sync and approval stay paused. Status, sign-out and the legal check are handled above.
    if (acceptance) return { ...state };
    if (authenticationStopped) throw new CoreError(401, 'sign_in_required', 'Sign in to continue.');
    if (!keys) {
      if (queued) await connect();
      else await serialize(connect);
    }
    if (!keys) throw new CoreError(401, 'sign_in_required', 'Sign in before managing Relay+ keys.');
    if (input.action === 'create-key') { await keys.createMindKey(); await connect(); return { ...state }; }
    if (input.action === 'refresh-keys') {
      await keys.refresh();
      state = required();
      return { ...state };
    }
    if (input.action === 'unlock' || input.action === 'recover' || input.action === 'vault') {
      const epoch = generation, currentKeys = keys;
      const current = () => epoch === generation && !closed && keys === currentKeys && !acceptance;
      const settings = { commit, current };
      if (input.action === 'vault') {
        const stopped = await useVault(input, currentKeys, settings);
        if (stopped) { state = required(currentKeys); return { ...state, ...stopped }; }
      } else if (input.action === 'unlock') await currentKeys.unlockPassword(input.password, settings);
      else await currentKeys.recover(input.phrase, settings);
      if (!current()) throw new CoreError(409, 'operation_cancelled', 'The account operation was cancelled.');
      await serialize(connect);
      return { ...state, stored: true };
    }
    if (input.action === 'request-approval') {
      if (approvalStart) return approvalStart;
      approvalStart = startApproval().finally(() => { approvalStart = null; });
      return approvalStart;
    }
    if (input.action === 'inspect') {
      if (!approval) return { state: 'approval-inactive', stored: false };
      const current = approval;
      if (current.requester.stored) return { ...state, stored: true, ...(current.code ? { code: current.code } : {}) };
      const value = await current.requester.inspect();
      if (value.code) current.code = value.code;
      if (value.outcome === 'approved') return finishApproval(current, generation);
      return publicApproval(value, current);
    }
    if (input.action === 'accept') {
      if (!approval) return { state: 'approval-inactive', stored: false };
      return finishApproval(approval, generation);
    }
    if (input.action === 'inbox' || input.action === 'outbox') return account.messages[input.action]({ after: input.after, limit: input.limit });
    if (input.action === 'delivered' || input.action === 'read') return account.messages[input.action](input.messageId);
    if (input.action === 'publish') return account.messages.publish(input.deviceId, Buffer.from(input.ciphertext, 'base64'), input.messageId);
    throw new CoreError(422, 'invalid_body', 'The Relay+ action is not valid.');
  }
  async function signOut() {
    await cancelApproval();
    acceptanceWatch?.abort?.();
    acceptance = null;
    pending?.abandon(); pending = null;
    await disconnect();
    const result = await account.signOut();
    stopConnectRetry();
    signedInAccount = null;
    state = { state: 'signed-out' };
    return result;
  }
  async function startApproval() {
    const existing = approval?.requester.view();
    if (existing && !['approval-ended', 'approval-inactive'].includes(existing.state)) return publicApproval(existing);
    const now = options.now ?? Date.now;
    if (now() < approvalRetryAt) return { state: 'key-required', outcome: 'rate-limited', retryAfter: Math.ceil((approvalRetryAt - now()) / 1000) };
    const epochAtStart = generation;
    const controller = new AbortController();
    const requester = createApprovalRequester({ client: account.client, accountId: signedInAccount, now: options.now ?? Date.now,
      lock: commit, wait: (ms, signal) => wait(ms, signal), platform: options.platform, signal: controller.signal,
      current: () => generation === epochAtStart && approval?.requester === requester && !closed && !acceptance });
    const current = { requester, controller, keys };
    approval = current;
    const started = await requester.start();
    if (approval !== current || generation !== epochAtStart || closed) return { state: 'approval-ended', outcome: 'cancelled', stored: false };
    if (['approval-unavailable', 'approval-limit', 'rate-limited'].includes(started.outcome)) {
      if (started.outcome === 'rate-limited') approvalRetryAt = now() + Math.max(2, started.retryAfter ?? 2) * 1000;
      approval = null;
      state = { ...required(keys, { approval: false }), outcome: started.outcome };
      return { ...state, retryAfter: started.retryAfter ?? null };
    }
    if (!['approval-ended', 'approval-inactive'].includes(started.state)) watchApproval(approval, epochAtStart);
    return publicApproval(started);
  }
  try { await connect(); }
  catch (error) {
    if (durableFileFailure(error)) {
      closed = true;
      stopConnectRetry();
      await disconnect();
      throw error;
    }
    onError(error);
  }
  const direct = new Set(['status', 'inspect', 'accept', 'cancel-approval', 'cancel-sign-in', 'check-acceptance', 'request-approval', 'unlock', 'recover', 'vault', 'refresh-keys']);
  return { control: input => {
    if (['sign-in', 'sign-out'].includes(input?.action)) {
      generation += 1;
      controlRetryUntil = input.action === 'sign-out' ? 0 : serverWaitUntil() ?? 0;
      stopConnectRetry();
      retryFailures = 0;
      retryingFeed = false;
      const previous = pending?.abandon();
      pending = null;
      changingAccount = true;
      const epoch = generation;
      return serialize(async () => {
        await previous;
        return control(input, true, epoch);
      }).finally(() => {
        if (generation === epoch) changingAccount = false;
      });
    }
    const epoch = generation;
    return direct.has(input?.action) ? control(input, false, epoch) : serialize(() => control(input, true, epoch));
  },
    keyProvider: id => keys?.keyProvider(id) ?? null,
    encryption: () => keys?.encryption, ready: () => !closed && keys?.ready === true,
    wake: () => {
      if (connectRetry) { retryConnect(); return; }
      const epoch = generation;
      synchronize().catch(error => { if (epoch === generation && !scheduleReconnect(error, epoch)) onError(error); });
    }, resumeAcceptance,
    async close() { closed = true; generation += 1; stopConnectRetry(); acceptanceWatch?.abort?.(); await pending?.abandon(); await cancelApproval().catch(() => {}); await vault.close(); await serialize(disconnect); } };
}
