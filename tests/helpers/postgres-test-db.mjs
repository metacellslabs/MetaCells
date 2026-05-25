import {
  closeDatabase,
  connectToDatabase,
} from '../../lib/db.js';

export const POSTGRES_TEST_DATABASE_URL =
  String(process.env.METACELLS_POSTGRES_TEST_DATABASE_URL || process.env.DATABASE_URL || '').trim() ||
  'postgresql://metacells:metacells_dev@127.0.0.1:5433/metacells_dev';

export async function connectToPostgresTestDatabase() {
  process.env.METACELLS_DB_BACKEND = 'postgres';
  process.env.DATABASE_URL = POSTGRES_TEST_DATABASE_URL;
  return connectToDatabase({
    backend: 'postgres',
    databaseUrl: POSTGRES_TEST_DATABASE_URL,
  });
}

export async function withPostgresTestDatabase(fn) {
  const previousBackend = process.env.METACELLS_DB_BACKEND;
  const previousDatabaseUrl = process.env.DATABASE_URL;
  try {
    await connectToPostgresTestDatabase();
    return await fn();
  } finally {
    await closeDatabase();
    if (previousBackend === undefined) {
      delete process.env.METACELLS_DB_BACKEND;
    } else {
      process.env.METACELLS_DB_BACKEND = previousBackend;
    }
    if (previousDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
  }
}
