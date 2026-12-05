// A command that cannot be seen to stay in its folders asks. A command is read as text, so this is not a wall: inside its
// folders it runs, and it asks when it names Git or a guarded folder under any spelling, builds such a name, changes the
// servers of an agent program, runs code given inline, or pushes or commits.

// Past this a command is not read at all and asks.
export const COMMAND_MAX = 16000;

const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ash', 'ksh', 'cmd', 'powershell', 'pwsh', 'wsl', 'busybox']);
const ALWAYS = new Set(['eval', 'iex', 'invoke-expression', 'invoke-command', 'icm', 'start-process', 'sudo', 'su', 'doas', 'runas']);
// Programs that run the program named after them.
const WRAPPERS = new Set(['nice', 'time', 'timeout', 'env', 'xargs', 'nohup', 'stdbuf', 'setsid', 'ionice', 'command', 'exec', 'call', 'start', 'then', 'do', 'else', 'if', 'elif', 'while', 'until', '!', '{']);
const WITH_VALUE = new Set(['-n', '-I', '-P', '-k', '-s', '-u', '-L', '-d', '--signal', '--kill-after', '--unset', '--adjustment']);
const INLINE = Object.freeze({ node: /^(?:-e|-p|--eval|--print)/, bun: /^(?:-e|-p|--eval|--print)/, deno: /^eval$/, python: /^-c/, python3: /^-c/, py: /^-c/, perl: /^-[eE]/, ruby: /^-e/, php: /^-r/ });
const COPIERS = new Set(['cp', 'mv', 'ln', 'copy', 'ren', 'rename', 'move', 'mklink', 'xcopy', 'robocopy', 'install', 'copy-item', 'move-item', 'new-item', 'rename-item']);
// Names a pattern or a variable may not be able to build without being asked.
const BUILT = ['git', 'git.exe', '.git', '.claude', '.codex', '.cursor', '.mcp.json', '.claude.json'];
const UNKNOWN = '\u0001';

const NAMES = [/(?:^|[^a-z0-9])\.?git(?![a-z0-9])/i, /(?:^|[\/\s=>])\.(?:claude|codex|cursor)(?![a-z0-9])|\.mcp\.json/i,
  // A hidden name written as a pattern, or a redirection into a pattern, may reach a guarded folder.
  /(?:^|[\/\s=>])\.[a-z0-9_-]*[*?\[]/i, />[ \t]*[^\s>*?\[]*[*?\[]/];

// $'..' of Bash spells a name with escapes.
function ansi(text) {
  return text.replace(/\$'((?:\\.|[^'\\])*)'/g, (_, body) => body.replace(/\\(?:x([0-9a-f]{1,2})|u([0-9a-f]{1,4})|([0-7]{1,3})|(.))/gi,
    (__, hex, unicode, octal, other) => other ?? String.fromCharCode(Number.parseInt(hex ?? unicode ?? octal, octal ? 8 : 16))));
}

// The values a command gives to its own variables, put where they are used.
function assigned(text) {
  const values = new Map();
  for (const match of text.matchAll(/(?:^|[\s;&|(])(?:set |export |local |\$env:|\$)?([A-Za-z_]\w{0,63})[ \t]{0,4}=[ \t]{0,4}([^\s;&|()<>]{0,200})/g)) values.set(match[1], match[2]);
  if (!values.size) return text;
  return text.replace(/\$\{([A-Za-z_]\w*)\}|\$(?:env:)?([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g, (whole, a, b, c) => values.get(a ?? b ?? c) ?? whole);
}

const BRACE = /\{([^{}]*,[^{}]*)\}/;

// {a,b} spelled out, within a bound; null when the bound is reached with groups left, which cannot be seen.
function braces(word) {
  const found = [word];
  for (let index = 0; index < found.length; index += 1) {
    const match = BRACE.exec(found[index]);
    if (!match) continue;
    const whole = found[index];
    found.splice(index, 1, ...match[1].split(',').map(part => `${whole.slice(0, match.index)}${part}${whole.slice(match.index + match[0].length)}`));
    if (found.length > 64) return null;
    index -= 1;
  }
  return found;
}

// Text of its own piped into a program that takes names or code from it.
const PIPED = /(?:^|[\s;&(|])(?:(?:printf|base64|xxd|rev|tr)(?![A-Za-z0-9_-])|echo\s+-[A-Za-z]*e)[^;&\n]*\|\s*(?:xargs|sh|bash|zsh|dash|cmd|iex|invoke-expression|pwsh|powershell)(?![A-Za-z0-9_-])/i;
// A name PowerShell builds: with a format, by joining strings or from character numbers.
const BUILDS = [/["'][^"'\n]*\{\d+(?:[,:][^}"'\n]*)?\}[^"'\n]*["']\s*\)?\s*-f(?![A-Za-z0-9_-])/i,
  /["'][^"'\n]*["']\s*,\s*["'][^"'\n]*["']\s*\)?\s*-join(?![A-Za-z0-9_-])|-join\s*\(?\s*["'][^"'\n]*["']\s*,/i, /\[char(?:\[\])?\]\s*[\d($]/i];

// A substitution that writes out text of its own, such a pipe, or a PowerShell string put together can spell any name.
function spellsNames(command) {
  const inner = [...command.matchAll(/\$\(([^()]*(?:\([^()]*\)[^()]*)*)\)|`([^`]*)`/g)].map(match => match[1] ?? match[2]);
  return inner.some(text => /(?:^|[\s;|&(])(?:printf|base64|xxd)(?![A-Za-z0-9_-])|(?:^|[\s;|&(])echo\s+-[A-Za-z]*e/.test(text))
    || /["']\s*\+\s*["'$(]/.test(command) || PIPED.test(command) || BUILDS.some(pattern => pattern.test(command));
}

// Whether a part of a path written with a pattern or a variable could be one of the names.
function couldBe(segment) {
  if (segment.length > 64 || !/[\u0001*?]|\[[^\]]+\]/.test(segment)) return false;
  const literal = segment.replace(/[\u0001*?]|\[[^\]]*\]/g, '').replace(/\./g, '');
  if (!literal) return false;
  const source = segment.replace(/\[[^\]]+\]|[\u0001*]+|\?|[.+^${}()|\\\[\]]/g, part => part.length > 1 && part.startsWith('[') ? '.'
    : /^[\u0001*]+$/.test(part) ? '.*' : part === '?' ? '.' : `\\${part}`);
  const pattern = new RegExp(`^${source}$`, 'i');
  return BUILT.some(name => {
    // A pattern of the shell matches a hidden name only when it starts with a dot; a variable may hold the dot.
    if (name.startsWith('.') && !segment.startsWith('.') && !segment.startsWith(UNKNOWN)) return false;
    if (name === '.mcp.json' && !/mcp/i.test(literal) || name === '.claude.json' && !/claude/i.test(literal)) return false;
    return pattern.test(name);
  });
}

function buildsName(text) {
  let hidden = text;
  for (let depth = 0; depth < 3; depth += 1) hidden = hidden.replace(/\$\([^()]*\)|`[^`]*`/g, UNKNOWN);
  hidden = hidden.replace(/\$\{[^}]*\}|\$env:\w+|\$[A-Za-z_]\w*|\$[0-9@*#?]|%[A-Za-z_]\w*%|![A-Za-z_]\w*!|\{\}/g, UNKNOWN).replace(/["'^`]/g, '');
  return hidden.split(/[\s;&|()<>=]+/).some(word => {
    const spellings = braces(word);
    return !spellings || spellings.some(spelled => NAMES.slice(0, 2).some(name => name.test(spelled.replace(/\u0001/g, ' ')))
      || spelled.split(/[\\/]/).some(couldBe));
  });
}

// The Relay run from a shell acts in the person's M1ND. By its text here; the file rules follow PATH, links and scripts.
const RELAY_TEXT = /(?:cli\/index\.mjs|(?:^|[\s/;&|(])(?:hivem1nd|onem1nd)(?:\.cmd|\.exe|\.ps1)?)(?:["'\s,]+)relay(?![A-Za-z0-9_-])/i;

// The words of each part of a command, with the folder it runs in as far as `cd` says it.
export function commandParts(command) {
  const bare = assigned(ansi(String(command).slice(0, COMMAND_MAX)).replace(/["'^`]/g, '')).replace(/\\/g, '/');
  const parts = [];
  let folder = '.';
  for (const segment of bare.split(/\|\||&&|[;|&\n\r()]/)) {
    const part = programOf(segment.trim().split(/\s+/).filter(Boolean));
    if (!part) continue;
    if (['cd', 'pushd', 'set-location', 'sl', 'chdir'].includes(part.name)) {
      const target = part.rest.find(word => !word.startsWith('-') && word !== '/d');
      if (target) folder = /^(?:[A-Za-z]:|\/)/.test(target) ? target : `${folder}/${target}`;
      continue;
    }
    parts.push({ folder, words: [part.program, ...part.rest] });
  }
  return parts;
}

// The program of one part of a command, past the programs that only run it.
function programOf(words) {
  const rest = [...words];
  for (;;) {
    while (rest.length && /^[A-Za-z_]\w*=/.test(rest[0])) rest.shift();
    if (!rest.length) return null;
    const name = nameOf(rest[0]);
    if (!WRAPPERS.has(name)) return { program: rest[0], name, rest: rest.slice(1) };
    rest.shift();
    while (rest.length && (rest[0].startsWith('-') || /^\d+(?:\.\d+)?[smhd]?$/.test(rest[0]) || /^[A-Za-z_]\w*=/.test(rest[0]))) {
      if (WITH_VALUE.has(rest.shift()) && rest.length) rest.shift();
    }
  }
}

const nameOf = program => program.replace(/\/+$/, '').split('/').at(-1).toLowerCase().replace(/\.(?:exe|cmd|bat|com|ps1)$/, '') || program;

function asks({ program, name, rest }) {
  if (name === '[' || name === '[[' || name === 'test') return false;
  // A program that is itself a variable, a substitution or a pattern cannot be seen.
  if (/^(?:\$|%[^%]*%)|[*?]/.test(program) || ALWAYS.has(name)) return true;
  // A shell runs a script file like any program; code given to it, or read from its input, is not seen.
  if (SHELLS.has(name) && (rest.some(word => /^(?:-[a-z]*c|\/[ck]|-command|-enc[a-z]*|-ec|-e)$/i.test(word)) || !rest.some(word => !/^[-<>]/.test(word)))) return true;
  if (INLINE[name] && rest.some(word => INLINE[name].test(word))) return true;
  if (COPIERS.has(name) && rest.some(word => /\.(?:exe|com|bat|cmd|dll)$|mingw|\/bin\//i.test(word))) return true;
  if (name === 'find' && rest.some(word => /^-(?:exec|execdir|ok)/.test(word))) return true;
  // The servers of an agent program decide what the next agent may reach.
  const agentProgram = name === 'agent' || [program, ...rest].some(word => /(?:^|\/)(?:claude|codex|cursor-agent)(?:\.(?:cmd|exe|ps1))?$|claude-code|@openai\/codex/i.test(word));
  if (agentProgram && rest.includes('mcp')) return true;
  return rest.some(word => word === 'push' || word === 'commit');
}

export function riskyCommand(command) {
  const whole = String(command);
  if (whole.length > COMMAND_MAX) return true;
  if (spellsNames(whole)) return true;
  const decoded = ansi(whole);
  if (RELAY_TEXT.test(decoded.replace(/\\/g, '/').replace(/["'^`]/g, ''))) return true;
  const filled = assigned(decoded.replace(/["'^]/g, ''));
  const forms = [decoded.replace(/["'`^]/g, ''), filled.replace(/`/g, '')].flatMap(text => [text.replace(/\\/g, ''), text.replace(/\\/g, '/')]);
  if (forms.some(text => NAMES.some(name => name.test(text)))) return true;
  if (buildsName(decoded) || buildsName(filled)) return true;
  return forms[3].split(/\|\||&&|[;|&\n\r()`]/).some(segment => {
    const part = programOf(segment.trim().split(/\s+/).filter(Boolean));
    return part ? asks(part) : false;
  });
}
