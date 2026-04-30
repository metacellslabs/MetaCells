import assert from 'node:assert/strict';
import {
  compareSemver,
  hashBucket,
  normalizePercent,
  platformKey,
  shouldServeRolloutUpdate,
} from '../ops/desktop-update-rollout-worker.mjs';

assert.equal(normalizePercent('-1'), 0);
assert.equal(normalizePercent('10'), 10);
assert.equal(normalizePercent('300'), 100);
assert.equal(platformKey('darwin', 'aarch64'), 'darwin-aarch64');
assert.equal(compareSemver('0.1.1', '0.1.0'), 1);
assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
assert.equal(compareSemver('0.1.0', '0.1.1'), -1);
assert.equal(hashBucket('same-install') >= 0, true);
assert.equal(hashBucket('same-install') < 100, true);
assert.equal(hashBucket('same-install'), hashBucket('same-install'));

const stickyStore = new Map();
const rolloutKv = {
  get(key) {
    return Promise.resolve(stickyStore.get(key) || null);
  },
  put(key, value) {
    stickyStore.set(key, value);
    return Promise.resolve();
  },
};

const selected = await shouldServeRolloutUpdate({
  env: { ROLLOUT_PERCENT: '100', ROLLOUT_KV: rolloutKv },
  installId: 'install-a',
  version: '0.2.0',
  currentVersion: '0.1.0',
});
assert.equal(selected, true);

const stillSelectedAfterLoweringPercent = await shouldServeRolloutUpdate({
  env: { ROLLOUT_PERCENT: '0', ROLLOUT_KV: rolloutKv },
  installId: 'install-a',
  version: '0.2.0',
  currentVersion: '0.1.0',
});
assert.equal(stillSelectedAfterLoweringPercent, true);

const currentVersionNeverDowngrades = await shouldServeRolloutUpdate({
  env: { ROLLOUT_PERCENT: '100', ROLLOUT_KV: rolloutKv },
  installId: 'install-a',
  version: '0.2.0',
  currentVersion: '0.2.1',
});
assert.equal(currentVersionNeverDowngrades, false);

console.log('desktop update rollout worker tests passed');
