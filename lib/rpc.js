const methods = {};
export const SYSTEM_METHOD_CONTEXT = Object.freeze({ system: true });

export function registerMethods(defs) {
  Object.assign(methods, defs);
}

export function getMethodHandler(name) {
  return methods[name] || null;
}

export function getRegisteredMethodNames() {
  return Object.keys(methods);
}

export function getRegisteredMethods() {
  return { ...methods };
}

export async function invokeMethodWithContext(context, name, ...args) {
  const handler = getMethodHandler(name);
  if (!handler) {
    throw new Error(`Unknown method: ${String(name || '')}`);
  }
  return handler.apply(
    context && typeof context === 'object' ? context : null,
    args,
  );
}

export async function invokeMethod(name, ...args) {
  return invokeMethodWithContext(null, name, ...args);
}
