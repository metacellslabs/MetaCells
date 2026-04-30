const fs = require('fs');
const path = require('path');

function configureUpdaterSigningEnv(env, projectRoot) {
  if (env.TAURI_SIGNING_PRIVATE_KEY || env.TAURI_SIGNING_PRIVATE_KEY_PATH) {
    return { ...env };
  }

  const localKeyPath = path.resolve(
    projectRoot,
    '..',
    '..',
    'credentials',
    'desktop-updater',
    'metacells-desktop-updater.key',
  );

  if (!fs.existsSync(localKeyPath)) {
    return { ...env };
  }

  return {
    ...env,
    TAURI_SIGNING_PRIVATE_KEY: fs.readFileSync(localKeyPath, 'utf8'),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '',
  };
}

module.exports = {
  configureUpdaterSigningEnv,
};
