import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDemo } from '../src/data/generateDemo.mjs';
import { traceFunds } from '../src/lib/trace.mjs';
import { scoreTraces } from '../src/lib/score.mjs';
import { similarity, SCRIPT_LINK_THRESHOLD } from '../src/lib/similarity.mjs';
import { poolShares } from '../src/lib/restitution.mjs';
import { accountProfile, findTransaction } from '../src/lib/ledger.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const demoDir = path.resolve(here, '../data/demo');
const subs = JSON.parse(fs.readFileSync(path.join(demoDir, 'submissions.json'), 'utf8'));
const sub = (id) => subs.find((s) => s.submission_id === id);

test('public demo generator is deterministic and the files on disk match it without private labels', () => {
  const a = generateDemo();
  const b = generateDemo();
  assert.deepEqual(a.ledger, b.ledger);
  assert.deepEqual(a.submissions, b.submissions);
  assert.equal('truth' in a, false);

  const onDiskLedger = JSON.parse(fs.readFileSync(path.join(demoDir, 'ledger.json'), 'utf8'));
  const onDiskSubs = JSON.parse(fs.readFileSync(path.join(demoDir, 'submissions.json'), 'utf8'));
  assert.deepEqual(onDiskLedger.transactions, a.ledger.transactions);
  assert.deepEqual(onDiskSubs, a.submissions);
  assert.ok(Object.values(onDiskLedger.accounts).every((acct) => !('type' in acct)));
  assert.ok(onDiskSubs.every((s) => !('victim_ref' in s)));
});

test('public demo ledger contains noise, merchants, and 9 multilingual submissions', () => {
  const l = generateDemo().ledger;
  assert.ok(l.transactions.length > 350);
  assert.equal(subs.length, 9);
  assert.ok(subs.every((s) => ['en', 'bn', 'hi'].includes(s.language)));
});

test('tracing accounts for every rupee of every demo payment with an origin UTR', () => {
  for (const id of ['SUB-001', 'SUB-002', 'SUB-003', 'SUB-004', 'SUB-005', 'SUB-006', 'SUB-007']) {
    const s = sub(id);
    const t = traceFunds(s.first_payment_utr);
    assert.equal(t.found, true, id);
    assert.equal(t.accounted_total, s.amount_lost, `${id} accounted ${t.accounted_total} vs ${s.amount_lost}`);
  }
});

test('traced multi-hop demo ring conserves split funds across layer and exit accounts', () => {
  const ringSubs = ['SUB-001', 'SUB-002', 'SUB-003'].map(sub);
  const traces = ringSubs.map((s) => traceFunds(s.first_payment_utr));
  const sumBy = {};
  let cashedOut = 0;
  for (const t of traces) {
    cashedOut += t.reached_cash_out;
    for (const r of t.still_traced_in_accounts) sumBy[r.account] = (sumBy[r.account] || 0) + r.amount_from_this_payment;
  }
  const totalRemaining = Object.values(sumBy).reduce((s, n) => s + n, 0);
  const totalLost = ringSubs.reduce((s, x) => s + x.amount_lost, 0);
  assert.equal(totalRemaining + cashedOut, totalLost);
  assert.equal(cashedOut, 31159);
  const expected = {
    'apex.enterprises@eastbank': 33128,
    'metro.remit@northbank': 23878,
    'zenith.supplies@westbank': 22085,
    'fastag.desk@westbank': 1170,
    'fastag.help2@northbank': 1080,
  };
  for (const [acct, amt] of Object.entries(expected)) {
    assert.equal(sumBy[acct], amt, acct);
  }
});

test('an unknown transaction ID is reported, not invented', () => {
  assert.equal(traceFunds('000000000000').found, false);
  assert.equal(findTransaction('000000000000'), null);
});

test('recoverability ranking puts money that is still sitting ahead of money already gone', () => {
  const r1 = scoreTraces(['SUB-001', 'SUB-002', 'SUB-003'].map((id) => traceFunds(sub(id).first_payment_utr)));
  const top3 = r1.ranking.slice(0, 3).map((x) => x.account);
  assert.deepEqual(new Set(top3), new Set(['apex.enterprises@eastbank', 'metro.remit@northbank', 'zenith.supplies@westbank']));
  assert.ok(r1.ranking.every((x) => x.expected_recoverable <= x.still_traced));
  assert.ok(r1.ranking.every((x) => x.survival > 0 && x.survival < 1));
  const sparse = scoreTraces([traceFunds(sub('SUB-006').first_payment_utr)]).ranking.find((x) => x.account === 'kiran.ventures@eastbank');
  assert.equal(sparse.tau_source, 'default');
  assert.equal(sparse.tau_minutes, 120);
});

test('expected recoverable is lower when the freeze takes longer', () => {
  const traces = [traceFunds(sub('SUB-003').first_payment_utr)];
  const fast = scoreTraces(traces, { freeze_delay_minutes: 10 }).total_expected_recoverable;
  const slow = scoreTraces(traces, { freeze_delay_minutes: 120 }).total_expected_recoverable;
  assert.ok(fast > slow);
});

test('the legitimate demo shop looks different from a rapid-forwarding account', () => {
  const shop = accountProfile('patel.kirana@eastbank');
  const layer = accountProfile('apex.enterprises@eastbank');
  assert.ok(shop.unique_payers >= 20 && layer.unique_payers <= 3);
  assert.ok(shop.median_inbound_amount < 200 && layer.median_inbound_amount > 10000);
  assert.ok(shop.share_forwarded_within_2h < 0.2 && layer.share_forwarded_within_2h > 0.8);
  assert.equal(accountProfile('nobody@eastbank').known, false);
});

test('script similarity links the look-alike script and separates unrelated ones', () => {
  const t = (id) => sub(id).scam_text;
  assert.ok(similarity(t('SUB-003'), t('SUB-006')) >= SCRIPT_LINK_THRESHOLD);
  assert.ok(similarity(t('SUB-004'), t('SUB-005')) >= SCRIPT_LINK_THRESHOLD);
  for (const [a, b] of [['SUB-003', 'SUB-004'], ['SUB-003', 'SUB-007'], ['SUB-006', 'SUB-004'], ['SUB-006', 'SUB-007'], ['SUB-005', 'SUB-007']]) {
    assert.ok(similarity(t(a), t(b)) < SCRIPT_LINK_THRESHOLD, `${a}-${b}`);
  }
});

test('pool shares are pro-rata, capped at each loss, and never exceed the frozen amount', () => {
  const r = poolShares(30000, [
    { case_id: 'A', traced_amount: 10000, loss: 48000 },
    { case_id: 'B', traced_amount: 20000, loss: 5000 },
  ]);
  assert.equal(r.shares.find((s) => s.case_id === 'B').share, 5000);
  assert.equal(r.shares.find((s) => s.case_id === 'A').share, 25000);
  assert.ok(r.allocated <= 30000);
  const split = poolShares(900, [{ case_id: 'A', traced_amount: 1, loss: 1000 }, { case_id: 'B', traced_amount: 2, loss: 1000 }]);
  assert.deepEqual(split.shares.map((s) => s.share), [300, 600]);
});
