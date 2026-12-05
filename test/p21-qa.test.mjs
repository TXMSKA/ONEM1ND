// P21 QA round (reports/codex-qa-c.md findings 5 to 12, codex-qa-b.md finding 1): the console, the pages a session served, the sketch offers,
// the tools Lyra takes in one turn.
import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentBrowser, browserOf, closeBrowser, findEdge } from '../engine/service/agent-browser.mjs';
import { callBrowserTool } from '../engine/service/browser-tools.mjs';
import { LYRA_TURN_TOOLS, localToolNames } from '../engine/service/mcp.mjs';
import { readSessions } from '../engine/service/projection.mjs';
import { forgetLoopbackMention, listeningNow, listeningOf, mentionedPorts, noteLoopbackMention, stoppedListening } from '../engine/service/served-ports.mjs';
import { openSketches } from '../gui/app/sketch.mjs';
import { markGone, servedPages } from '../gui/app/served-pages.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

test('a request line of the console is the method, the path without its query and the status; what the page logged stays as written', async (context) => {
  if (!findEdge()) return context.skip('Microsoft Edge is not on this computer.');
  const server = http.createServer((request, response) => {
    if (request.url.startsWith('/plants')) { response.setHeader('content-type', 'application/json'); response.end('[]'); return; }
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Page</title><script>fetch("/plants?token=SECRET&user=tom#frag"); console.log("the page said /x?a=1"); fetch("/missing?key=SECRET")</script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-console-'));
  const browser = await AgentBrowser.launch({ directory, check: async address => address });
  context.after(async () => { await browser.close(); server.close(); await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); });
  await browser.navigate(`http://127.0.0.1:${server.address().port}/`);
  await new Promise(resolve => setTimeout(resolve, 800));
  const lines = browser.consoleLines();
  assert.ok(lines.includes('GET /plants 200'), lines.join(' | '));
  assert.ok(lines.includes('log: the page said /x?a=1'), 'what the page logged is kept as it was written');
  assert.equal(lines.filter(line => /SECRET|token|user=tom|key=/.test(line)).length, 0, lines.join(' | '));
  assert.ok(lines.some(line => /missing/.test(line) && !/\?/.test(line.replace(/^[a-z]+: /, ''))) || lines.includes('GET /missing 404'), lines.join(' | '));
});

test('two first calls of a session wait for the same launch, and a failed launch fails both and is tried again', async () => {
  const registry = new Map(), launch = AgentBrowser.launch;
  let launches = 0, release, fail;
  AgentBrowser.launch = () => { launches += 1; return new Promise((resolve, reject) => { release = resolve; fail = reject; }); };
  try {
    const options = { directory: os.tmpdir(), idleMs: 60000 };
    const fake = { closed: false, close: async () => {} };
    const both = [browserOf(registry, 's', options), browserOf(registry, 's', options)];
    release(fake);
    assert.deepEqual(await Promise.all(both), [fake, fake]);
    assert.equal(launches, 1);
    await closeBrowser(registry, 's');
    const failing = [browserOf(registry, 's2', options), browserOf(registry, 's2', options)];
    fail(new Error('no Edge'));
    assert.deepEqual((await Promise.allSettled(failing)).map(item => item.status), ['rejected', 'rejected']);
    assert.equal(registry.has('s2'), false, 'a failed launch leaves nothing behind');
  } finally { AgentBrowser.launch = launch; }
});

test('screenshots taken together cannot pass the cap of eight, and a failed one gives its place back', async () => {
  const unitId = 'project:shop:executor', sessionId = 'cap-session';
  const gate = [];
  const browser = { closed: false, screenshot: () => new Promise(resolve => gate.push(() => resolve({ bytes: Buffer.alloc(0), title: 'Plants', url: 'about:blank' }))) };
  const context = { paths: { localDirectory: os.tmpdir() }, store: { agentBrowsers: new Map([[sessionId, { browser }]]), turnParts: new Map([[unitId, { parts: Array.from({ length: 6 }, (_, i) => ({ kind: 'image', path: `a${i}.png`, shot: true })) }]]) } };
  const call = () => callBrowserTool(context, { unitId, sessionId }, 'browser_screenshot', {}, { storeAsset: async () => `n${Math.random()}.png` });
  const four = [call(), call(), call(), call()];
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(gate.length, 2, 'only two places were left');
  gate.splice(0).forEach(open => open());
  const results = await Promise.all(four);
  assert.deepEqual(results.map(result => result.sentToPerson), [true, true, false, false]);
  assert.equal(context.store.turnParts.get(unitId).parts.length, 8);
  assert.equal(context.store.shotsUnderWay.size, 0);
  // A shot that fails does not keep its place.
  context.store.turnParts.get(unitId).parts.length = 7;
  browser.screenshot = async () => { throw new Error('page gone'); };
  await assert.rejects(call());
  assert.equal(context.store.shotsUnderWay.size, 0);
});

test('the tools Lyra takes in one turn: at most 16, the browser whole or not at all, the Overseer its creation tools, an agent of a plan the browser', () => {
  const roles = { direct: {}, directLead: { localLead: true }, overseer: { localCreation: true, localLead: true }, overseerAlone: { localCreation: true },
    planBuilder: { localPlanBinding: { unitId: 'project:shop:builder', role: 'builder', lead: false } }, planLead: { localPlanBinding: { unitId: 'project:shop:lead', role: 'coordinator', lead: true } } };
  const browser = Object.fromEntries(Object.entries(roles).map(([name, value]) => [name, localToolNames(value).filter(tool => tool.startsWith('browser_')).length]));
  for (const [name, value] of Object.entries(roles)) assert.ok(localToolNames(value).length <= LYRA_TURN_TOOLS, `${name}: ${localToolNames(value).length}`);
  assert.equal(LYRA_TURN_TOOLS, 16);
  assert.deepEqual(browser, { direct: 5, directLead: 5, overseer: 0, overseerAlone: 0, planBuilder: 5, planLead: 5 });
  for (const name of ['overseer', 'overseerAlone']) for (const tool of ['team_create', 'conversation_create', 'canvas_group_create']) assert.ok(localToolNames(roles[name]).includes(tool), `${name} ${tool}`);
  assert.ok(localToolNames(roles.overseer).includes('plan_propose'));
  const plan = localToolNames(roles.planBuilder);
  for (const tool of ['plan_send', 'plan_read', 'plan_report', 'm1nd_read', 'file_read', 'file_write', 'ask_person']) assert.ok(plan.includes(tool), tool);
  assert.ok(localToolNames(roles.planLead).includes('plan_dispatch'));
  assert.equal(localToolNames({ localPlanBinding: { unitId: null, role: 'builder' } }).some(tool => tool.startsWith('browser_')), false, 'a direct plan actor keeps only its bound plan tools');
});

test('an answer to a sketch offer closes that offer and no other', () => {
  const offer = (id, label) => ({ id, attachments: [{ kind: 'sketch', path: 'sketch', ...(label ? { label } : {}) }] });
  const answer = (label, kind = 'sketch-board', offered = undefined) => ({ id: `a-${label}`, attachments: [{ kind, path: randomUUID(), label, ...(offered ? { offer: offered } : {}) }] });
  assert.deepEqual([...openSketches([offer('o1', 'Home screen'), offer('o2', 'Profile'), answer('Home screen')])], ['o2']);
  assert.deepEqual([...openSketches([offer('o1', 'Home screen'), offer('o2', 'Profile'), answer('Profile', 'sketch-text')])], ['o1']);
  assert.deepEqual([...openSketches([offer('o1', 'Home screen'), offer('o2', 'Home screen'), answer('Home screen')])], ['o1'], 'an answer with no offer id (from before it existed): the latest with that label closes');
  // G5: the answer names the offer it answers; the offer the person used is the one that closes, whichever label it has.
  assert.deepEqual([...openSketches([offer('o1', 'Home screen'), offer('o2', 'Home screen'), answer('Home screen', 'sketch-board', 'o1')])], ['o2'], 'two offers with one label: the older one answered closes, not the newer');
  assert.deepEqual([...openSketches([offer('o1', 'Home screen'), offer('o2', 'Home screen'), answer('Home screen', 'sketch-text', 'o2')])], ['o1'], 'two offers with one label: the newer one answered closes');
  assert.deepEqual([...openSketches([offer('o1'), offer('o2'), answer('Sketch', 'sketch-board', 'o1')])], ['o2'], 'two offers with no label');
  assert.deepEqual([...openSketches([offer('o1', 'Home'), answer('Home', 'sketch-board', 'gone')])], [], 'an offer id that is not open falls back to the label');
  assert.deepEqual([...openSketches([offer('o1'), offer('o2', 'Profile'), answer('Sketch')])], ['o2'], 'an offer with no label is answered as Sketch');
  assert.deepEqual([...openSketches([offer('o1'), offer('o2', 'Profile'), answer('Boceto')])], ['o2']);
  assert.deepEqual([...openSketches([offer('o1', 'Home'), offer('o2', 'Profile'), answer('Something else')])], ['o1'], 'a label that matches none closes the latest');
  assert.deepEqual([...openSketches([answer('Home screen'), offer('o1', 'Home screen')])], ['o1'], 'an answer with no offer open closes nothing');
});

test('the ports that went with a session are those that listened before its stop and do not after', async () => {
  const netstat = ['  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       4',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       300',
    '  TCP    [::]:3000              [::]:0                 LISTENING       200',
    '  TCP    127.0.0.1:8080         0.0.0.0:0              LISTENING       500',
    '  TCP    127.0.0.1:5173         127.0.0.1:60000        ESTABLISHED     300'].join(String.fromCharCode(13, 10));
  assert.deepEqual([...listeningOf(netstat)].sort((a, b) => a - b), [135, 3000, 5173, 8080]);
  const read = async () => netstat;
  assert.deepEqual(await listeningNow([5173, 4000, 8080], { read, platform: 'win32' }), [5173, 8080]);
  assert.deepEqual(await listeningNow([5173], { read, platform: 'linux' }), [], 'elsewhere nothing is found and a page stays a plain link');
  assert.deepEqual(await listeningNow([], { read, platform: 'win32' }), []);
  // The session named 5173 and 8080; both listened before the stop. After it 5173 is gone and 8080 (a dashboard something else runs) still listens.
  const steps = [[5173, 8080], [8080]];
  let calls = 0;
  const now = async () => steps[Math.min(calls++, steps.length - 1)];
  assert.deepEqual(await stoppedListening([5173, 8080], { now, wait: async () => {}, waitMs: 1000, stepMs: 250 }), [5173]);
  // A port that stops late is waited for; one still listening when the wait is over is not the session's.
  const late = [[5173], [5173], []];
  let lateCalls = 0;
  assert.deepEqual(await stoppedListening([5173], { now: async () => late[Math.min(lateCalls++, late.length - 1)], wait: async () => {}, waitMs: 1000, stepMs: 250 }), [5173]);
  let never = 0;
  assert.deepEqual(await stoppedListening([5173], { now: async () => { never += 1; return [5173]; }, wait: async () => {}, waitMs: 500, stepMs: 250 }), []);
  assert.equal(never, 3, 'it looks again until the wait is over, then stops');
});

test('a page goes with a session only when the session itself served its port', () => {
  const run = (extra = {}) => ({ id: 'r1', unitId: 'project:shop:builder', state: 'stopped', registeredAt: '2026-12-03T12:00:00Z', endedAt: '2026-12-03T12:05:00Z', ...extra });
  const say = (id, body) => ({ id, fromId: 'project:shop:builder', timestamp: '2026-12-03T12:02:00Z', body });
  const mentioned = say('m1', 'Your dashboard (I did not start it) is at http://localhost:8080/ and my page is at http://localhost:5173/.');
  const none = servedPages({ messages: [mentioned], runs: [run()], unitId: 'project:shop:builder' });
  assert.deepEqual([none.lines.length, [...none.gone]], [0, []], 'no port found by the stop: both are plain links');
  const some = servedPages({ messages: [mentioned], runs: [run({ servedPorts: [5173] })], unitId: 'project:shop:builder' });
  assert.deepEqual([...some.gone], ['m1']);
  assert.deepEqual(some.lines[0].urls, ['http://localhost:5173/']);
  assert.deepEqual([...some.ports.get('m1')], [5173]);
  const link = (href) => { const classes = new Set(), attributes = { href }; return { classes, classList: { add: name => classes.add(name) }, getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value; } }; };
  const links = [link('http://localhost:8080/'), link('http://localhost:5173')];
  assert.equal(markGone({ querySelectorAll: () => links }, 'gone', some.ports.get('m1')), 1);
  assert.deepEqual(links.map(item => item.classes.has('gone')), [false, true], 'only the page the session served is marked');
  const open = servedPages({ messages: [mentioned], runs: [run({ state: 'registered', endedAt: null, servedPorts: [5173] })], unitId: 'project:shop:builder' });
  assert.equal(open.lines.length, 0, 'a session that is still open keeps its page');
});

test('the ports a stop found are in the session the conversation reads', async (context) => {
  const fixture = await makeCoreFixture();
  context.after(() => dispose(fixture));
  const sessionId = randomUUID();
  const registration = { kind: 'registration', registrationId: randomUUID(), sessionId, unitId: 'root:builder', unit: 'builder', machine: fixture.paths.machine, client: 'codex', nativeSessionId: 'native',
    registeredAt: '2026-12-03T12:00:00.000Z', activity: 'idle', runMode: 'chat', launchKind: 'cli' };
  await mkdir(path.join(fixture.paths.mind, 'user', 'relay', 'sessions'), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user', 'relay', 'sessions', `${registration.registrationId}.json`), `${JSON.stringify(registration)}\n`);
  const status = path.join(fixture.paths.mind, 'user', 'relay', 'session-status', sessionId);
  await mkdir(status, { recursive: true });
  await writeFile(path.join(status, `${randomUUID()}.json`), JSON.stringify({ format: 'hivem1nd-session-status-v1', sessionId, state: 'stopped', machine: fixture.paths.machine, at: '2026-12-03T12:05:00.000Z', reason: 'native-acknowledged', servedPorts: [5173, 'x', 70000, 3000] }));
  const sessions = await readSessions({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now });
  const mine = sessions.find(session => session.id === sessionId);
  assert.equal(mine.state, 'stopped');
  assert.deepEqual(mine.servedPorts, [5173, 3000], 'only real ports are kept');
});

test('the ports of the addresses on this computer an agent named are noted, per agent, and nothing is noted for the others', () => {
  const context = { store: {} };
  for (const text of ['Nothing here', 'See https://example.com/docs', 'at http://localhost.evil.example/', null]) noteLoopbackMention(context, 'project:shop:builder', text);
  assert.deepEqual(mentionedPorts(context, 'project:shop:builder'), []);
  noteLoopbackMention(context, 'project:shop:builder', 'Running at http://localhost:5173 and http://127.0.0.1:8080/x, docs at https://example.com:9999 and http://[::1]:3000.');
  noteLoopbackMention(context, 'project:shop:builder', 'http://localhost/ and https://localhost');
  assert.deepEqual(mentionedPorts(context, 'project:shop:builder'), [80, 443, 3000, 5173, 8080]);
  assert.deepEqual(mentionedPorts(context, 'project:shop:other'), []);
  forgetLoopbackMention(context, 'project:shop:builder');
  assert.deepEqual(mentionedPorts(context, 'project:shop:builder'), []);
});
