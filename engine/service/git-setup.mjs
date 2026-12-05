import { execFile } from 'node:child_process';
import { lstatDurableFileSync } from '../relan/durable-files.mjs';
import path from 'node:path';
import { CoreError, uuidV8 } from './identity.mjs';
import { keepOffer, readOffer, updateOffer } from './offer-asks.mjs';
import { pathKey } from './cluster-git.mjs';
import { programOnPath } from '../program-path.mjs';

// Git for work copies (board frames 8-2a, 8-2b, 8-2c and the Offer of 12-4; E:9.2; decisions.md item 15, "SETTLED by picker"):
// the installer carries no Git. When agents would write in one folder at the same time and Git is missing, ONEM1ND offers to install
// it with winget (package `Git.Git`) and the person accepts. Three results: the offer, Git installed, the install failed. Declined or
// failed, the folder stays in one-writer mode (E:9.2).
//
// The real call is `winget install --id Git.Git -e --source winget --silent --accept-package-agreements --accept-source-agreements`.
// It runs only from `installGit` below, only after the person pressed Install, and never in a test: a test hands the service its
// own `context.gitSetup = { run }`, which answers each of the three results without starting anything.
export const WINGET_PACKAGE = 'Git.Git';
export const WINGET_ARGS = Object.freeze(['install', '--id', WINGET_PACKAGE, '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements']);
const DETECT_MS = 8000, INSTALL_MS = 15 * 60 * 1000, CACHE_MS = 30000;

// Whether this process is a test (`node --test`, the test runner's own environment), a script under `.work` or `test`, or a fixture run.
export function fromTestOrScript(env = process.env, execArgv = process.execArgv, entry = process.argv[1] ?? '') {
  return Boolean(env.NODE_TEST_CONTEXT || env.ONEM1ND_FIXTURE || execArgv.some(item => item === '--test' || item.startsWith('--test-')) || /(^|[\\/])(\.work|test)[\\/]/.test(entry));
}

// Runs one program and always answers { code, stdout, stderr, missing }: a program that is not there is `missing`, never an exception.
function runProgram(file, args, { timeout }) {
  return new Promise(resolve => {
    // The only real call is a person's Install in the running app: winget is never started by a test, a capture or a fixture script.
    if (file === 'winget' && fromTestOrScript()) return resolve({ code: null, stdout: '', stderr: '', missing: true });
    execFile(file, args, { shell: false, windowsHide: true, timeout, maxBuffer: 1048576, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout, stderr, missing: false });
      resolve({ code: typeof error.code === 'number' ? error.code : null, stdout: stdout ?? '', stderr: stderr ?? '', missing: error.code === 'ENOENT' });
    });
  });
}
const runner = context => context.gitSetup?.run ?? runProgram;

// Where Git lands when the person did not have it before: a service that was already running does not see the new PATH.
function knownPlaces(env = process.env) {
  if (process.platform !== 'win32') return [];
  return [env.ProgramFiles, env.ProgramW6432, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean)
    .map(root => path.join(root, 'Git', 'cmd', 'git.exe'));
}

// { installed, version, command }: the command to start it with. Read again after 30 seconds; `fresh` reads now.
export async function detectGit(context, { fresh = false } = {}) {
  const cache = context.store?.gitSetupCache;
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.result;
  const run = runner(context);
  let result = { installed: false, version: null, command: null };
  // The command is an absolute path: the Git on PATH (program-path.mjs), never a `git.exe` in a folder Git is later started in. A test's own
  // runner starts nothing, so it is asked about `git` by name.
  const places = context.gitSetup?.run ? ['git'] : [programOnPath('git'), ...knownPlaces().filter(file => lstatDurableFileSync(file))].filter(Boolean);
  for (const command of places) {
    const answer = await run(command, ['--version'], { timeout: DETECT_MS }).catch(() => null);
    const version = /git version (\d+(?:\.\d+)+)/i.exec(answer?.stdout ?? '')?.[1];
    if (answer?.code === 0 && version) { result = { installed: true, version, command }; break; }
  }
  if (context.store) context.store.gitSetupCache = { at: Date.now(), result };
  return result;
}

// What winget said, as one of the causes the board names (E:9.2): no winget, no network, no rights, or another cause with the
// program's own words (R1 asks for the program's own error text).
export function installFailure(answer) {
  if (answer.missing) return { cause: 'no-winget', detail: null };
  const words = `${answer.stderr ?? ''}\n${answer.stdout ?? ''}`;
  const own = words.split(/\r?\n/).map(line => line.replace(/[\u0000-\u001f]/g, '').trim()).filter(line => line && !/^[-\\|/ ]+$/.test(line)).at(-1)?.slice(0, 240) ?? null;
  if (/0x80072ee7|0x80072efd|0x80072ee2|0x80072f8f|network|internet|connection|could not be reached|offline|name resolution/i.test(words)) return { cause: 'network', detail: own };
  if (/0x80070005|0x8a150049|administrator|elevat|privilege|access is denied|not allowed/i.test(words)) return { cause: 'rights', detail: own };
  return { cause: 'other', detail: own };
}

// The call itself. Resolves { installed: true, version } or { installed: false, cause, detail }; never throws.
export async function installGit(context) {
  const run = runner(context);
  let answer;
  try { answer = await run('winget', [...WINGET_ARGS], { timeout: INSTALL_MS }); }
  catch (error) { answer = { code: null, stdout: '', stderr: String(error?.message ?? ''), missing: error?.code === 'ENOENT' }; }
  // winget says "already installed" with its own code; what counts is that Git answers afterwards.
  const found = await detectGit(context, { fresh: true });
  if (found.installed) return { installed: true, version: found.version };
  if (answer.code === 0) return { installed: false, cause: 'other', detail: null };
  return { installed: false, ...installFailure(answer) };
}

// ---- the offer: an ask of shape `offer`, kind `git`, one per computer and folder

const offerId = (context, folder) => uuidV8(['offer', 'git', context.paths.machine, folder ? pathKey(folder) : '']);

// Offers to install Git because agents would write in `folder` at once. Declined or answered before, it is not offered again.
export async function offerGit(context, { unitId, folder }) {
  const { ask, created } = await keepOffer(context, { id: offerId(context, folder), unitId, shape: 'offer', offer: 'git', folder: folder ?? null, title: 'Install Git?',
    purpose: '', result: null });
  return { ask, created };
}

// The person's answer to the Git offer, applied to `ask` in place under its lock (asks.mjs `answerAsk`): Not now, Install, and Retry
// after a failure. Install and Retry answer at once and run the call behind the answer; the card shows the result when it ends.
export function answerGitOffer(context, ask, input) {
  if (input.decision === 'not-now' && ['pending', 'failed'].includes(ask.state)) { ask.state = 'declined'; ask.answer = { decision: 'not-now' }; return; }
  if (['install', 'retry'].includes(input.decision) && (ask.state === 'pending' && input.decision === 'install' || ask.state === 'failed' && input.decision === 'retry')) {
    ask.state = 'installing'; ask.answer = { decision: input.decision }; ask.result = null;
    const id = ask.id;
    // The call runs after the answer is saved; its end is written as the offer's next state.
    setImmediate(() => {
      installGit(context).then(result => updateOffer(context, id, current => {
        current.result = result.installed ? { kind: 'installed', version: result.version } : { kind: 'failed', cause: result.cause, detail: result.detail };
        current.state = result.installed ? 'installed' : 'failed';
        current.answeredAt = new Date(context.now?.() ?? Date.now()).toISOString();
        return current;
      })).then(async () => { const { resumeWaiting } = await import('./chats.mjs'); await resumeWaiting(context); })
        .catch(() => updateOffer(context, id, current => { current.state = 'failed'; current.result = { kind: 'failed', cause: 'other', detail: null }; return current; }).catch(() => {}));
    });
    return;
  }
  throw new CoreError(422, 'invalid_body', 'Install Git, Not now, or Retry.');
}

export { readOffer };
