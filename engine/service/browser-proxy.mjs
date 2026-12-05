// The connections of the agents' hidden browser (decision 12 addition, QA finding 5). Edge is started with this small proxy on loopback as its
// only way out: it resolves every name itself, refuses an address that is not this computer's own or public, and connects to the very address
// it checked. A check made apart from the connection (a lookup before the request) can be answered one way and the connection another way
// (a name that gives a public address to the check and a private one to Edge); here there is one lookup and the connection is made to its answer.
import http from 'node:http';
import net, { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

export class AddressRefused extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const PRIVATE_V4 = [[10, 0, 0, 0, 8], [172, 16, 0, 0, 12], [192, 168, 0, 0, 16], [169, 254, 0, 0, 16], [100, 64, 0, 0, 10], [0, 0, 0, 0, 8], [192, 0, 0, 0, 24], [198, 18, 0, 0, 15], [224, 0, 0, 0, 4], [240, 0, 0, 0, 4]];
const v4 = text => text.split('.').map(Number);
const inV4 = (parts, [a, b, c, d, bits]) => {
  const left = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0, right = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (left & mask) === (right & mask);
};

// The eight 16-bit groups of an address `isIP` calls IPv6: a zone (after %) is left out, a last part in dotted form is two groups.
function groups6(address) {
  let text = address.toLowerCase().split('%')[0];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const parts = v4(dotted[1]);
    text = `${text.slice(0, -dotted[1].length)}${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`;
  }
  const [head, tail] = text.split('::').map(side => side ? side.split(':').map(group => parseInt(group, 16)) : []);
  const groups = tail === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
  return groups.length === 8 && groups.every(group => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}
const v4Of = (high, low) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

// An IPv6 address is classified by the address it reaches (QA2-C finding 1): mapped (::ffff:a.b.c.d, also written ::ffff:c0a8:101)
// and compatible (::a.b.c.d) addresses are this computer's way to an IPv4 address, so they take that address's kind. An address a
// translator or a tunnel carries to an IPv4 address elsewhere (NAT64 64:ff9b::/96, the translated ::ffff:0:a.b.c.d, 6to4 2002::/16)
// is public only when that IPv4 address is. Unspecified, unique-local, link-local, site-local, local-use NAT64 and multicast are private.
function kind6(address) {
  const g = groups6(address);
  if (!g) return 'private';
  const zero = (from, to) => g.slice(from, to).every(group => group === 0);
  const carried = kind => kind === 'public' ? 'public' : 'private';
  if (zero(0, 8)) return 'private';
  if (zero(0, 7) && g[7] === 1) return 'loopback';
  if (zero(0, 5) && g[5] === 0xffff) return addressKind(v4Of(g[6], g[7]));
  if (zero(0, 6)) return addressKind(v4Of(g[6], g[7]));
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return carried(addressKind(v4Of(g[6], g[7])));
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return carried(addressKind(v4Of(g[6], g[7])));
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return 'private';
  if (g[0] === 0x2002) return carried(addressKind(v4Of(g[1], g[2])));
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00) return 'private';
  return 'public';
}

// 'loopback' (this computer), 'public', or 'private' (any other network the computer is on).
export function addressKind(address) {
  const kind = isIP(address);
  if (kind === 4) {
    const parts = v4(address);
    if (parts[0] === 127) return 'loopback';
    return PRIVATE_V4.some(range => inV4(parts, range)) ? 'private' : 'public';
  }
  if (kind === 6) return kind6(address);
  return 'private';
}

export const systemResolve = host => lookup(host, { all: true });

// The one address a connection to `host` may be made to, or a refusal. A name of this computer (`localhost`, `*.localhost`) resolves only to
// loopback; an address literal may be loopback or public; any other name must resolve only to public addresses.
export async function connectTarget(host, { resolve = systemResolve } = {}) {
  const bare = host.startsWith('[') ? host.slice(1, -1) : host;
  if (isIP(bare)) {
    if (addressKind(bare) === 'private') throw new AddressRefused('address_refused', 'Only this computer and public pages are opened.');
    return bare;
  }
  const local = bare === 'localhost' || bare.endsWith('.localhost');
  let found;
  try { found = await resolve(bare); } catch { throw new AddressRefused('address_unreachable', 'The address does not resolve.'); }
  const want = local ? 'loopback' : 'public';
  if (!found?.length || found.some(item => addressKind(item.address) !== want)) throw new AddressRefused('address_refused', 'Only this computer and public pages are opened.');
  return found[0].address;
}

function split(authority) {
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(authority);
  return match ? { host: match[1], port: match[2] ? Number(match[2]) : null } : null;
}

const CRLF = String.fromCharCode(13, 10);
const refuse = (socket, status, text) => socket.end(`HTTP/1.1 ${status} ${text}${CRLF}Connection: close${CRLF}Content-Length: 0${CRLF}${CRLF}`);

// The proxy: plain http requests and CONNECT tunnels (https), each to the address `connectTarget` approved. Returns { port, close }.
export async function startProxy({ resolve = systemResolve } = {}) {
  const sockets = new Set();
  const server = http.createServer(async (request, response) => {
    let url;
    try { url = new URL(request.url); } catch { response.writeHead(400).end(); return; }
    if (url.protocol !== 'http:') { response.writeHead(400).end(); return; }
    let address;
    try { address = await connectTarget(url.hostname, { resolve }); } catch (error) { response.writeHead(error.code === 'address_unreachable' ? 502 : 403).end(); return; }
    const headers = { ...request.headers, host: url.host };
    delete headers['proxy-connection']; delete headers['proxy-authorization'];
    const upstream = http.request({ host: address, port: Number(url.port) || 80, method: request.method, path: `${url.pathname}${url.search}`, headers, agent: false }, answer => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    request.pipe(upstream);
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {}); });
  server.on('connect', async (request, client, head) => {
    const target = split(request.url);
    if (!target) { refuse(client, 400, 'Bad Request'); return; }
    let address;
    try { address = await connectTarget(target.host, { resolve }); } catch (error) { refuse(client, error.code === 'address_unreachable' ? 502 : 403, error.code === 'address_unreachable' ? 'Bad Gateway' : 'Forbidden'); return; }
    const upstream = net.connect(target.port ?? 443, address, () => {
      client.write(`HTTP/1.1 200 Connection Established${CRLF}${CRLF}`);
      if (head?.length) upstream.write(head);
      upstream.pipe(client); client.pipe(upstream);
    });
    // The two ends live and die together, and the proxy lets go of both when it closes: a tunnel left open would keep the process alive.
    sockets.add(upstream);
    const end = () => { upstream.destroy(); client.destroy(); sockets.delete(upstream); };
    upstream.on('error', end); upstream.on('close', end); client.on('error', end); client.on('close', end);
  });
  await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListen); });
  return {
    port: server.address().port,
    close: () => new Promise(done => { for (const socket of sockets) socket.destroy(); server.close(() => done()); }),
  };
}
