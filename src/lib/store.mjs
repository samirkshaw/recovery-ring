// Shared case store: a small JSON file. This is the "memory" that links one victim's case to another's.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultPath = path.resolve(here, '../../data/store.json');

const empty = () => ({ counters: {}, submissions: {}, cases: {}, rings: {}, freezes: [], packets: [], notifications: [], confirmed_mules: {}, claims: {}, audit: [] });

let state = null;
let file = null;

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

export function save() {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(db(), null, 1));
}

export function reset() {
  state = empty();
  file = storePath();
  save();
}

export function nextId(prefix) {
  const d = db();
  d.counters[prefix] = (d.counters[prefix] || 0) + 1;
  return `${prefix}-${String(d.counters[prefix]).padStart(3, '0')}`;
}

export function audit(entry) {
  db().audit.push({ at: new Date().toISOString(), ...entry });
}
