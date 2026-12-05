import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { assertThrowaway, programNamed, startInstalled } from './installed-program.mjs';

test('an installed program starts only with throwaway account and user folders of the test', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-guard-'));
  const other = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-other-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); await rm(other, { recursive: true, force: true }); });
  const home = path.join(root, 'home');
  await mkdir(home);
  const own = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', cursor: 'CURSOR_DATA_DIR' };
  const throwaway = client => ({ USERPROFILE: root, HOME: root, [own[client]]: home });
  const marker = path.join(root, 'started');
  // A stand-in for the program: it would leave a mark if it were started.
  const start = (client, env, inside = root) => startInstalled(client, inside, process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`], { env: { SystemRoot: process.env.SystemRoot, ...env } });
  const refused = /The installed program is not started/;

  for (const client of ['claude', 'codex', 'cursor']) {
    assert.doesNotThrow(() => assertThrowaway(client, throwaway(client), root));
    for (const name of [own[client], 'USERPROFILE', 'HOME']) {
      const { [name]: _, ...without } = throwaway(client);
      assert.throws(() => start(client, without), refused, `${client} without ${name}`);
    }
    for (const folder of [os.homedir(), path.join(os.homedir(), '.codex'), other, os.tmpdir(), path.join(root, '..'), '']) {
      for (const name of [own[client], 'USERPROFILE', 'HOME']) assert.throws(() => start(client, { ...throwaway(client), [name]: folder }), refused, `${client} with ${name} at ${folder}`);
    }
  }
  // Another program's account folder, and a second spelling of a name, are checked too.
  assert.throws(() => start('codex', { ...throwaway('codex'), CLAUDE_CONFIG_DIR: path.join(os.homedir(), '.claude') }), refused);
  assert.throws(() => start('codex', { ...throwaway('codex'), userprofile: os.homedir() }), refused);
  assert.throws(() => start('codex', throwaway('codex'), os.homedir()), refused, 'a root outside the temporary folder');
  assert.throws(() => start('codex', throwaway('codex'), null), refused);
  assert.equal(existsSync(marker), false, 'nothing was started');

  const child = start('codex', throwaway('codex'));
  await new Promise(resolve => child.once('exit', resolve));
  assert.equal(existsSync(marker), true, 'and with throwaway folders it starts');
});

test('importing the guard refuses a start of an installed program with the person\'s folders from anywhere in the test', async () => {
  // PATH is empty, so a guard that failed would find nothing to start.
  const env = { PATH: '', USERPROFILE: os.homedir(), HOME: os.homedir() };
  const refused = /The installed program is not started/;
  for (const name of ['claude', 'codex', 'cursor-agent', 'claude.cmd']) {
    assert.throws(() => spawn(name, [], { env }), refused);
    assert.throws(() => spawnSync(name, [], { env }), refused);
    assert.throws(() => execFileSync(name, [], { env }), refused);
    assert.throws(() => execFile(name, [], { env }, () => {}), refused);
    assert.throws(() => promisify(execFile)(name, [], { env }), refused);
  }
  const installed = path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  assert.throws(() => spawn(process.execPath, [installed, 'app-server'], { env }), refused);
  assert.equal(programNamed(path.join(os.tmpdir(), 'stand-in', 'codex.exe')), null, 'a stand-in a test wrote');
  assert.equal(programNamed('git', ['codex']), null);
  // The promise form still answers with both outputs.
  const answered = await promisify(execFile)(process.execPath, ['-e', 'process.stdout.write("ok")']);
  assert.equal(answered.stdout, 'ok');
});
