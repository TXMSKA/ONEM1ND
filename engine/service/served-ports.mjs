// The pages a session itself served (E:12.1, board 10-2). Stopping a session ends its whole process tree, so the page its processes serve ends
// with it; a page some other process serves does not. The kit never starts PowerShell (antivirus rules kill it) and `wmic` is gone, so the
// parents of processes are not read. What the session served is told by what happened to its ports: of the addresses on this computer the agent
// named in its messages, the ports that were listening just before the stop (`netstat -ano`) and are not after its processes ended went with
// the session. A port still listening after the stop is not the session's page, whatever serves it, and stays a plain link.
import { execFile } from 'node:child_process';

const run = (command, args, { timeout = 3000 } = {}) => new Promise((resolve) => {
  execFile(command, args, { timeout, windowsHide: true, maxBuffer: 8_000_000 }, (error, stdout) => resolve(error ? '' : String(stdout)));
});

// Every port something listens on, from the output of `netstat -ano -p TCP`.
export function listeningOf(netstat) {
  const ports = new Set();
  for (const line of String(netstat).split(/\r?\n/)) {
    const match = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+\d+\s*$/i.exec(line);
    if (match) ports.add(Number(match[1]));
  }
  return ports;
}

// Which of `ports` something listens on now. `read(command, args)` gives a command's output (tests give their own).
export async function listeningNow(ports, { read = run, platform = process.platform } = {}) {
  if (platform !== 'win32' || !ports.length) return [];
  const listening = listeningOf(await read('netstat.exe', ['-ano', '-p', 'TCP']));
  return ports.filter((port) => listening.has(port));
}

// Which of the ports that were listening before the stop are not any more, after a short wait for the processes to end (at most `waitMs`).
export async function stoppedListening(before, { now = listeningNow, waitMs = 1500, stepMs = 250, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let still = before;
  for (let waited = 0; ; waited += stepMs) {
    still = await now(before);
    if (!still.length || waited >= waitMs) break;
    await wait(stepMs);
  }
  return before.filter((port) => !still.includes(port));
}

// The ports of the addresses on this computer a message names. Noted when an agent's message is made, in the memory of the running service: the
// stop of its session looks only at these, and costs nothing for an agent that named none (one that is lost leaves the page a plain link).
const LOOPBACK_ADDRESS = /https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(?::(\d{1,5}))?(?![\w-]|\.[\w-])/gi;
export function noteLoopbackMention(context, unitId, text) {
  if (!unitId || !context?.store) return;
  for (const match of String(text ?? '').matchAll(LOOPBACK_ADDRESS)) {
    const port = match[1] ? Number(match[1]) : String(match[0]).toLowerCase().startsWith('https') ? 443 : 80;
    if (!(port > 0 && port < 65536)) continue;
    const mentions = (context.store.loopbackMentions ??= new Map());
    if (!mentions.has(unitId)) mentions.set(unitId, new Set());
    mentions.get(unitId).add(port);
  }
}
export const mentionedPorts = (context, unitId) => [...(context?.store?.loopbackMentions?.get(unitId) ?? [])].sort((left, right) => left - right).slice(0, 16);
export const forgetLoopbackMention = (context, unitId) => context?.store?.loopbackMentions?.delete(unitId);
