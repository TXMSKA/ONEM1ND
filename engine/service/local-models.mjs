import { execFile } from 'node:child_process';
import os from 'node:os';
import { findBinary } from '../discovery.mjs';
import { CoreError } from './identity.mjs';

// Ollama on this computer, and the models the person can download for it (Settings > Agents > Local, Local models).
//
// Everything here talks to Ollama on the loopback address only. A host in OLLAMA_HOST that is not this computer is ignored, so a
// model is never pulled through, or an answer read from, another machine. The module reads Ollama; it starts and stops nothing.
// A download is Ollama's own pull (`POST /api/pull`, streamed). Pausing closes that stream; Ollama keeps the parts it already
// has, so resuming asks for the same model again and the pull continues where it stopped.

const DEFAULT_URL = 'http://127.0.0.1:11434';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1', '0.0.0.0']);
const GB = 1e9;
const LINE_LIMIT = 65536;
const STREAM_LIMIT = 16 * 1024 * 1024;

// The catalogue: what the Local models list offers, by the program's own tag. Sizes are the board's, in decimal gigabytes
// (frames 2-4a..c). `recommended` marks the picks shown with a Recommended tag when they fit this computer.
export const MODEL_CATALOGUE = Object.freeze([
  ['qwen2.5-7b', 'Qwen 2.5 7B', 'qwen2.5:7b', 4.7, true], ['llama3.1-70b', 'Llama 3.1 70B', 'llama3.1:70b', 43, false],
  ['gemma3-12b', 'Gemma 3 12B', 'gemma3:12b', 8.1, false], ['mistral-small', 'Mistral Small', 'mistral-small', 14, false],
  ['llama3.2-3b', 'Llama 3.2 3B', 'llama3.2:3b', 2.0, false], ['phi4-14b', 'Phi-4 14B', 'phi4', 9.1, false],
  ['qwen2.5-coder-7b', 'Qwen 2.5 Coder 7B', 'qwen2.5-coder:7b', 4.7, false], ['qwen3-8b', 'Qwen 3 8B', 'qwen3:8b', 5.2, true],
  ['deepseek-r1-8b', 'DeepSeek R1 8B', 'deepseek-r1:8b', 5.2, false], ['llama3.1-8b', 'Llama 3.1 8B', 'llama3.1:8b', 4.9, false],
  ['gemma3-4b', 'Gemma 3 4B', 'gemma3:4b', 3.3, false], ['mistral-7b', 'Mistral 7B', 'mistral:7b', 4.1, false],
  ['qwen2.5-32b', 'Qwen 2.5 32B', 'qwen2.5:32b', 20, false], ['granite3.3-8b', 'Granite 3.3 8B', 'granite3.3:8b', 4.9, false],
  ['smollm2-1.7b', 'SmolLM2 1.7B', 'smollm2:1.7b', 1.0, false], ['codestral-22b', 'Codestral 22B', 'codestral:22b', 13, false],
  ['nemotron-mini', 'Nemotron Mini', 'nemotron-mini', 2.7, false], ['tinyllama', 'TinyLlama', 'tinyllama', 0.6, false],
  ['deepseek-r1-70b', 'DeepSeek R1 70B', 'deepseek-r1:70b', 43, false], ['nomic-embed', 'Nomic Embed', 'nomic-embed-text', 0.3, false],
].map(([id, name, tag, size, recommended]) => Object.freeze({ id, name, tag, sizeBytes: Math.round(size * GB), recommended })));

export const MODEL_ACTIONS = Object.freeze(['download', 'pause', 'resume']);

function fail(status, code, message) { throw new CoreError(status, code, message); }
const off = () => new CoreError(409, 'ollama_off', 'Ollama is not running on this computer.');
const bare = tag => String(tag).replace(/:latest$/, '');

// The address of Ollama. OLLAMA_HOST may name a port or a host:port; only this computer is accepted.
export function ollamaUrl(options = {}) {
  if (options.url) return String(options.url).replace(/\/+$/, '');
  const raw = (options.env ?? process.env).OLLAMA_HOST;
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_URL;
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(raw.trim()) ? raw.trim() : `http://${raw.trim()}`);
    if (!LOOPBACK.has(url.hostname)) return DEFAULT_URL;
    return `http://${url.hostname === '0.0.0.0' || url.hostname === 'localhost' ? '127.0.0.1' : url.hostname}:${url.port || '11434'}`;
  } catch { return DEFAULT_URL; }
}

let graphicsCache = null;
function run(file, args) {
  return new Promise(resolve => {
    try { execFile(file, args, { shell: false, windowsHide: true, timeout: 4000, maxBuffer: 1 << 20 }, (error, stdout) => resolve(error ? '' : String(stdout))); }
    catch { resolve(''); }
  });
}

// The graphics memory of this computer, in bytes: the largest card nvidia-smi names, else the largest adapter memory Windows
// records in its display class. Null when neither says. It is read once and kept for five minutes.
export async function readGraphicsMemory() {
  if (graphicsCache && Date.now() - graphicsCache.at < 300000) return graphicsCache.value;
  let best = 0;
  for (const line of (await run('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'])).split(/\r?\n/)) {
    const mebibytes = Number(line.trim());
    if (Number.isFinite(mebibytes) && mebibytes > 0) best = Math.max(best, mebibytes * 1048576);
  }
  if (!best && process.platform === 'win32') {
    const text = await run('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}', '/s', '/v', 'HardwareInformation.qwMemorySize']);
    for (const match of text.matchAll(/HardwareInformation\.qwMemorySize\s+REG_QWORD\s+0x([0-9a-f]+)/gi)) best = Math.max(best, Number.parseInt(match[1], 16));
  }
  graphicsCache = { at: Date.now(), value: best > 0 && Number.isSafeInteger(best) ? best : null };
  return graphicsCache.value;
}

export async function readComputer(options = {}) {
  const memoryBytes = typeof options.memory === 'function' ? await options.memory() : os.totalmem();
  const graphicsMemoryBytes = typeof options.graphicsMemory === 'function' ? await options.graphicsMemory() : await readGraphicsMemory();
  return { memoryBytes, graphicsMemoryBytes };
}

// A model is "too large" when it needs more than half of the memory, or more than the graphics memory when that is larger.
export function fitsComputer(sizeBytes, computer) {
  const room = Math.max(computer.memoryBytes * 0.5, computer.graphicsMemoryBytes ?? 0);
  return sizeBytes <= room;
}

// The lines of a streamed answer, each one a JSON value. A closed stream, or the signal of a pause, ends the loop by throwing.
async function* lines(body) {
  if (!body) fail(502, 'ollama_failed', 'Ollama answered without a body.');
  const decoder = new TextDecoder('utf-8'); let pending = '', size = 0;
  for await (const part of body) {
    size += part.length; if (size > STREAM_LIMIT) fail(502, 'ollama_failed', 'Ollama sent too much.');
    pending += decoder.decode(part, { stream: true }); let end;
    while ((end = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, end); pending = pending.slice(end + 1); if (line.trim()) yield JSON.parse(line); }
    if (pending.length > LINE_LIMIT) fail(502, 'ollama_failed', 'Ollama sent a line that is too long.');
  }
  pending += decoder.decode(); if (pending.trim()) yield JSON.parse(pending);
}

export function createLocalModels(options = {}) {
  const jobs = new Map();
  const base = () => ollamaUrl(options);
  const send = (route, init = {}, timeout = 5000, signal = null) => (options.fetch ?? fetch)(`${base()}${route}`, {
    redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]),
    ...init, ...(init.body !== undefined ? { headers: { 'Content-Type': 'application/json' } } : {}),
  });

  // Found: Ollama answers, or its program is on the path. On: it answers. Nothing here starts it.
  async function probe() {
    try {
      const response = await send('/api/version', {}, options.probeTimeoutMs ?? 1500);
      const value = response.ok ? await response.json() : null;
      if (typeof value?.version === 'string') return { found: true, state: 'on', version: value.version };
    } catch { /* Not running. */ }
    const program = await (options.find ?? (() => findBinary('ollama', options.env ?? process.env)))().catch(() => null);
    return { found: Boolean(program), state: 'off', version: null };
  }

  async function installedTags() {
    let response;
    try { response = await send('/api/tags'); } catch { throw off(); }
    if (!response.ok) throw off();
    const value = await response.json().catch(() => null);
    if (!Array.isArray(value?.models)) throw off();
    return new Set(value.models.map(item => bare(item?.name ?? item?.model ?? '')).filter(Boolean));
  }

  const entryFor = id => MODEL_CATALOGUE.find(item => item.id === id) ?? fail(404, 'model_not_found', 'The model is not in the list.');

  function item(entry, installed, computer) {
    const job = jobs.get(entry.id);
    const state = installed.has(bare(entry.tag)) ? 'installed' : job ? job.state : !fitsComputer(entry.sizeBytes, computer) ? 'large' : entry.recommended ? 'recommended' : 'get';
    return { id: entry.id, name: entry.name, sizeBytes: entry.sizeBytes, state, percent: state === 'downloading' || state === 'paused' || state === 'failed' ? job?.percent ?? 0 : null };
  }

  async function list(query = {}) {
    const [installed, computer] = [await installedTags(), await readComputer(options)];
    const text = typeof query.q === 'string' ? query.q.trim().toLowerCase() : '';
    const items = MODEL_CATALOGUE.filter(entry => !text || entry.name.toLowerCase().includes(text) || entry.tag.includes(text) || entry.id.includes(text))
      .map(entry => item(entry, installed, computer));
    return { computer, items };
  }

  // Pulls the model and follows the progress. The percentage is all the parts of the model together, and never goes back.
  function pull(entry, job) {
    const controller = new AbortController(), run = Symbol('pull');
    job.controller = controller; job.run = run;
    const layers = new Map();
    job.work = (async () => {
      const response = await send('/api/pull', { method: 'POST', body: JSON.stringify({ model: entry.tag, stream: true }) }, 2 ** 31 - 1, controller.signal);
      if (!response.ok) fail(502, 'ollama_failed', 'Ollama could not download the model.');
      for await (const event of lines(response.body)) {
        if (typeof event?.error === 'string') fail(502, 'ollama_failed', 'Ollama could not download the model.');
        if (typeof event?.digest === 'string' && Number.isFinite(event.total) && event.total > 0) layers.set(event.digest, { total: event.total, completed: Math.min(event.total, Number(event.completed) || 0) });
        let total = 0, done = 0;
        for (const layer of layers.values()) { total += layer.total; done += layer.completed; }
        if (total > 0) job.percent = Math.max(job.percent, Math.min(99, Math.floor(done / total * 100)));
        if (event?.status === 'success') { job.finished = true; }
      }
      if (!job.finished) fail(502, 'ollama_failed', 'Ollama stopped before the model was complete.');
    })().then(() => { if (jobs.get(entry.id) === job && job.run === run) jobs.delete(entry.id); }, () => {
      // A pause closes the stream on purpose; anything else is a failed download. A newer pull of the same job is left alone.
      if (jobs.get(entry.id) === job && job.run === run && job.state === 'downloading') job.state = 'failed';
    });
    return job.work;
  }

  async function act(id, action) {
    const entry = entryFor(id);
    if (!MODEL_ACTIONS.includes(action)) fail(404, 'model_not_found', 'The action does not exist.');
    const installed = await installedTags();
    const computer = await readComputer(options);
    const current = item(entry, installed, computer);
    const job = jobs.get(entry.id);
    if (action === 'pause') {
      if (current.state !== 'downloading') fail(422, 'invalid_body', 'Only a download can be paused.');
      job.state = 'paused'; job.controller.abort();
    } else if (action === 'resume') {
      if (current.state !== 'paused') fail(422, 'invalid_body', 'Only a paused download can be resumed.');
      job.state = 'downloading'; pull(entry, job);
    } else {
      if (!['recommended', 'get', 'failed'].includes(current.state)) fail(422, 'invalid_body', 'This model cannot be downloaded now.');
      const next = { state: 'downloading', percent: job?.percent ?? 0, controller: null, work: null, finished: false };
      jobs.set(entry.id, next); pull(entry, next);
    }
    return item(entry, installed, computer);
  }

  // Removes the model from Ollama, or stops and forgets its download.
  async function remove(id) {
    const entry = entryFor(id);
    const installed = await installedTags();
    const job = jobs.get(entry.id);
    if (!installed.has(bare(entry.tag)) && !job) fail(404, 'model_not_installed', 'The model is not installed.');
    if (job) { jobs.delete(entry.id); job.state = 'cancelled'; job.controller?.abort(); }
    if (installed.has(bare(entry.tag))) {
      let response;
      try { response = await send('/api/delete', { method: 'DELETE', body: JSON.stringify({ model: entry.tag }) }, 15000); } catch { throw off(); }
      if (!response.ok) fail(502, 'ollama_failed', 'Ollama could not remove the model.');
      installed.delete(bare(entry.tag));
    }
    return item(entry, installed, await readComputer(options));
  }

  return {
    probe, list, act, remove,
    computer: () => readComputer(options),
    // The downloads still running, for a test or a service that stops.
    settled: () => Promise.allSettled([...jobs.values()].map(job => job.work)),
    close() { for (const job of jobs.values()) { job.state = 'cancelled'; job.controller?.abort(); } jobs.clear(); },
  };
}
