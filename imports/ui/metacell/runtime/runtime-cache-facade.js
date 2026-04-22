function buildDefaultRuntimeCache() {
  return {
    requests: {
      computeToken: 0,
      refreshToken: 0,
      manualUpdateToken: 0,
      refreshVisibleSheetRequest: null,
    },
    autocomplete: {
      installedFormulaItems: [],
      installedFormulaItemsLoaded: false,
      installedFormulaItemsRequest: null,
    },
  };
}

export function ensureRuntimeCache(app) {
  if (!app) return buildDefaultRuntimeCache();
  if (!app.runtimeCache || typeof app.runtimeCache !== 'object') {
    app.runtimeCache = buildDefaultRuntimeCache();
    return app.runtimeCache;
  }
  if (!app.runtimeCache.requests || typeof app.runtimeCache.requests !== 'object') {
    app.runtimeCache.requests = buildDefaultRuntimeCache().requests;
  }
  if (
    !app.runtimeCache.autocomplete ||
    typeof app.runtimeCache.autocomplete !== 'object'
  ) {
    app.runtimeCache.autocomplete = buildDefaultRuntimeCache().autocomplete;
  }
  return app.runtimeCache;
}

export function getRequestRuntimeCache(app) {
  return ensureRuntimeCache(app).requests;
}

export function getAutocompleteRuntimeCache(app) {
  return ensureRuntimeCache(app).autocomplete;
}
