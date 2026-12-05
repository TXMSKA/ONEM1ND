import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { createRelayPlusAccount } from '../../engine/relay-plus/account.mjs';

export function assertStageOrigin(value) {
  const url = new URL(value);
  assert.ok(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/', 'Expected a loopback stage origin');
}

export function putPasswordEnvelope(browser, envelope) {
  return browser.request('/v1/keys/password', envelope, { method: 'PUT', headers: { 'If-None-Match': '*' } });
}

export async function authorizeStageSignIn(quantum, browser, url, onCallbackPort) {
  assertStageOrigin(quantum.base);
  const navigation = new URL(url);
  assert.equal(navigation.origin, quantum.base);
  assert.equal(navigation.pathname, '/authorize/');
  const authorize = {};
  for (const name of ['appId', 'computerId', 'deviceName', 'redirectUri', 'codeChallenge']) authorize[name] = navigation.searchParams.get(name);
  authorize.codeChallengeMethod = 'S256';
  const callback = new URL(authorize.redirectUri);
  assertStageOrigin(callback.origin);
  assert.ok(callback.port && callback.pathname === '/callback' && !callback.username && !callback.password);
  quantum.trackCallback(callback.href);
  onCallbackPort?.(Number(callback.port));
  const authorized = await browser.request('/v1/oauth/authorize', authorize);
  assert.equal(authorized.status, 200, 'Real site authorization must permit the normal PKCE journey');
  callback.searchParams.set('state', navigation.searchParams.get('state'));
  callback.searchParams.set('code', (await authorized.json()).code);
  assert.equal((await fetch(callback, { redirect: 'error', signal: AbortSignal.timeout(10_000) })).status, 200);
}

export async function integrationAccessToken(quantum) {
  assertStageOrigin(quantum.base);
  const primary = await quantum.register(quantum.emails[0]);
  await quantum.grant(primary.email);
  const key = randomBytes(32);
  try {
    const envelope = await quantum.siteCrypto.makePasswordEnvelope(key, randomBytes(20).toString('base64url'), primary.accountId);
    assert.equal((await putPasswordEnvelope(primary.browser, envelope)).status, 200);
  } finally {
    key.fill(0);
  }
  const account = createRelayPlusAccount({
    localDirectory: path.join(quantum.root, 'integration', 'service'),
    accountKeyStoreFile: path.join(quantum.root, 'integration', 'cosmic-keys.json'),
    computerId: 'INTEGRATION', deviceName: 'INTEGRATION', baseUrl: quantum.base, siteUrl: quantum.base,
  });
  await account.signIn({ openBrowser: url => authorizeStageSignIn(quantum, primary.browser, url) });
  const credentials = await account.credentials();
  assert.ok(credentials?.account_id === primary.accountId && typeof credentials.accessToken === 'string' && credentials.accessToken.length > 0,
    'Expected app credentials for the disposable account');
  return credentials.accessToken;
}
