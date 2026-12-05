import path from 'node:path';
import { listDurableDirectory, lstatDurableFile, readDurableFile, removeDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { openMemberIdentity } from '../relan/rekey.mjs';

const marker = 'onem1nd-standalone-relay-v1\n';

function markerFile(directory) {
  const installation = path.dirname(directory);
  return path.join(path.dirname(installation), 'relay-standalone', path.basename(installation), path.basename(directory) + '.marker');
}

// Record the origin of a new private directory before creating it. An existing
// service installation, even one with an unreadable descriptor, never gets this marker.
export async function openStandaloneIdentity(paths, aclRunner) {
  if (!await lstatDurableFile(paths.localDirectory)) {
    try { await writeDurableFile(markerFile(paths.localDirectory), marker, { exclusive: true }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  await openMemberIdentity({ localDirectory: paths.localDirectory, aclRunner });
}

export async function standaloneDirectories(installation) {
  const machines = await listDurableDirectory(installation, { withFileTypes: true });
  if (!machines.length) return false;
  for (const machine of machines) {
    if (!machine.isDirectory() || machine.isSymbolicLink()) return false;
    const directory = path.join(installation, machine.name);
    if ((await readDurableFile(markerFile(directory), { regularOnly: true, prefixBytes: marker.length + 1 }))?.toString() !== marker) return false;
    const entries = await listDurableDirectory(directory, { withFileTypes: true });
    if (!entries.every(item => item.isDirectory() && item.name === 'relay-policy-receipts' || item.isFile() &&
      (item.name === 'relan-member.json' || /^relan-member\.json\.\d+\.[\da-f-]{36}\.tmp$/i.test(item.name)))) return false;
  }
  return true;
}

export async function retireStandaloneDirectory(directory) {
  const file = markerFile(directory);
  if (await lstatDurableFile(file)) await removeDurableFile(file);
}
