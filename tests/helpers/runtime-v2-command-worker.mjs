import { closeDatabase } from '../../lib/db.js';
import { connectToPostgresTestDatabase } from './postgres-test-db.mjs';
import { claimNextRuntimeV2Command } from '../../imports/api/runtime-v2/core.js';
import { startRuntimeV2CommandWorker } from '../../imports/api/runtime-v2/worker.js';

if (!process.env.METACELLS_POSTGRES_TEST_DATABASE_URL) {
  throw new Error('An explicit isolated PostgreSQL test database is required');
}
await connectToPostgresTestDatabase();
const options = { workerId: `test-process:${process.pid}`, queueFamily: 'runtime.formula' };
if (process.argv[2] === 'claim-and-crash') {
  const command = await claimNextRuntimeV2Command(options);
  process.send({ commandId: command?._id });
} else {
  const worker = startRuntimeV2CommandWorker({ ...options, idleMs: 25 });
  process.on('SIGTERM', async () => {
    await worker.stop();
    await closeDatabase();
    process.exit(0);
  });
  process.send({ ready: true });
}
