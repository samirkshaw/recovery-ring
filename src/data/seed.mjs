// Resets the case store and loads the synthetic victim submissions as "pending".
// Default uses the public demo dataset under data/demo/.
// Run: npm run seed   (also runs automatically the first time the server starts)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, save, reset, initializeStore, flushStore, closeStore } from '../lib/store.mjs';
import { generateDemo } from './generateDemo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const demoDir = path.resolve(here, '../../data/demo');
const defaultLedgerFile = path.join(demoDir, 'ledger.json');
const defaultSubsFile = path.join(demoDir, 'submissions.json');

export function ensureData() {
  const targetLedger = process.env.LEDGER_PATH ? path.resolve(process.env.LEDGER_PATH) : defaultLedgerFile;
  if (fs.existsSync(targetLedger)) return;
  if (process.env.LEDGER_PATH) {
    throw new Error(`Configured LEDGER_PATH does not exist: ${targetLedger}`);
  }
  const { ledger: l, submissions } = generateDemo();
  fs.mkdirSync(demoDir, { recursive: true });
  fs.writeFileSync(defaultLedgerFile, JSON.stringify(l, null, 1));
  fs.writeFileSync(defaultSubsFile, JSON.stringify(submissions, null, 1));
}

export function seedStore(subsFile = process.env.SUBMISSIONS_PATH || defaultSubsFile) {
  ensureData();
  reset();
  const subs = JSON.parse(fs.readFileSync(subsFile, 'utf8'));
  const d = db();
  for (const s of subs) {
    const { victim_ref, ...rest } = s; // strip optional eval-only label when seeding
    d.submissions[s.submission_id] = { ...rest, status: 'pending', received_at: new Date().toISOString() };
  }
  save();
  return subs.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const run = async () => {
    await initializeStore();
    const count = seedStore();
    await flushStore();
    console.log(`Seeded ${count} pending victim submissions.`);
    await closeStore();
  };
  run().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
