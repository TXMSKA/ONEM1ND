import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withLock } from "../engine/relay-plus/cosmic-keys/files.mjs";

test("stale recovery leaves the data directory empty across successive owners", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "relay-cosmic-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = path.join(root, "data");
  await mkdir(data);
  for (let round = 0; round < 2; round++) {
    await writeFile(path.join(data, "record.lock"), JSON.stringify({ writer: "old", at: 0 }));
    assert.equal(await withLock(path.join(data, "record.json"), "new", async () => round), round);
    assert.deepEqual(await readdir(data), []);
  }
});
