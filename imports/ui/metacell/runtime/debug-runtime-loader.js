let debugRuntimePromise = null;
let debugRuntimeLoaded = null;

export function loadDebugRuntime() {
  if (!debugRuntimePromise) {
    debugRuntimePromise = import('./drag-debug-runtime.js').then((module) => {
      debugRuntimeLoaded = module;
      return module;
    });
  }
  return debugRuntimePromise;
}

export function getLoadedDebugRuntime() {
  return debugRuntimeLoaded;
}
