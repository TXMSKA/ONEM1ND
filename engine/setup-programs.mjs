import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { findBinary } from './discovery.mjs';

// Setup downloads and installs Lyra and Ollama when the person ticked them in Additionals and they are not on this computer
// (Tom, 2026-12-03). Each file comes from its official address over HTTPS, is checked against the checksum its publisher
// publishes, and runs only when it matches.
//
// Ollama: OllamaSetup.exe, run with the arguments Ollama's own install.ps1 passes (/VERYSILENT /NORESTART /SUPPRESSMSGBOXES;
//   docs.ollama.com/windows lists only /DIR), checked against the sha256sum.txt of the same GitHub release, whose line for the
//   installer reads "<sha256>  ./OllamaSetup.exe". The release tag is read once (the API's "latest release") and both files come from
//   that tag, so a version published while setup runs can never make a good file fail its check.
// Lyra: the console zip of the public TXMSKA/lyra-releases (the "without its app" install of its own install.ps1): lyra-x64.zip,
//   checked against the release's SHA256SUMS.txt, unpacked into %LOCALAPPDATA%\Programs\Lyra and finished with `lyra install`. Its
//   release tag is read once too (its install.ps1 names "latest/download"; the same release by tag), so both files come from one release.
//   Neither Lyra file installs Ollama (its install.ps1 says `lyra setup` asks before installing Ollama and the models), so Ollama
//   is installed as a program of its own and always first.
export const PROGRAM_SOURCES = Object.freeze({
  ollama: Object.freeze({ name: 'Ollama', file: 'OllamaSetup.exe',
    tag: 'https://api.github.com/repos/ollama/ollama/releases/latest',
    url: 'https://github.com/ollama/ollama/releases/download/{tag}/OllamaSetup.exe',
    sums: 'https://github.com/ollama/ollama/releases/download/{tag}/sha256sum.txt' }),
  lyra: Object.freeze({ name: 'Lyra', file: 'lyra-x64.zip',
    tag: 'https://api.github.com/repos/TXMSKA/lyra-releases/releases/latest',
    url: 'https://github.com/TXMSKA/lyra-releases/releases/download/{tag}/lyra-x64.zip',
    sums: 'https://github.com/TXMSKA/lyra-releases/releases/download/{tag}/SHA256SUMS.txt' }),
});
export const PROGRAM_ORDER = Object.freeze(['ollama', 'lyra']);
export const OLLAMA_ARGUMENTS = Object.freeze(['/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES']);
const LYRA_CLI = ['lib', 'cli', 'src', 'main.js'];
// Written into Lyra's folder before `lyra install` runs and taken out once it succeeded: a folder that still carries it holds an unpacked
// archive whose own install step did not finish. It is never taken as installed, and the next attempt replaces it.
const LYRA_PENDING = '.onem1nd-install-pending';
const MAX_REDIRECTS = 5;
const SUMS_LIMIT = 1024 * 1024;

// kind "download": the file did not arrive or did not match its checksum. kind "install": it arrived and its installer failed.
export class ProgramError extends Error {
  constructor(program, kind, message) { super(message); this.name = 'ProgramError'; this.program = program; this.kind = kind; }
}

const envValue = (env, name) => env?.[name] ?? env?.[Object.keys(env ?? {}).find(key => key.toLowerCase() === name.toLowerCase())];
async function exists(file) { return access(file).then(() => true, () => false); }
const localAppData = env => envValue(env, 'LOCALAPPDATA') ?? null;
export const lyraFolder = env => localAppData(env) ? path.join(localAppData(env), 'Programs', 'Lyra') : null;
export const ollamaFolder = env => localAppData(env) ? path.join(localAppData(env), 'Programs', 'Ollama') : null;

// Which of the two programs are on this computer: on the Path, or in the folder their own installers use.
export async function detectPrograms({ env = process.env, find = findBinary } = {}) {
  const ollamaHome = ollamaFolder(env), lyraHome = lyraFolder(env);
  const [ollamaPath, lyraPath, ollamaFile, lyraFile] = await Promise.all([
    find('ollama', env).catch(() => null), find('lyra', env).catch(() => null),
    ollamaHome ? exists(path.join(ollamaHome, 'ollama.exe')) : false,
    // Lyra is in its folder only when its install step finished (no marker of an unfinished one).
    lyraHome ? exists(path.join(lyraHome, ...LYRA_CLI)).then(here => here && exists(path.join(lyraHome, LYRA_PENDING)).then(pending => !pending)) : false,
  ]);
  return { ollama: Boolean(ollamaPath) || ollamaFile, lyra: Boolean(lyraPath) || lyraFile };
}

// The line of a sums file that names the file: "<64 hex>", spaces, an optional "*" and an optional "./", then the name.
export function expectedSum(text, file) {
  let found = null;
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(?:\.\/)?(.+?)\s*$/.exec(line);
    if (match && match[2] === file) found = match[1].toLowerCase();
  }
  return found;
}

function assertAddress(address, loopback) {
  const url = new URL(address);
  if (url.protocol === 'https:') return url;
  // Only a test passes its own sources, and only on this computer's loopback address.
  if (loopback && url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return url;
  throw new Error('Downloads use HTTPS.');
}

// One GET with redirects followed by hand: every hop must pass the same address rule.
async function open(program, address, { loopback, signal, fetchImpl = fetch }) {
  let url = assertAddress(address, loopback);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchImpl(url, { redirect: 'manual', signal, headers: { 'User-Agent': 'ONEM1ND-setup' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location');
      response.body?.cancel?.().catch(() => {});
      if (!next) throw new ProgramError(program, 'download', 'The redirect has no address.');
      url = assertAddress(new URL(next, url).href, loopback);
      continue;
    }
    if (!response.ok || !response.body) { response.body?.cancel?.().catch(() => {}); throw new ProgramError(program, 'download', `The server answered ${response.status}.`); }
    return response;
  }
  throw new ProgramError(program, 'download', 'Too many redirects.');
}

// The release tag a source names: one small JSON read ({"tag_name": "v0.40.19"}), checked to look like a version before it goes into an address.
async function releaseTag(program, source, { loopback, signal, fetchImpl }) {
  const response = await open(program, source.tag, { loopback, signal, fetchImpl });
  let tag;
  try { tag = JSON.parse(await readText(program, response, SUMS_LIMIT)).tag_name; } catch { tag = null; }
  if (typeof tag !== 'string' || !/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) throw new ProgramError(program, 'download', 'The release has no usable version tag.');
  return tag;
}

// The checksum file is small text; the file itself is streamed to disk, hashed on the way, and refused on a mismatch.
export async function downloadVerified(program, { source: named, directory, loopback = false, onProgress = () => {}, idleMs = 60000, fetchImpl }) {
  const watch = new AbortController();
  let timer = null;
  const touch = () => { clearTimeout(timer); timer = setTimeout(() => watch.abort(), idleMs); timer.unref?.(); };
  try {
    touch();
    let source = named;
    if (named.tag) { const tag = await releaseTag(program, named, { loopback, signal: watch.signal, fetchImpl }); source = { ...named, url: named.url.replace('{tag}', tag), sums: named.sums.replace('{tag}', tag) }; }
    const sumsResponse = await open(program, source.sums, { loopback, signal: watch.signal, fetchImpl });
    const sumsText = await readText(program, sumsResponse, SUMS_LIMIT);
    const expected = expectedSum(sumsText, source.file);
    if (!expected) throw new ProgramError(program, 'download', `The checksum file has no line for ${source.file}.`);
    const response = await open(program, source.url, { loopback, signal: watch.signal, fetchImpl });
    const length = Number(response.headers.get('content-length'));
    const total = Number.isSafeInteger(length) && length > 0 ? length : null;
    const target = path.join(directory, source.file);
    const hash = createHash('sha256');
    let done = 0;
    onProgress({ phase: 'downloading', done, total });
    await pipeline(Readable.fromWeb(response.body), async function* tap(chunks) {
      for await (const chunk of chunks) { touch(); hash.update(chunk); done += chunk.length; onProgress({ phase: 'downloading', done, total }); yield chunk; }
    }, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
    if (hash.digest('hex') !== expected) throw new ProgramError(program, 'download', `${source.file} does not match its published checksum.`);
    if (total !== null && done !== total) throw new ProgramError(program, 'download', `${source.file} arrived incomplete.`);
    return target;
  } catch (error) {
    if (error instanceof ProgramError) throw error;
    throw new ProgramError(program, 'download', watch.signal.aborted ? 'The download stopped answering.' : String(error?.message ?? error));
  } finally { clearTimeout(timer); }
}

async function readText(program, response, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of Readable.fromWeb(response.body)) {
    size += chunk.length;
    if (size > limit) throw new ProgramError(program, 'download', 'The checksum file is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Runs a program and resolves with its exit code. Nothing goes through a shell.
export function runFile(file, args, { env = process.env, timeoutMs = 15 * 60 * 1000, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, cwd, windowsHide: true, stdio: 'ignore', shell: false });
    const timer = setTimeout(() => { child.kill(); reject(new Error('The installer did not finish in time.')); }, timeoutMs);
    timer.unref?.();
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve(code ?? 1); });
  });
}

// The zip is unpacked by tar.exe, which Windows ships (bsdtar reads zip files and refuses entries that leave the folder).
export async function extractZip(file, destination, { env = process.env } = {}) {
  const tar = path.join(envValue(env, 'SystemRoot') ?? envValue(env, 'windir') ?? 'C:\\Windows', 'System32', 'tar.exe');
  await mkdir(destination, { recursive: true });
  const code = await runFile(tar, ['-xf', file, '-C', destination], { env, timeoutMs: 10 * 60 * 1000 });
  if (code !== 0) throw new Error(`The archive could not be unpacked (exit ${code}).`);
}

async function installOllama(file, { env, run }) {
  // Ollama's own script writes this marker before it runs the installer, so the app starts hidden instead of opening its window.
  const base = localAppData(env);
  if (base) { await mkdir(path.join(base, 'Ollama'), { recursive: true }); await writeFile(path.join(base, 'Ollama', 'upgraded'), ''); }
  const code = await run(file, [...OLLAMA_ARGUMENTS], { env });
  if (code !== 0) throw new Error(`The installer ended with exit code ${code}.`);
}

async function installLyra(file, { env, run, extract }) {
  const folder = lyraFolder(env);
  if (!folder) throw new Error('LOCALAPPDATA is not set.');
  // What an earlier attempt left after its `lyra install` failed (it carries the marker) is replaced; anything else in the place is not ours.
  if (await exists(path.join(folder, LYRA_PENDING))) await rm(folder, { recursive: true, force: true });
  else if (await exists(folder)) throw new Error('A Lyra folder is already in place and is not a working install.');
  const unpacked = `${folder}.new`;
  await rm(unpacked, { recursive: true, force: true });
  try {
    await extract(file, unpacked, { env });
    const node = path.join(unpacked, 'node.exe');
    if (!await exists(node) || !await exists(path.join(unpacked, ...LYRA_CLI))) throw new Error('The archive is not a Lyra install.');
    await writeFile(path.join(unpacked, LYRA_PENDING), '');
    await rename(unpacked, folder);
  } catch (error) { await rm(unpacked, { recursive: true, force: true }); throw error; }
  const code = await run(path.join(folder, 'node.exe'), [path.join(folder, ...LYRA_CLI), 'install'], { env, cwd: folder });
  if (code !== 0) throw new Error(`lyra install ended with exit code ${code}.`);
  // Its install step succeeded: only now is the folder Lyra's.
  await rm(path.join(folder, LYRA_PENDING), { force: true });
}

// One install of a program at a time on this computer, whoever runs it: setup's step and Install in Settings > Local run in two
// processes (QA round 2, finding 6). Both take a lock file next to the program's folder (%LOCALAPPDATA%\Programs\Lyra.onem1nd-install.lock,
// Ollama's the same) that holds the id of the process installing. A second install waits, saying it is installing, and is done at once
// when the first one left the program in place. A lock whose process is gone is cleared; one being written (no id yet) is held for a
// few seconds.
const LOCK_SUFFIX = '.onem1nd-install.lock';
const LOCK_WAIT_MS = 30 * 60 * 1000;
export function installLockPath(program, env = process.env) {
  const folder = program === 'lyra' ? lyraFolder(env) : program === 'ollama' ? ollamaFolder(env) : null;
  return folder ? `${folder}${LOCK_SUFFIX}` : null;
}

function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

async function lockHolder(file) {
  const [content, info] = await Promise.all([readFile(file, 'utf8').catch(() => null), stat(file).catch(() => null)]);
  if (!info) return { gone: true };
  let pid = null;
  try { pid = JSON.parse(content).pid; } catch { pid = null; }
  if (!Number.isSafeInteger(pid)) return { held: Date.now() - info.mtimeMs < 10000, pid: null };
  return { held: processAlive(pid), pid };
}

async function takeInstallLock(program, env, { onWait = () => {}, pollMs = 1000, waitMs = LOCK_WAIT_MS } = {}) {
  const file = installLockPath(program, env);
  if (!file) return { waited: false, release: async () => {} };
  await mkdir(path.dirname(file), { recursive: true });
  const started = Date.now();
  let waited = false;
  for (;;) {
    try {
      await writeFile(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' });
      return { waited, release: () => rm(file, { force: true }).catch(() => {}) };
    } catch (error) { if (error?.code !== 'EEXIST') throw error; }
    const seen = await lockHolder(file);
    if (seen.gone) continue;
    if (!seen.held) {
      // Its process is gone: the lock is cleared, unless another install took it in between.
      const again = await lockHolder(file);
      if (!again.gone && !again.held && again.pid === seen.pid) await rm(file, { force: true }).catch(() => {});
      continue;
    }
    if (!waited) { waited = true; onWait(); }
    if (Date.now() - started > waitMs) throw new Error(`Another install of ${PROGRAM_SOURCES[program].name} is still running.`);
    // Not unref'd: a process whose only work is this wait stays alive for it.
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}

// Downloads, checks and installs one program. Resolves when it is installed; rejects with a ProgramError of kind "download"
// (nothing ran) or "install" (the file was good and its installer failed). `options` carries the stand-ins the tests use.
export async function installProgram(program, options = {}) {
  // A test names its own addresses for a program (name and file stay); nothing of the real ones is mixed in.
  const source = options.sources?.[program] ? { name: PROGRAM_SOURCES[program].name, file: PROGRAM_SOURCES[program].file, ...options.sources[program] } : PROGRAM_SOURCES[program];
  const env = options.env ?? process.env;
  let lock;
  try { lock = await takeInstallLock(program, env, { onWait: () => options.onProgress?.({ phase: 'installing' }), pollMs: options.lockPollMs, waitMs: options.lockWaitMs }); }
  catch (error) { throw new ProgramError(program, 'install', String(error?.message ?? error)); }
  try {
    // The other install (setup's or Settings') may have put the program in its folder while this one waited or since it was planned.
    if ((await detectPrograms({ env, find: async () => null }))[program]) return;
    await downloadAndInstall(program, source, env, options);
  } finally { await lock.release(); }
}

async function downloadAndInstall(program, source, env, options) {
  const directory = await mkdtemp(path.join(options.tempRoot ?? os.tmpdir(), 'onem1nd-program-')).catch(error => {
    throw new ProgramError(program, 'download', String(error?.message ?? error));
  });
  try {
    const file = await downloadVerified(program, { source, directory, loopback: Boolean(options.sources?.[program]), onProgress: options.onProgress, idleMs: options.idleMs, fetchImpl: options.fetchImpl });
    options.onProgress?.({ phase: 'installing' });
    try {
      if (process.platform !== 'win32' && !options.run) throw new Error('Setup installs these programs on Windows only.');
      const run = options.run ?? runFile;
      if (program === 'ollama') await installOllama(file, { env, run });
      else await installLyra(file, { env, run, extract: options.extract ?? extractZip });
    } catch (error) { throw new ProgramError(program, 'install', String(error?.message ?? error)); }
  } finally { await rm(directory, { recursive: true, force: true }).catch(() => {}); }
}
