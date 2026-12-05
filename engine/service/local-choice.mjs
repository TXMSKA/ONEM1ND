import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { findBinary } from '../discovery.mjs';
import { detectPrograms, lyraFolder, ollamaFolder } from '../setup-programs.mjs';
import { CoreError } from './identity.mjs';
import { assertNoLinks } from './paths.mjs';
import { atomicWrite, readBytes } from './store.mjs';

// ONEM1ND's choice to use Lyra and Ollama on this computer (Settings > Agents > Local; Tom, 2026-12-03).
//
// The choice is the `lyra` and `ollama` fields of the installer's own record, `additionals.json` in the service's local directory
// (engine/setup.mjs saveAdditionals: format `onem1nd-additionals-v1`, machine, status, knowledge, ollama, lyra, share, programs). A choice
// made in the installer shows in Settings and the other way round. Writing changes those two fields and keeps every other field of the
// record as it is. With no record both are on: ONEM1ND uses what is there.
// A record with `status: "recorded-only"` says what was ticked in the installer, not what holds: Settings reads both as off until the
// installer has dealt with the programs (status "applied": found or installed). A record whose `lyra` or `ollama` is not a boolean, or
// whose machine is not a name, is not a choice: it reads as both on and is never written over (422 corrupt_resource).
// Off means ONEM1ND stops using the program. ONEM1ND never stops, restarts or uninstalls it: every other app keeps its Lyra and its Ollama.
//   Lyra on also turns Ollama on (Lyra answers through Ollama). Ollama off does not touch Lyra: Lyra keeps using its own Ollama.
//   On: a program that is installed and not running is started, once, and never stopped by ONEM1ND afterwards.

const FORMAT = 'onem1nd-additionals-v1';
export const LOCAL_PROGRAMS = Object.freeze(['lyra', 'ollama']);

export const localPath = context => path.join(context.paths.localDirectory, 'additionals.json');

async function readRecord(context) {
  const file = localPath(context);
  await assertNoLinks(file);
  const source = await readBytes(context.store, file);
  if (!source) return null;
  let record;
  try { record = JSON.parse(source.toString('utf8')); } catch { return { broken: true }; }
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.format !== FORMAT) return { broken: true };
  const flag = value => value === undefined || typeof value === 'boolean';
  if (!flag(record.lyra) || !flag(record.ollama) || (record.machine !== undefined && typeof record.machine !== 'string')) return { broken: true };
  return record;
}

// A record that cannot be read, or that names another computer, is not a choice: both are on (nothing is taken away from the person).
// Computer names are compared without regard to letter case (setup writes the host name as the system gives it).
const sameMachine = (left, right) => String(left).toLowerCase() === String(right).toLowerCase();

export async function readLocalChoice(context) {
  if (!context.paths?.localDirectory || !context.store) return { lyra: true, ollama: true };
  const record = await readRecord(context);
  if (!record || record.broken || (record.machine !== undefined && context.paths.machine && !sameMachine(record.machine, context.paths.machine))) return { lyra: true, ollama: true };
  if (record.status === 'recorded-only') return { lyra: false, ollama: false };
  return { lyra: record.lyra !== false, ollama: record.ollama !== false };
}

// What stops Settings from writing the record: null when it can be written (or there is none), else the file, which Settings names
// (a record that is not setup's, or another computer's). An install from Settings asks this before anything is downloaded, because the
// install ends by writing the record and could only fail there (QA round 2, finding 5).
export async function recordProblem(context) {
  if (!context.paths?.localDirectory || !context.store) return null;
  const record = await readRecord(context);
  if (!record) return null;
  if (record.broken || (record.machine !== undefined && !sameMachine(record.machine, context.paths.machine))) return { file: localPath(context) };
  return null;
}

// Lyra and Ollama found by the person with Find in Settings > Local: the paths Find saved in settings-found-agents.json (the file the
// agents' Find writes), under the program's own id, each still a file. Local's detection reads them as the agents' rows do.
export async function foundByFind(context) {
  const found = {};
  if (!context?.paths?.localDirectory || !context.store) return found;
  const source = await readBytes(context.store, path.join(context.paths.localDirectory, 'settings-found-agents.json')).catch(() => null);
  let saved = {};
  try { saved = source ? JSON.parse(source.toString('utf8')) : {}; } catch { saved = {}; }
  for (const program of LOCAL_PROGRAMS) {
    const file = typeof saved?.[program] === 'string' && path.isAbsolute(saved[program]) ? saved[program] : null;
    if (file && (await lstat(file).catch(() => null))?.isFile()) found[program] = file;
  }
  return found;
}

export async function writeLocalChoice(context, choice) {
  const file = localPath(context);
  const record = await readRecord(context);
  if (record?.broken) throw new CoreError(422, 'corrupt_resource', 'The installer record is not valid; it is left as it is.');
  if (record && record.machine !== undefined && !sameMachine(record.machine, context.paths.machine)) throw new CoreError(409, 'machine_unavailable', 'The record belongs to another computer.');
  const next = { ...(record ?? { format: FORMAT, machine: context.paths.machine }), lyra: choice.lyra !== false, ollama: choice.ollama !== false };
  // A choice made in Settings holds from now on, so a record that only said what was ticked becomes one that says what holds.
  if (next.status === 'recorded-only') next.status = 'applied';
  const text = JSON.stringify(next, null, 2);
  await atomicWrite(context.store, file, Buffer.from(`${text}\n`), { privateFile: true });
  return { lyra: next.lyra, ollama: next.ollama };
}

// The choice after one program is turned on or off. Lyra on turns Ollama on; nothing else follows another.
export function nextLocalChoice(choice, program, on) {
  if (!LOCAL_PROGRAMS.includes(program)) throw new CoreError(404, 'program_not_found', 'There is no such local program.');
  const next = { ...choice, [program]: on === true };
  if (program === 'lyra' && on === true) next.ollama = true;
  return next;
}

// What starts a program that is installed and not running. `lyra serve` and `ollama serve` are each program's own foreground
// service command; they are run detached, so ONEM1ND holds nothing of them and never stops them. A process run by the test runner
// starts nothing unless the test gives its own `startProgram`.
const COMMANDS = Object.freeze({ lyra: ['lyra', ['serve']], ollama: ['ollama', ['serve']] });

// The program's command: on the Path, or in the folder its own installer uses (a program installed from Settings or by setup after this
// service started is not on this service's Path). Lyra's own install has no launcher in that folder, so its node runs its command line.
async function commandOf(program, env, context) {
  const [binary, args] = COMMANDS[program];
  const onPath = await findBinary(binary, env).catch(() => null);
  if (onPath) return { command: onPath, args };
  // The program the person found with Find in Settings > Local, where it is.
  const found = (await foundByFind(context))[program];
  if (found) return { command: found, args };
  const here = await detectPrograms({ env, find: async () => null });
  if (program === 'ollama' && here.ollama) return { command: path.join(ollamaFolder(env), 'ollama.exe'), args };
  if (program === 'lyra' && here.lyra) return { command: path.join(lyraFolder(env), 'node.exe'), args: [path.join(lyraFolder(env), 'lib', 'cli', 'src', 'main.js'), ...args] };
  return null;
}

export async function startProgram(context, program) {
  if (typeof context.startProgram === 'function') return context.startProgram(program);
  if (process.env.NODE_TEST_CONTEXT || process.execArgv.includes('--test')) return false;
  const env = context.env ?? process.env;
  const found = await commandOf(program, env, context);
  if (!found) return false;
  const { command, args } = found;
  try {
    // A .cmd or .bat file is run by the command interpreter, with the program's own fixed arguments.
    const script = process.platform === 'win32' && /.(?:cmd|bat)$/i.test(command);
    const child = spawn(script ? (env.ComSpec || 'cmd.exe') : command, script ? ['/d', '/c', command, ...args] : args, { shell: false, detached: true, stdio: 'ignore', windowsHide: true, env });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch { return false; }
}
