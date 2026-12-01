import test from 'node:test';
import assert from 'node:assert/strict';

import { closeDatabase } from '../lib/db.js';
import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import {
  applyRuntimeV2AIResult,
  applyRuntimeV2AIFailure,
  claimNextRuntimeV2Command,
  computeRuntimeV2Cells,
  enqueueRuntimeV2CommandDescriptor,
  processRuntimeV2Command,
  processNextRuntimeV2Command,
  readRuntimeV2CellProjection,
  registerRuntimeV2CommandHandler,
  resetRuntimeV2TestState,
  RuntimeV2Commands,
  RuntimeV2Events,
  RuntimeV2Outbox,
  writeRuntimeV2CellSource,
  writeRuntimeV2CellSources,
} from '../imports/api/runtime-v2/core.js';
import { Jobs } from '../imports/api/jobs/store.js';
import { startRuntimeV2CommandWorker } from '../imports/api/runtime-v2/worker.js';
import { runRuntimeV2AIJob, setRuntimeV2AIProviderExecutorForTest } from '../imports/api/runtime-v2/ai-transport.js';
import { updateRuntimeV2Rollout } from '../imports/api/runtime-v2/rollout.js';
import { updateRuntimeV2QuotaPolicy } from '../imports/api/runtime-v2/quota.js';
import { setTimeout as delay } from 'node:timers/promises';
import { fork } from 'node:child_process';
import { once } from 'node:events';

const hasDatabase = Boolean(process.env.METACELLS_POSTGRES_TEST_DATABASE_URL);
const databaseTest = { skip: hasDatabase ? false : 'PostgreSQL test URL is required' };
const owner = {
  tenantId: 'continuation-tenant',
  workspaceId: 'continuation-workspace',
  workbookId: 'continuation-workbook',
  sheetId: 'main',
};

test.before(async () => {
  if (hasDatabase) await connectToPostgresTestDatabase();
});
test.beforeEach(async () => {
  if (hasDatabase) await resetRuntimeV2TestState();
});
test.after(async () => {
  if (!hasDatabase) return;
  await resetRuntimeV2TestState();
  await closeDatabase();
});

async function projection(cellId) {
  return readRuntimeV2CellProjection({ ...owner, cellId });
}

async function completeAI(cellId, content) {
  const job = await Jobs.findOneAsync({
    'payload.owner.tenantId': owner.tenantId,
    'payload.owner.workbookId': owner.workbookId,
    'payload.owner.cellId': cellId,
  });
  assert.ok(job, `Expected a durable AI job for ${cellId}`);
  return applyRuntimeV2AIResult(job.payload, { content, jobId: job._id });
}

async function drainCommands() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const next = await processNextRuntimeV2Command({
      workerId: 'continuation-test-worker',
      queueFamily: 'runtime.formula',
    });
    if (!next.command) return;
    assert.equal(next.command.state, 'completed', JSON.stringify(next.command.lastError));
  }
  assert.fail('Continuation did not converge within 30 commands');
}

async function seedAIChain() {
  await writeRuntimeV2CellSources({
    ...owner,
    cells: [
      { cellId: 'B1', source: 'Translate this', sourceType: 'ai-value' },
      { cellId: 'C1', source: '=@B1' },
      { cellId: 'D1', source: 'Summarize @C1', sourceType: 'ai-value' },
    ],
  });
  await computeRuntimeV2Cells({ ...owner, cellIds: ['D1'], actorId: 'test-user' });
  return Jobs.findOneAsync({ 'payload.owner.cellId': 'B1' });
}

async function waitForState(cellId, state) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await projection(cellId))?.state === state) return;
    await delay(25);
  }
  assert.equal((await projection(cellId))?.state, state);
}

test('one submitted AI chain continues through pure and AI dependents without a client', databaseTest, async () => {
  await writeRuntimeV2CellSources({
    ...owner,
    cells: [
      { cellId: 'A1', source: 'input' },
      { cellId: 'B1', source: 'Translate @A1', sourceType: 'ai-value' },
      { cellId: 'C1', source: '=@B1' },
      { cellId: 'D1', source: 'Summarize @C1', sourceType: 'ai-value' },
    ],
  });
  await computeRuntimeV2Cells({ ...owner, cellIds: ['D1'], actorId: 'test-user' });
  assert.equal((await projection('C1')).state, 'waiting');
  assert.equal((await projection('D1')).state, 'waiting');

  await completeAI('B1', 'translated');
  const queued = await RuntimeV2Commands.find({ state: 'queued' }).fetchAsync();
  assert.ok(queued.length, 'AI completion must leave a durable continuation');
  assert.ok(await RuntimeV2Outbox.findOneAsync({ commandId: queued[0]._id }));
  await drainCommands();
  assert.equal((await projection('C1')).outputRef.value, 'translated');
  assert.equal((await projection('D1')).state, 'running');
  const downstreamJob = await Jobs.findOneAsync({ 'payload.owner.cellId': 'D1' });
  assert.equal(downstreamJob.payload.settingsUserId, 'test-user');
  await completeAI('D1', 'summary');
  await drainCommands();
  assert.equal((await projection('D1')).outputRef.value, 'summary');
  assert.equal((await Jobs.find({ type: 'runtime_v2.ai_value' }).fetchAsync()).length, 2);
});

test('a restarted queue worker recovers a leased continuation and creates no duplicate AI jobs', databaseTest, async () => {
  await seedAIChain();
  await completeAI('B1', 'translated');
  const leased = await claimNextRuntimeV2Command({ workerId: 'crashed-worker', queueFamily: 'runtime.formula' });
  assert.ok(leased);
  await RuntimeV2Commands.updateAsync(leased._id, {
    $set: { leaseUntil: new Date(0) },
  });
  const errors = [];
  let worker = startRuntimeV2CommandWorker({ idleMs: 25, onError: (error) => errors.push(error) });
  try {
    await waitForState('D1', 'running');
  } finally {
    await worker.stop();
  }
  assert.deepEqual(errors, []);
  assert.equal((await RuntimeV2Commands.findByIdAsync(leased._id)).state, 'completed');
  const jobsBeforeReplay = await Jobs.find({ type: 'runtime_v2.ai_value' }).fetchAsync();
  await completeAI('B1', 'different duplicate delivery');
  const reused = await processRuntimeV2Command(leased._id);
  assert.equal(reused.reused, true);
  worker = startRuntimeV2CommandWorker({ idleMs: 25, onError: (error) => errors.push(error) });
  try {
    await completeAI('D1', 'summary');
    await waitForState('D1', 'completed');
  } finally {
    await worker.stop();
  }
  assert.equal((await projection('B1')).outputRef.value, 'translated');
  assert.equal((await Jobs.find({ type: 'runtime_v2.ai_value' }).fetchAsync()).length, jobsBeforeReplay.length);
  assert.deepEqual(errors, []);
});

test('AI output and continuation roll back together when outbox persistence fails', databaseTest, async () => {
  await seedAIChain();
  const insert = RuntimeV2Outbox.insertAsync;
  RuntimeV2Outbox.insertAsync = async () => { throw new Error('outbox unavailable'); };
  try {
    await assert.rejects(() => completeAI('B1', 'translated'), /outbox unavailable/);
  } finally {
    RuntimeV2Outbox.insertAsync = insert;
  }
  assert.equal((await projection('B1')).state, 'running');
  assert.equal((await projection('B1')).outputRef, null);
  assert.equal((await RuntimeV2Commands.find({}).fetchAsync()).length, 0);
  assert.equal((await RuntimeV2Events.find({ type: 'runtime_v2.ai_completed' }).fetchAsync()).length, 0);
  await completeAI('B1', 'translated');
  await drainCommands();
  assert.equal((await projection('D1')).state, 'running');
});

test('an obsolete AI result cannot publish a continuation after an input edit', databaseTest, async () => {
  const job = await seedAIChain();
  await writeRuntimeV2CellSource({ ...owner, cellId: 'B1', source: 'new prompt', sourceType: 'ai-value' });
  const stale = await applyRuntimeV2AIResult(job.payload, { content: 'old output' });
  assert.equal(stale.applied, false);
  assert.equal((await RuntimeV2Commands.find({}).fetchAsync()).length, 0);
  assert.equal((await projection('B1')).outputRef, null);
});

test('a continuation for an old committed output is canceled after source changes', databaseTest, async () => {
  await seedAIChain();
  await completeAI('B1', 'translated');
  await writeRuntimeV2CellSource({ ...owner, cellId: 'B1', source: 'new prompt', sourceType: 'ai-value' });
  const result = await processNextRuntimeV2Command({ workerId: 'test-worker' });
  assert.equal(result.command.state, 'canceled');
  assert.equal(result.command.lastError.code, 'runtime_v2_command_superseded');
  assert.equal(await Jobs.findOneAsync({ 'payload.owner.cellId': 'D1' }), null);
});

test('a dependent with two AI inputs waits for both completions', databaseTest, async () => {
  await writeRuntimeV2CellSources({ ...owner, cells: [
    { cellId: 'A1', source: 'first', sourceType: 'ai-value' },
    { cellId: 'B1', source: 'second', sourceType: 'ai-value' },
    { cellId: 'C1', source: 'Combine @A1 and @B1', sourceType: 'ai-value' },
  ] });
  await computeRuntimeV2Cells({ ...owner, cellIds: ['C1'] });
  await completeAI('A1', 'one');
  await drainCommands();
  assert.equal((await projection('C1')).state, 'waiting');
  assert.equal(await Jobs.findOneAsync({ 'payload.owner.cellId': 'C1' }), null);
  await completeAI('B1', 'two');
  await drainCommands();
  assert.equal((await projection('C1')).state, 'running');
  assert.equal((await Jobs.find({ 'payload.owner.cellId': 'C1' }).fetchAsync()).length, 1);
});

test('generated list outputs wake formulas referencing previously absent spill cells', databaseTest, async () => {
  await writeRuntimeV2CellSources({ ...owner, cells: [
    { cellId: 'B1', source: 'scores', sourceType: 'ai-list' },
    { cellId: 'C1', source: '=B2 + B3' },
  ] });
  await computeRuntimeV2Cells({ ...owner, cellIds: ['B1', 'C1'] });
  await completeAI('B1', '[1,2]');
  await drainCommands();
  assert.equal((await projection('C1')).outputRef.value, 3);
});

test('a final provider failure terminates its dependents without retrying the provider', databaseTest, async () => {
  const job = await seedAIChain();
  await applyRuntimeV2AIFailure(job.payload, { code: 'runtime_v2_ai_provider_failed', message: 'Provider failed' });
  await drainCommands();
  assert.equal((await projection('C1')).state, 'failed');
  assert.equal((await projection('D1')).state, 'failed');
  assert.equal((await Jobs.find({ type: 'runtime_v2.ai_value' }).fetchAsync()).length, 1);
});

test('a kill switch preserves an accepted result but blocks its queued continuation', databaseTest, async () => {
  await seedAIChain();
  await updateRuntimeV2Rollout({ ...owner, mode: 'execution', killSwitch: true });
  await completeAI('B1', 'translated');
  assert.equal((await projection('B1')).outputRef.value, 'translated');
  const result = await processNextRuntimeV2Command({ workerId: 'test-worker' });
  assert.equal(result.command.state, 'dead_lettered');
  assert.equal(result.command.lastError.code, 'runtime_v2_kill_switch_active');
  assert.equal(await Jobs.findOneAsync({ 'payload.owner.cellId': 'D1' }), null);
});

test('a different OS process resumes the continuation after its first worker is killed', databaseTest, async () => {
  await seedAIChain();
  await completeAI('B1', 'translated');
  const helper = new URL('./helpers/runtime-v2-command-worker.mjs', import.meta.url);
  const crashed = fork(helper, ['claim-and-crash'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const [{ commandId }] = await once(crashed, 'message');
  assert.ok(commandId);
  const crashExit = once(crashed, 'exit');
  crashed.kill('SIGKILL');
  await crashExit;
  // Advance lease expiry deterministically instead of sleeping for 30 seconds.
  await RuntimeV2Commands.updateAsync(commandId, { $set: { leaseUntil: new Date(0) } });
  const restarted = fork(helper, [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  try {
    await once(restarted, 'message');
    await waitForState('D1', 'running');
    assert.equal((await projection('C1')).outputRef.value, 'translated');
    assert.equal((await RuntimeV2Commands.findByIdAsync(commandId)).state, 'completed');
  } finally {
    const stopped = once(restarted, 'exit');
    restarted.kill('SIGTERM');
    await stopped;
  }
});

test('late failure delivery cannot replace an already committed AI output', databaseTest, async () => {
  const job = await seedAIChain();
  await completeAI('B1', 'translated');
  const failure = await applyRuntimeV2AIFailure(job.payload, { message: 'late timeout' });
  assert.equal(failure.applied, false);
  await drainCommands();
  assert.equal((await projection('B1')).outputRef.value, 'translated');
  assert.equal((await projection('D1')).state, 'running');
});

test('provider job redelivery reuses committed output before contacting the provider', databaseTest, async () => {
  const job = await seedAIChain();
  let providerCalls = 0;
  setRuntimeV2AIProviderExecutorForTest(async () => {
    providerCalls += 1;
    return { content: 'translated' };
  });
  const first = await runRuntimeV2AIJob(job);
  const replay = await runRuntimeV2AIJob(job);
  assert.equal(first.result, 'translated');
  assert.equal(replay.result, 'translated');
  assert.equal(replay.resultMeta.providerFetch, false);
  assert.equal(providerCalls, 1);
  await drainCommands();
  assert.equal((await projection('D1')).state, 'running');
});

test('inline commands renew their lease and concurrent HTTP processing does not execute them twice', databaseTest, async () => {
  let started;
  let release;
  let executions = 0;
  const entered = new Promise((resolve) => { started = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const unregister = registerRuntimeV2CommandHandler('test_slow_continuation', {
    async execute() {
      executions += 1;
      started();
      await gate;
      return { workbookId: owner.workbookId };
    },
  });
  const command = await enqueueRuntimeV2CommandDescriptor({
    kind: 'test_slow_continuation', queueFamily: 'runtime.formula', payload: owner,
  });
  const execution = processRuntimeV2Command(command._id, { leaseMs: 1000 });
  try {
    await entered;
    const repeated = await processRuntimeV2Command(command._id);
    assert.equal(repeated.reused, true);
    assert.equal(repeated.result, null);
    await delay(1200);
    const active = await RuntimeV2Commands.findByIdAsync(command._id);
    assert.ok(new Date(active.leaseUntil).getTime() > Date.now());
    assert.equal(executions, 1);
  } finally {
    release();
    await execution;
    unregister();
  }
});

test('quota rejection blocks continuation without discarding an accepted provider output', databaseTest, async () => {
  await seedAIChain();
  await updateRuntimeV2QuotaPolicy({ ...owner, limits: { operationsPerMonth: 0 } });
  await completeAI('B1', 'translated');
  assert.equal((await projection('B1')).outputRef.value, 'translated');
  const result = await processNextRuntimeV2Command({ workerId: 'test-worker' });
  assert.equal(result.command.state, 'dead_lettered');
  assert.match(result.command.lastError.code, /quota/);
  assert.equal(await Jobs.findOneAsync({ 'payload.owner.cellId': 'D1' }), null);
});

test('continuation cannot advance an equal workbook id in another tenant', databaseTest, async () => {
  await seedAIChain();
  const otherOwner = { ...owner, tenantId: 'other-tenant' };
  await writeRuntimeV2CellSources({ ...otherOwner, cells: [
    { cellId: 'B1', source: 'other prompt', sourceType: 'ai-value' },
    { cellId: 'C1', source: '=@B1' },
  ] });
  await computeRuntimeV2Cells({ ...otherOwner, cellIds: ['C1'] });
  await completeAI('B1', 'translated');
  await drainCommands();
  assert.equal((await readRuntimeV2CellProjection({ ...otherOwner, cellId: 'C1' })).state, 'waiting');
  assert.equal((await projection('D1')).state, 'running');
});

test('AI spill checks authored-cell ownership in the current tenant', databaseTest, async () => {
  await writeRuntimeV2CellSources({ ...owner, cells: [
    { cellId: 'B1', source: 'scores', sourceType: 'ai-list' },
    { cellId: 'B2', source: 'authored data' },
  ] });
  await computeRuntimeV2Cells({ ...owner, cellIds: ['B1', 'B2'] });
  await assert.rejects(() => completeAI('B1', '[1,2]'), /contains authored source/);
  assert.equal((await projection('B2')).outputRef.value, 'authored data');
});
