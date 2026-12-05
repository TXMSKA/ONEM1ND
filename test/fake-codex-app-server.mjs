// A stand-in for `codex app-server` (P15b). It speaks the few JSON-RPC requests the adapter sends, signs in on `account/login/start` with
// {type:'apiKey', apiKey} when the key's SHA-256 is the one in FAKE_KEY_SHA256, and keeps what it saw in FAKE_STATUS (a JSON file that
// never holds the key: its arguments, the number of logins, whether the key matched). Like the real program, it writes `auth.json` in
// FAKE_HOME after a login unless its arguments carry `cli_auth_credentials_store="ephemeral"`; that file holds the key, so a test that
// finds it knows the flag was missing.
import { createHash } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const argv = process.argv.slice(2);
const ephemeral = argv.includes('cli_auth_credentials_store="ephemeral"');
const status = { argv, ephemeral, logins: 0, keyMatched: false, requests: [], threads: 0 };
let signedIn = false;
// Written whole and moved into place, so a test that reads it while the program runs never sees half of it.
const save = () => { writeFileSync(`${process.env.FAKE_STATUS}.part`, JSON.stringify(status)); renameSync(`${process.env.FAKE_STATUS}.part`, process.env.FAKE_STATUS); };
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
save();

readline.createInterface({ input: process.stdin }).on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  status.requests.push(message.method ?? 'response');
  // What was seen is on disk before the answer goes out, so a test that reads it after the answer sees this request.
  const reply = result => { save(); send({ jsonrpc: '2.0', id: message.id, result }); };
  switch (message.method) {
    case 'initialize': reply({ userAgent: 'codex_cli/0.0.0' }); break;
    case 'account/login/start': {
      status.logins += 1;
      status.keyMatched = message.params?.type === 'apiKey' && createHash('sha256').update(String(message.params.apiKey)).digest('hex') === process.env.FAKE_KEY_SHA256;
      if (!status.keyMatched) { send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: `bad key ${message.params?.apiKey}` } }); break; }
      signedIn = true;
      if (!ephemeral) writeFileSync(path.join(process.env.FAKE_HOME, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: message.params.apiKey }));
      reply({ type: 'apiKey' });
      break;
    }
    case 'account/read': reply({ account: signedIn ? { type: 'apiKey' } : null, requiresOpenaiAuth: !signedIn }); break;
    case 'model/list': reply({ data: [{ model: 'gpt-fake', displayName: 'GPT Fake', supportedReasoningEfforts: [{ reasoningEffort: 'high' }], hidden: false }], nextCursor: null }); break;
    case 'thread/start': status.threads += 1; reply({ thread: { id: `thread-${status.threads}` } }); break;
    default: if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
  }
  save();
});
