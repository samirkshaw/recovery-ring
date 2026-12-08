// Recoverability score.
//   expected_recoverable(account) = still_traced_here * exp(-d / tau)
// d   = minutes we expect a freeze request to take to take effect (default 30)
// tau = typical hold time of that account in minutes, from its own history when it has at
//       least 2 matched samples, otherwise a stated default (120).
// The number is an estimate built on stated assumptions, not a balance.
import { accountProfile } from './ledger.mjs';

export const DEFAULTS = { freeze_delay_minutes: 30, default_tau_minutes: 120, min_hold_samples: 2 };

export function scoreTraces(traces, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const byAccount = new Map();
  for (const tr of traces) {
    if (!tr.found) continue;
    for (const r of tr.still_traced_in_accounts) {
      const e = byAccount.get(r.account) || { account: r.account, still_traced: 0, from_payments: [] };
      e.still_traced += r.amount_from_this_payment;
      e.from_payments.push({ origin_id: tr.origin_id, amount: r.amount_from_this_payment });
      byAccount.set(r.account, e);
    }
  }
  const rows = [];
  for (const e of byAccount.values()) {
    const p = accountProfile(e.account);
    const own = p.known && p.hold_samples >= o.min_hold_samples && p.mean_hold_minutes > 0;
    const tau = own ? p.mean_hold_minutes : o.default_tau_minutes;
    const expected = e.still_traced * Math.exp(-o.freeze_delay_minutes / tau);
    rows.push({
      account: e.account,
      still_traced: Math.round(e.still_traced),
      tau_minutes: Math.round(tau * 10) / 10,
      tau_source: own ? `account history (${p.hold_samples} samples)` : 'default',
      survival: Math.round(Math.exp(-o.freeze_delay_minutes / tau) * 1000) / 1000,
      expected_recoverable: Math.round(expected),
      from_payments: e.from_payments,
    });
  }
  rows.sort((a, b) => b.expected_recoverable - a.expected_recoverable);
  return { parameters: o, formula: 'expected_recoverable = still_traced * exp(-d / tau)', ranking: rows, total_expected_recoverable: rows.reduce((s, r) => s + r.expected_recoverable, 0) };
}
