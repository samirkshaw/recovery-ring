// Resets the case store and loads the synthetic victim submissions as "pending".
// Run: npm run seed   (also runs automatically the first time the server starts)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, save, reset } from '../lib/store.mjs';
import { generate } from './generate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '../../data');

export function ensureData() {
  const ledger = path.join(dataDir, 'ledger.json');
  if (!fs.existsSync(ledger)) {
    const { ledger: l, truth, submissions } = generate();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(ledger, JSON.stringify(l, null, 1));
    fs.writeFileSync(path.join(dataDir, 'truth.json'), JSON.stringify(truth, null, 1));
    fs.writeFileSync(path.join(dataDir, 'submissions.json'), JSON.stringify(submissions, null, 1));
  }
}

export function seedStore(subsFile = path.join(dataDir, 'submissions.json')) {
  ensureData();
  reset();
  const subs = JSON.parse(fs.readFileSync(subsFile, 'utf8'));
  const d = db();
  for (const s of subs) {
    const { victim_ref, ...rest } = s; // the hidden label is not part of what a victim submits
    d.submissions[s.submission_id] = { ...rest, status: 'pending', received_at: new Date().toISOString() };
  }
  save();
  return subs.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Seeded ${seedStore()} pending victim submissions.`);
}
