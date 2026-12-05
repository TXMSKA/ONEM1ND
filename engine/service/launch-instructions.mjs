// The instruction files an app agent gets from ONEM1ND. Codex and Cursor read AGENTS.md by themselves; Claude Code and the
// local model do not, so they get the project's files for the working folder, from the repository root down. The person's
// own files never come with them.
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { repositoryRoot, userHomes } from './native-launch.mjs';

// Codex's own bound for what it reads of these files.
export const INSTRUCTIONS_MAX = 32768;
const NAMES = ['AGENTS.override.md', 'AGENTS.md'];
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const within = (root, file) => key(file) === key(root) || key(file).startsWith(`${key(root).replace(/[\\/]$/, '')}${path.sep}`);

// A link is followed only inside its own folder tree, so a link written there cannot bring in another file.
async function instructionFile(folder, root) {
  for (const name of NAMES) {
    const file = path.join(folder, name);
    const state = await lstat(file).catch(() => null);
    if (!state) continue;
    const real = await realpath(file).catch(() => null);
    if (!real || state.isSymbolicLink() && !within(await realpath(root).catch(() => root), real)) return null;
    const target = await stat(real).catch(() => null);
    return target?.isFile() && target.size <= 1_000_000 ? { file, text: await readFile(real, 'utf8').catch(() => '') } : null;
  }
  return null;
}

// Whether a CLAUDE.md already brings the file in with an @ line.
async function imported(file, sources, home) {
  for (const source of sources) {
    // Claude Code does not follow an @ line written inside code.
    const text = (await readFile(source, 'utf8').catch(() => '')).replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gm, ' ').replace(/`[^`\n]*`/g, ' ');
    for (const match of text.matchAll(/(?:^|\s)@([^\s`]+)/g)) {
      const named = match[1].startsWith('~') && home ? path.join(home, match[1].slice(1)) : path.resolve(path.dirname(source), match[1]);
      if (key(named) === key(file)) return true;
    }
  }
  return false;
}

// A file of the project, read where it says it is: a link that leads out of the project brings nothing.
async function projectFile(file, root) {
  const state = await lstat(file).catch(() => null);
  if (!state?.isFile() || state.size > 1_000_000) return null;
  const real = await realpath(file).catch(() => null);
  if (!real || !within(await realpath(root).catch(() => root), real)) return null;
  return { file, text: await readFile(real, 'utf8').catch(() => '') };
}

async function markdownFiles(folder, depth = 0, found = []) {
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (found.length >= 200) break;
    const file = path.join(folder, entry.name);
    if (entry.isDirectory() && depth < 3) await markdownFiles(file, depth + 1, found);
    else if (entry.isFile() && /\.md$/i.test(entry.name)) found.push(file);
  }
  return found.sort();
}

// The skills, commands and subagents of one folder, each by its file and what it says it is for.
async function listed(folder, root) {
  const lines = [];
  for (const [kind, below] of [['Skill', 'skills'], ['Command', 'commands'], ['Subagent', 'agents']]) {
    for (const file of await markdownFiles(path.join(folder, '.claude', below))) {
      if (kind === 'Skill' && path.basename(file).toLowerCase() !== 'skill.md') continue;
      const item = await projectFile(file, root);
      if (!item) continue;
      const front = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(item.text)?.[1] ?? '';
      const about = /^description[ \t]*:[ \t]*(.+?)[ \t]*\r?$/m.exec(front)?.[1]?.slice(0, 300) ?? '';
      lines.push(`${kind} ${file}${about ? `: ${about}` : ''}`);
    }
  }
  return lines;
}

// `dropped` names the sources of Claude Code that a launch leaves out: what they would have carried comes as text, the
// project source its CLAUDE.md files, rules, and the list of its skills, commands and subagents, the local one the
// CLAUDE.local.md files.
// `untrusted` is for Codex in a folder it was told not to trust: it then reads no AGENTS.md of the project by itself.
export async function projectInstructions({ client, folder = null, env = {}, limit = INSTRUCTIONS_MAX, dropped = [], untrusted = false }) {
  if (!['claude', 'lyra'].includes(client) && !(client === 'codex' && untrusted)) return '';
  const home = env.USERPROFILE || env.HOME || null;
  const homes = userHomes(env);
  const claude = client === 'claude';
  const found = [], index = [];
  const without = { project: dropped.includes('project'), local: dropped.includes('local') };
  // The user's folder and the programs' own homes hold the person's files, also when the working folder lies inside one.
  const personal = new Set([...homes.flatMap(each => [each, path.join(each, '.codex'), path.join(each, '.claude')]), env.CODEX_HOME, env.CLAUDE_CONFIG_DIR].filter(Boolean).map(key));
  if (folder) {
    const cwd = path.resolve(folder), root = await repositoryRoot(cwd) ?? cwd;
    const folders = [];
    for (let current = cwd; ; current = path.dirname(current)) {
      folders.unshift(current);
      if (key(current) === key(root) || path.dirname(current) === current) break;
    }
    for (const current of folders) {
      if (personal.has(key(current))) continue;
      const item = await instructionFile(current, root);
      const shared = [path.join(current, 'CLAUDE.md'), path.join(current, '.claude', 'CLAUDE.md')], own = [path.join(current, 'CLAUDE.local.md')];
      // An @ line is followed by Claude Code only in a file it loads.
      const loaded = [...(without.project ? [] : shared), ...(without.local ? [] : own)];
      if (item && !(claude && await imported(item.file, loaded, home))) found.push(item);
      if (!claude) continue;
      const missing = [...(without.project ? [...shared, ...await markdownFiles(path.join(current, '.claude', 'rules'))] : []), ...(without.local ? own : [])];
      for (const file of missing) {
        const brought = await projectFile(file, root);
        if (brought) found.push(brought);
      }
      if (without.project) index.push(...await listed(current, root));
    }
  }
  const parts = found.filter(item => item.text.trim()).map(item => `Instructions from ${item.file}:\n${item.text.trim()}`);
  if (index.length) parts.push(`Skills, commands and subagents of this project that did not load. Read a file when the work matches it:\n${index.join('\n')}`);
  const text = parts.join('\n\n');
  if (text.length <= limit) return text;
  const note = '\n[Cut here: the rest of these instruction files did not fit.]';
  return limit > note.length ? `${text.slice(0, limit - note.length)}${note}` : '';
}
