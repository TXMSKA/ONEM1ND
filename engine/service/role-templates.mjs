import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoreError, ROLES, canonicalJson, hashText, validateCustomRole } from './identity.mjs';
import { assertNoLinks } from './paths.mjs';
import { readBytes, revisionOf } from './store.mjs';

const KIT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ROLE_MAX = 64000;
const BLANK = Object.freeze({ id: 'blank', role: 'custom', title: 'Blank',
  description: 'No preset behavior. Follow the requests within the assigned scope.',
  roleName: 'Blank', roleDescription: 'Follow the person\'s concrete requests within the assigned scope. No preset behavior or independent authority is granted.',
  source: 'builtin', resource: null });

export async function readRoleSource(context, role) {
  if (!ROLES.includes(role) || ['master', 'custom'].includes(role)) return null;
  const relative = `roles/${role}.md`, local = path.join(context.paths.mind, 'roles', `${role}.md`);
  let bytes = await readBytes(context.store, local), source = 'mind';
  if (bytes === null) {
    const file = path.join(KIT_ROOT, 'roles', `${role}.md`);
    await assertNoLinks(file, { root: KIT_ROOT });
    const stat = await lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!stat) return null;
    if (!stat.isFile() || stat.size > ROLE_MAX) throw new CoreError(422, 'invalid_template', 'The role template must be a bounded regular file.');
    bytes = await readFile(file);
    source = 'kit';
  }
  if (!bytes.length || bytes.length > ROLE_MAX) throw new CoreError(422, 'invalid_template', 'The role template must contain at most 64000 bytes.');
  return { resource: relative, source, revision: revisionOf(bytes), text: bytes.toString('utf8') };
}

export async function listRoleTemplates(context) {
  const items = [{ ...BLANK, revision: hashText(canonicalJson(BLANK)) }];
  for (const role of ROLES) {
    const file = await readRoleSource(context, role);
    if (!file) continue;
    const title = /^# ([^\r\n]+)$/m.exec(file.text)?.[1]?.trim();
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(file.text)?.[1] ?? '';
    const description = /^description: ([^\r\n]+)$/m.exec(frontmatter)?.[1]?.trim();
    if (!title || title.length > 60 || !description || description.length > 4000 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(title + description)) {
      throw new CoreError(422, 'invalid_template', 'The role template needs a bounded title and description.', { templateId: role });
    }
    items.push({ id: role, role, title, description, revision: file.revision, source: file.source, resource: file.resource });
  }
  return { items, revision: hashText(canonicalJson(items)) };
}

export async function resolveRoleTemplate(context, id, expectedRevision) {
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,59}$/.test(id)) throw new CoreError(422, 'invalid_template', 'The role template id is not valid.');
  const template = (await listRoleTemplates(context)).items.find(item => item.id === id);
  if (!template) throw new CoreError(404, 'template_not_found', 'The role template does not exist.');
  if (expectedRevision !== undefined && expectedRevision !== template.revision) throw new CoreError(409, 'template_changed', 'The role template changed since it was read.', { currentRevision: template.revision });
  if (template.role === 'custom') validateCustomRole(template.role, template.roleName, template.roleDescription);
  return template;
}
