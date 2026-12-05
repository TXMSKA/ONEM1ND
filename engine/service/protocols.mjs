import path from 'node:path';
import { listDurableDirectory } from '../relan/durable-files.mjs';
import { CoreError } from './identity.mjs';
import { readBytes } from './store.mjs';

// The protocols of the mind (board rows 7.7 and 9, D9): plain Markdown files with a frontmatter and numbered steps, the format of
// `files.md` ("Protocol: protocols/<name>.md"). They are kept in the knowledge modules (`knowledge/<module>/protocols/`, the shipped ones,
// and `user/knowledge/<module>/protocols/`), in `user/protocols/` (global) and in `user/projects/<project>/protocols/` (local to one project).
// The service only reads them: an agent runs one by following `commands/protocol.md`, and tells the service what it found.
export const PROTOCOL_NAME = /^[a-z0-9][a-z0-9-]{0,79}$/;
const KEYS = ['name', 'purpose', 'scope', 'trigger', 'repeat', 'stop', 'report', 'inputs'];
const LIMIT = 400; // one catalogue holds at most this many protocols

const directory = (context, ...parts) => path.join(context.paths.mind, ...parts);
const one = text => String(text ?? '').replace(/\s+/g, ' ').trim();

// Parses one protocol file: the frontmatter lines before the first blank line followed by `## Steps`, and the numbered steps.
// Returns null for a file that is not a protocol (no name, no steps), so a stray Markdown file never breaks the catalogue.
export function parseProtocol(bytes, { file = '', module = null, source = 'module', project = null } = {}) {
  const text = Buffer.from(bytes).toString('utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const at = text.search(/^## Steps\s*$/m);
  if (at < 0) return null;
  const head = text.slice(0, at), body = text.slice(at);
  const front = {};
  for (const line of head.split('\n')) {
    const found = /^([a-z]+):\s*(.*)$/.exec(line);
    if (found && KEYS.includes(found[1]) && !(found[1] in front)) front[found[1]] = one(found[2]);
  }
  const name = front.name || path.basename(file).replace(/\.md$/, '');
  if (!PROTOCOL_NAME.test(name)) return null;
  const steps = [];
  for (const line of body.split('\n')) {
    const found = /^(\d{1,3})\.\s+(.+)$/.exec(line);
    if (found && Number(found[1]) === steps.length + 1) steps.push({ n: steps.length + 1, title: one(found[2]).slice(0, 200) });
  }
  if (!steps.length) return null;
  return { name, module, source, project, purpose: front.purpose ?? '', scope: front.scope ?? '', trigger: front.trigger ?? '', repeat: front.repeat ?? 'once', stop: front.stop ?? '', report: front.report ?? '', steps, text: text.slice(0, 60000) };
}

async function filesIn(context, ...parts) {
  const names = await listDurableDirectory(directory(context, ...parts));
  return names.filter(name => name.endsWith('.md')).sort();
}
async function load(context, found, options) {
  const bytes = await readBytes(context.store, directory(context, ...found));
  return bytes ? parseProtocol(bytes, { file: found.at(-1), ...options }) : null;
}

// Every protocol the person's mind offers, in a stable order: module protocols (by module), global ones, then the local ones of `project`.
// A local protocol wins over a global one and a global one over a module's when the names are the same (`commands/protocol.md`, step 2).
export async function readProtocols(context, { project = null } = {}) {
  const found = [];
  for (const root of [['knowledge'], ['user', 'knowledge']]) {
    for (const module of (await listDurableDirectory(directory(context, ...root))).sort()) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(module)) continue;
      for (const file of await filesIn(context, ...root, module, 'protocols')) found.push([[...root, module, 'protocols', file], { module, source: 'module' }]);
    }
  }
  for (const file of await filesIn(context, 'user', 'protocols')) found.push([['user', 'protocols', file], { source: 'global' }]);
  if (project && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(project)) for (const file of await filesIn(context, 'user', 'projects', project, 'protocols')) found.push([['user', 'projects', project, 'protocols', file], { source: 'project', project }]);
  const rank = { module: 0, global: 1, project: 2 }, byName = new Map();
  for (const [parts, options] of found.slice(0, LIMIT * 2)) {
    const protocol = await load(context, parts, options);
    if (!protocol) continue;
    const kept = byName.get(protocol.name);
    if (!kept || rank[protocol.source] >= rank[kept.source]) byName.set(protocol.name, protocol);
  }
  return [...byName.values()].slice(0, LIMIT);
}

// A protocol whose `stop` line ends the protocol at a fail ("... reported at once and ends the protocol", "ends the test at once"; files.md, Verdicts): the first fail settles its run.
// A stop line that ends the run for another reason (an untouchable section, a cited ID that does not exist) or says "none" is not one.
export const stopsAtFail = protocol => /\bends the (protocol|test)\b/i.test(String(protocol?.stop ?? ''));

// The short form an agent reads to match its work against: no steps, only what the match needs (`scope` is what planning matches against).
export const protocolIndex = protocols => protocols.map(({ name, module, source, purpose, scope, trigger, steps }) => ({ name, module, source, purpose, scope, trigger, steps: steps.length }));

// Names the person or an agent gave, checked against the catalogue: unknown or repeated names are refused with the same words.
export async function checkProtocolNames(context, names, { project = null } = {}) {
  if (!Array.isArray(names) || names.length > 64 || names.some(name => typeof name !== 'string' || !PROTOCOL_NAME.test(name)) || new Set(names).size !== names.length) {
    throw new CoreError(422, 'invalid_protocol', 'The protocols are not valid.');
  }
  if (!names.length) return [];
  const known = new Map((await readProtocols(context, { project })).map(protocol => [protocol.name, protocol]));
  const missing = names.filter(name => !known.has(name));
  if (missing.length) throw new CoreError(422, 'invalid_protocol', `The protocols are not valid: ${missing.join(', ')}.`);
  return names.map(name => known.get(name));
}
