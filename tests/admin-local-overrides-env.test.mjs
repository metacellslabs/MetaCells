import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { applyAdminLocalSettingsOverrides } from '../lib/admin-local-overrides.js';

async function writeFixture(files) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'metacells-admin-overrides-'));
  const registrySettingsPath = path.join(root, 'registry', 'settings.json');
  const overridesPath = path.join(root, 'apps', 'admin', '.data', 'settings-overrides.json');
  await mkdir(path.dirname(registrySettingsPath), { recursive: true });
  await mkdir(path.dirname(overridesPath), { recursive: true });
  await writeFile(registrySettingsPath, `${JSON.stringify(files.registry, null, 2)}\n`, 'utf8');
  await writeFile(overridesPath, `${JSON.stringify(files.overrides, null, 2)}\n`, 'utf8');
  return { registrySettingsPath, overridesPath };
}

test('admin local overrides populate missing runtime env vars', async () => {
  const fixture = await writeFixture({
    registry: {
      settings: [
        {
          id: 'app.ai.openaiManagedKey',
          envVar: 'METACELLS_AI_PROVIDER_OPENAI_API_KEY',
          kind: 'secret',
        },
        {
          id: 'app.billing.managedProviderIds',
          envVar: 'BILLING_MANAGED_PROVIDER_IDS',
          kind: 'text',
        },
      ],
    },
    overrides: {
      values: {
        'app.ai.openaiManagedKey': 'sk-local-admin',
        'app.billing.managedProviderIds': 'openai',
      },
    },
  });
  const env = { NODE_ENV: 'development' };

  const result = applyAdminLocalSettingsOverrides({ ...fixture, env });

  assert.equal(result.applied, 2);
  assert.equal(env.METACELLS_AI_PROVIDER_OPENAI_API_KEY, 'sk-local-admin');
  assert.equal(env.BILLING_MANAGED_PROVIDER_IDS, 'openai');
});

test('admin local overrides do not replace existing env vars', async () => {
  const fixture = await writeFixture({
    registry: {
      settings: [
        {
          id: 'app.ai.openaiManagedKey',
          envVar: 'METACELLS_AI_PROVIDER_OPENAI_API_KEY',
          kind: 'secret',
        },
      ],
    },
    overrides: {
      values: {
        'app.ai.openaiManagedKey': 'sk-admin-override',
      },
    },
  });
  const env = {
    NODE_ENV: 'development',
    METACELLS_AI_PROVIDER_OPENAI_API_KEY: 'sk-real-env',
  };

  const result = applyAdminLocalSettingsOverrides({ ...fixture, env });

  assert.equal(result.applied, 0);
  assert.equal(result.skipped, 1);
  assert.equal(env.METACELLS_AI_PROVIDER_OPENAI_API_KEY, 'sk-real-env');
});

test('admin local overrides are disabled by default in production', async () => {
  const fixture = await writeFixture({
    registry: {
      settings: [
        {
          id: 'app.ai.openaiManagedKey',
          envVar: 'METACELLS_AI_PROVIDER_OPENAI_API_KEY',
          kind: 'secret',
        },
      ],
    },
    overrides: {
      values: {
        'app.ai.openaiManagedKey': 'sk-admin-override',
      },
    },
  });
  const env = { NODE_ENV: 'production' };

  const result = applyAdminLocalSettingsOverrides({ ...fixture, env });

  assert.equal(result.applied, 0);
  assert.equal(env.METACELLS_AI_PROVIDER_OPENAI_API_KEY, undefined);
});

test('admin local overrides can be explicitly enabled in production', async () => {
  const fixture = await writeFixture({
    registry: {
      settings: [
        {
          id: 'app.ai.openaiManagedKey',
          envVar: 'METACELLS_AI_PROVIDER_OPENAI_API_KEY',
          kind: 'secret',
        },
      ],
    },
    overrides: {
      values: {
        'app.ai.openaiManagedKey': 'sk-admin-override',
      },
    },
  });
  const env = {
    NODE_ENV: 'production',
    METACELLS_LOAD_ADMIN_SETTINGS_OVERRIDES: 'true',
  };

  const result = applyAdminLocalSettingsOverrides({ ...fixture, env });

  assert.equal(result.applied, 1);
  assert.equal(env.METACELLS_AI_PROVIDER_OPENAI_API_KEY, 'sk-admin-override');
});
