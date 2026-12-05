import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { world } from './history-fixture.mjs';

// Package P7. A project's folder is linked, changed and removed through routes that exist (POST /cluster-links, PATCH /clusters/:id,
// DELETE /cluster-links/:id), and a project removed with DELETE /clusters/:id comes back whole through POST /groups/:id/restore.
// Each route is read here for its answer and for its refusals: a wrong revision (409 revision_conflict) and a wrong machine (409 machine_unavailable).
const RUNS_IN = { client: 'codex', model: 'strong', effort: 'high', mode: null };
const WRONG = '0'.repeat(64);

// The note of an archived room (the units that were assigned to it) is a private file of this machine, kept in the transaction of the removal.
const noteFile = (w, id) => path.join(w.fixture.paths.localDirectory, 'group-archive', `${id}.json`);

async function folderWorld(t) {
  const w = await world(t);
  const folder = path.join(w.fixture.root, 'plants'), other = path.join(w.fixture.root, 'garden');
  await mkdir(folder, { recursive: true }); await mkdir(other, { recursive: true });
  await writeFile(path.join(folder, 'seed.txt'), 'Kept.\n');
  const report = async () => (await w.data('GET', `/settings/projects?machine=${encodeURIComponent(w.machine)}`));
  const link = async directory => w.data('POST', '/cluster-links', { machine: w.machine, kind: 'folder', path: directory, expectedReportRevision: (await report()).revision }, 201);
  const project = async (title = 'Plants', members = []) => w.data('POST', '/clusters', { title, parentId: null, link: { kind: 'none' }, machine: w.machine, confirmed: true, ...(members.length ? { members } : {}) }, 201);
  const read = async id => (await w.data('GET', `/clusters/${id}?machine=${encodeURIComponent(w.machine)}`));
  const refusal = async (method, target, body, status, code, { key = true } = {}) => {
    const answer = await w.send(method, target, body, { key });
    assert.deepEqual([answer.status, answer.json?.error?.code], [status, code], `${method} ${target}: ${answer.raw}`);
  };
  return { w, folder, other, report, link, project, read, refusal };
}

test('POST /cluster-links: a folder is linked, and a wrong report revision or a wrong machine is refused', async t => {
  const { w, folder, other, report, refusal } = await folderWorld(t);
  const before = (await report()).revision;
  await refusal('POST', '/cluster-links', { machine: w.machine, kind: 'folder', path: folder, expectedReportRevision: WRONG }, 409, 'revision_conflict');
  await refusal('POST', '/cluster-links', { machine: 'ELSEWHERE', kind: 'folder', path: folder, expectedReportRevision: before }, 409, 'machine_unavailable');
  await refusal('POST', '/cluster-links', { machine: w.machine, kind: 'folder', path: 'relative/folder', expectedReportRevision: before }, 422, 'invalid_link');
  await refusal('POST', '/cluster-links', { machine: w.machine, kind: 'folder', path: folder, expectedReportRevision: before, extra: 1 }, 400, 'unknown_field');
  await refusal('POST', '/cluster-links', { machine: w.machine, kind: 'folder', path: folder, expectedReportRevision: before }, 400, 'idempotency_required', { key: false });
  const made = await w.data('POST', '/cluster-links', { machine: w.machine, kind: 'folder', path: folder, expectedReportRevision: before }, 201);
  assert.equal(made.link.kind, 'folder'); assert.match(made.link.folderId, /^[0-9a-f-]{36}$/);
  // The same folder is not linked twice.
  await refusal('POST', '/cluster-links', { machine: w.machine, kind: 'folder', path: folder, expectedReportRevision: (await report()).revision }, 409, 'cluster_changed');
  assert.equal((await w.data('POST', '/cluster-links', { machine: w.machine, kind: 'folder', path: other, expectedReportRevision: (await report()).revision }, 201)).link.kind, 'folder');
});

test('PATCH /clusters/:id with a link adds the folder to the project, and a folder in use or a stale revision is refused', async t => {
  const { w, folder, other, link, project, read, report, refusal } = await folderWorld(t);
  const plants = await project('Plants'), garden = await project('Garden');
  const made = await link(folder);
  await refusal('PATCH', `/clusters/${plants.id}`, { machine: w.machine, link: made.link, expectedRevision: WRONG }, 409, 'revision_conflict');
  await refusal('PATCH', `/clusters/${plants.id}`, { machine: 'ELSEWHERE', link: made.link, expectedRevision: plants.revision }, 409, 'machine_unavailable');
  const patched = await w.data('PATCH', `/clusters/${plants.id}`, { machine: w.machine, link: made.link, expectedRevision: plants.revision });
  assert.deepEqual(patched.link, made.link);
  assert.equal((await read(plants.id)).link.kind, 'folder');
  // The folder shows its absolute path to the desktop, in the Settings report of this machine (what the panel and the setup card read).
  const links = (await report()).clusterLinks;
  assert.equal(links.find(item => item.clusterId === plants.id).localPath, folder);
  assert.equal(links.find(item => item.clusterId === plants.id).available, true);
  // Another project cannot take the same folder.
  await refusal('PATCH', `/clusters/${garden.id}`, { machine: w.machine, link: made.link, expectedRevision: garden.revision }, 409, 'cluster_changed');
  // Change: the project takes another folder; the first is free again.
  const second = await link(other);
  const changed = await w.data('PATCH', `/clusters/${plants.id}`, { machine: w.machine, link: second.link, expectedRevision: patched.revision });
  assert.deepEqual(changed.link, second.link);
  assert.equal((await report()).clusterLinks.find(item => item.clusterId === plants.id).localPath, other);
  assert.equal(await readFile(path.join(folder, 'seed.txt'), 'utf8'), 'Kept.\n', 'the folder left behind keeps its files');
});

test('DELETE /cluster-links/:id removes the folder from the project, keeps the files and can be undone', async t => {
  const { w, folder, link, project, read, report, refusal } = await folderWorld(t);
  const plants = await project('Plants'), made = await link(folder);
  const linked = await w.data('PATCH', `/clusters/${plants.id}`, { machine: w.machine, link: made.link, expectedRevision: plants.revision });
  await refusal('DELETE', `/cluster-links/${plants.id}`, { machine: w.machine, confirmed: true, expectedRevision: WRONG }, 409, 'revision_conflict');
  await refusal('DELETE', `/cluster-links/${plants.id}`, { machine: 'ELSEWHERE', confirmed: true, expectedRevision: linked.revision }, 409, 'machine_unavailable');
  await refusal('DELETE', `/cluster-links/${plants.id}`, { machine: w.machine, expectedRevision: linked.revision }, 422, 'invalid_body');
  await refusal('DELETE', `/cluster-links/${randomUUID()}`, { machine: w.machine, confirmed: true, expectedRevision: linked.revision }, 404, 'cluster_not_found');
  const removed = await w.data('DELETE', `/cluster-links/${plants.id}`, { machine: w.machine, confirmed: true, expectedRevision: linked.revision });
  assert.equal(removed.clusterId, plants.id); assert.ok(removed.changeId);
  assert.equal((await read(plants.id)).link.kind, 'none');
  assert.equal(await readFile(path.join(folder, 'seed.txt'), 'utf8'), 'Kept.\n');
  await w.data('POST', `/changes/${removed.changeId}/undo`, {});
  assert.equal((await read(plants.id)).link.kind, 'folder');
  assert.equal((await report()).clusterLinks.find(item => item.clusterId === plants.id).localPath, folder);
});

test('DELETE /clusters/:id keeps the units assigned to the project, and POST /groups/:id/restore brings it back whole', async t => {
  const { w, project, read, refusal } = await folderWorld(t);
  const plants = await project('Plants');
  const made = await w.data('POST', `/clusters/${plants.id}/agents`, { machine: w.machine, role: 'executor', runsIn: RUNS_IN, useAsDefault: false, expectedRevision: plants.revision }, 201);
    const member = made.id;
  const assigned = async () => { const answer = await w.get(`/units/${member}`); assert.equal(answer.status, 200, `${member}: ${answer.raw}`); return answer.json.data.clusterId ?? null; };
  assert.equal(await assigned(), plants.id, 'the agent works in the project');
  const current = await read(plants.id);
  assert.ok(current.members.includes(member));
  // Archive: the answer is the one it was, and a note of the assigned units is kept beside the record.
  await refusal('DELETE', `/clusters/${plants.id}`, { machine: w.machine, confirmed: true, expectedRevision: WRONG }, 409, 'revision_conflict');
  await refusal('DELETE', `/clusters/${plants.id}`, { machine: 'ELSEWHERE', confirmed: true, expectedRevision: current.revision }, 409, 'machine_unavailable');
  const removed = await w.data('DELETE', `/clusters/${plants.id}`, { machine: w.machine, confirmed: true, expectedRevision: current.revision });
  assert.deepEqual(Object.keys(removed).sort(), ['changeId', 'clusterId', 'undoUntil']);
  const note = JSON.parse(await readFile(noteFile(w, plants.id), 'utf8'));
  assert.deepEqual([note.groupId, note.assigned], [plants.id, [member]]);
  assert.equal(await assigned(), null, 'removing the project clears the workspace of its agents');
  assert.equal((await w.data('GET', '/clusters')).items.some(item => item.id === plants.id), false);
  // Restore, by the room's own route: the chat revision is the one the Archived list shows.
  const chat = (await w.get(`/chats/${plants.chatId}`)).json.data;
  await refusal('POST', `/groups/${plants.id}/restore`, { machine: w.machine, expectedRevision: WRONG }, 409, 'revision_conflict');
  await refusal('POST', `/groups/${plants.id}/restore`, { machine: 'ELSEWHERE', expectedRevision: chat.revision }, 409, 'machine_unavailable');
  const back = await w.data('POST', `/groups/${plants.id}/restore`, { machine: w.machine, expectedRevision: chat.revision });
  assert.equal(back.deleted, false);
  assert.deepEqual(back.restored.members, [member]);
  assert.deepEqual(back.restored.assigned, [member]);
  assert.equal(await assigned(), plants.id, 'the agent works in the project again');
  assert.deepEqual((await read(plants.id)).members, [member]);
});

test('the Undo of the removal still works with the note beside it, and a room removed through /groups keeps its own note', async t => {
  const { w, project, read } = await folderWorld(t);
  const plants = await project('Plants');
  const current = await read(plants.id);
  const removed = await w.data('DELETE', `/clusters/${plants.id}`, { machine: w.machine, confirmed: true, expectedRevision: current.revision });
  await w.data('POST', `/changes/${removed.changeId}/undo`, {});
  assert.equal((await read(plants.id)).deleted, false);
  await w.unit('helper');
  const room = await w.data('POST', '/groups', { title: 'Team', members: ['root:helper'] }, 201);
  const listed = (await w.data('GET', '/groups')).items.find(item => item.id === room.id);
  await w.data('DELETE', `/groups/${room.id}`, { confirmed: true, expectedRevision: listed.revision });
  assert.deepEqual(JSON.parse(await readFile(noteFile(w, room.id), 'utf8')).assigned, []);
});
