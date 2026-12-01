import { connectToPostgresTestDatabase } from './postgres-test-db.mjs';
import { closeDatabase } from '../../lib/db.js';
import { RuntimeV2Outbox } from '../../imports/api/runtime-v2/core.js';
import { Jobs } from '../../imports/api/jobs/store.js';
import { runRuntimeV2AIJob, setRuntimeV2AIProviderExecutorForTest } from '../../imports/api/runtime-v2/ai-transport.js';

if (!process.env.METACELLS_POSTGRES_TEST_DATABASE_URL) {
  throw new Error('An explicit isolated PostgreSQL test database is required');
}
await connectToPostgresTestDatabase();
const [jobId, mode, providerUrl] = process.argv.slice(2);
const pause = () => new Promise(() => {});
if (mode === 'after-receipt') {
  RuntimeV2Outbox.insertAsync = async () => {
    process.send({ stoppedAt: 'after-receipt' });
    await pause();
  };
}
setRuntimeV2AIProviderExecutorForTest(async () => {
  const result = await (await fetch(providerUrl)).json();
  if (mode === 'before-receipt') {
    process.send({ stoppedAt: 'before-receipt' });
    await pause();
  }
  return result;
});
await runRuntimeV2AIJob({ ...await Jobs.findByIdAsync(jobId), attempts: 1 });
await closeDatabase();
