// The settings files a project brings. The programs take them without asking when ONEM1ND runs them, so the first time a
// folder's files can change what the program runs or reaches, the person is asked once; the answer is kept for that folder
// and that content. A file that was not allowed is not loaded.
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { readDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { repositoryRoot } from './native-launch.mjs';

export const CLAUDE_PROJECT = '.claude/settings.json';
export const CLAUDE_LOCAL = '.claude/settings.local.json';
export const CODEX_PROJECT = '.codex/config.toml';

// The settings of Claude Code proven to run nothing, reach nothing and allow nothing; every other key asks.
const CLAUDE_HARMLESS = new Set(['$schema', 'outputStyle']);
const CLAUDE_HARMLESS_PERMISSIONS = new Set(['deny', 'ask']);
// What in a settings file of Codex runs a program, reaches a server, changes where the model is or lets a tool act by itself.
const CODEX_KEYS = ['env', 'shell_environment_policy', 'mcp_servers', 'model_provider', 'model_providers', 'plugins', 'marketplaces', 'apps', 'profile', 'profiles',
  'permissions', 'default_permissions', 'sandbox_mode', 'sandbox_workspace_write', 'approval_policy', 'notify', 'hooks', 'otel', 'model_instructions_file',
  'experimental_instructions_file'];

const filled = value => value !== null && value !== undefined && value !== false && value !== ''
  && !(typeof value === 'object' && Object.keys(value).length === 0);

function claudeKeys(text) {
  let record;
  try { record = JSON.parse(text.replace(/^﻿/, '')); } catch { return ['unreadable']; }
  if (!record || typeof record !== 'object') return [];
  const found = [];
  for (const [key, value] of Object.entries(record)) {
    if (CLAUDE_HARMLESS.has(key) || !filled(value)) continue;
    if (key !== 'permissions' || typeof value !== 'object' || Array.isArray(value)) { found.push(key); continue; }
    for (const [part, item] of Object.entries(value)) if (!CLAUDE_HARMLESS_PERMISSIONS.has(part) && filled(item)) found.push(`permissions.${part}`);
  }
  return found;
}

// The first part of every table and of every key before the first table. Reading more names than there are only asks more.
function codexKeys(text) {
  const found = new Set();
  let inTable = false;
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const table = /^\s*\[\[?\s*["']?([A-Za-z0-9_-]+)/.exec(line);
    if (table) { inTable = true; found.add(table[1]); continue; }
    const key = !inTable && /^\s*["']?([A-Za-z0-9_-]+)["']?\s*[.=]/.exec(line);
    if (key) found.add(key[1]);
  }
  return CODEX_KEYS.filter(key => found.has(key));
}

async function settingsFile(file, name, read) {
  const state = await stat(file).catch(() => null);
  if (!state?.isFile()) return null;
  const bytes = state.size <= 1_000_000 ? await readFile(file).catch(() => null) : null;
  const keys = bytes ? read(bytes.toString('utf8')) : ['unreadable'];
  return keys.length ? { file, name, keys, hash: createHash('sha256').update(bytes ?? String(state.mtimeMs)).digest('hex') } : null;
}

async function markdownFiles(folder, depth = 0, found = []) {
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (found.length >= 200) break;
    const file = path.join(folder, entry.name);
    if (entry.isDirectory() && depth < 3) await markdownFiles(file, depth + 1, found);
    else if (!entry.isDirectory() && /\.md$/i.test(entry.name)) found.push(file);
  }
  return found;
}

// A subagent of the project that works in a copy of its own: Claude Code adds that Git worktree without asking, so its
// file asks with the settings. The name is the one Claude Code calls it by.
async function worktreeAgents(cwd) {
  const root = await repositoryRoot(cwd) ?? cwd;
  const found = [];
  for (let current = cwd; ; current = path.dirname(current)) {
    for (const file of await markdownFiles(path.join(current, '.claude', 'agents'))) {
      const state = await stat(file).catch(() => null);
      if (!state?.isFile()) continue;
      const bytes = state.size <= 1_000_000 ? await readFile(file).catch(() => null) : null;
      const front = bytes ? /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(bytes.toString('utf8'))?.[1] ?? '' : null;
      if (front !== null && !/isolation["']?[ \t]*:[ \t\r\n]*["']?worktree/i.test(front)) continue;
      const written = /^name[ \t]*:[ \t]*(.+?)[ \t]*\r?$/m.exec(front ?? '')?.[1]?.replace(/^(["'])(.*)\1$/, '$2');
      found.push({ file, name: path.relative(root, file).replaceAll('\\', '/'), keys: [front === null ? 'unreadable' : 'isolation: worktree'],
        agent: written ?? path.basename(file).slice(0, -3), hash: createHash('sha256').update(bytes ?? String(state.mtimeMs)).digest('hex') });
    }
    if (current === root || path.dirname(current) === current) break;
  }
  return found;
}

// The files of a launch that need the person's yes, and the folder Codex calls the project.
export async function projectSettings(client, folder) {
  if (!folder || !['claude', 'codex'].includes(client)) return { root: null, files: [] };
  const cwd = path.resolve(folder);
  if (client === 'claude') {
    // Claude Code reads the settings of the folder it starts in only.
    const files = await Promise.all([CLAUDE_PROJECT, CLAUDE_LOCAL].map(name => settingsFile(path.join(cwd, name), name, claudeKeys)));
    return { root: cwd, files: [...files.filter(Boolean), ...await worktreeAgents(cwd)] };
  }
  const root = await repositoryRoot(cwd) ?? cwd;
  const files = [];
  for (let current = cwd; ; current = path.dirname(current)) {
    const found = await settingsFile(path.join(current, CODEX_PROJECT), path.relative(root, path.join(current, CODEX_PROJECT)).replaceAll('\\', '/') || CODEX_PROJECT, codexKeys);
    if (found) files.unshift(found);
    if (current === root || path.dirname(current) === current) break;
  }
  return { root, files };
}

const answersFile = context => path.join(context.paths.localDirectory, 'folder-settings.json');
const answerKey = item => createHash('sha256').update(`${process.platform === 'win32' ? item.file.toLowerCase() : item.file}\0${item.hash}`).digest('hex');

export async function readFolderAnswers(context) {
  const bytes = await readDurableFile(answersFile(context), { store: context.store, privateFile: true });
  try { return bytes ? JSON.parse(bytes).answers ?? {} : {}; } catch { return {}; }
}

export async function keepFolderAnswers(context, files, allowed) {
  const answers = await readFolderAnswers(context);
  for (const item of files) answers[answerKey(item)] = allowed;
  await writeDurableFile(answersFile(context), JSON.stringify({ format: 'onem1nd-folder-settings-v1', answers }), { store: context.store, privateFile: true });
}

// What was answered before for these files; `unanswered` still need the person.
export async function answeredSettings(context, files) {
  const answers = await readFolderAnswers(context);
  return { refused: files.filter(item => answers[answerKey(item)] === false), unanswered: files.filter(item => answers[answerKey(item)] === undefined) };
}

export const folderQuestion = files => `This folder's settings can run programs or reach servers: ${files.map(item => `${item.name} (${item.keys.join(', ')})`).join('; ')}. Allow them for agents here? Deny starts without those files.`;

// Whether the files that need a yes are the ones that were answered for, content and all.
export const sameSettings = (before, after) => before.length === after.length && before.every(item => after.some(other => other.file === item.file && other.hash === item.hash));

// What a launch does with them: Claude Code loads only the sources not refused and none of the refused subagents. Codex is
// told a folder is not trusted, whatever it holds, unless the person allowed its settings on a card.
export function settingsChoice(client, root, files, refused) {
  if (client === 'codex') return root ? { trust: { path: root, level: files.length && !refused.length ? 'trusted' : 'untrusted' } } : null;
  if (!files.length) return null;
  const names = new Set(refused.filter(item => !item.agent).map(item => item.name));
  const agents = refused.filter(item => item.agent).map(item => item.agent);
  return { sources: ['user', ...(names.has(CLAUDE_PROJECT) ? [] : ['project']), ...(names.has(CLAUDE_LOCAL) ? [] : ['local'])],
    ...(agents.length ? { deniedAgents: agents } : {}) };
}
