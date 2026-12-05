// Worker of test/relan-clock-step.test.mjs, run as a child process so a throw inside the runtime's timer ends it the way it would
// end the service. A stayer whose host went away probes a member that started long ago; every answer of that member steps the
// stayer's wall clock back, so the start interval read from the answer has its ends swapped. Before B16 the election then had no
// candidate left and threw in elect() (QA 4f L10, QA 4h C1). Adapted from .tmp/qa4h/h-crash-worker.mjs; everything stays on loopback.
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import path from 'node:path';
import { openRelanListener } from '../engine/relan/http.mjs';
import { createRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster, nextRoster, saveRoster, signerOf } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const TIMERS = { initialMs: 250, announceMs: 60, hostLossMs: 600, tickMs: 20, retryMs: 60, joinPollMs: 60, leaseMs: 60000 };
const STEP_MS = 20;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = line => console.log(`CLOCK ${line}`);
const signer = id => ({ public: id.signPublic, sign: id.sign });
const entry = (machine, id) => ({ machine, key: id.public, sign: id.signPublic });
function fakeIdentity() {
  const signing = signerOf(randomBytes(32));
  return { public: randomBytes(32).toString('base64url'), signPublic: signing.public, sign: signing.sign };
}
async function freePort(type = 'tcp') {
  const socket = type === 'udp' ? createSocket('udp4') : createServer();
  await new Promise(resolve => type === 'udp' ? socket.bind(0, '127.0.0.1', resolve) : socket.listen(0, '127.0.0.1', resolve));
  const found = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return found;
}
const until = async (check, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await sleep(25); } return false; };

const fixtures = [];
async function machine(name, material) {
  const fixture = await makeCoreFixture({ machine: name }); fixtures.push(fixture);
  const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  material ??= await createRelanKey(keyOptions);
  await saveRelanKey(keyOptions, material);
  const identity = await openMemberIdentity(keyOptions);
  const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
  return { name, fixture, keyOptions, identity, origin, material, port: await freePort(), udp: await freePort('udp'), offset: 0 };
}
function start(item) {
  return createRelan({ origin: item.origin, machine: item.name, addresses: ['127.0.0.1'], allowLoopback: true, port: item.port,
    discovery: { port: item.udp, targets: [], broadcast: false }, timers: TIMERS, now: () => Date.now() + item.offset });
}
function announcer(source, target, relanId, everyMs) {
  const udp = createSocket('udp4');
  const packet = Buffer.from(JSON.stringify({ format: 'hivem1nd-relan-v1', relanId, host: source.name, epoch: 1000, port: source.port })); // Compatibility: the ReLAN wire format keeps its identifier.
  const timer = setInterval(() => udp.send(packet, target.udp, '127.0.0.1', () => {}), everyMs);
  return () => { clearInterval(timer); udp.close(); };
}

const HOST = await machine('HOST');
const STAY = await machine('STAY', HOST.material);
const ZED = fakeIdentity();
const first = createRoster({ relanId: HOST.material.relanId, machine: 'HOST', identity: HOST.identity, legacy: false });
const base = nextRoster(first, { members: [entry('HOST', HOST.identity), entry('STAY', STAY.identity), entry('ZED', ZED)] }, signer(HOST.identity));
for (const item of [HOST, STAY]) await saveRoster(item.keyOptions, base);
HOST.runtime = await start(HOST); await HOST.runtime.host();
STAY.runtime = await start(STAY);
const stopHost = announcer(HOST, STAY, base.relanId, 75);
if (!await until(() => STAY.runtime.status().lease?.state === 'current', 10000)) { log('SETUP_FAILED no lease'); process.exit(2); }
// ZED is up, does not host and started long ago; while `stepping`, each of its answers steps STAY's wall clock back.
let stepping = false, steps = 0;
const zedPort = await freePort();
const zed = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, port: zedPort, getKey: () => HOST.material, transport: { listHeads: async () => [] },
  getState: () => { if (stepping) { STAY.offset -= STEP_MS; steps += 1; } return { machine: 'ZED', relanId: HOST.material.relanId, epoch: 1, preferred: false, hosting: false,
    startedAt: Date.now() - 1e9, uptimeMs: 1e9, memberKey: ZED.public, rosterVersion: 0, rosterHost: null, rosterLegacy: false, rosterGenesis: null }; } });
const stopZed = announcer({ name: 'ZED', port: zedPort }, STAY, base.relanId, 300);
await sleep(800);
stopHost(); await HOST.runtime.close(); stepping = true;
log(`ARMED step_ms=${STEP_MS}`);
await sleep(8000);
stepping = false;
const status = STAY.runtime.status();
log(`ALIVE steps=${steps} offset_ms=${STAY.offset} host=${status.host} hosting=${status.hosting}`);
await STAY.runtime.close(); await zed.close(); stopZed();
for (const fixture of fixtures) await dispose(fixture).catch(() => {});
process.exit(0);
