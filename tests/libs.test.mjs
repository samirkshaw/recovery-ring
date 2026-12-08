import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from '../src/data/generate.mjs';
import { traceFunds } from '../src/lib/trace.mjs';
import { scoreTraces } from '../src/lib/score.mjs';
import { similarity, SCRIPT_LINK_THRESHOLD } from '../src/lib/similarity.mjs';
import { poolShares } from '../src/lib/restitution.mjs';
import { accountProfile, findTransaction } from '../src/lib/ledger.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '../data');
const subs = JSON.parse(fs.readFileSync(path.join(dataDir, 'submissions.json'), 'utf8'));
const truth = JSON.parse(fs.readFileSync(path.join(dataDir, 'truth.json'), 'utf8'));
const sub = (ref) => subs.find((s) => s.victim_ref === ref);

test('generator is deterministic and the files on disk match it', () => {
  const a = generate();
  const b = generate();
  assert.deepEqual(a.ledger, b.ledger);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'ledger.json'), 'utf8'));
  assert.deepEqual(onDisk.transactions, a.ledger.transactions);
});

test('ledger contains messy data: noise, merchants, 9 victims', () => {
  const l = generate().ledger;
  assert.ok(l.transactions.length > 350);
  assert.equal(subs.length, 9);
  assert.ok(subs.every((s) => ['en', 'bn', 'hi'].includes(s.language)));
});

test('tracing accounts for every rupee of every victim payment', () => {
  for (const ref of ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7']) {
    const s = sub(ref);
    const t = traceFunds(s.first_payment_utr);
    assert.equal(t.found, true, ref);
    assert.equal(t.accounted_total, s.amount_lost, `${ref} accounted ${t.accounted_total} vs ${s.amount_lost}`);
  }
});

test('traced remaining money matches the hidden ground truth balances of the mule accounts', () => {
  const traces = ['V1', 'V2', 'V3'].map((r) => traceFunds(sub(r).first_payment_utr));
  const sumBy = {};
  for (const t of traces) for (const r of t.still_traced_in_accounts) sumBy[r.account] = (sumBy[r.account] || 0) + r.amount_from_this_payment;
  for (const acct of ['mohan.traders@alphabank', 'neha.exports@betabank', 'quickpay.hub@gammabank', 'rk.services@betabank', 'rk.services2@gammabank']) {
    assert.equal(sumBy[acct], truth.mule_balances[acct], acct);
  }
});

test('an unknown transaction ID is reported, not invented', () => {
  assert.equal(traceFunds('000000000000').found, false);
  assert.equal(findTransaction('000000000000'), null);
});

test('recoverability ranking puts money that is still sitting ahead of money already gone', () => {
  const r1 = scoreTraces(['V1', 'V2', 'V3'].map((r) => traceFunds(sub(r).first_payment_utr)));
  const top3 = r1.ranking.slice(0, 3).map((x) => x.account);
  assert.deepEqual(new Set(top3), new Set(['mohan.traders@alphabank', 'quickpay.hub@gammabank', 'neha.exports@betabank']));
  assert.ok(r1.ranking.every((x) => x.expected_recoverable <= x.still_traced));
  assert.ok(r1.ranking.every((x) => x.survival > 0 && x.survival < 1));
  // an account with fewer than 2 hold samples falls back to the stated default
  const sparse = scoreTraces([traceFunds(sub('V6').first_payment_utr)]).ranking.find((x) => x.account === 'sunil.tradelink@alphabank');
  assert.equal(sparse.tau_source, 'default');
  assert.equal(sparse.tau_minutes, 120);
});

test('expected recoverable is lower when the freeze takes longer', () => {
  const traces = [traceFunds(sub('V3').first_payment_utr)];
  const fast = scoreTraces(traces, { freeze_delay_minutes: 10 }).total_expected_recoverable;
  const slow = scoreTraces(traces, { freeze_delay_minutes: 120 }).total_expected_recoverable;
  assert.ok(fast > slow);
});

test('the legitimate shop looks different from a mule account', () => {
  const shop = accountProfile('sharma.tea@alphabank');
  const mule = accountProfile('mohan.traders@alphabank');
  assert.ok(shop.unique_payers >= 20 && mule.unique_payers <= 3);
  assert.ok(shop.median_inbound_amount < 200 && mule.median_inbound_amount > 10000);
  assert.ok(shop.share_forwarded_within_2h < 0.2 && mule.share_forwarded_within_2h > 0.8);
  assert.equal(accountProfile('nobody@alphabank').known, false);
});

test('script similarity links the look-alike script and separates unrelated ones', () => {
  const t = (r) => sub(r).scam_text;
  assert.ok(similarity(t('V3'), t('V6')) >= SCRIPT_LINK_THRESHOLD);
  assert.ok(similarity(t('V4'), t('V5')) >= SCRIPT_LINK_THRESHOLD);
  for (const [a, b] of [['V3', 'V4'], ['V3', 'V7'], ['V6', 'V4'], ['V6', 'V7'], ['V5', 'V7']]) {
    assert.ok(similarity(t(a), t(b)) < SCRIPT_LINK_THRESHOLD, `${a}-${b}`);
  }
});

test('pool shares are pro-rata, capped at each loss, and never exceed the frozen amount', () => {
  const r = poolShares(30000, [
    { case_id: 'A', traced_amount: 10000, loss: 48000 },
    { case_id: 'B', traced_amount: 20000, loss: 5000 },
  ]);
  assert.equal(r.shares.find((s) => s.case_id === 'B').share, 5000); // capped
  assert.equal(r.shares.find((s) => s.case_id === 'A').share, 25000); // gets the leftover
  assert.ok(r.allocated <= 30000);
  const split = poolShares(900, [{ case_id: 'A', traced_amount: 1, loss: 1000 }, { case_id: 'B', traced_amount: 2, loss: 1000 }]);
  assert.deepEqual(split.shares.map((s) => s.share), [300, 600]);
});
