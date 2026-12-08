// Shared case store. Local development uses a JSON file; deployed instances use
// Supabase PostgreSQL with a JSONB snapshot so the existing case model is preserved.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultPath = path.resolve(here, '../../data/store.json');

const empty = () => ({ counters: {}, submissions: {}, cases: {}, rings: {}, freezes: [], packets: [], notifications: [], confirmed_mules: {}, claims: {}, audit: [] });

let state = null;
let file = null;
let pool = null;
let databaseRowExists = false;
let writeQueue = Promise.resolve();
let writeError = null;

export function storePath() {
  return process.env.STORE_PATH || defaultPath;
}

export function db() {
  const p = storePath();
  if (!state || file !== p) {
    file = p;
    state = fs.existsSync(p) ? { ...empty(), ...JSON.parse(fs.readFileSync(p, 'utf8')) } : empty();
  }
  return state;
}

// Call once before accepting requests when DATABASE_URL is configured.
// The database row is the durable shared state; JSON remains the local test backend.
export async function initializeStore() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return { backend: 'json' };
  if (pool) return { backend: 'postgres', initialized: true };

  pool = new Pool({
    connectionString,
    max: 1,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  pool.on('error', (error) => console.error('Recovery Ring database pool error:', error.message));

  try {
    await pool.query('SELECT 1');
    const result = await pool.query('SELECT state FROM public.recovery_ring_state WHERE id = 1');
    databaseRowExists = result.rowCount > 0;
    state = databaseRowExists
      ? { ...empty(), ...result.rows[0].state }
      : empty();
    file = storePath();
    return { backend: 'postgres', initialized: databaseRowExists };
  } catch (error) {
    await pool.end().catch(() => {});
    pool = null;
    throw new Error(`Could not initialize the Supabase case store. Check DATABASE_URL and confirm public.recovery_ring_state exists. Details: ${error.message}`);
  }
}

export function shouldSeedStore() {
  // Preserve the existing local first-run behaviour. In PostgreSQL mode, only
  // seed when the database has never had its singleton state row.
  return !pool || !databaseRowExists;
}

export function save() {
  const snapshot = JSON.stringify(db());
  if (!pool) {
    const p = storePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(JSON.parse(snapshot), null, 1));
    return Promise.resolve();
  }

  const job = writeQueue.catch(() => {}).then(async () => {
    try {
      await pool.query(
        `INSERT INTO public.recovery_ring_state (id, state, revision, updated_at)
         VALUES (1, $1::jsonb, 1, NOW())
         ON CONFLICT (id) DO UPDATE
         SET state = EXCLUDED.state,
             revision = public.recovery_ring_state.revision + 1,
             updated_at = NOW()`,
        [snapshot],
      );
      databaseRowExists = true;
      writeError = null;
    } catch (error) {
      writeError = error;
      throw error;
    }
  });
  writeQueue = job;
  // The request boundary calls flushStore(); attach a handler here so a queued
  // failure is not reported as an unhandled rejection before that boundary.
  job.catch(() => {});
  return job;
}

export async function flushStore() {
  await writeQueue;
  if (writeError) throw writeError;
}

export async function closeStore() {
  try {
    await flushStore();
  } finally {
    if (pool) {
      const current = pool;
      pool = null;
      await current.end();
    }
  }
}

export function reset() {
  state = empty();
  file = storePath();
  return save();
}

export function nextId(prefix) {
  const d = db();
  d.counters[prefix] = (d.counters[prefix] || 0) + 1;
  return `${prefix}-${String(d.counters[prefix]).padStart(3, '0')}`;
}

export function audit(entry) {
  db().audit.push({ at: new Date().toISOString(), ...entry });
}
