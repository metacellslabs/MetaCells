import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const LOCK_DIR = path.join(os.tmpdir(), 'metacells-default-settings-test.lock');
const STALE_LOCK_MS = 2 * 60 * 1000;

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function removeStaleLock() {
  try {
    const stat = await fs.stat(LOCK_DIR);
    if (Date.now() - stat.mtimeMs < STALE_LOCK_MS) return false;
    await fs.rm(LOCK_DIR, { recursive: true, force: true });
    return true;
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    return false;
  }
}

export async function acquireDefaultSettingsMutationLock() {
  const startedAt = Date.now();
  for (;;) {
    try {
      await fs.mkdir(LOCK_DIR);
      await fs.writeFile(
        path.join(LOCK_DIR, 'owner.json'),
        JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }),
      );
      return async () => {
        await fs.rm(LOCK_DIR, { recursive: true, force: true });
      };
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
      await removeStaleLock();
      if (Date.now() - startedAt > STALE_LOCK_MS) {
        throw new Error('Timed out waiting for default settings test lock');
      }
      await wait(25);
    }
  }
}

export function installDefaultSettingsMutationLock(testApi) {
  let releaseLock = null;
  testApi.beforeEach(async () => {
    releaseLock = await acquireDefaultSettingsMutationLock();
  });
  testApi.afterEach(async () => {
    if (!releaseLock) return;
    const release = releaseLock;
    releaseLock = null;
    await release();
  });
}
