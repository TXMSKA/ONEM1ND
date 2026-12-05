// Hook points of the main window. main.mjs passes a node through applyFinal(name, node, ctx); until a later module
// registers on that name with setFinalHook, the node comes back as it was.
const hooks = new Map();

export function setFinalHook(name, fn) {
  if (typeof fn === 'function') hooks.set(name, fn);
  else hooks.delete(name);
}

export function finalHook(name) {
  return hooks.get(name);
}

export function applyFinal(name, node, ctx) {
  return finalHook(name)?.(node, ctx) ?? node;
}
