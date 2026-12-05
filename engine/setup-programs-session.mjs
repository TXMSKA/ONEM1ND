import { text } from './texts.mjs';
import { PROGRAM_ORDER, PROGRAM_SOURCES, detectPrograms, installProgram } from './setup-programs.mjs';

// The installer's step "Installing Lyra and Ollama" (boards 1-4g and 1-4h). It sits after "Starting the service" and before
// "Opening the Map", and exists only when a program the person ticked in Additionals is not on this computer.
//
// The state lives in the session (`session.programs`), not in the checkpoint: the checkpoint's phases are the install proper, and a
// program that could not be downloaded leaves ONEM1ND installed. A step that stopped here is taken up by Retry (the failed
// program is tried again) or by Continue (the install goes on to the Map without it).
//
// `session.programOptions` carries the stand-ins of the tests: `detect`, `sources` (a loopback address per program), `run`,
// `extract`, `tempRoot`, `fetchImpl`, `idleMs`. A process run by the test runner that gives none installs nothing.

const MB = 1e6;
const underTest = () => Boolean(process.env.NODE_TEST_CONTEXT) || process.execArgv.includes('--test');

// What the person ticked: Lyra includes Ollama, so a ticked Lyra is a ticked Ollama.
function wanted(session) {
  const chosen = session.answers.additionals ?? {};
  return { ollama: chosen.lyra === true || chosen.ollama === true, lyra: chosen.lyra === true };
}

async function ensurePlan(session) {
  const state = session.programs ??= { plan: undefined, present: {}, results: {}, running: null, progress: null, failed: null, skipped: false, elapsedMs: 0, startedAt: null };
  if (state.plan !== undefined) return state;
  const choice = wanted(session);
  const options = session.programOptions;
  if (!choice.ollama && !choice.lyra || !options && underTest()) { state.plan = []; return state; }
  state.present = await (options?.detect ?? detectPrograms)({ env: session.env ?? process.env }).catch(() => ({ ollama: false, lyra: false }));
  state.plan = PROGRAM_ORDER.filter(program => choice[program] && !state.present[program]);
  return state;
}

// What the record of the Additionals holds once setup has dealt with the two programs (setup.mjs `saveAdditionals`).
export function programOutcome(session) {
  const state = session.programs, choice = wanted(session), outcome = { programs: {} };
  for (const program of PROGRAM_ORDER) {
    const here = state.present[program] === true;
    const result = state.results[program];
    outcome.programs[program] = !choice[program] ? 'not-chosen' : result ?? (here ? 'present' : 'skipped');
  }
  const isOn = program => ['present', 'installed'].includes(outcome.programs[program]);
  outcome.ollama = isOn('ollama');
  // Lyra on means Ollama on: a Lyra that is here beside an Ollama that could not be installed is not turned on.
  outcome.lyra = isOn('lyra') && outcome.ollama;
  if (isOn('lyra') && !outcome.lyra) outcome.programs.lyra = 'skipped';
  return outcome;
}

// Runs the step. True when it stopped on a failure and waits for Retry or Continue; false when the install may go on.
export async function runPrograms(session, record) {
  const state = await ensurePlan(session);
  // The record is advisory here: one that was changed or made invalid since the folder step is left as it is and the install goes on.
  if (state.skipped || !state.plan.length) { await record(session, programOutcome(session)).catch(() => {}); return false; }
  state.failed = null;
  const options = session.programOptions ?? {};
  for (const program of state.plan) {
    if (state.results[program] === 'installed') continue;
    state.running = program; state.startedAt = Date.now(); state.progress = { phase: 'downloading', done: 0, total: null };
    try {
      await installProgram(program, { ...options, env: session.env ?? process.env, onProgress: progress => { state.progress = progress; } });
      state.results[program] = 'installed';
    } catch (error) {
      const kind = error?.kind === 'download' ? 'download' : 'install';
      state.failed = { program, kind, message: String(error?.message ?? error) };
      state.results[program] = `${kind}-failed`;
    }
    state.elapsedMs += Date.now() - state.startedAt; state.running = null; state.startedAt = null; state.progress = null;
    if (state.failed) { await record(session, programOutcome(session)).catch(() => {}); return true; }
  }
  await record(session, programOutcome(session)).catch(() => {});
  return false;
}

// Continue after a failure: the install goes on to the Map without the program, and the record says it is off.
export function skipPrograms(session) {
  const state = session.programs;
  if (!state?.failed) return false;
  state.skipped = true; state.failed = null;
  return true;
}

const names = plan => plan.length > 1 ? 'wProgramsBoth' : plan[0] === 'ollama' ? 'wProgramsOllama' : 'wProgramsLyra';
const megabytes = (bytes, round) => Math[round](bytes / MB).toLocaleString('en');

function sentence(language, state) {
  const name = PROGRAM_SOURCES[state.running].name, { phase, done, total } = state.progress ?? { phase: 'downloading', done: 0, total: null };
  if (phase === 'installing') return { sentence: text(language, 'wProgramInstall', { name }), done: 1, total: 1 };
  return { sentence: total === null ? text(language, 'wProgramDownloadUnknown', { name, done: megabytes(done, 'floor') })
    : text(language, 'wProgramDownload', { name, done: megabytes(done, 'floor'), total: megabytes(total, 'round') }), done, total };
}

// Adds the row, and after a failure the card and the two buttons, to the service step and to the finished step.
export async function withPrograms(session, base) {
  if (!['service', 'ready'].includes(base.id) || !Array.isArray(base.progress)) return base;
  const state = await ensurePlan(session), language = base.language;
  if (!state.plan.length) return base;
  const open = base.progress.findIndex(row => row.id === 'open');
  const finished = state.plan.every(program => state.results[program] === 'installed');
  const elapsed = state.elapsedMs + (state.running ? Date.now() - state.startedAt : 0);
  const row = { id: 'programs', label: text(language, names(state.plan)), elapsedSeconds: elapsed > 0 ? Math.ceil(elapsed / 1000) : null,
    state: state.running ? 'busy' : state.failed || state.skipped ? 'fail' : finished ? 'done' : 'todo' };
  if (state.running) { const found = sentence(language, state); row.sync = { phase: state.progress?.phase ?? 'downloading', done: found.done, total: found.total, detail: found.sentence }; }
  base.progress = [...base.progress.slice(0, open < 0 ? base.progress.length : open), row, ...base.progress.slice(open < 0 ? base.progress.length : open)];
  // While the programs install the checkpoint is already at the Map; its row waits.
  if (state.running) for (const item of base.progress) if (item.id === 'open' && item.state === 'busy') item.state = 'todo';
  if (state.failed && !base.failure) {
    const name = PROGRAM_SOURCES[state.failed.program].name;
    const title = text(language, state.failed.kind === 'download' ? 'wProgramNotDownloaded' : 'wProgramNotInstalled', { name });
    const detail = text(language, 'wProgramLater', { name });
    base.failure = { code: 'program_failed', headline: title, body: detail, card: { title, detail } };
    base.programs = { failed: true, program: state.failed.program, kind: state.failed.kind, message: state.failed.message, continue: text(language, 'continue') };
    base.action = text(language, 'retry');
  }
  return base;
}
