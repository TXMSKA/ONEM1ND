import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const [url, options, policy, directory, mode] = process.argv.slice(2);
os.hostname = () => 'FOREIGN-RELAYTEST';
const open = fs.open;
fs.open = async (file, flags, ...args) => {
  const handle = await open(file, flags, ...args);
  if (flags === 'wx' && path.dirname(file) === directory) {
    fs.open = open;
    syncBuiltinESMExports();
    assert.equal((await handle.stat()).size, 0);
    if (mode === 'crash') process.exit(42);
    const release = once(process.stdin, 'end');
    process.stdin.resume();
    process.stdout.write('opened\n');
    await release;
  }
  return handle;
};
syncBuiltinESMExports();
const { createRelayWakePersistence } = await import(url);
await (await createRelayWakePersistence(JSON.parse(options))).write('policies', policy, { revision: 1 });
