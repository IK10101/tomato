import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });
pool.on('error', (e) => console.error('postgres pool error', e.message));

export const query = (text, params) => pool.query(text, params);
export const one = async (text, params) => (await pool.query(text, params)).rows[0];

/** Run fn in a transaction. Everything that must be atomic goes through here. */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function migrate() {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(727274)');
    await c.query(sql);
  });
}

export const addEvent = (c, orderId, type, data = {}) =>
  c.query('INSERT INTO order_events (order_id, type, data) VALUES ($1,$2,$3)', [orderId, type, data]);
