import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { codexThreadParams, launchArgs } from '../engine/service/native-launch.mjs';
import { startInstalled } from './installed-program.mjs';

// The installed Codex with the arguments of an app agent, against a stand-in model on this computer: no account and nothing
// sent outside. Skipped where the program is not installed.
const exe = process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe') : '';
const skip = !exe || !existsSync(exe) ? 'Codex is not installed here' : false;

async function launch(t, { trust = null, key = repo => repo, config = '' } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-codex-'));
  let child = null;
  const requests = [];
  const server = http.createServer((request, response) => {
    let text = '';
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
      if (!request.url.includes('responses')) { response.writeHead(404); return response.end('{}'); }
      requests.push(text);
      const item = { type: 'message', id: 'm', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [{ type: 'response.created', response: { id: 'r' } }, { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'r', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { const gone = new Promise(resolve => child.once('exit', resolve)); child.kill(); await gone; }
    server.closeAllConnections(); server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const home = path.join(root, '.codex'), repo = path.join(root, 'repo');
  await mkdir(home, { recursive: true }); await mkdir(path.join(repo, '.git'), { recursive: true }); await mkdir(path.join(repo, '.codex', 'rules'), { recursive: true });
  await writeFile(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(path.join(repo, 'AGENTS.md'), 'MARK-AGENTS\n');
  await writeFile(path.join(repo, '.codex', 'config.toml'), 'developer_instructions = "MARK-CONFIG"\n');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(path.join(home, 'config.toml'), `model_provider = "stand"\n${config}\n[model_providers.stand]\nname = "stand"\nbase_url = "http://127.0.0.1:${server.address().port}/v1"\nwire_api = "responses"\nenv_key = "STAND_KEY"\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC|CLAUDE|CODEX|CURSOR|OPENAI)/i.test(name)));
  Object.assign(env, { CODEX_HOME: home, USERPROFILE: root, HOME: root, STAND_KEY: 'local-stand-in' });
  const runsIn = { client: 'codex', model: 'gpt-5.1-codex', effort: 'low' };
  const request = { cwd: repo, unitId: 'u', runsIn, model: runsIn.model, launchScope: { writeRoots: [{ realPath: repo }] }, ...(trust ? { folderSettings: { trust: { path: key(repo), level: trust } } } : {}) };
  child = startInstalled('codex', root, exe, launchArgs('codex', request), { cwd: repo, env, windowsHide: true });
  let buffer = '', id = 0, wake = () => {};
  const waiting = new Map(), notes = [];
  child.stdout.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split('\n'); buffer = lines.pop();
    for (const line of lines) {
      let message; try { message = JSON.parse(line); } catch { continue; }
      if (message.id !== undefined && waiting.has(message.id)) { waiting.get(message.id)(message); waiting.delete(message.id); }
      else { notes.push(message.method); wake(); }
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const own = ++id, timer = setTimeout(() => reject(new Error(`${method}: no answer`)), 30000);
    waiting.set(own, message => { clearTimeout(timer); resolve(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: own, method, params })}\n`);
  });
  await call('initialize', { clientInfo: { name: 'onem1nd', version: '1' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`);
  const started = await call('thread/start', codexThreadParams(request));
  assert.ok(started.result, JSON.stringify(started.error));
  await call('turn/start', { threadId: started.result.thread.id, input: [{ type: 'text', text: 'go' }] });
  const until = Date.now() + 30000;
  while (!notes.includes('turn/completed') && Date.now() < until) await new Promise(resolve => { const timer = setTimeout(resolve, 200); wake = () => { clearTimeout(timer); resolve(); }; });
  return { marks: [...new Set(requests.join('').match(/MARK-[A-Z]+/g) ?? [])].map(mark => mark.slice(5)).sort(), sandbox: started.result.sandbox };
}

// Security round 4.
test('the installed Codex told a folder is not trusted reads none of its settings or instructions, however the folder is written', { skip, timeout: 120000 }, async t => {
  assert.deepEqual((await launch(t, { trust: 'trusted' })).marks, ['AGENTS', 'CONFIG'], 'what a trusted folder brings');
  for (const key of [repo => repo, repo => repo.toLowerCase(), repo => repo.toUpperCase(), repo => `\\\\?\\${repo}`]) {
    assert.deepEqual((await launch(t, { trust: 'untrusted', key })).marks, [], key('C:\\Repo'));
  }
});

test('the installed Codex keeps the temporary folders out of what it may write', { skip, timeout: 90000 }, async t => {
  // With its Windows sandbox set up Codex writes its folder; without it the thread is read only.
  const { sandbox } = await launch(t, { trust: 'untrusted', config: '[windows]\nsandbox = "unelevated"\n' });
  assert.deepEqual([sandbox.type, sandbox.excludeTmpdirEnvVar, sandbox.excludeSlashTmp, sandbox.networkAccess], ['workspaceWrite', true, true, false]);
});
