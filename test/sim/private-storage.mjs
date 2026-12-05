import path from 'node:path';
import * as disk from '../../engine/relan/durable-files.mjs';

export * from '../../engine/relan/durable-files.mjs';
const privateBytes = new Map();
const inMemory = file => ['relan-key.json', 'relan-member.json', 'relan-hold.json'].includes(path.basename(file));

export async function readDurableFile(file, options) {
  if (inMemory(file)) return privateBytes.get(file) ?? null;
  return disk.readDurableFile(file, options);
}
export async function writeDurableFile(file, bytes, options) {
  if (inMemory(file)) { privateBytes.set(file, Buffer.from(bytes)); return; }
  return disk.writeDurableFile(file, bytes, options);
}
export async function removeDurableFile(file, options) {
  if (inMemory(file)) return privateBytes.delete(file);
  return disk.removeDurableFile(file, options);
}

