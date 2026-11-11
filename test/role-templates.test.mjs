import assert from 'node:assert/strict';
import { mkdir, rmdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { ROLES, hashBytes, validateCustomRole } from '../engine/service/identity.mjs';
import { listRoleTemplates, readRoleSource, resolveRoleTemplate } from '../engine/service/role-templates.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

async function world(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  await mkdir(path.join(fixture.paths.mind, 'roles'), { recursive: true });
  return { fixture, context: { store: fixture.store, paths: fixture.paths } };
}

test('the catalog reads real kit files, supported roles and byte revisions without advertising absent roles', async t => {
  const { context } = await world(t);
  const catalog = await listRoleTemplates(context);
  assert.ok(catalog.items.length > 10);
  assert.equal(new Set(catalog.items.map(item => item.id)).size, catalog.items.length);
  for (const item of catalog.items.filter(item => item.id !== 'blank')) {
    assert.ok(ROLES.includes(item.role));
    const source = await readRoleSource(context, item.role);
    assert.equal(item.revision, hashBytes(Buffer.from(source.text)));
    assert.ok(item.title && item.description);
    assert.equal(item.source, 'kit');
  }
  assert.equal(catalog.items.some(item => ['master', 'executive', 'custom'].includes(item.id)), false);
  assert.deepEqual(await listRoleTemplates(context), catalog);
});

test('mind overrides win, revisions change with the full role file and unsupported files are ignored', async t => {
  const { context } = await world(t);
  const file = path.join(context.paths.mind, 'roles/helper.md');
  const bytes = Buffer.from('---\nname: helper\ndescription: Scoped assistance.\n---\n\n# Project Helper\n\nUse the assigned project.\n');
  await writeFile(file, bytes);
  await writeFile(path.join(context.paths.mind, 'roles/imaginary.md'), '# Unsupported\n');
  const before = await resolveRoleTemplate(context, 'helper');
  assert.equal(before.title, 'Project Helper');
  assert.equal(before.description, 'Scoped assistance.');
  assert.equal(before.source, 'mind');
  assert.equal(before.revision, hashBytes(bytes));
  await writeFile(file, Buffer.concat([bytes, Buffer.from('More instructions.\n')]));
  await assert.rejects(resolveRoleTemplate(context, 'helper', before.revision), { code: 'template_changed' });
  await assert.rejects(resolveRoleTemplate(context, 'imaginary'), { code: 'template_not_found' });
});

test('Blank is a documented no-preset custom role with a valid name and description', async t => {
  const { context } = await world(t);
  const blank = await resolveRoleTemplate(context, 'blank');
  assert.equal(blank.role, 'custom');
  assert.equal(blank.resource, null);
  assert.equal(validateCustomRole(blank.role, blank.roleName, blank.roleDescription).name, 'Blank');
  assert.match(blank.roleDescription, /No preset behavior/);
  assert.equal(blank.revision.length, 64);
});

test('missing, path-like and malformed templates fail closed without falling back over a bad mind override', async t => {
  const { context } = await world(t);
  await assert.rejects(resolveRoleTemplate(context, 'executive'), { code: 'template_not_found' });
  for (const id of [null, '../helper', 'HELPER', 'blank/other', 'a'.repeat(61)]) await assert.rejects(resolveRoleTemplate(context, id), { code: 'invalid_template' });
  const file = path.join(context.paths.mind, 'roles/helper.md');
  await writeFile(file, '# Missing description\n');
  await assert.rejects(listRoleTemplates(context), { code: 'invalid_template' });
  await writeFile(file, 'x'.repeat(64001));
  await assert.rejects(listRoleTemplates(context), { code: 'invalid_template' });
});

test('a linked mind role is refused before its contents can enter the catalog', async t => {
  const { fixture, context } = await world(t);
  const outside = path.join(fixture.root, 'outside');
  await mkdir(outside);
  await writeFile(path.join(outside, 'helper.md'), 'private source');
  const linked = path.join(context.paths.mind, 'roles');
  await rmdir(linked);
  await symlink(outside, linked, 'junction');
  await assert.rejects(listRoleTemplates(context));
});
