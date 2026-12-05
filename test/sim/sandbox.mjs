import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const model = fileURLToPath(new URL('../../.tmp/qa-candidate/model/', import.meta.url));
mkdirSync(model, { recursive: true });
const temp = mkdtempSync(path.join(model, 'run-'));
for (const name of ['TMPDIR', 'TEMP', 'TMP', 'RELAY_LOCAL_STATE_DIR']) process.env[name] = temp;
// Existing fixtures remove their own folders on exit; our parent is then empty.
process.on('exit', () => {
  // Relay's exit callback can run later, so remove the private tree as a whole.
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
});

const snapshot = process.env.SIM_TREE || 'current';
if (!['current', 'after-r4', 'after-c', 'after-d'].includes(snapshot)) throw Error('Unknown SIM_TREE');
const current = new URL('../../engine/', import.meta.url).href;
const engine = snapshot === 'current' ? current : new URL('../../.tmp/qa-candidate/model/' + snapshot + '/engine/', import.meta.url).href;
const local = name => new URL(name, import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL || '';
    if (parent.startsWith(engine) && (specifier.startsWith('../../features/') || specifier.startsWith('../../gui/')))
      return next(new URL(specifier, current + parent.slice(engine.length)).href, context);
    if (specifier === 'node:test' && /\/test\/(?:close[\w-]*|sweep-sync-apply)\.test\.mjs$/.test(parent))
      return { url: local('selected.mjs'), shortCircuit: true };
    if (specifier === './durable-files.mjs' && parent === engine + 'relan/keys.mjs')
      return { url: local('private-storage.mjs'), shortCircuit: true };
    const result = next(specifier, context);
    if (result.url.startsWith(current)) return { ...result, url: engine + result.url.slice(current.length) };
    return result;
  },
});

