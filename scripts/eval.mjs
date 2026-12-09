// Cross-platform launcher for local private evaluation commands.
// Keeps Windows PowerShell, CMD, and POSIX shells consistent without env-prefix syntax.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cmd = process.argv[2];

const evalLedger = path.join(root, 'data', 'ledger.json');
const evalSubs = path.join(root, 'data', 'submissions.json');
const evalTruth = path.join(root, 'data', 'truth.json');
const evalGen = path.join(root, 'src', 'data', 'generate.mjs');
const evalTest = path.join(root, 'eval', 'run.mjs');

const env = {
  ...process.env,
  LEDGER_PATH: evalLedger,
  SUBMISSIONS_PATH: evalSubs,
};

const requireFiles = (files) => {
  const missing = files.filter((f) => !fs.existsSync(f));
  if (missing.length) {
    console.error(`Private evaluation files not found:\n  ${missing.join('\n  ')}`);
    process.exit(1);
  }
};

const runNode = (args) => {
  const res = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  process.exit(res.status ?? 1);
};

switch (cmd) {
  case 'generate':
    requireFiles([evalGen]);
    runNode([evalGen]);
    break;
  case 'seed':
    requireFiles([evalLedger, evalSubs]);
    runNode([path.join(root, 'src', 'data', 'seed.mjs')]);
    break;
  case 'start':
    requireFiles([evalLedger, evalSubs]);
    runNode([path.join(root, 'src', 'server.mjs')]);
    break;
  case 'test':
    requireFiles([evalLedger, evalSubs, evalTruth, evalGen, evalTest]);
    runNode(['--test', evalTest]);
    break;
  default:
    console.error('Usage: node scripts/eval.mjs <generate|seed|start|test>');
    process.exit(1);
}
