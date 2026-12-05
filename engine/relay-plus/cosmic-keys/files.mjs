// Adapted from @txmska/cosmic 0.1.0; retain its shared-store wire format and lock protocol.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readDurableFile, removeDurableFile, writeDurableFile } from "../../relan/durable-files.mjs";
import { assertNoLinks } from "../../service/paths.mjs";
export { writeDurableFile as writeAtomic };

export class CosmicError extends Error {
  code;

  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
}

function hasCode(error, code) {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

async function readOwner(lock) {
  let modified;
  const bytes = await readDurableFile(lock, { validate(info) { modified = info.mtimeMs; } });
  if (bytes === null) return null;
  let owner;
  try { owner = JSON.parse(bytes.toString("utf8")); }
  catch { /* An older writer may have left an incomplete owner record. */ }
  return { at: Number.isFinite(owner?.at) ? owner.at : modified, pid: owner?.pid };
}

function reclaimable(owner, options) {
  if (!owner || options.now() - owner.at <= options.staleMs) return false;
  if (!Number.isInteger(owner.pid) || owner.pid <= 0) return true;
  try { process.kill(owner.pid, 0); }
  catch (error) { return hasCode(error, "ESRCH"); }
  return false;
}

async function takeOver(lock, options) {
  // A kernel-backed guard serializes recovery and is released if the reclaimer exits.
  // Checking again under the guard keeps a delayed contender from removing a successor.
  const directory = await realpath(path.dirname(lock));
  const absolute = path.join(directory, path.basename(lock));
  const key = absolute.normalize("NFC").toLowerCase();
  const digest = createHash("sha256").update(key).digest("hex");
  const guardDirectory = path.basename(directory).toLowerCase() === ".cosmic-recovery"
    ? ".cosmic-recovery-alt" : ".cosmic-recovery";
  const guard = path.join(path.dirname(directory), guardDirectory, digest + ".sqlite");
  await assertNoLinks(guard);
  await mkdir(path.dirname(guard), { recursive: true, mode: 0o700 });
  await assertNoLinks(guard);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(guard);
  try {
    try { db.exec("BEGIN EXCLUSIVE"); }
    catch (error) {
      if (error.errcode === 5) return false; // SQLITE_BUSY
      throw error;
    }
    const owner = await readOwner(lock);
    if (owner === null) return true;
    if (!reclaimable(owner, options)) return false;
    await removeDurableFile(lock);
    return true;
  } finally { db.close(); }
}

export async function withLock(
  file,
  writer,
  run,
  options = { staleMs: 10_000, waitMs: 5_000, pollMs: 25, now: Date.now },
) {
  const extension = path.extname(file);
  const lock = (extension ? file.slice(0, -extension.length) : file) + ".lock";
  const started = options.now();
  for (;;) {
    const owner = await readOwner(lock);
    if (owner !== null) {
      if (reclaimable(owner, options) && await takeOver(lock, options)) continue;
      if (options.now() - started >= options.waitMs) throw new CosmicError("locked");
      await delay(options.pollMs);
      continue;
    }
    const mine = Buffer.from(JSON.stringify({ writer, pid: process.pid, at: options.now(), token: randomUUID() }));
    try {
      // Publish the complete owner in one step so a paused creator always has a visible PID.
      await writeDurableFile(lock, mine, { exclusive: true });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      if (options.now() - started >= options.waitMs) throw new CosmicError("locked");
      continue;
    }
    let failed = false;
    try {
      return await run();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      try {
        if ((await readDurableFile(lock))?.equals(mine)) await removeDurableFile(lock);
      } catch (error) {
        if (!failed) throw error;
      }
    }
  }
}
