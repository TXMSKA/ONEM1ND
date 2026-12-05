import { ProgramError, installProgram, detectPrograms } from '../setup-programs.mjs';

// Install from Settings > Local (Tom, 2026-12-03): a Lyra or Ollama that is not on this computer is downloaded from its official
// source and installed by the same code as the installer's step (engine/setup-programs.mjs: HTTPS only, the published checksum is
// checked before anything runs). Lyra needs Ollama, so installing Lyra installs Ollama first when it is missing, and a failed Ollama
// stops there.
//
// The state of each program is kept in the service's memory (`owner.localInstalls`) and goes out with `GET /settings/local` as
// `install: { phase, done, total, kind }`: `waiting` (Lyra, while Ollama installs), `downloading`, `installing`, `failed`
// (kind `download`: the file did not arrive or did not match its checksum; kind `install`: its installer failed). A state that is
// not there means no install is running or failed: the program is found, or it can be installed. A failed state stays until the
// person presses Retry, which starts the job again. `owner.programOptions` carries the stand-ins of the tests (the same as the
// installer's `options.programs`); a process run by the test runner without them downloads nothing and the install fails.

const underTest = () => Boolean(process.env.NODE_TEST_CONTEXT) || process.execArgv.includes('--test');
export const INSTALL_PROGRAMS = Object.freeze(['ollama', 'lyra']);

const states = owner => owner.localInstalls ??= new Map();

// What the panel carries for one program, or nothing.
export function installPublic(owner, program) {
  const state = states(owner).get(program);
  return state ? { phase: state.phase, done: state.done, total: state.total, ...(state.kind ? { kind: state.kind } : {}) } : undefined;
}

// A job is running while some program is waiting, downloading or installing.
export const installRunning = owner => [...states(owner).values()].some(state => state.phase !== 'failed');

// The programs found in the folders their own installers use, which a service started before the install does not have on its Path.
export async function foundInFolders(owner) {
  return detectPrograms({ env: owner.env ?? process.env, find: async () => null });
}

// The programs one install needs, in order: Ollama first, for either of them.
export function installChain(program, found) {
  const chain = [];
  if (!found.ollama) chain.push('ollama');
  if (program === 'lyra' && !found.lyra) chain.push('lyra');
  return chain;
}

// Starts the job and answers at once with the job's promise (the route does not wait for it). `finish(program)` runs after the
// last file is installed, or at once for a program that is already here, and turns the program on.
export function startInstall(owner, program, found, finish) {
  const chain = installChain(program, found);
  for (const [index, name] of chain.entries()) states(owner).set(name, { phase: index ? 'waiting' : 'downloading', done: 0, total: null });
  if (!chain.length) states(owner).set(program, { phase: 'installing', done: 1, total: 1 });
  const options = owner.programOptions ?? null;
  return (async () => {
    for (const name of chain) {
      states(owner).set(name, { phase: 'downloading', done: 0, total: null });
      try {
        if (!options && underTest()) throw new ProgramError(name, 'download', 'No real download runs under the test runner.');
        await installProgram(name, { ...options, env: options?.env ?? owner.env ?? process.env, onProgress: progress => {
          states(owner).set(name, progress.phase === 'installing' ? { phase: 'installing', done: 1, total: 1 } : { phase: 'downloading', done: progress.done, total: progress.total });
        } });
      } catch (error) {
        const failed = { phase: 'failed', kind: error?.kind === 'download' ? 'download' : 'install', done: 0, total: null };
        // The program that failed and the one the person asked for show it.
        for (const shown of new Set([name, program])) states(owner).set(shown, failed);
        return false;
      }
      // The program that was asked for keeps its state until it is turned on, so the row never shows it found and off in between.
      if (name !== program) states(owner).delete(name);
    }
    try { await finish(program); } catch { states(owner).set(program, { phase: 'failed', kind: 'install', done: 0, total: null }); return false; }
    states(owner).delete(program);
    return true;
  })();
}
