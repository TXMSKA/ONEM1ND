import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { assertLocalStaging } from '../service/paths.mjs';
import { durableFileFailure, readDurableFile, removeDurableFile, retryDurableOperation, writeDurableFile } from '../relan/durable-files.mjs';
import { openHandoffEnvelope } from './account-key.mjs';
import { writeAccountKey } from './cosmic-keys/index.mjs';
import { classifyRelayFailure, createRelayPlusClient, createRelayPlusMessages, DEFAULT_QUANTUM_URL, RelayPlusError } from './client.mjs';

export function createRelayPlusAccount(options) {
  const { localDirectory, computerId, deviceName, now = Date.now } = options;
  if (typeof localDirectory !== 'string' || !path.isAbsolute(localDirectory)) throw new RelayPlusError(422, 'invalid_local_directory');
  const baseUrl = options.baseUrl ?? DEFAULT_QUANTUM_URL;
  const site = new URL(options.siteUrl ?? (new URL(baseUrl).origin === DEFAULT_QUANTUM_URL ? 'https://cosmic.txmska.com' : baseUrl));
  if (site.username || site.password || site.search || site.hash || site.pathname !== '/' ||
      !(site.protocol === 'https:' || site.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(site.hostname))) {
    throw new RelayPlusError(422, 'invalid_account_site_url');
  }
  const directory = path.join(localDirectory, 'relay-plus');
  const file = path.join(directory, 'credentials.json');
  let refreshing = null;
  let stopped = null;
  let generation = 0;
  let signIn = null;
  let signingOut = null, openingAttempt = null;
  let writes = Promise.resolve();
  const serializeWrite = action => {
    const result = writes.then(action);
    writes = result.catch(() => {});
    return result;
  };
  const clientOptions = { baseUrl, fetch: options.fetch, beforeRequest: options.beforeRequest, onRetryAfter: options.onRetryAfter, now };
  const anonymous = createRelayPlusClient(clientOptions);
  const fileOptions = { ...options, privateFile: true, directoryAcl: true };
  const checkStaging = beforeAttempt => retryDurableOperation(
    () => assertLocalStaging(directory, { syncedRoots: options.syncedRoots ?? [], env: process.env }), beforeAttempt);
  async function credentials() {
    const bytes = await readDurableFile(file, fileOptions);
    if (bytes === null) return null;
    const saved = JSON.parse(bytes);
    if (saved.baseUrl !== anonymous.baseUrl || saved.computerId !== computerId) throw new RelayPlusError(409, 'account_binding_mismatch');
    return saved;
  }
  async function save(tokens, current = () => true, committed = () => {}) {
    return serializeWrite(async () => {
      const beforeRename = () => { if (!current()) throw new RelayPlusError(408, 'sign_in_cancelled'); };
      beforeRename();
      await checkStaging(beforeRename);
      // A replacement sign-in can start directly, without first requesting status.
      await readDurableFile(file, fileOptions);
      const saved = { ...tokens, baseUrl: anonymous.baseUrl, computerId, expiresAt: now() + tokens.expiresIn * 1000 };
      await writeDurableFile(file, JSON.stringify(saved), { ...fileOptions, beforeRename, committed });
      stopped = null;
      return saved;
    });
  }
  function authState(saved, reason) {
    return { state: 'authentication-required', reason, accountId: saved?.account_id ?? null, deviceId: saved?.deviceId ?? null };
  }
  function stopAuthentication(error) {
    const classified = classifyRelayFailure(error);
    if (classified?.state !== 'authentication-required') return false;
    stopped = classified.reason;
    return true;
  }
  async function getAccessToken(force = false) {
    const epoch = generation;
    if (stopped === 'device-revoked') throw new RelayPlusError(401, 'unauthorized', {}, null, 'device_revoked');
    if (stopped === 'session-expired') throw new RelayPlusError(401, 'invalid_grant');
    const saved = await credentials();
    if (generation !== epoch) throw new RelayPlusError(409, 'operation_cancelled');
    if (!saved) throw new RelayPlusError(401, 'sign_in_required');
    if (!force && saved.expiresAt > now() + 30_000) return saved.accessToken;
    if (!refreshing) refreshing = (async () => {
      await options.beforeRefresh?.();
      await checkStaging();
      if (generation !== epoch) throw new RelayPlusError(409, 'operation_cancelled');
      const tokens = await anonymous.request('/v1/oauth/token', { method: 'POST', body: {
        grantType: 'refresh_token', refreshToken: saved.refreshToken, appId: 'hivem1nd',
      } });
      return save({ ...tokens, signInAttemptId: saved.signInAttemptId }, () => generation === epoch);
    })().catch(error => {
      if (generation !== epoch) throw new RelayPlusError(409, 'operation_cancelled');
      if (!stopAuthentication(error) && (error.code === 'invalid_grant' || error.status === 401)) stopped = 'session-expired';
      throw error;
    }).finally(() => { refreshing = null; });
    return (await refreshing).accessToken;
  }
  function pages(language = 'en') {
    const spanish = language === 'es';
    return {
      acceptance: new URL(spanish ? 'es/' : '', site).href,
      recovery: new URL(spanish ? 'es/security/' : 'security/', site).href,
    };
  }
  // A protected 401 refreshes once and repeats once. A terminal answer stops later protected traffic.
  async function onUnauthorized(error, final) {
    if (error?.reason === 'device_revoked') { stopped = 'device-revoked'; return false; }
    if (stopped) return false;
    if (final) { stopped = 'session-expired'; return false; }
    await getAccessToken(true);
    return 'retry';
  }
  const client = createRelayPlusClient({ ...clientOptions, getAccessToken: () => getAccessToken(), getGeneration: () => generation, onUnauthorized });
  function signOutSavedAccount() {
    if (!signingOut) signingOut = revokeSavedAccount().finally(() => { signingOut = null; });
    return signingOut;
  }
  async function revokeSavedAccount() {
    generation += 1;
    if (await credentials()) {
      // Device deletion is irreversible for this computerId; sign-out revokes this client's token chain.
      try { await client.request('/v1/oauth/revoke', { method: 'POST' }); }
      catch (error) {
        if (durableFileFailure(error)) throw error;
        // Local sign-out still completes when the remote revocation cannot be delivered.
      }
      await serializeWrite(() => removeDurableFile(file, fileOptions));
      stopped = 'sign_in_required';
    }
    return { state: 'signed-out' };
  }
  async function ownsSavedAccount(attemptId) {
    return Boolean(attemptId) && (await credentials())?.signInAttemptId === attemptId;
  }
  async function beginSignIn({ timeoutMs = 300_000 } = {}) {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(computerId) || typeof deviceName !== 'string' || !deviceName.trim() || deviceName.length > 128 || /[\u0000-\u001f\u007f]/.test(deviceName)) {
      throw new RelayPlusError(422, 'invalid_device');
    }
    if (signingOut) await signingOut;
    if (signIn) await signIn.abandon();
    const attemptId = randomUUID();
    const epoch = ++generation;
    let cancelled = false, saving = false, committed = false, succeeded = false;
    const cancellationError = new RelayPlusError(408, 'sign_in_cancelled');
    const controller = new AbortController();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    // Contract beta.2 echoes an optional desktop state; requiring it refuses callbacks this sign-in did not start.
    const state = randomBytes(32).toString('base64url');
    // A new account's K comes back sealed under this attempt's secret. The secret travels only in the URL fragment.
    const handoffSecret = randomBytes(32);
    async function storeHandoff(envelope, context) {
      let key = null;
      try {
        key = openHandoffEnvelope(envelope, handoffSecret, context);
        await (options.accountKeyStore?.writeAccountKey ?? writeAccountKey)(context.accountId, key,
          { file: options.accountKeyStoreFile, writer: 'hivem1nd', origin: 'hivem1nd' });
      } catch (error) {
        if (durableFileFailure(error)) throw error;
        // Without a usable handoff, the password, approval or phrase path opens the data.
      }
      finally { key?.fill(0); }
    }
    let resolve, reject, claimed = false;
    const complete = new Promise((yes, no) => { resolve = yes; reject = no; });
    const cancellation = complete.then(() => false, error => {
      if (cancelled && error !== cancellationError) throw error;
      return error === cancellationError && committed;
    });
    // The timer and callers that abandon the authorization URL do not await cancellation.
    cancellation.catch(() => {});
    let timer;
    const server = http.createServer(async (req, res) => {
      const callback = new URL(req.url, 'http://127.0.0.1');
      if (req.method !== 'GET' || callback.pathname !== '/callback' || claimed || !/^[A-Za-z0-9_-]{43}$/.test(callback.searchParams.get('code') ?? '')
        || callback.searchParams.get('state') !== state) {
        res.writeHead(400); res.end('Invalid authorization callback.'); return;
      }
      claimed = true;
      try {
        const { keyHandoff, ...tokens } = await anonymous.request('/v1/oauth/token', { method: 'POST', signal: controller.signal, body: {
          grantType: 'authorization_code', code: callback.searchParams.get('code'), codeVerifier: verifier,
          redirectUri, appId: 'hivem1nd', keyHandoff: true,
        } });
        if (keyHandoff) {
          await readDurableFile(file, fileOptions);
          await storeHandoff(keyHandoff, { accountId: tokens.account_id, appId: 'hivem1nd', redirectUri, codeChallenge: challenge, state });
        }
        if (cancelled) throw cancellationError;
        saving = true;
        await save({ ...tokens, signInAttemptId: attemptId }, () => !cancelled && generation === epoch, () => { committed = true; });
        if (cancelled) throw cancellationError;
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('Account connected. You can close this window.');
        succeeded = true;
        resolve({ accountId: tokens.account_id, deviceId: tokens.deviceId });
      } catch (error) {
        res.writeHead(400);
        res.end('Account connection failed.');
        if (cancelled && committed) {
          try { await signOutSavedAccount(); cancellationError.fields.signedOut = true; }
          catch (failure) { reject(failure); return; }
        }
        reject(cancelled ? cancellationError : error);
      }
      finally { clearTimeout(timer); server.close(); handoffSecret.fill(0); }
    });
    openingAttempt = attemptId;
    try { await new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); }); }
    finally { if (openingAttempt === attemptId) openingAttempt = null; }
    const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
    const cancel = () => {
      if (succeeded) return cancelSavedAttempt(attemptId);
      cancelled = true;
      handoffSecret.fill(0);
      controller.abort();
      clearTimeout(timer);
      server.close();
      if (!saving) {
        server.closeAllConnections();
        reject(cancellationError);
      }
      // A dispatched rename can still land. Keep the attempt pending through any compensating sign-out.
      return cancellation;
    };
    // Once the save starts, a passive exit lets it settle without revoking a committed session.
    const abandon = () => saving ? complete.then(() => {}, () => {}) : cancel();
    timer = setTimeout(abandon, timeoutMs);
    timer.unref();
    const url = new URL('/authorize/', site);
    for (const [key, value] of Object.entries({ appId: 'hivem1nd', redirectUri, codeChallenge: challenge, computerId, deviceName, state, keyHandoff: '1' })) url.searchParams.set(key, value);
    url.hash = `keyHandoffSecret=${handoffSecret.toString('base64url')}`;
    const current = { attemptId, url: url.href, complete, cancel, abandon };
    signIn = current;
    complete.finally(() => { if (signIn === current) signIn = null; }).catch(() => {});
    return current;
  }
  async function cancelSavedAttempt(attemptId) {
    if (openingAttempt || signIn && signIn.attemptId !== attemptId) return false;
    const epoch = generation;
    if (!await ownsSavedAccount(attemptId) || epoch !== generation) return false;
    await signOutSavedAccount();
    return true;
  }
  return {
    client, messages: createRelayPlusMessages(client), credentials, beginSignIn, pages, ownsSavedAccount,
    async cancelSignIn(attemptId) {
      if (attemptId && signIn?.attemptId === attemptId) {
        return { state: await signIn.cancel() ? 'signed-out' : 'sign-in-cancelled' };
      }
      return { state: await cancelSavedAttempt(attemptId) ? 'signed-out' : 'sign-in-inactive' };
    },
    async signIn({ openBrowser, ...settings } = {}) {
      const pending = await beginSignIn(settings);
      try { await openBrowser(pending.url); } catch (error) { pending.abandon(); throw error; }
      return pending.complete;
    },
    async assertBound() {
      const epoch = generation;
      const saved = await credentials();
      if (!saved) return null;
      if (stopped) return authState(saved, stopped);
      const account = await client.request('/v1/me');
      if (generation !== epoch) throw new RelayPlusError(409, 'operation_cancelled');
      if (account?.accountId && account.accountId !== saved.account_id) {
        stopped = 'session-expired';
        throw new RelayPlusError(409, 'account_binding_mismatch');
      }
      return saved;
    },
    async status() {
      const epoch = generation;
      const assertCurrent = () => { if (generation !== epoch) throw new RelayPlusError(409, 'operation_cancelled'); };
      const saved = await credentials();
      assertCurrent();
      if (!saved) return { state: 'signed-out' };
      if (stopped) return authState(saved, stopped);
      let account = null, bootstrap = null, usage = null, acceptance = null, blocked = null;
      const take = error => {
        assertCurrent();
        const classified = classifyRelayFailure(error);
        if (!classified) throw error;
        if (classified.state === 'authentication-required') {
          stopped = classified.reason;
          blocked = authState(saved, classified.reason);
          return;
        }
        if (classified.state === 'acceptance-required') { acceptance = classified; return; }
        if (classified.state === 'read-only') return;
        blocked = { state: 'forbidden', code: classified.code, accountId: saved.account_id, deviceId: saved.deviceId };
      };
      try { account = await client.request('/v1/me'); }
      catch (error) { take(error); if (blocked) return blocked; }
      assertCurrent();
      if (account?.accountId && account.accountId !== saved.account_id) {
        stopped = 'session-expired';
        throw new RelayPlusError(409, 'account_binding_mismatch');
      }
      try { bootstrap = await client.request('/v1/bootstrap'); }
      catch (error) { take(error); if (blocked) return { ...blocked, account, accountId: saved.account_id, deviceId: saved.deviceId }; }
      assertCurrent();
      if (bootstrap?.accountId && bootstrap.accountId !== saved.account_id) {
        stopped = 'session-expired';
        throw new RelayPlusError(409, 'account_binding_mismatch');
      }
      try { usage = await client.request('/v1/usage'); }
      catch (error) { take(error); if (blocked && blocked.state !== 'acceptance-required') return { ...blocked, account, accountId: saved.account_id, deviceId: saved.deviceId }; }
      assertCurrent();
      if (!acceptance && (account?.consentRequired === true || bootstrap?.legal?.missing?.some(policy => policy.id !== 'beta'))) {
        const requirements = await client.request('/v1/legal/requirements');
        assertCurrent();
        const policies = (requirements.policies ?? []).filter(policy => policy.id !== 'beta');
        if (policies.length) acceptance = { policies };
      }
      const entitled = bootstrap?.capabilities?.relayPlus === true;
      if (acceptance) return { state: 'acceptance-required', code: 'acceptance_required', policies: acceptance.policies,
        account, devices: account?.devices, plans: account?.plans, deviceId: saved.deviceId, accountId: saved.account_id, entitled, usage: null };
      if (blocked) return blocked;
      return { state: entitled ? 'ready' : 'read-only', account, devices: account?.devices, plans: account?.plans,
        deviceId: saved.deviceId, accountId: saved.account_id, entitled, usage };
    },
    async signOut() {
      if (signIn) await signIn.abandon();
      return signOutSavedAccount();
    },
  };
}
