// Forward tracing of one victim payment through the ledger using FIFO ("first in, first out").
// Assumption, stated on purpose: inside an account, money that arrived first leaves first.
// Opening balances are unknown, so an outflow larger than the observed inflows is treated as coming from older money.
import { loadLedger, isSink } from './ledger.mjs';

export function traceFunds(originId, asOf = null) {
  const L = loadLedger();
  const origin = L.byId.get(originId);
  if (!origin) return { found: false, origin_id: originId };
  const limit = asOf ? Date.parse(asOf) : Date.parse(L.as_of);
  const lots = new Map(); // account -> [{tag, amount}]
  const edges = [];
  const arrivals = {};
  const departures = {};

  const push = (acct, tag, amount) => {
    if (amount <= 0) return;
    if (!lots.has(acct)) lots.set(acct, []);
    lots.get(acct).push({ tag, amount });
  };

  for (const t of L.txs) {
    if (Date.parse(t.time) > limit) break;
    if (t.id === originId) {
      push(t.to, 'ORIGIN', t.amount);
      edges.push({ tx_id: t.id, time: t.time, from: t.from, to: t.to, amount: t.amount });
      arrivals[t.to] ??= t.time;
      continue;
    }
    let need = t.amount;
    let originPart = 0;
    const parts = [];
    const q = lots.get(t.from) || [];
    while (need > 0 && q.length) {
      const lot = q[0];
      const used = Math.min(need, lot.amount);
      parts.push({ tag: lot.tag, amount: used });
      if (lot.tag === 'ORIGIN') originPart += used;
      lot.amount -= used;
      need -= used;
      if (lot.amount <= 0) q.shift();
    }
    if (need > 0) parts.push({ tag: 'other', amount: need }); // older money we cannot see
    for (const p of parts) push(t.to, p.tag, p.amount);
    if (originPart > 0) {
      edges.push({ tx_id: t.id, time: t.time, from: t.from, to: t.to, amount: originPart });
      arrivals[t.to] ??= t.time;
      departures[t.from] = t.time;
    }
  }

  const remaining = [];
  let cashedOut = 0;
  for (const [acct, q] of lots) {
    const amt = q.filter((l) => l.tag === 'ORIGIN').reduce((s, l) => s + l.amount, 0);
    if (amt > 0) {
      if (isSink(acct)) cashedOut += amt;
      else remaining.push({ account: acct, amount_from_this_payment: Math.round(amt), arrived: arrivals[acct], last_departure: departures[acct] ?? null });
    }
  }
  remaining.sort((a, b) => b.amount_from_this_payment - a.amount_from_this_payment);
  return {
    found: true,
    origin_id: originId,
    victim_payment: { time: origin.time, from: origin.from, to: origin.to, amount: origin.amount },
    as_of: asOf || L.as_of,
    method: 'FIFO inside each account; opening balances unknown',
    edges,
    still_traced_in_accounts: remaining,
    reached_cash_out: Math.round(cashedOut),
    accounted_total: Math.round(cashedOut + remaining.reduce((s, r) => s + r.amount_from_this_payment, 0)),
  };
}
