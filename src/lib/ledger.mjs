// Read-only access to the synthetic bank ledger.
// The ledger holds transactions only. It never exposes balances and never says which accounts are mules.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultPath = path.resolve(here, '../../data/demo/ledger.json');

let cache = null;
let cachePath = null;

export function loadLedger(file = process.env.LEDGER_PATH || defaultPath) {
  if (cache && cachePath === file) return cache;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const txs = raw.transactions.slice().sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.id < b.id ? -1 : 1));
  const byId = new Map(txs.map((t) => [t.id, t]));
  const byAccount = new Map();
  for (const t of txs) {
    for (const a of [t.from, t.to]) {
      if (!byAccount.has(a)) byAccount.set(a, []);
      byAccount.get(a).push(t);
    }
  }
  cache = { as_of: raw.as_of, accounts: raw.accounts, txs, byId, byAccount };
  cachePath = file;
  return cache;
}

export const isSink = (acct) => acct.startsWith('CASHOUT:');
export const bankOf = (acct) => (isSink(acct) ? 'cash-out' : acct.split('@')[1] || 'unknown');
const ms = (iso) => Date.parse(iso);

export function findTransaction(id) {
  return loadLedger().byId.get(id) || null;
}

export function accountTransactions(account, { direction = 'both', since = null, limit = 200 } = {}) {
  const L = loadLedger();
  let list = L.byAccount.get(account) || [];
  if (direction === 'in') list = list.filter((t) => t.to === account);
  if (direction === 'out') list = list.filter((t) => t.from === account);
  if (since) list = list.filter((t) => ms(t.time) >= ms(since));
  const total = list.length;
  return { account, total, returned: Math.min(total, limit), truncated: total > limit, transactions: list.slice(0, limit) };
}

// FIFO matching of inflows to outflows inside one account. Gives hold times in minutes.
export function holdTimes(account) {
  const L = loadLedger();
  const list = L.byAccount.get(account) || [];
  const lots = [];
  const holds = [];
  for (const t of list) {
    if (t.to === account) lots.push({ time: ms(t.time), amount: t.amount });
    else {
      let left = t.amount;
      while (left > 0 && lots.length) {
        const lot = lots[0];
        const used = Math.min(left, lot.amount);
        holds.push({ minutes: (ms(t.time) - lot.time) / 60000, amount: used });
        lot.amount -= used;
        left -= used;
        if (lot.amount <= 0) lots.shift();
      }
    }
  }
  return holds;
}

const median = (a) => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (x, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

export function accountProfile(account) {
  const L = loadLedger();
  const list = L.byAccount.get(account);
  if (!list || !list.length) return { account, known: false };
  const inc = list.filter((t) => t.to === account);
  const out = list.filter((t) => t.from === account);
  const asOf = ms(L.as_of);
  const holds = holdTimes(account);
  const weightedMean = holds.length ? holds.reduce((s, h) => s + h.minutes * h.amount, 0) / holds.reduce((s, h) => s + h.amount, 0) : null;
  const fastShare = holds.length ? holds.filter((h) => h.minutes <= 120).reduce((s, h) => s + h.amount, 0) / holds.reduce((s, h) => s + h.amount, 0) : null;
  const payers = new Set(inc.map((t) => t.from));
  const payees = new Set(out.map((t) => t.to));
  return {
    account,
    known: true,
    bank: bankOf(account),
    display_name: L.accounts[account]?.display ?? null,
    first_seen: list[0].time,
    last_seen: list.at(-1).time,
    observed_days: round((asOf - ms(list[0].time)) / 86400000, 2),
    inbound_count: inc.length,
    outbound_count: out.length,
    unique_payers: payers.size,
    unique_payees: payees.size,
    total_in: inc.reduce((s, t) => s + t.amount, 0),
    total_out: out.reduce((s, t) => s + t.amount, 0),
    median_inbound_amount: median(inc.map((t) => t.amount)),
    hold_samples: holds.length,
    mean_hold_minutes: round(weightedMean),
    share_forwarded_within_2h: round(fastShare, 2),
    note: 'Computed from observed transactions only. Opening balances are unknown and no balance is available.',
  };
}
