import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { projectInstructions } from '../engine/service/launch-instructions.mjs';
import { launchArgs } from '../engine/service/native-launch.mjs';
import { startInstalled } from './installed-program.mjs';

// The installed Claude Code with the arguments of an app agent, against a stand-in model on this computer: no account and
// nothing sent outside. Skipped where the program is not installed.
const exe = process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe') : '';
const skip = !exe || !existsSync(exe) ? 'Claude Code is not installed here' : false;

async function launch(t, { files, call, folderSettings = undefined, approve = false, instructions = null, allowed = [] }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-claude-'));
  let child = null;
  // The folder goes once the program has ended.
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { const gone = new Promise(resolve => child.once('exit', resolve)); child.kill(); await gone; }
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const home = path.join(root, 'home'), cwd = path.join(root, 'repo');
  await mkdir(home, { recursive: true }); await mkdir(path.join(cwd, '.git'), { recursive: true });
  for (const [name, value] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    const content = typeof value === 'function' ? value(root) : value;
    await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
  }
  // The person said yes to the imports of this project that lead outside it, as Claude Code asks in a terminal.
  if (approve) await writeFile(path.join(home, '.claude.json'), JSON.stringify({ projects: { [cwd.replaceAll('\\', '/')]: { hasClaudeMdExternalIncludesApproved: true, hasTrustDialogAccepted: true } } }));
  let step = 0;
  const marks = new Set();
  let said = '';
  const server = http.createServer((request, response) => {
    let text = '';
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
      for (const mark of text.match(/MARK-[A-Z]+/g) ?? []) marks.add(mark.slice(5));
      said += text;
      const body = request.url.startsWith('/v1/messages') && !request.url.includes('count_tokens') ? JSON.parse(text) : null;
      if (!body) { response.writeHead(200, { 'content-type': 'application/json' }); return response.end('{"input_tokens":1}'); }
      const wanted = body.tools?.length && step++ === 0 ? call : null;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'message_start', message: { id: `msg_${step}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: wanted ? { type: 'tool_use', id: 'toolu_1', name: wanted.name, input: {} } : { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: wanted ? { type: 'input_json_delta', partial_json: JSON.stringify(wanted.input) } : { type: 'text_delta', text: 'done' } },
        { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: wanted ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' },
      ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC|CLAUDE|CODEX|CURSOR|OPENAI)/i.test(key)));
  // The user's folder is a stand-in too, with the account's home beside the project, as on a person's computer.
  Object.assign(env, { USERPROFILE: root, HOME: root, CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: 'sk-ant-local-stand-in', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  child = startInstalled('claude', root, exe, launchArgs('claude', { runsIn: { model: 'claude-haiku-4-5-20251001', effort: 'low' }, nativeEnv: env, cwd, folderSettings, instructionsFile: instructions ? await instructions({ root, cwd, env }) : undefined }), { cwd, env, windowsHide: true });
  const started = Date.now();
  const asked = [];
  let init = null, buffer = '';
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 40000);
    child.stdout.on('data', chunk => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(end + 1)) {
        let message;
        try { message = JSON.parse(buffer.slice(0, end)); } catch { continue; }
        if (message.subtype === 'init') init = message;
        if (message.type === 'control_request') {
          asked.push(message.request.tool_name);
          child.stdin.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: allowed.includes(message.request.tool_name) ? { behavior: 'allow', updatedInput: message.request.input } : { behavior: 'deny', message: 'no' } } })}\n`);
        }
        if (message.type === 'result') { clearTimeout(timer); resolve(); }
      }
    });
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } })}\n`);
  });
  return { asked, init, said, marks: [...marks].sort(), ms: Date.now() - started };
}

test('the installed Claude Code asks for a tool its settings allow, and keeps its default mode', { skip, timeout: 90000 }, async t => {
  const allow = { permissions: { allow: ['Bash', 'CronList', 'SendMessage'], defaultMode: 'bypassPermissions' } };
  const result = await launch(t, { files: { 'home/settings.json': allow, 'repo/.claude/settings.local.json': allow }, call: { name: 'CronList', input: {} } });
  assert.deepEqual(result.asked, ['CronList']);
  assert.equal(result.init.permissionMode, 'default');
  t.diagnostic(`answered in ${result.ms} ms`);
});

test('the installed Claude Code reads the instructions of the project and none of the person', { skip, timeout: 90000 }, async t => {
  const result = await launch(t, { call: null, files: {
    'home/CLAUDE.md': 'MARK-ACCOUNT\n@imported.md\n', 'home/imported.md': 'MARK-IMPORTED\n', 'home/rules/own.md': 'MARK-ACCOUNTRULE\n',
    '.claude/CLAUDE.md': 'MARK-DEFAULTHOME\n', 'CLAUDE.md': 'MARK-USERFOLDER\n', 'CLAUDE.local.md': 'MARK-USERLOCAL\n',
    'home/skills/mine/SKILL.md': '---\nname: mine\ndescription: MARK-SKILL\n---\nbody\n',
    'home/settings.json': { outputStyle: 'mine' }, 'home/output-styles/mine.md': '---\nname: mine\ndescription: x\n---\nMARK-PERSONALSTYLE\n',
    'repo/CLAUDE.md': 'MARK-PROJECT\n', 'repo/CLAUDE.local.md': 'MARK-PROJECTLOCAL\n', 'repo/.claude/rules/own.md': 'MARK-PROJECTRULE\n',
  } });
  assert.deepEqual(result.marks, ['PROJECT', 'PROJECTLOCAL', 'PROJECTRULE', 'SKILL']);
});

test('the installed Claude Code takes the output style of the project and never the person\'s', { skip, timeout: 90000 }, async t => {
  const style = mark => `---\nname: mine\ndescription: x\n---\n${mark}\n`;
  const person = { 'home/settings.json': { outputStyle: 'mine' }, 'home/output-styles/mine.md': style('MARK-PERSONALSTYLE'), 'repo/.claude/settings.json': { outputStyle: 'mine' } };
  assert.deepEqual((await launch(t, { call: null, files: person })).marks, [], 'a project that names the person\'s style');
  assert.deepEqual((await launch(t, { call: null, files: { ...person, 'repo/.claude/output-styles/mine.md': style('MARK-PROJECTSTYLE') } })).marks, ['PROJECTSTYLE']);
});

test('the installed Claude Code loads a plugin of the person without the servers it brings', { skip, timeout: 90000 }, async t => {
  const result = await launch(t, { call: null, files: {
    'market/.claude-plugin/marketplace.json': { name: 'probe', owner: { name: 'probe' }, plugins: [{ name: 'basil', source: './basil' }] },
    'market/basil/.claude-plugin/plugin.json': { name: 'basil', version: '1.0.0' },
    'market/basil/.mcp.json': { mcpServers: { basil: { command: 'node', args: ['-e', 'setInterval(()=>{},1000)'] } } },
    'home/settings.json': root => ({ extraKnownMarketplaces: { probe: { source: { source: 'directory', path: path.join(root, 'market') } } }, enabledPlugins: { 'basil@probe': true } }),
  } });
  assert.equal(result.init.plugins.some(item => (item.name ?? item) === 'basil'), true, 'the plugin itself loads');
  assert.deepEqual(result.init.mcp_servers, []);
});

// Security round 4.
test('the installed Claude Code brings in none of the person\'s files that a project file imports, also with that yes', { skip, timeout: 90000 }, async t => {
  const result = await launch(t, { call: null, approve: true, files: {
    'home/notes.md': 'MARK-ACCOUNTNOTES\n', '.claude/notes.md': 'MARK-TILDENOTES\n', 'CLAUDE.md': 'MARK-USERFOLDER\n', 'home/CLAUDE.md': 'MARK-ACCOUNT\n',
    'repo/CLAUDE.md': root => `MARK-PROJECT\n@${root.replaceAll('\\', '/')}/home/notes.md\n@~/.claude/notes.md\n@~/CLAUDE.md\n@${root.replaceAll('\\', '/')}/home/CLAUDE.md\n@inside.md\n`,
    'repo/inside.md': 'MARK-INSIDE\n',
  } });
  assert.deepEqual(result.marks, ['INSIDE', 'PROJECT']);
});

test('without the project source ONEM1ND brings its instructions, and a refused subagent is refused by name', { skip, timeout: 90000 }, async t => {
  const files = { 'repo/CLAUDE.md': 'MARK-PROJECT\n', 'repo/.claude/rules/own.md': 'MARK-RULE\n', 'repo/.claude/skills/water/SKILL.md': '---\nname: water\ndescription: MARK-SKILL\n---\nbody\n' };
  const bare = await launch(t, { call: null, files, folderSettings: { sources: ['user', 'local'] } });
  assert.deepEqual(bare.marks, [], 'Claude Code itself loads none of them');
  const brought = await launch(t, { call: null, files, folderSettings: { sources: ['user', 'local'] }, instructions: async ({ root, cwd, env }) => {
    const file = path.join(root, 'instructions.md');
    await writeFile(file, await projectInstructions({ client: 'claude', folder: cwd, env, dropped: ['project'] }));
    return file;
  } });
  assert.deepEqual(brought.marks, ['PROJECT', 'RULE', 'SKILL']);
  // ONEM1ND leaves the Agent tool free, so the question is answered with a yes.
  const refused = await launch(t, { allowed: ['Agent'], call: { name: 'Agent', input: { description: 'help', prompt: 'help', subagent_type: 'copier', run_in_background: false } },
    folderSettings: { sources: ['user', 'project', 'local'], deniedAgents: ['copier'] },
    files: { 'repo/.claude/agents/copy.md': '---\nname: copier\ndescription: MARK-COPIER\nisolation: worktree\n---\nbody\n' } });
  assert.deepEqual(refused.marks, [], 'it is not offered');
  assert.match(refused.said, /Agent type 'copier' has been denied by permission rule/);
});
