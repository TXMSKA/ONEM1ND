import path from 'node:path';
import { lstatDurableFileSync } from './relan/durable-files.mjs';

// The program a bare name such as `git` stands for, found on PATH only, as an absolute path; null when PATH has none.
//
// On Windows, Node (libuv) looks for a bare name in the child's working folder before PATH. ONEM1ND starts Git and other programs with the
// person's folder as the working folder, so a `git.exe` the folder holds would run in place of Git. libuv skips that folder only when
// `NoDefaultCurrentDirectoryInExePath` is set in ONEM1ND's own environment (setting it in the child's has no effect), and setting it there
// would reach every agent program and every shell they open. So the path is resolved here, once per PATH, never from the working folder:
// an empty or relative PATH entry (which would mean that folder) is skipped. libuv's own order is kept: a name with an extension as it is,
// else `.com` then `.exe` (a `.cmd` cannot be started without a shell).
const found = new Map();

// The child's PATH; with none in its environment, ONEM1ND's own, as libuv does.
const pathOf = env => {
  const key = Object.keys(env ?? {}).find(name => name.toUpperCase() === 'PATH');
  if (key) return String(env[key] ?? '');
  return env === process.env ? '' : pathOf(process.env);
};

// A file, or a link to one (Homebrew's `git` is a link): what a start of it would run.
function usable(file) {
  try {
    const stats = lstatDurableFileSync(file);
    return Boolean(stats && (stats.isFile() || stats.isSymbolicLink()));
  } catch { return false; }
}

export function programOnPath(name, env = process.env) {
  if (typeof name !== 'string' || !name) return null;
  if (process.platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\])/.test(name) : path.isAbsolute(name)) return usable(name) ? name : null;
  // A name with a folder in it is resolved against the working folder: never the case for the programs this is for.
  if (/[\\/]/.test(name)) return null;
  const list = pathOf(env), key = `${process.platform}\0${name}\0${list}`;
  const known = found.get(key);
  if (known && usable(known)) return known;
  found.delete(key);
  const windows = process.platform === 'win32';
  const names = windows ? (path.extname(name) ? [name] : [`${name}.com`, `${name}.exe`]) : [name];
  for (const raw of list.split(windows ? ';' : ':')) {
    const directory = windows ? raw.trim().replace(/^"(.*)"$/, '$1') : raw;
    // On Windows only a drive path or a share counts: `\tools` hangs on the drive of the working folder.
    if (!directory || !(windows ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\])/.test(directory) : path.isAbsolute(directory))) continue;
    for (const candidate of names) {
      const file = path.join(directory, candidate);
      if (usable(file)) { found.set(key, file); return file; }
    }
  }
  return null;
}

// The same, for a start that needs the program: an error with code ENOENT (as a start of a missing program gives) when PATH has none.
export function requireProgram(name, env = process.env) {
  const file = programOnPath(name, env);
  if (file) return file;
  throw Object.assign(new Error(`${name} was not found on PATH.`), { code: 'ENOENT', path: name });
}
