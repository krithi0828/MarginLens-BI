import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { createInMemoryDb } from './mockDb.ts';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

const hasPgConfig = Boolean(
  (process.env.SQL_HOST && process.env.SQL_DB_NAME) || process.env.DATABASE_URL,
);

export const createPool = (): Pool | undefined => {
  if (!hasPgConfig) return undefined;
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      ...(process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL }
        : {
            host: process.env.SQL_HOST,
            user: process.env.SQL_USER,
            password: process.env.SQL_PASSWORD,
            database: process.env.SQL_DB_NAME,
          }),
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
let db: NodePgDatabase<typeof schema>;

if (pool) {
  try {
    db = drizzle(pool, { schema });
  } catch (err) {
    console.warn('[AI Studio] PostgreSQL initialization failed — using in-memory fallback:', err);
    db = createInMemoryDb() as unknown as NodePgDatabase<typeof schema>;
  }
} else {
  console.warn('[AI Studio] PostgreSQL not configured — using in-memory database fallback');
  db = createInMemoryDb() as unknown as NodePgDatabase<typeof schema>;
}

export { db, pool };

