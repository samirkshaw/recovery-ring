// Pro-rata split of a frozen amount between victims whose money reached the frozen account.
// Each share is capped at the victim's own loss. Leftover is shared again among victims still below their cap.
export function poolShares(frozenAmount, claims) {
  const live = claims.map((c) => ({ case_id: c.case_id, traced: Math.max(0, c.traced_amount), cap: Math.max(0, c.loss ?? Infinity), share: 0 }));
  let left = Math.max(0, frozenAmount);
  for (let round = 0; round < 20 && left > 0.5; round++) {
    const open = live.filter((c) => c.share < c.cap - 0.5 && c.traced > 0);
    const weight = open.reduce((s, c) => s + c.traced, 0);
    if (!open.length || weight === 0) break;
    let given = 0;
    for (const c of open) {
      const add = Math.min(left * (c.traced / weight), c.cap - c.share);
      c.share += add;
      given += add;
    }
    left -= given;
    if (given < 0.5) break;
  }
  const out = live.map((c) => ({ case_id: c.case_id, traced_amount: c.traced, share: Math.floor(c.share) }));
  const allocated = out.reduce((s, c) => s + c.share, 0);
  return { frozen_amount: frozenAmount, shares: out, allocated, unallocated: Math.max(0, Math.round(frozenAmount - allocated)), method: 'pro-rata by traced amount, capped at each victim loss' };
}
