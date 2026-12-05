// Every test and probe that starts an installed agent program goes through here. It starts only when the account's folder
// and the user folder it is given are throwaway folders under the test's own temporary root, so a test can never reach the
// person's account, whatever the program does with the other variables. Importing this file also refuses such a start from
// anywhere else in the test's process, the service under test included.
import childProcess from 'node:child_process';
import { realpathSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const ACCOUNT = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', cursor: 'CURSOR_DATA_DIR' };
const CHECKED = [...Object.values(ACCOUNT), 'USERPROFILE', 'HOME'];

// The folder as the disk knows it, also when its last parts are not there yet.
function real(folder) {
  const full = path.resolve(folder);
  try { return realpathSync.native(full); } catch {
    const parent = path.dirname(full);
    return parent === full ? full : path.join(real(parent), path.basename(full));
  }
}

const under = (root, folder) => {
  const relative = path.relative(root, folder);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const variable = (env, name) => Object.entries(env ?? {}).find(([key]) => key.toUpperCase() === name)?.[1];

function refuse(why) {
  throw Object.assign(new Error(`The installed program is not started: ${why}.`), { code: 'ENOENT' });
}

export function assertThrowaway(client, env, root, required = [ACCOUNT[client], 'USERPROFILE', 'HOME']) {
  if (!ACCOUNT[client]) refuse(`${client} is not a known program`);
  if (!root || !under(real(os.tmpdir()), real(root))) refuse('the test has no temporary root of its own');
  const within = real(root);
  const seen = new Set();
  // Windows reads a variable's name in any letter case, so every spelling is checked.
  for (const [key, value] of Object.entries(env ?? {})) {
    const name = key.toUpperCase();
    if (!CHECKED.includes(name) || value === undefined) continue;
    seen.add(name);
    const folder = value ? real(value) : null;
    if (!folder || folder !== within && !under(within, folder)) refuse(`${name} is not a throwaway folder of this test`);
  }
  for (const name of required) if (!seen.has(name)) refuse(`${name} is not set`);
}

// Which installed program a start names, by its file or the script it runs. A file inside the temporary folder is a
// stand-in a test wrote.
export function programNamed(command, args = []) {
  for (const word of [command, args?.[0]]) {
    if (typeof word !== 'string' || !word) continue;
    if (path.isAbsolute(word) && under(real(os.tmpdir()), real(word))) continue;
    const slashed = word.replaceAll('\\', '/').toLowerCase();
    const name = slashed.split('/').at(-1);
    if (/^claude(?:\.exe|\.cmd|\.ps1)?$/.test(name) || /@anthropic-ai\/claude-code\//.test(slashed)) return 'claude';
    if (/^codex(?:\.exe|\.cmd|\.ps1)?$/.test(name) || /@openai\/codex\//.test(slashed)) return 'codex';
    if (/^cursor-agent(?:\.exe|\.cmd|\.ps1)?$/.test(name) || /\/cursor-agent\/versions\//.test(slashed)) return 'cursor';
    // The first word is the program; a later one is a script only when it is a path.
    if (word === command && !/^node(?:\.exe)?$/.test(name)) return null;
  }
  return null;
}

// For a start that goes past the helper: the user folder it is given is the throwaway root of its other folders. Cursor has
// no account variable a test always sets.
function assertStart(command, args, options) {
  const client = programNamed(command, args);
  if (!client) return;
  const env = options?.env ?? process.env;
  assertThrowaway(client, env, variable(env, 'USERPROFILE'), ['USERPROFILE', 'HOME', ...(client === 'cursor' ? [] : [ACCOUNT[client]])]);
}

if (!childProcess.onem1ndGuarded) {
  for (const kind of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    const start = childProcess[kind];
    const check = (command, args, options) => assertStart(command, Array.isArray(args) ? args : [], Array.isArray(args) ? options : args);
    childProcess[kind] = function (command, args, options, ...rest) {
      check(command, args, options);
      return start.call(this, command, args, options, ...rest);
    };
    // execFile has a promise form of its own, which the wrapper keeps.
    const promised = start[promisify.custom];
    if (promised) childProcess[kind][promisify.custom] = (command, args, options) => { check(command, args, options); return promised(command, args, options); };
  }
  childProcess.onem1ndGuarded = true;
  syncBuiltinESMExports();
}

export function startInstalled(client, root, command, args, options) {
  assertThrowaway(client, options?.env, root);
  return childProcess.spawn(command, args, options);
}
