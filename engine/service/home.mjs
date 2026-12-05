import { createServer as createHttpServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { CoreError } from './identity.mjs';

const LIFETIME_MS = 43200000;
const POLL_MS = 15000;
const HOME_CLOSE_MS = 1000;

export function eligibleAddresses(interfaces = networkInterfaces()) {
  const rows = flatten(interfaces).filter((item) => item.internal !== true && isPrivate(item.address) && !String(item.address).includes(':'));
  rows.sort((left, right) => left.name.localeCompare(right.name) || left.address.localeCompare(right.address, 'en'));
  return rows.map((item) => ({ name: item.name, address: item.address, netmask: item.netmask }));
}

export async function openHome(context, input = {}) {
  await closeHome(context, { reason: context.grant ? 'replaced' : null, quiet: !context.grant });
  context.grant = null;
  const available = eligibleAddresses(context.interfaces?.() ?? networkInterfaces());
  const selected = selectAddresses(available, input.addresses);
  const opened = [];
  try {
    for (const address of selected) opened.push(await bindAddress(context, address));
  } catch (error) {
    await closeAll(opened);
    if (error instanceof CoreError) throw error;
    throw new CoreError(503, 'listener_unavailable', 'A home listener could not be opened.');
  }
  const openedAt = new Date(context.now()).toISOString();
  const expiresAt = new Date(context.now() + LIFETIME_MS).toISOString();
  const grant = {
    enabled: true,
    openedAt,
    expiresAt,
    listeners: opened,
    tokens: new Set(),
    phoneCount: 0,
    addresses: opened.map((listener) => ({ origin: `http://${listener.address}:${listener.port}` })),
  };
  context.grant = grant;
  arm(context, grant);
  emit(context, 'opened');
  return status(context);
}

export async function closeHome(context, options = {}) {
  const grant = context.grant;
  if (!grant) return status(context);
  grant.enabled = false;
  if (grant.expiry) clearTimeout(grant.expiry);
  if (grant.poll) clearTimeout(grant.poll);
  grant.expiry = null;
  grant.poll = null;
  context.grant = null;
  try {
    if (options.quiet !== true) emit(context, options.reason ?? 'closed');
  } finally {
    for (const token of grant.tokens) context.credentials?.revoke(token);
    grant.tokens.clear();
    await closeAll(grant.listeners ?? []);
    grant.listeners = [];
  }
  return status(context);
}

export function status(context) {
  const grant = context.grant;
  if (grant?.enabled && (context.now() >= Date.parse(grant.expiresAt) || !interfacesMatch(context, grant))) {
    const reason = context.now() >= Date.parse(grant.expiresAt) ? 'expired' : 'closed';
    void closeHome(context, { reason });
    return { enabled: false, openedAt: null, expiresAt: null, addresses: [], remainingSeconds: 0, phoneCount: 0 };
  }
  if (!grant?.enabled) return { enabled: false, openedAt: null, expiresAt: null, addresses: [], remainingSeconds: 0, phoneCount: 0 };
  let phoneCount = 0;
  for (const token of grant.tokens) {
    try {
      if (context.credentials.verify(token).audience === 'phone') phoneCount += 1;
    } catch (error) {
      if (error.code !== 'invalid_session') throw error;
      grant.tokens.delete(token);
    }
  }
  const remaining = Math.max(0, Math.ceil((Date.parse(grant.expiresAt) - context.now()) / 1000));
  return {
    enabled: true,
    openedAt: grant.openedAt,
    expiresAt: grant.expiresAt,
    addresses: grant.addresses.map((item) => ({ origin: item.origin })),
    remainingSeconds: remaining,
    phoneCount,
  };
}

export async function pollHome(context) {
  const grant = context.grant;
  if (!grant?.enabled) return status(context);
  if (!interfacesMatch(context, grant)) return closeHome(context, { reason: 'closed' });
  return notifyPhoneCount(context);
}

function notifyPhoneCount(context) {
  const view = status(context);
  if (view.enabled && context.grant.phoneCount !== view.phoneCount) {
    context.grant.phoneCount = view.phoneCount;
    emit(context, 'phones-changed');
  }
  return view;
}

function interfacesMatch(context, grant) {
  const current = new Map(eligibleAddresses(context.interfaces?.() ?? networkInterfaces()).map((item) => [item.address, item.netmask]));
  return (grant.listeners ?? []).every((listener) => current.get(listener.address) === listener.netmask);
}

function selectAddresses(available, requested) {
  if (requested == null) {
    if (available.length === 0) throw new CoreError(422, 'invalid_home_address', 'No private network address is available.');
    return [available[0]];
  }
  if (!Array.isArray(requested) || requested.length === 0) throw new CoreError(422, 'invalid_home_address', 'The home address list is not valid.');
  if (new Set(requested).size !== requested.length) throw new CoreError(422, 'invalid_home_address', 'A home address is repeated.');
  return requested.map((address) => {
    const found = available.find((item) => item.address === address);
    if (!found) throw new CoreError(422, 'invalid_home_address', 'The home address is not a current private interface.');
    return found;
  });
}

async function bindAddress(context, address) {
  if (context.listen) return context.listen(address);
  const sockets = new Set();
  const responses = new Set();
  const server = createHttpServer((req, res) => {
    responses.add(res);
    res.on('close', () => responses.delete(res));
    if (context.serve) {
      context.serve(req, res);
      return;
    }
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('The home listener is not attached.');
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, address.address, () => resolve());
  });
  server.unref();
  const bound = server.address();
  return {
    address: address.address,
    netmask: address.netmask,
    port: bound.port,
    close: () => closeListener(server, sockets, responses),
  };
}

function closeListener(server, sockets, responses) {
  endHomeStreams(responses, sockets);
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      for (const socket of sockets) socket.destroy();
      server.close();
      finish();
    }, HOME_CLOSE_MS);
    timer.unref?.();
    server.close(() => finish());
  });
}

function endHomeStreams(responses, sockets) {
  const active = new Set();
  for (const response of responses) {
    try {
      const socket = response.socket;
      if (socket) active.add(socket);
      if (!response.writableEnded) response.end(() => socket?.end());
    } catch { /* The response is already finished. */ }
  }
  for (const socket of sockets) {
    if (active.has(socket)) continue;
    try { socket.end(); } catch { /* The socket is already finished. */ }
  }
}

function arm(context, grant) {
  const expiry = setTimeout(() => {
    if (context.grant === grant) void closeHome(context, { reason: 'expired' });
  }, Math.max(0, Date.parse(grant.expiresAt) - context.now()));
  expiry.unref?.();
  grant.expiry = expiry;
  schedulePoll(context, grant);
}

function schedulePoll(context, grant) {
  const poll = setTimeout(() => {
    if (context.grant !== grant) return;
    pollHome(context).catch(() => {});
    if (context.grant === grant) schedulePoll(context, grant);
  }, POLL_MS);
  poll.unref?.();
  grant.poll = poll;
}

function emit(context, reason) {
  context.bus?.emit({ name: 'home.changed', data: { home: status(context), reason } });
}

function flatten(interfaces) {
  if (Array.isArray(interfaces)) return interfaces;
  const rows = [];
  for (const [name, entries] of Object.entries(interfaces ?? {})) {
    for (const entry of entries ?? []) rows.push({ name, ...entry });
  }
  return rows;
}

function isPrivate(address) {
  const parts = String(address ?? '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  if (parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

async function closeAll(listeners) {
  for (const listener of listeners) {
    try { await listener.close(); } catch { /* The listener is already gone. */ }
  }
}
