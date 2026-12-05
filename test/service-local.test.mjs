import assert from 'node:assert/strict';
import test from 'node:test';
import { MODEL_CATALOGUE, fitsComputer, ollamaUrl } from '../engine/service/local-models.mjs';
import { fakeOllama, fakeSealer, until, wait, world } from './p11-fixture.mjs';

const GIB = 1024 ** 3;
const EXPECT_COMPUTER = { memoryBytes: 32 * GIB, graphicsMemoryBytes: 8 * GIB };

// The pieces Lyra and Ollama are reached through, as values the test moves: Lyra's record and grant, whether Ollama answers,
// and whether its program is on the computer. Nothing real is contacted.
async function local(t, { installed = [] } = {}) {
  const ollama = await fakeOllama(t, { installed });
  const lyra = { record: null, availability: 'lyra_offline' };
  const down = { value: false };
  const found = { value: null };
  const w = await world(t, {
    ...fakeSealer,
    vaultKeyOptions: { installed: () => false },
    lyra: { discover: async () => lyra.record, find: async () => null },
    adapters: { lyra: { client: 'lyra', nativeSupport: true, capabilities: {}, describe: async () => ({ id: 'lyra', title: 'Lyra', connected: false, availability: lyra.availability, models: [], quota: { known: false }, context: {} }), close: async () => {} } },
    ollama: { url: ollama.url, memory: async () => 32 * GIB, graphicsMemory: async () => 8 * GIB, find: async () => found.value,
      fetch: (url, init) => down.value ? Promise.reject(new TypeError('refused')) : fetch(url, init), probeTimeoutMs: 800 },
  });
  const models = async (query = '') => w.send('GET', `/settings/local-models${query}`);
  const act = (id, action, body = { machine: w.machine }) => w.send('POST', `/settings/local-models/${id}/${action}`, body);
  const state = async id => (await models()).json.data.items.find(item => item.id === id);
  return { ...w, ollama, lyra, down, found, models, act, state };
}

test('Local reads Lyra and Ollama as they are: on, off, pending, revoked, found or not', async t => {
  const w = await local(t);
  const read = async () => { const answer = await w.send('GET', '/settings/local'); assert.equal(answer.status, 200, answer.raw); return answer.json.data; };

  // Neither program is there.
  w.down.value = true;
  assert.deepEqual(await read(), { lyra: { found: false, state: 'off' }, ollama: { found: false, state: 'off' }, computer: EXPECT_COMPUTER });
  // Ollama's program is on the computer but is not running: found, off.
  w.found.value = 'C:\\Ollama\\ollama.exe';
  assert.deepEqual((await read()).ollama, { found: true, state: 'off' });
  // Ollama answers: found, on.
  w.down.value = false;
  assert.deepEqual((await read()).ollama, { found: true, state: 'on' });

  // Lyra: its service answers and ONEM1ND holds each grant in turn.
  w.lyra.record = { port: 1, pid: 1, home: 'x' };
  for (const [availability, expected] of [['granted', 'on'], ['lyra_pending', 'pending'], ['lyra_scopes_required', 'pending'], ['lyra_revoked', 'revoked'], ['models-unavailable', 'off'], ['lyra_offline', 'off']]) {
    w.lyra.availability = availability;
    assert.deepEqual((await read()).lyra, { found: true, state: expected }, availability);
  }
  // Lyra gone again.
  w.lyra.record = null;
  assert.deepEqual((await read()).lyra, { found: false, state: 'off' });
  // The route that turns them on and off is tested in p15-agents.test.mjs; reading starts and changes nothing.
});

test('the model list carries the seven states, the computer, and a search', async t => {
  const w = await local(t, { installed: ['llama3.2:3b', 'qwen2.5-coder:7b'] });
  // gemma3:12b downloads and stays open at 62 of 100; phi4 fails; mistral-small is paused at 28.
  w.ollama.onPull = (model, stream) => {
    if (model === 'phi4') { stream.write({ error: 'no space' }); return stream.end(); }
    stream.write({ status: 'pulling manifest' });
    stream.write({ status: 'pulling a', digest: 'sha256:a', total: 100, completed: model === 'gemma3:12b' ? 62 : 28 });
  };
  const first = await w.models();
  assert.equal(first.status, 200, first.raw);
  assert.deepEqual(first.json.data.computer, EXPECT_COMPUTER);
  assert.equal(first.json.data.items.length, MODEL_CATALOGUE.length);
  for (const entry of first.json.data.items) assert.deepEqual(Object.keys(entry).sort(), ['id', 'name', 'percent', 'sizeBytes', 'state']);

  assert.equal((await w.act('gemma3-12b', 'download')).json.data.state, 'downloading');
  assert.equal((await w.act('mistral-small', 'download')).json.data.state, 'downloading');
  assert.equal((await w.act('phi4-14b', 'download')).json.data.state, 'downloading');
  await until(async () => (await w.state('gemma3-12b')).percent === 62 && (await w.state('mistral-small')).percent === 28 && (await w.state('phi4-14b')).state === 'failed', 'the downloads to report');
  const paused = await w.act('mistral-small', 'pause');
  assert.deepEqual({ state: paused.json.data.state, percent: paused.json.data.percent }, { state: 'paused', percent: 28 });

  const byId = Object.fromEntries((await w.models()).json.data.items.map(item => [item.id, item]));
  const states = Object.fromEntries(Object.entries(byId).map(([id, item]) => [id, item.state]));
  assert.equal(states['qwen2.5-7b'], 'recommended');
  assert.equal(states['qwen3-8b'], 'recommended');
  assert.equal(states['llama3.1-70b'], 'large');
  assert.equal(states['qwen2.5-32b'], 'large');
  assert.equal(states['deepseek-r1-8b'], 'get');
  assert.equal(states['gemma3-12b'], 'downloading');
  assert.equal(states['mistral-small'], 'paused');
  assert.equal(states['llama3.2-3b'], 'installed');
  assert.equal(states['qwen2.5-coder-7b'], 'installed');
  assert.equal(states['phi4-14b'], 'failed');
  assert.deepEqual([...new Set(Object.values(states))].sort(), ['downloading', 'failed', 'get', 'installed', 'large', 'paused', 'recommended']);
  assert.deepEqual([byId['gemma3-12b'].percent, byId['mistral-small'].percent, byId['llama3.2-3b'].percent, byId['deepseek-r1-8b'].percent], [62, 28, null, null]);
  assert.equal(byId['llama3.1-70b'].sizeBytes, 43e9);
  assert.ok(w.ollama.pulls.find(pull => pull.model === 'mistral-small' && pull.closed) || await until(() => w.ollama.pulls.find(pull => pull.model === 'mistral-small' && pull.closed), 'the paused pull to be closed'));

  // Search: by name or tag, whatever the case; a miss is an empty list, not an error.
  assert.deepEqual((await w.models('?q=QWEN')).json.data.items.map(item => item.id), ['qwen2.5-7b', 'qwen2.5-coder-7b', 'qwen3-8b', 'qwen2.5-32b']);
  assert.deepEqual((await w.models('?q=zzz')).json.data.items, []);
  assert.equal((await w.send('GET', '/settings/local-models?other=1')).status, 400);
});

test('pause stops the pull, resume asks again and goes on, and the percentage never goes back', async t => {
  const w = await local(t);
  const streams = [];
  w.ollama.onPull = (model, stream) => { streams.push(stream); stream.write({ status: 'pulling a', digest: 'sha256:a', total: 1000, completed: streams.length === 1 ? 280 : 100 }); };
  assert.equal((await w.act('qwen2.5-7b', 'download')).json.data.state, 'downloading');
  await until(async () => (await w.state('qwen2.5-7b')).percent === 28, 'the first progress');

  const paused = await w.act('qwen2.5-7b', 'pause');
  assert.equal(paused.status, 200, paused.raw);
  assert.equal(paused.json.data.state, 'paused');
  await until(() => streams[0].closed, 'the stream to close');
  await wait(100);
  assert.deepEqual({ ...await w.state('qwen2.5-7b') }, { id: 'qwen2.5-7b', name: 'Qwen 2.5 7B', sizeBytes: 4.7e9, state: 'paused', percent: 28 }, 'a pause is not a failure');
  assert.equal((await w.act('qwen2.5-7b', 'pause')).status, 422, 'a paused download cannot be paused again');

  const resumed = await w.act('qwen2.5-7b', 'resume');
  assert.equal(resumed.json.data.state, 'downloading');
  await until(() => streams.length === 2, 'the second pull');
  await wait(150);
  assert.equal((await w.state('qwen2.5-7b')).percent, 28, 'Ollama reports 10 percent again; the list does not go back');
  streams[1].write({ status: 'pulling a', digest: 'sha256:a', total: 1000, completed: 700 });
  await until(async () => (await w.state('qwen2.5-7b')).percent === 70, 'the second progress');
  assert.equal((await w.act('qwen2.5-7b', 'resume')).status, 422, 'a running download cannot be resumed');

  // The pull ends: Ollama lists the model, and the list says installed with no percent.
  w.ollama.installed.add('qwen2.5:7b');
  streams[1].write({ status: 'success' }); streams[1].end();
  await until(async () => (await w.state('qwen2.5-7b')).state === 'installed', 'the model to be installed');
  assert.equal((await w.state('qwen2.5-7b')).percent, null);
  assert.equal((await w.act('qwen2.5-7b', 'download')).status, 422, 'an installed model is not downloaded again');
});

test('a failed download is retried, a pull that ends without success fails, and a model is removed', async t => {
  const w = await local(t, { installed: ['llama3.2:3b'] });
  let calls = 0;
  w.ollama.onPull = (model, stream) => {
    calls += 1;
    if (calls === 1) { stream.write({ status: 'pulling a', digest: 'sha256:a', total: 100, completed: 10 }); return stream.end(); }
    stream.write({ status: 'success' }); w.ollama.installed.add(model); stream.end();
  };
  await w.act('deepseek-r1-8b', 'download');
  await until(async () => (await w.state('deepseek-r1-8b')).state === 'failed', 'the download to fail');
  assert.equal((await w.state('deepseek-r1-8b')).percent, 10);
  assert.equal((await w.act('deepseek-r1-8b', 'download')).json.data.state, 'downloading', 'Retry downloads again');
  await until(async () => (await w.state('deepseek-r1-8b')).state === 'installed', 'the retry to finish');

  // Remove: Ollama is asked to delete the tag and the list says the model can be had again.
  const removed = await w.send('DELETE', '/settings/local-models/llama3.2-3b', { machine: w.machine });
  assert.equal(removed.status, 200, removed.raw);
  assert.equal(removed.json.data.state, 'get');
  assert.deepEqual(w.ollama.deleted, ['llama3.2:3b']);
  const gone = await w.send('DELETE', '/settings/local-models/llama3.2-3b', { machine: w.machine });
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error.code, 'model_not_installed');
});

test('the model routes refuse: unknown model and action, a state that does not allow it, another computer, Ollama off', async t => {
  const w = await local(t);
  assert.equal((await w.act('nope', 'download')).status, 404);
  assert.equal((await w.act('qwen2.5-7b', 'explode')).status, 404);
  assert.equal((await w.send('DELETE', '/settings/local-models/nope', { machine: w.machine })).status, 404);
  assert.equal((await w.act('llama3.1-70b', 'download')).status, 422, 'too large');
  assert.equal((await w.act('qwen2.5-7b', 'pause')).status, 422, 'not downloading');
  assert.equal((await w.act('qwen2.5-7b', 'resume')).status, 422, 'not paused');
  for (const [method, target] of [['POST', '/settings/local-models/qwen2.5-7b/download'], ['DELETE', '/settings/local-models/qwen2.5-7b']]) {
    const away = await w.send(method, target, { machine: 'SOMEWHERE-ELSE' });
    assert.equal(away.status, 409);
    assert.equal(away.json.error.code, 'machine_unavailable');
    assert.equal((await w.send(method, target, { machine: w.machine, extra: 1 })).status, 400);
    assert.equal((await w.send(method, target, {})).status, 422);
  }
  assert.deepEqual(w.ollama.pulls, [], 'no refusal reached Ollama');
  // Ollama off: the list and every action answer 409 ollama_off.
  w.down.value = true;
  for (const answer of [await w.models(), await w.act('qwen2.5-7b', 'download'), await w.send('DELETE', '/settings/local-models/qwen2.5-7b', { machine: w.machine })]) {
    assert.equal(answer.status, 409, answer.raw);
    assert.equal(answer.json.error.code, 'ollama_off');
  }
});

test('Ollama is reached on this computer only, and a model is too large past half the memory or the graphics memory', () => {
  assert.equal(ollamaUrl({ env: {} }), 'http://127.0.0.1:11434');
  assert.equal(ollamaUrl({ env: { OLLAMA_HOST: '127.0.0.1:12345' } }), 'http://127.0.0.1:12345');
  assert.equal(ollamaUrl({ env: { OLLAMA_HOST: 'http://localhost:9' } }), 'http://127.0.0.1:9');
  assert.equal(ollamaUrl({ env: { OLLAMA_HOST: 'ollama.example.com:11434' } }), 'http://127.0.0.1:11434');
  assert.equal(ollamaUrl({ env: { OLLAMA_HOST: 'http://10.0.0.5:11434' } }), 'http://127.0.0.1:11434');
  assert.equal(fitsComputer(14e9, { memoryBytes: 32 * GIB, graphicsMemoryBytes: 8 * GIB }), true);
  assert.equal(fitsComputer(20e9, { memoryBytes: 32 * GIB, graphicsMemoryBytes: 8 * GIB }), false);
  assert.equal(fitsComputer(20e9, { memoryBytes: 32 * GIB, graphicsMemoryBytes: 24 * GIB }), true);
  assert.equal(fitsComputer(1e9, { memoryBytes: 1 * GIB, graphicsMemoryBytes: null }), false);
});
