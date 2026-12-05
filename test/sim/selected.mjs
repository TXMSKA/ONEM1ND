import { test as register } from 'node:test';

// Reuse exact historical assertions and fixtures. The old 197 TODO is a hard assertion here.
export const wanted = new Set();
export const registered = new Set();
export function test(name, options, body) {
  const id = Number.parseInt(name, 10);
  if (!wanted.has(id)) return;
  registered.add(id);
  register(name, { timeout: 45000 }, body ?? options);
}
export default test;

