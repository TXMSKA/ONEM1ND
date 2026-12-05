import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createAclRunner, verifyLocalPermissions, verifyOtherAppRecord, verifyOtherAppSecret } from '../engine/service/security.mjs';
import { discoverLyra } from '../engine/service/lyra.mjs';

// Decision 30: what ONEM1ND reads from another app is judged by who can reach it, inherited or not. Real permissions on a
// throwaway folder shaped as Lyra's is on a Windows computer; the built-in Users group stands for an account that may
// only read, as Codex's sandbox group does.
const windows = { skip: process.platform !== 'win32' ? 'Windows permissions' : false };
const icacls = (...args) => execFileSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), args, { windowsHide: true, stdio: 'ignore', timeout: 20000 });
const OTHERS = '*S-1-5-32-545', EVERYONE = '*S-1-1-0';

async function lyraShaped(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-acl-'));
  const sid = createAclRunner().userSid();
  const own = [`*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'];
  const home = path.join(root, 'Lyra'), run = path.join(home, 'run'), secrets = path.join(home, 'secrets');
  const record = path.join(run, 'service.json'), key = path.join(secrets, 'bootstrap.key');
  t.after(async () => { try { icacls(root, '/reset', '/T', '/C', '/Q'); } catch { /* the folder goes all the same */ } await rm(root, { recursive: true, force: true, maxRetries: 5 }); });
  await mkdir(run, { recursive: true }); await mkdir(secrets);
  // The folder above is the user's, with others reading, as LOCALAPPDATA is; run inherits it all and secrets does not.
  icacls(root, '/inheritance:r', '/grant:r', ...own, `${OTHERS}:(OI)(CI)RX`);
  icacls(secrets, '/inheritance:r', '/grant:r', ...own);
  await writeFile(record, JSON.stringify({ version: 1, pid: 9090, port: 8181, serviceVersion: 'fixture', startedAt: '2026-10-14T00:00:00Z' }));
  await writeFile(key, 'k'.repeat(43));
  return { root, home, run, secrets, record, key, checkRecord: () => verifyOtherAppRecord(record, {}), checkKey: () => verifyOtherAppSecret(key, {}) };
}
const refused = { code: 'bootstrap_unavailable' };

test('as Lyra leaves them, with inherited permissions and others reading, its record and its key are read', windows, async t => {
  const files = await lyraShaped(t);
  await files.checkRecord();
  await files.checkKey();
  // ONEM1ND's own rule for its private folder is unchanged: inherited permissions are still refused there.
  await assert.rejects(verifyLocalPermissions(files.record, {}), refused);
  const found = await discoverLyra({ env: { LYRA_HOME: files.home }, verifyOwner: async () => true,
    fetch: async () => Response.json({ ok: true, serviceVersion: 'fixture' }) });
  assert.equal(found?.port, 8181);
  icacls(files.record, '/grant', `${EVERYONE}:R`);
  await files.checkRecord();
});

test('a key that anyone else reaches is refused, also only to read it', windows, async t => {
  const files = await lyraShaped(t);
  icacls(files.key, '/grant', `${OTHERS}:R`);
  await assert.rejects(files.checkKey(), refused);
  icacls(files.key, '/remove', OTHERS);
  await files.checkKey();
  // Nor one whose folder, or the folder above, lets another put a file in its place.
  icacls(files.secrets, '/grant', `${OTHERS}:(W)`);
  await assert.rejects(files.checkKey(), refused);
  icacls(files.secrets, '/remove', OTHERS);
  icacls(files.home, '/grant', `${OTHERS}:(DC)`);
  await assert.rejects(files.checkKey(), refused);
});

test('a record that another account can change is refused, however it can', windows, async t => {
  for (const [target, right] of [['record', 'W'], ['record', 'M'], ['record', 'D'], ['record', '(WDAC)'], ['record', '(WO)'], ['run', '(WD)'], ['run', '(DC)'], ['home', 'M']]) {
    const files = await lyraShaped(t);
    icacls(files[target], '/grant', `${OTHERS}:${right}`);
    await assert.rejects(files.checkRecord(), refused, `${target} ${right}`);
    assert.equal(await discoverLyra({ env: { LYRA_HOME: files.home }, verifyOwner: async () => true, fetch: async () => Response.json({ ok: true, serviceVersion: 'fixture' }) }), null);
  }
});

test('an access list is read with inherit-only and refusing entries left out, and what is not understood counts as every right', async t => {
  const file = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-acl-'));
  t.after(() => rm(file, { recursive: true, force: true }));
  const read = acl => createAclRunner({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, spawnSync: (command, args) => {
    const saved = args[args.indexOf('/save') + 1];
    if (saved) writeFileSync(saved, `name\r\n${acl}\r\n`);
    return { status: 0, stdout: '' };
  } }).access(file);
  assert.deepEqual(read('D:PAI(A;OICI;FA;;;SY)(A;;FR;;;BU)(D;;FA;;;WD)(A;OICIIO;GA;;;BU)(A;ID;0x1200a9;;;S-1-5-32-545)'),
    [{ trustee: 'S-1-5-18', mask: 0x1f01ff }, { trustee: 'BU', mask: 0x120089 }, { trustee: 'S-1-5-32-545', mask: 0x1200a9 }]);
  assert.equal(read('D:(A;;ZZ;;;BU)')[0].mask, 0xffffffff);
  assert.throws(() => read('D:NO_ACCESS_CONTROL'), refused);
  assert.throws(() => read('nothing here'), refused);
});

test('on other systems a secret is the owner\'s alone and a record is changed by nobody else', { skip: process.platform === 'win32' ? 'POSIX permissions' : false }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-acl-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'a', 'b');
  await mkdir(path.dirname(file), { mode: 0o755 }); await writeFile(file, 'x'); await chmod(file, 0o644);
  await verifyOtherAppRecord(file);
  await assert.rejects(verifyOtherAppSecret(file), refused);
  await chmod(file, 0o666);
  await assert.rejects(verifyOtherAppRecord(file), refused);
});
