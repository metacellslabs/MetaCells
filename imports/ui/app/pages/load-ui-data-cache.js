let uiDataCacheModulePromise = null;
let settingsDataCacheModulePromise = null;

export function loadUiDataCacheModule() {
  if (!uiDataCacheModulePromise) {
    uiDataCacheModulePromise = import('./ui-data-cache.js');
  }
  return uiDataCacheModulePromise;
}

export function loadSettingsDataCacheModule() {
  if (!settingsDataCacheModulePromise) {
    settingsDataCacheModulePromise = import('./settings-data-cache.js');
  }
  return settingsDataCacheModulePromise;
}

export function fetchSettingsCachedLazy(options) {
  return loadSettingsDataCacheModule().then((module) =>
    module.fetchSettingsCached(options),
  );
}
