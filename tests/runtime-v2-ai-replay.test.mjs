import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import crypto from 'node:crypto';
import { closeDatabase } from '../lib/db.js';
import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import {
  applyRuntimeV2AIResult, claimRuntimeV2AIInvocation, computeRuntimeV2Cells,
  processNextRuntimeV2Command, readRuntimeV2CellProjection, resetRuntimeV2TestState, updateRuntimeV2AIInvocation,
  RuntimeV2Operations, RuntimeV2Outbox, writeRuntimeV2CellSource, writeRuntimeV2CellSources,
} from '../imports/api/runtime-v2/core.js';
import {
  RUNTIME_V2_AI_OUTCOME_UNKNOWN, registerRuntimeV2AIApplyHooks, runRuntimeV2AIJob, setRuntimeV2AIProviderExecutorForTest,
} from '../imports/api/runtime-v2/ai-transport.js';
import { Jobs } from '../imports/api/jobs/store.js';
import { AppSettings, buildSettingsDocumentId, getSettingsDoc } from '../imports/api/settings/index.js';
import { buildRuntimeV2WorkbookPatch } from '../imports/api/runtime-v2/compatibility.js';

const hasDatabase = Boolean(process.env.METACELLS_POSTGRES_TEST_DATABASE_URL);
const databaseTest = { skip: hasDatabase ? false : 'Explicit isolated PostgreSQL test URL required' };
const owner = { tenantId: 'replay-tenant', workspaceId: 'replay-workspace', workbookId: 'replay-book', sheetId: 'main' };
test.before(async () => { if (hasDatabase) await connectToPostgresTestDatabase(); });
test.beforeEach(async () => { if (hasDatabase) await resetRuntimeV2TestState(); });
test.after(async () => {
  if (!hasDatabase) return;
  await resetRuntimeV2TestState();
  await closeDatabase();
});
async function seed(scope = owner) {
  await writeRuntimeV2CellSources({ ...scope, cells: [
    { cellId: 'A1', source: 'Translate this', sourceType: 'ai-value' },
    { cellId: 'B1', source: '=@A1' },
  ] });
  await computeRuntimeV2Cells({ ...scope, cellIds: ['B1'] });
  const job = await Jobs.findOneAsync({ 'payload.owner.tenantId': scope.tenantId, 'payload.owner.cellId': 'A1' });
  return { ...job, attempts: 1, maxAttempts: 3 };
}
const projection = () => readRuntimeV2CellProjection({ ...owner, cellId: 'A1' });
const expire = (job) => RuntimeV2Operations.updateAsync(job.payload.operationId, {
  $set: { 'providerInvocation.expiresAt': new Date(0) },
});
async function drainCommands() {
  for (let count = 0; count < 10; count += 1) {
    const next = await processNextRuntimeV2Command({ workerId: 'replay-continuation-test', queueFamily: 'runtime.formula' });
    if (!next.command) return;
    assert.equal(next.command.state, 'completed');
  }
  assert.fail('Replay continuation did not converge');
}

test('a saved provider reply survives runtime transaction rollback without another provider call', databaseTest, async () => {
  const job = await seed();
  let calls = 0;
  setRuntimeV2AIProviderExecutorForTest(async () => ({ content: `answer ${++calls}` }));
  const insert = RuntimeV2Outbox.insertAsync;
  RuntimeV2Outbox.insertAsync = async () => { throw new Error('outbox unavailable'); };
  try {
    await assert.rejects(runRuntimeV2AIJob(job), /outbox unavailable/);
  } finally {
    RuntimeV2Outbox.insertAsync = insert;
  }
  assert.equal((await projection()).outputRef, null);
  const replay = await runRuntimeV2AIJob({ ...job, attempts: 2 });
  assert.equal(calls, 1);
  assert.equal(replay.result, 'answer 1');
  assert.equal((await projection()).outputRef.value, 'answer 1');
});

test('an ambiguous connection loss pauses the operation and unchanged recompute cannot resend it', databaseTest, async () => {
  const job = await seed();
  let calls = 0;
  setRuntimeV2AIProviderExecutorForTest(async () => { calls += 1; throw new Error('connection reset after request'); });
  const unknown = (error) => error.code === RUNTIME_V2_AI_OUTCOME_UNKNOWN && error.retryable === false;
  await assert.rejects(runRuntimeV2AIJob(job), unknown);
  assert.equal((await projection()).state, 'failed');
  assert.equal((await projection()).errorRef.code, RUNTIME_V2_AI_OUTCOME_UNKNOWN);
  await computeRuntimeV2Cells({ ...owner, cellIds: ['A1'] });
  assert.equal((await projection()).state, 'failed');
  await assert.rejects(runRuntimeV2AIJob({ ...job, attempts: 2 }), unknown);
  assert.equal(calls, 1);
  assert.equal((await projection()).outputRef, null);
  const patch = await buildRuntimeV2WorkbookPatch({ ...owner });
  assert.match(JSON.stringify(patch.cellPatchBySheet), /Automatic retry is paused/);
});

test('a failed journal claim never reaches the provider', databaseTest, async () => {
  const job = await seed();
  setRuntimeV2AIProviderExecutorForTest(async () => { assert.fail('uncommitted claim contacted provider'); });
  const update = RuntimeV2Operations.updateAsync;
  RuntimeV2Operations.updateAsync = async () => { throw new Error('journal unavailable'); };
  try {
    await assert.rejects(runRuntimeV2AIJob(job), /journal unavailable/);
  } finally {
    RuntimeV2Operations.updateAsync = update;
  }
  assert.equal((await RuntimeV2Operations.findByIdAsync(job.payload.operationId)).providerInvocation, undefined);
});

test('failure to persist a provider receipt never permits another request', databaseTest, async () => {
  const job = await seed();
  let calls = 0;
  setRuntimeV2AIProviderExecutorForTest(async () => ({ content: `reply ${++calls}` }));
  const update = RuntimeV2Operations.updateAsync;
  let injected = false;
  RuntimeV2Operations.updateAsync = async (...args) => {
    const result = await update.apply(RuntimeV2Operations, args);
    if (!injected && args[1]?.$set?.providerInvocation?.state === 'received') {
      injected = true;
      throw new Error('receipt commit acknowledgement lost');
    }
    return result;
  };
  try {
    // This injected failure happens inside the transaction, so it rolls back the
    // receipt. Recovery must conservatively stop rather than issue another call.
    await assert.rejects(runRuntimeV2AIJob(job));
  } finally {
    RuntimeV2Operations.updateAsync = update;
  }
  await expire(job);
  await assert.rejects(runRuntimeV2AIJob({ ...job, attempts: 2 }), { code: RUNTIME_V2_AI_OUTCOME_UNKNOWN });
  assert.equal(calls, 1);
});

async function useLocalTextProvider(t, job, respond) {
  let calls = 0;
  const server = http.createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    calls += 1;
    request.resume();
    respond(response, calls);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const userId = `replay-http-${crypto.randomUUID()}`;
  await getSettingsDoc({ userId });
  const settingsId = buildSettingsDocumentId(userId);
  await AppSettings.updateAsync(settingsId, { $set: {
    activeAIProviderId: 'lm-studio',
    aiProviders: [{ id: 'lm-studio', name: 'Local test provider', type: 'lm_studio', baseUrl, model: 'replay-test-model', apiKey: '', enabled: true }],
    defaultAIProviders: { text2text: { providerId: 'lm-studio', modelId: 'replay-test-model' } },
  } });
  t.after(() => AppSettings.removeAsync(settingsId));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    assert.ok(String(url).startsWith(`${baseUrl}/`), 'Provider test must stay on its local HTTP fixture');
    return originalFetch(url, options);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  job.payload.settingsUserId = userId;
  job.payload.providerOverride = { providerId: 'lm-studio', modelId: 'replay-test-model' };
  setRuntimeV2AIProviderExecutorForTest(null);
  return () => calls;
}

test('the production HTTP adapter journals a response even when its commit acknowledgement is lost', databaseTest, async (t) => {
  const job = await seed();
  const calls = await useLocalTextProvider(t, job, (response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: 'HTTP answer' } }] }));
  });
  let injected = false;
  registerRuntimeV2AIApplyHooks({ updateInvocation: async (...args) => {
    const result = await updateRuntimeV2AIInvocation(...args);
    if (args[2].state === 'received' && !injected) {
      injected = true;
      throw new Error('lost acknowledgement after commit');
    }
    return result;
  } });
  t.after(() => registerRuntimeV2AIApplyHooks({ updateInvocation: updateRuntimeV2AIInvocation }));
  const result = await runRuntimeV2AIJob(job);
  assert.equal(result.result, 'HTTP answer');
  assert.equal(injected, true);
  assert.equal(calls(), 1);
  await runRuntimeV2AIJob({ ...job, attempts: 2 });
  assert.equal(calls(), 1);
  const invocation = (await RuntimeV2Operations.findByIdAsync(job.payload.operationId)).providerInvocation;
  assert.deepEqual(invocation.result, { content: 'HTTP answer', providerId: 'lm_studio', modelId: 'replay-test-model' });
});

test('production preflight failure creates no external request and ends on its first non-retryable error', databaseTest, async (t) => {
  const job = await seed();
  const calls = await useLocalTextProvider(t, job, (response) => response.end('{}'));
  job.payload.messages = [];
  await assert.rejects(runRuntimeV2AIJob(job), /messages are required/);
  assert.equal(calls(), 0);
  assert.equal((await projection()).state, 'failed');
  assert.equal((await RuntimeV2Operations.findByIdAsync(job.payload.operationId)).providerInvocation.state, 'failed');
});

for (const status of [429, 503, 408]) {
  test(`the production HTTP adapter distinguishes rejection from ambiguous HTTP ${status}`, databaseTest, async (t) => {
    const job = await seed();
    const calls = await useLocalTextProvider(t, job, (response, count) => {
      response.setHeader('Content-Type', 'application/json');
      if (count === 1) response.writeHead(status).end(JSON.stringify({ error: { message: `HTTP ${status}` } }));
      else response.end(JSON.stringify({ choices: [{ message: { content: 'accepted after rejection' } }] }));
    });
    if (status === 429) {
      await assert.rejects(runRuntimeV2AIJob(job), /429/);
      await runRuntimeV2AIJob({ ...job, attempts: 2 });
      assert.equal(calls(), 2);
      assert.equal((await projection()).state, 'completed');
    } else {
      await assert.rejects(runRuntimeV2AIJob(job), { code: RUNTIME_V2_AI_OUTCOME_UNKNOWN });
      await assert.rejects(runRuntimeV2AIJob({ ...job, attempts: 2 }), { code: RUNTIME_V2_AI_OUTCOME_UNKNOWN });
      assert.equal(calls(), 1);
      assert.equal((await projection()).state, 'failed');
    }
  });
}

test('simultaneous deliveries defer behind one active invocation', databaseTest, async () => {
  const job = await seed();
  let release;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const response = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  setRuntimeV2AIProviderExecutorForTest(async () => { calls += 1; entered(); return response; });
  const first = runRuntimeV2AIJob(job);
  await started;
  try {
    const duplicate = await runRuntimeV2AIJob({ ...job, attempts: 2 });
    assert.equal(duplicate.__jobDeferred, true);
    assert.ok(duplicate.delayMs > 0 && duplicate.delayMs <= 15_000);
  } finally {
    release({ content: 'one result' });
  }
  await first;
  assert.equal(calls, 1);
  assert.equal((await projection()).outputRef.value, 'one result');
});

test('an expired preflight claim can recover and fences the original worker before dispatch', databaseTest, async () => {
  const job = await seed();
  const oldToken = crypto.randomUUID();
  await claimRuntimeV2AIInvocation(job.payload, { token: oldToken, jobId: job._id });
  await expire(job);
  let calls = 0;
  setRuntimeV2AIProviderExecutorForTest(async () => { calls += 1; return { content: 'recovered before dispatch' }; });
  await runRuntimeV2AIJob({ ...job, attempts: 2 });
  assert.equal(await updateRuntimeV2AIInvocation(job.payload, oldToken, { state: 'started' }, ['prepared']), false);
  assert.equal(calls, 1);
});

test('a definite provider rejection can retry but a timeout cannot', databaseTest, async () => {
  const job = await seed();
  let calls = 0;
  setRuntimeV2AIProviderExecutorForTest(async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('HTTP 429 rate limit'), { providerRequestRejected: true });
    return { content: 'accepted later' };
  });
  await assert.rejects(runRuntimeV2AIJob(job), /429/);
  assert.equal((await RuntimeV2Operations.findByIdAsync(job.payload.operationId)).providerInvocation.state, 'retryable');
  await runRuntimeV2AIJob({ ...job, attempts: 2 });
  assert.equal(calls, 2);
  assert.equal((await projection()).outputRef.value, 'accepted later');
});

test('a terminal rejection updates the projection on the first attempt and cannot be replayed', databaseTest, async () => {
  const job = await seed();
  let calls = 0;
  setRuntimeV2AIProviderExecutorForTest(async () => {
    calls += 1;
    throw Object.assign(new Error('unauthorized'), { providerRequestRejected: true, retryable: false });
  });
  await assert.rejects(runRuntimeV2AIJob(job), /unauthorized/);
  assert.equal((await projection()).state, 'failed');
  await assert.rejects(runRuntimeV2AIJob({ ...job, attempts: 2 }), /unauthorized/);
  assert.equal(calls, 1);
});

test('a new source starts a new operation while a delayed old reply stays stale', databaseTest, async () => {
  const job = await seed();
  setRuntimeV2AIProviderExecutorForTest(async () => { throw new Error('lost response'); });
  await assert.rejects(runRuntimeV2AIJob(job), { code: RUNTIME_V2_AI_OUTCOME_UNKNOWN });
  await writeRuntimeV2CellSource({ ...owner, cellId: 'A1', sourceType: 'ai-value', source: 'new explicit input' });
  await computeRuntimeV2Cells({ ...owner, cellIds: ['A1'] });
  const current = await Jobs.findOneAsync({ 'payload.operationId': (await projection()).operationId });
  assert.ok(current);
  assert.notEqual(current.payload.operationId, job.payload.operationId);
  const stale = await applyRuntimeV2AIResult(job.payload, { content: 'late old answer' });
  assert.equal(stale.applied, false);
  setRuntimeV2AIProviderExecutorForTest(async () => ({ content: 'new answer' }));
  await runRuntimeV2AIJob(current);
  assert.equal((await projection()).outputRef.value, 'new answer');
});

test('a late reply from the original invocation can resolve an uncertain operation', databaseTest, async () => {
  const job = await seed();
  let release;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const response = new Promise((resolve) => { release = resolve; });
  setRuntimeV2AIProviderExecutorForTest(async () => { entered(); return response; });
  const first = runRuntimeV2AIJob(job);
  await started;
  try {
    await expire(job);
    await assert.rejects(runRuntimeV2AIJob({ ...job, attempts: 2 }), { code: RUNTIME_V2_AI_OUTCOME_UNKNOWN });
    await drainCommands();
    assert.equal((await readRuntimeV2CellProjection({ ...owner, cellId: 'B1' })).state, 'failed');
  } finally {
    release({ content: 'delayed original response' });
  }
  await first;
  assert.equal((await projection()).state, 'completed');
  assert.equal((await projection()).outputRef.value, 'delayed original response');
  await drainCommands();
  assert.equal((await readRuntimeV2CellProjection({ ...owner, cellId: 'B1' })).outputRef.value, 'delayed original response');
});

test('a legacy redelivery without a journal cannot assume the provider was never called', databaseTest, async () => {
  const job = await seed();
  delete job.payload.providerInvocationVersion;
  setRuntimeV2AIProviderExecutorForTest(async () => { assert.fail('legacy redelivery contacted provider'); });
  await assert.rejects(runRuntimeV2AIJob({ ...job, attempts: 2 }), { code: RUNTIME_V2_AI_OUTCOME_UNKNOWN });
  assert.equal((await projection()).state, 'failed');
});

test('invocation claims and receipts cannot cross tenant ownership', databaseTest, async () => {
  const first = await seed();
  const second = await seed({ ...owner, tenantId: 'other-replay-tenant' });
  const token = crypto.randomUUID();
  await claimRuntimeV2AIInvocation(first.payload, { token, jobId: first._id });
  const forged = { ...first.payload, owner: second.payload.owner };
  assert.ok((await claimRuntimeV2AIInvocation(forged, { token, jobId: first._id })).outcome);
  assert.equal(await updateRuntimeV2AIInvocation(forged, token, { state: 'received', result: { content: 'forged' } }, ['prepared']), false);
  assert.equal((await RuntimeV2Operations.findByIdAsync(first.payload.operationId)).providerInvocation.state, 'prepared');
});

for (const mode of ['before-receipt', 'after-receipt']) {
  test(`SIGKILL ${mode} never causes a second provider request after worker restart`, databaseTest, async (t) => {
    const job = await seed();
    let calls = 0;
    const server = http.createServer((_request, response) => {
      calls += 1;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ content: 'durable answer' }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
    const providerUrl = `http://127.0.0.1:${server.address().port}`;
    const child = fork(new URL('./helpers/runtime-v2-ai-crash-worker.mjs', import.meta.url), [job._id, mode, providerUrl], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    const signal = AbortSignal.timeout(10_000);
    const [message] = await once(child, 'message', { signal }).catch((error) => { throw new Error(`${error.message}: ${errors}`); });
    assert.equal(message.stoppedAt, mode);
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    const [, exitSignal] = await exited;
    assert.equal(exitSignal, 'SIGKILL');
    await expire(job);
    setRuntimeV2AIProviderExecutorForTest(async () => (await fetch(providerUrl)).json());
    if (mode === 'before-receipt') {
      await assert.rejects(runRuntimeV2AIJob({ ...job, attempts: 2 }), { code: RUNTIME_V2_AI_OUTCOME_UNKNOWN });
      assert.equal((await projection()).state, 'failed');
    } else {
      const replay = await runRuntimeV2AIJob({ ...job, attempts: 2 });
      assert.equal(replay.result, 'durable answer');
      assert.equal(replay.resultMeta.providerFetch, false);
      assert.equal((await projection()).state, 'completed');
    }
    assert.equal(calls, 1);
  });
}
