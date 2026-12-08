import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempStore, startApp, tool, rpc } from './helpers.mjs';
import { db } from '../src/lib/store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ledgerData = JSON.parse(fs.readFileSync(path.resolve(here, '../data/ledger.json'), 'utf8'));

useTempStore();
let app;
const L = '/ledger/mcp';
const K = '/cases/mcp';
const caseOf = {}; // submission id -> case id
const subs = {};

before(async () => {
  const { seedStore } = await import('../src/data/seed.mjs');
  seedStore();
  app = await startApp();
});
after(() => app.close());

const T = (ep, name, args) => tool(app.base, ep, name, args);

test('both servers list their tools, and exactly four are marked irreversible', async () => {
  const l = await rpc(app.base, L, 'tools/list');
  const k = await rpc(app.base, K, 'tools/list');
  assert.deepEqual(l.tools.map((t) => t.name).sort(), ['find_transaction', 'get_account_transactions', 'trace_funds', 'verify_recoverability']);
  assert.ok(l.tools.every((t) => t.annotations?.readOnlyHint === true), 'every ledger tool is read-only');
  const destructive = k.tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort();
  assert.deepEqual(destructive, ['confirm_mule', 'file_complaint_packet', 'notify_linked_victims', 'send_freeze_request']);
});

test('intake: 9 pending submissions; open a case for each', async () => {
  const list = await T(K, 'list_submissions', { status: 'pending' });
  assert.equal(list.json.length, 9);
  for (const s of list.json) {
    const full = await T(K, 'get_submission', { submission_id: s.submission_id });
    subs[s.submission_id] = full.json;
    const c = await T(K, 'create_case', { submission_id: s.submission_id });
    assert.equal(c.isError, false);
    assert.equal(c.json.first_payment_utr, null, 'createCase must never copy submitted UTR');
    caseOf[s.submission_id] = c.json.case_id;
  }
  assert.equal((await T(K, 'list_submissions', { status: 'pending' })).json.length, 0);
});

// Stand-in for the Extractor: translations of the two non-English scam messages.
const EN = {
  'SUB-001': 'Your bank KYC will expire tonight. To avoid your account being closed, call this number now and tell the OTP. If you delay your account will be blocked.',
  'SUB-002': 'Your bank KYC will expire tonight. To save your account from closing, call this number immediately and tell the OTP. If you delay the account will be blocked.',
  'SUB-009': 'Someone called and said I won a lottery and must send 5000 rupees as tax. I sent it but now cannot reach them.',
};

async function process(subId) {
  const s = subs[subId];
  const id = caseOf[subId];
  if (EN[subId]) await T(K, 'update_case_fields', { case_id: id, fields: { scam_text_en: EN[subId] } });
  const conf = await T(K, 'confirm_origin_payment', { case_id: id, utr: s.first_payment_utr });
  assert.equal(conf.isError, false);
  const v = await T(L, 'verify_recoverability', { origin_utrs: [s.first_payment_utr] });
  const tr = await T(L, 'trace_funds', { origin_utr: s.first_payment_utr });
  await T(K, 'record_trail', { case_id: id, trail: tr.json, scores: v.json, verified: true });
  return { tr: tr.json, v: v.json };
}

test('V1 first: only the shared scammer phone links it, because no other trail is saved yet', async () => {
  await process('SUB-001');
  const rel = await T(K, 'find_related_cases', { case_id: caseOf['SUB-001'] });
  const strong = rel.json.matches.filter((m) => m.strength === 'strong');
  assert.deepEqual(new Set(strong.map((m) => m.case_id)), new Set([caseOf['SUB-002'], caseOf['SUB-003']]));
  assert.ok(strong.every((m) => m.signals.some((x) => x.type === 'shared_phone')));
  assert.ok(strong.every((m) => !m.signals.some((x) => x.type === 'shared_account')), 'no shared account yet: the other trails are not saved');
});

test('V2 and V3 link to V1 by exact identifiers, even though V3 used a rotated collector account', async () => {
  await process('SUB-002');
  await process('SUB-003');
  const rel = await T(K, 'find_related_cases', { case_id: caseOf['SUB-003'] });
  const ids = rel.json.matches.map((m) => m.case_id);
  assert.ok(ids.includes(caseOf['SUB-001']) && ids.includes(caseOf['SUB-002']));
  const strongOnes = rel.json.matches.filter((m) => [caseOf['SUB-001'], caseOf['SUB-002']].includes(m.case_id));
  assert.ok(strongOnes.every((m) => m.strength === 'strong'));
  const types = new Set(strongOnes.flatMap((m) => m.signals.map((x) => x.type)));
  assert.ok(types.has('shared_phone') && types.has('shared_account'));
  const ring = await T(K, 'propose_ring', { case_ids: [caseOf['SUB-001'], caseOf['SUB-002'], caseOf['SUB-003']], basis: 'same scammer phone and shared layer accounts' });
  assert.equal(ring.json.status, 'suspected');
  assert.equal(ring.json.case_ids.length, 3);
});

test('V4 and V5 link by app package and link, with different phone numbers', async () => {
  await process('SUB-004');
  await process('SUB-005');
  const rel = await T(K, 'find_related_cases', { case_id: caseOf['SUB-005'] });
  const m = rel.json.matches.find((x) => x.case_id === caseOf['SUB-004']);
  assert.ok(m && m.strength === 'strong');
  const types = m.signals.map((x) => x.type);
  assert.ok(types.includes('shared_app_package') && types.includes('shared_url') && !types.includes('shared_phone'));
});

test('V6 only links by script similarity, so the link is weak and flagged for review', async () => {
  await process('SUB-006');
  const rel = await T(K, 'find_related_cases', { case_id: caseOf['SUB-006'] });
  assert.ok(rel.json.matches.length >= 1);
  assert.ok(rel.json.matches.every((m) => m.strength === 'weak'));
  assert.ok(rel.json.matches.every((m) => m.signals.every((s) => s.type === 'similar_script')));
  assert.ok(rel.json.matches.some((m) => m.case_id === caseOf['SUB-003']));
  assert.ok(rel.json.matches[0].note.includes('officer review'));
});

test('V7 paid a real shop: verify_recoverability surfaces minimized counter-evidence and no ring links it', async () => {
  const r = await process('SUB-007');
  assert.equal(r.tr.still_traced_in_accounts[0].account, 'sharma.tea@alphabank');
  const row = r.v.ranking[0];
  assert.equal(row.account, 'sharma.tea@alphabank');
  assert.equal(row.tau_source, 'account history');
  assert.equal(row.counter_evidence.merchant_like, true);
  assert.ok(row.counter_evidence.signals.includes('many_unrelated_payers'));
  assert.ok(row.counter_evidence.signals.includes('small_typical_amounts'));
  assert.equal(row.unique_payers, undefined);
  assert.equal(row.median_inbound_amount, undefined);
  assert.equal(row.total_in, undefined);
  const rel = await T(K, 'find_related_cases', { case_id: caseOf['SUB-007'] });
  assert.equal(rel.json.matches.length, 0);
});

test('V8 has no transaction ID: found by searching the victim account', async () => {
  const s = subs['SUB-008'];
  assert.equal(s.first_payment_utr, null);
  const q = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-008'], account: s.victim_account, direction: 'out' });
  assert.equal(q.json.total, 1);
  assert.equal(q.json.transactions[0].amount, s.amount_lost);
});

test('V9 has a mistyped account: nothing found, so the agent asks the victim', async () => {
  const s = subs['SUB-009'];
  const q = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-009'], account: s.victim_account, direction: 'out' });
  assert.equal(q.json.total, 0);
  const missing = await T(L, 'find_transaction', { case_id: caseOf['SUB-009'], utr: '123456789012' });
  assert.equal(missing.isError, true);
  assert.equal(missing.json.error, 'not_found');
  const r = await T(K, 'request_missing_info', { case_id: caseOf['SUB-009'], items: ['Transaction ID (UTR)', 'Your UPI ID, please check spelling'], message: 'We could not find your payment.' });
  assert.equal(r.json.stage, 'waiting_for_victim');
});

test('pooled restitution: a frozen amount is shared between linked victims by traced money', async () => {
  const acct = 'quickpay.hub@gammabank';
  const r = await T(K, 'compute_pool_shares', { frozen_account: acct, frozen_amount: 20000 });
  const ids = r.json.shares.map((s) => s.case_id);
  assert.ok(ids.includes(caseOf['SUB-001']) && ids.includes(caseOf['SUB-002']));
  assert.ok(r.json.allocated <= 20000);
  assert.ok(r.json.shares.every((s) => s.share > 0));
  await T(K, 'update_claim_status', { case_id: caseOf['SUB-002'], status: 'frozen_pool_identified', amount: 20000 });
});

test('irreversible tools refuse when consent is missing, and nothing is recorded', async () => {
  const id = caseOf['SUB-002'];
  const w = await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: id, scope: 'share', value: false }) });
  assert.equal(w.status, 200);
  const r = await T(K, 'send_freeze_request', { case_id: id, account: 'quickpay.hub@gammabank', reason: 'test', evidence_summary: 'test' });
  assert.equal(r.isError, true);
  assert.equal(r.json.error, 'consent_missing');
  const st = await (await fetch(`${app.base}/api/state`)).json();
  assert.equal(st.freezes.length, 0);
  const pk = await T(K, 'file_complaint_packet', { case_id: id, packet: { a: 1 } });
  assert.equal(pk.json.error, 'consent_missing');
});

test('withdrawing link consent removes the case from the ring and skips it in notifications', async () => {
  const id = caseOf['SUB-002'];
  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: id, scope: 'link', value: false }) });
  const ring = await T(K, 'get_ring', { ring_id: 'RING-001' });
  assert.ok(!ring.json.case_ids.includes(id));
  const n = await T(K, 'notify_linked_victims', { ring_id: 'RING-001', message: 'Your case is linked to others.' });
  assert.deepEqual(new Set(n.json.notified), new Set([caseOf['SUB-001'], caseOf['SUB-003']]));
  const rel = await T(K, 'find_related_cases', { case_id: id });
  assert.equal(rel.json.error, 'consent_missing');
  const other = await T(K, 'find_related_cases', { case_id: caseOf['SUB-003'] });
  assert.ok(!other.json.matches.some((m) => m.case_id === id));
  assert.ok(other.json.excluded_for_consent >= 1);
});

test('a consented freeze request is recorded and appears on the dashboard and victim page', async () => {
  const id = caseOf['SUB-003'];
  const r = await T(K, 'send_freeze_request', { case_id: id, account: 'mohan.traders@alphabank', amount_at_risk: 38232, expected_recoverable: 29719, reason: 'Layer account holding money from a linked ring', evidence_summary: 'Received 36,456 from collector 3 hours ago and has not forwarded it' });
  assert.equal(r.isError, false);
  assert.match(r.json.ref, /^FRZ-/);
  const sink = await T(K, 'send_freeze_request', { case_id: id, account: 'CASHOUT:ATM-KOL-04', reason: 'x', evidence_summary: 'x' });
  assert.equal(sink.json.error, 'invalid_account');
  const st = await (await fetch(`${app.base}/api/state`)).json();
  assert.equal(st.freezes.length, 1);
  assert.ok(st.audit.some((a) => a.action === 'freeze_request_sent'));
  const v = await (await fetch(`${app.base}/api/case/${id}`)).json();
  assert.equal(v.freeze_requests.length, 1);
  assert.equal(v.linked_to_other_cases, true);
});

test('the victim page never exposes other victims\' data', async () => {
  const v = await (await fetch(`${app.base}/api/case/${caseOf['SUB-003']}`)).json();
  const text = JSON.stringify(v);
  for (const other of ['Anita', 'Bikash', 'Dipak', 'victim.']) assert.ok(!text.includes(other), other);
});

test('the victim form accepts a submission and tracks it', async () => {
  const r = await fetch(`${app.base}/api/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ victim_display: 'Test Person', amount_lost: 1000, scam_text: 'test', consent: { trace: true, share: true, link: false }, assisted: true }) });
  const j = await r.json();
  assert.match(j.submission_id, /^SUB-WEB-/);
  const list = await T(K, 'list_submissions', { status: 'pending' });
  assert.equal(list.json.length, 1);
  assert.equal(list.json[0].assisted, true);
});

test('no consent to tracing means no case', async () => {
  const r = await fetch(`${app.base}/api/submit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ victim_display: 'No Consent', scam_text: 'x', consent: { trace: false } }) });
  const j = await r.json();
  const c = await T(K, 'create_case', { submission_id: j.submission_id });
  assert.equal(c.isError, true);
  assert.equal(c.json.error, 'consent_missing');
});

test('trace consent true allows tracing after UTR is linked to an open case', async () => {
  const s = subs['SUB-008'];
  const q = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-008'], account: s.victim_account, direction: 'out' });
  assert.ok(Array.isArray(q.json.transactions) && q.json.transactions.length > 0, 'expected at least one V8 outbound transaction');
  const v8Utr = q.json.transactions[0].id;
  // Real ledger tx not yet attached to a case must fail closed.
  const before = await T(L, 'trace_funds', { origin_utr: v8Utr });
  assert.equal(before.isError, true);
  assert.equal(before.json.error, 'case_not_found');

  const confirmV8 = await T(K, 'confirm_origin_payment', { case_id: caseOf['SUB-008'], utr: v8Utr });
  assert.equal(confirmV8.isError, false);
  const afterSet = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-008'], account: s.victim_account, direction: 'out' });
  assert.equal(afterSet.isError, true);
  assert.equal(afterSet.json.error, 'utr_already_known');

  const tr = await T(L, 'trace_funds', { origin_utr: v8Utr });
  assert.equal(tr.isError, false);
  assert.equal(tr.json.found, true);
  assert.equal(tr.json.origin_id, v8Utr);
  const vr = await T(L, 'verify_recoverability', { origin_utrs: [v8Utr] });
  assert.equal(vr.isError, false);
  assert.ok(vr.json.ranking.length >= 1);
});

test('trace consent false blocks trace_funds and verify_recoverability', async () => {
  const knownUtrs = new Set(Object.values(subs).map((s) => s.first_payment_utr).filter(Boolean));
  const deniedMatch = ledgerData.transactions.find((t) => t.to === 'sharma.tea@alphabank' && !knownUtrs.has(t.id));
  assert.ok(deniedMatch?.id, 'expected an unlinked shop inbound transaction');
  const deniedUtr = deniedMatch.id;
  const r = await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Denied Trace', victim_account: deniedMatch.from, amount_lost: deniedMatch.amount, first_payment_utr: deniedUtr, scam_text: 'x', consent: { trace: false, share: true, link: true } }),
  });
  const j = await r.json();
  const subRead = await T(K, 'get_submission', { submission_id: j.submission_id });
  assert.equal(subRead.json.first_payment_utr, null, 'addSubmission must not store first_payment_utr');
  const c = await T(K, 'create_case', { submission_id: j.submission_id });
  assert.equal(c.isError, true);
  assert.equal(c.json.error, 'consent_missing');

  const tr = await T(L, 'trace_funds', { origin_utr: deniedUtr });
  assert.equal(tr.isError, true);
  assert.equal(tr.json.error, 'case_not_found');

  const vr = await T(L, 'verify_recoverability', { origin_utrs: [deniedUtr] });
  assert.equal(vr.isError, true);
  assert.equal(vr.json.error, 'case_not_found');

  // When a submission/case has consent.trace=false on a confirmed or seeded UTR, trace_funds/verify_recoverability reject with consent_missing.
  db().submissions[j.submission_id].first_payment_utr = deniedUtr;
  const trSubDenied = await T(L, 'trace_funds', { origin_utr: deniedUtr });
  assert.equal(trSubDenied.isError, true);
  assert.equal(trSubDenied.json.error, 'consent_missing');
  const vrSubDenied = await T(L, 'verify_recoverability', { origin_utrs: [deniedUtr] });
  assert.equal(vrSubDenied.isError, true);
  assert.equal(vrSubDenied.json.error, 'consent_missing');
  db().submissions[j.submission_id].first_payment_utr = null;
});

test('withdrawing trace consent after case creation blocks tracing and recording trails', async () => {
  const id = caseOf['SUB-008'];
  const cBefore = await T(K, 'get_case', { case_id: id });
  const v8Utr = cBefore.json.first_payment_utr;

  const w = await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: id, scope: 'trace', value: false }),
  });
  assert.equal(w.status, 200);
  const cAfter = await T(K, 'get_case', { case_id: id });
  assert.equal(cAfter.json.consent.trace, false);
  assert.equal(cAfter.json.stage, 'paused_consent_withdrawn');

  const tr = await T(L, 'trace_funds', { origin_utr: v8Utr });
  assert.equal(tr.isError, true);
  assert.equal(tr.json.error, 'consent_missing');

  const vrSingle = await T(L, 'verify_recoverability', { origin_utrs: [v8Utr] });
  assert.equal(vrSingle.isError, true);
  assert.equal(vrSingle.json.error, 'consent_missing');

  const vrMixed = await T(L, 'verify_recoverability', { origin_utrs: [subs['SUB-001'].first_payment_utr, v8Utr] });
  assert.equal(vrMixed.isError, true);
  assert.equal(vrMixed.json.error, 'consent_missing');

  const prevTrail = cAfter.json.trail;
  const prevScores = cAfter.json.scores;
  const prevVerified = cAfter.json.verified;
  const rec = await T(K, 'record_trail', { case_id: id, trail: { modified: true }, scores: { modified: true }, verified: true });
  assert.equal(rec.isError, true);
  assert.equal(rec.json.error, 'consent_missing');
  const cAfterRecord = await T(K, 'get_case', { case_id: id });
  assert.deepEqual(cAfterRecord.json.trail, prevTrail);
  assert.deepEqual(cAfterRecord.json.scores, prevScores);
  assert.equal(cAfterRecord.json.verified, prevVerified);

  // Re-enabling trace consent restores tracing access.
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: id, scope: 'trace', value: true }),
  });
  const trRestored = await T(L, 'trace_funds', { origin_utr: v8Utr });
  assert.equal(trRestored.isError, false);
  assert.equal(trRestored.json.found, true);
});

test('unknown and un-opened UTRs fail closed', async () => {
  const nonexistent = await T(L, 'trace_funds', { origin_utr: '999999999999' });
  assert.equal(nonexistent.isError, true);
  assert.equal(nonexistent.json.error, 'case_not_found');

  const blank = await T(L, 'trace_funds', { origin_utr: '   ' });
  assert.equal(blank.isError, true);
  assert.equal(blank.json.error, 'invalid_utr');

  const knownUtrs = new Set(Object.values(subs).map((s) => s.first_payment_utr).filter(Boolean));
  const extraUtrs = ledgerData.transactions.filter((t) => t.to === 'sharma.tea@alphabank' && !knownUtrs.has(t.id)).map((t) => t.id);
  assert.ok(extraUtrs.length >= 3 && extraUtrs[1] && extraUtrs[2], 'expected at least 3 unlinked shop inbound transactions');
  const unlinkedLedgerUtr = extraUtrs[1];
  const unlinked = await T(L, 'trace_funds', { origin_utr: unlinkedLedgerUtr });
  assert.equal(unlinked.isError, true);
  assert.equal(unlinked.json.error, 'case_not_found');

  const vrUnknown = await T(L, 'verify_recoverability', { origin_utrs: [subs['SUB-001'].first_payment_utr, unlinkedLedgerUtr] });
  assert.equal(vrUnknown.isError, true);
  assert.equal(vrUnknown.json.error, 'case_not_found');

  // Submission supplying first_payment_utr leaves submission & opened case UTR null, and unopened case fails closed.
  const unopenedUtr = extraUtrs[2];
  const unSub = await (await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Unopened Case', first_payment_utr: unopenedUtr, scam_text: 'x', consent: { trace: true, share: true, link: true } }),
  })).json();
  assert.equal((await T(K, 'get_submission', { submission_id: unSub.submission_id })).json.first_payment_utr, null);
  const unopened = await T(L, 'trace_funds', { origin_utr: unopenedUtr });
  assert.equal(unopened.isError, true);
  assert.equal(unopened.json.error, 'case_not_found');
});

test('ambiguous UTR shared across multiple cases is safely rejected', async () => {
  const sharedUtr = subs['SUB-004'].first_payment_utr;
  const r = await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Duplicate UTR', victim_account: subs['SUB-004'].victim_account, amount_lost: subs['SUB-004'].amount_lost, first_payment_utr: sharedUtr, scam_text: 'dup', consent: { trace: true, share: true, link: true } }),
  });
  const j = await r.json();
  assert.equal((await T(K, 'get_submission', { submission_id: j.submission_id })).json.first_payment_utr, null);
  const c = await T(K, 'create_case', { submission_id: j.submission_id });
  assert.equal(c.isError, false);
  assert.equal(c.json.first_payment_utr, null);

  // Runtime confirmation rejects establishing a UTR already held by SUB-004.
  const dupConfirm = await T(K, 'confirm_origin_payment', { case_id: c.json.case_id, utr: sharedUtr });
  assert.equal(dupConfirm.isError, true);
  assert.equal(dupConfirm.json.error, 'ambiguous_utr');

  // Defense-in-depth: if two cases in store ever shared a UTR, tracing rejects with ambiguous_utr.
  db().cases[c.json.case_id].first_payment_utr = sharedUtr;
  const tr = await T(L, 'trace_funds', { origin_utr: sharedUtr });
  assert.equal(tr.isError, true);
  assert.equal(tr.json.error, 'ambiguous_utr');

  const vr = await T(L, 'verify_recoverability', { origin_utrs: [sharedUtr] });
  assert.equal(vr.isError, true);
  assert.equal(vr.json.error, 'ambiguous_utr');
});

test('ambiguous UTR shared between an open case and an unpicked submission is safely rejected', async () => {
  const sharedUtr = subs['SUB-005'].first_payment_utr;
  const caseRes = await T(K, 'get_case', { case_id: caseOf['SUB-005'] });
  assert.equal(caseRes.json.consent.trace, true);

  const r = await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Second Unpicked Report', first_payment_utr: sharedUtr, scam_text: 'dup', consent: { trace: true, share: true, link: true } }),
  });
  assert.equal(r.status, 200);
  const j = await r.json();
  // Simulate an unpicked submission in store carrying the same UTR (e.g., seeded fixture).
  db().submissions[j.submission_id].first_payment_utr = sharedUtr;

  const tr = await T(L, 'trace_funds', { origin_utr: sharedUtr });
  assert.equal(tr.isError, true);
  assert.equal(tr.json.error, 'ambiguous_utr');

  const vr = await T(L, 'verify_recoverability', { origin_utrs: [sharedUtr] });
  assert.equal(vr.isError, true);
  assert.equal(vr.json.error, 'ambiguous_utr');

  // Clean up synthetic unpicked collision so SUB-005 remains usable cleanly.
  db().submissions[j.submission_id].first_payment_utr = null;
});

test('withdrawing trace consent redacts get_case, excludes downstream trail/pool/dashboard consumers, and preserves historical data', async () => {
  const v3Id = caseOf['SUB-003'];
  const v1Id = caseOf['SUB-001'];

  // Capture original stored trail, scores, and baseline automatic pool before withdrawal.
  const beforeCase = await T(K, 'get_case', { case_id: v3Id });
  assert.equal(beforeCase.isError, false);
  assert.ok(beforeCase.json.trail && beforeCase.json.scores);
  assert.equal(beforeCase.json.trace_redacted, undefined);
  const originalTrail = beforeCase.json.trail;
  const originalScores = beforeCase.json.scores;
  const originalVerified = beforeCase.json.verified;
  assert.equal(originalVerified, true);

  const poolBefore = await T(K, 'compute_pool_shares', { frozen_account: 'rk.services2@gammabank', frozen_amount: 10000 });
  assert.equal(poolBefore.json.shares.length, 1);
  assert.equal(poolBefore.json.shares[0].case_id, v3Id);

  // Withdraw trace consent on SUB-003 (link consent remains true).
  const w = await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: v3Id, scope: 'trace', value: false }),
  });
  assert.equal(w.status, 200);

  // 1. get_case redacts trail, scores, and verified, and sets trace_redacted: true.
  const redactedCase = await T(K, 'get_case', { case_id: v3Id });
  assert.equal(redactedCase.isError, false);
  assert.equal(redactedCase.json.trail, null);
  assert.equal(redactedCase.json.scores, null);
  assert.equal(redactedCase.json.verified, null);
  assert.equal(redactedCase.json.trace_redacted, true);
  assert.equal(redactedCase.json.stage, 'paused_consent_withdrawn');
  assert.ok(redactedCase.json.consent_log.length >= 2);

  // 2. getRing excludes withdrawn case's unique collector account while keeping consenting ring member accounts.
  const ring = await T(K, 'get_ring', { ring_id: 'RING-001' });
  const ringAccounts = ring.json.accounts.map((a) => a.account);
  assert.ok(!ringAccounts.includes('rk.services2@gammabank'));
  assert.ok(ringAccounts.includes('rk.services@betabank'));

  // 3. findRelated omits shared_account signals from withdrawn trails while preserving link-consent rules.
  const relFromV1 = await T(K, 'find_related_cases', { case_id: v1Id });
  const matchV3 = relFromV1.json.matches.find((m) => m.case_id === v3Id);
  assert.ok(matchV3, 'SUB-003 still has link=true so phone link remains');
  assert.ok(matchV3.signals.some((s) => s.type === 'shared_phone'));
  assert.ok(!matchV3.signals.some((s) => s.type === 'shared_account'));
  assert.ok(relFromV1.json.excluded_for_consent >= 1, 'SUB-002 with link=false remains excluded');

  const relFromV3 = await T(K, 'find_related_cases', { case_id: v3Id });
  const matchV1 = relFromV3.json.matches.find((m) => m.case_id === v1Id);
  assert.ok(matchV1);
  assert.ok(!matchV1.signals.some((s) => s.type === 'shared_account'));

  // 4. computePool excludes withdrawn cases from automatic claims and rejects withdrawn/unknown caller-supplied claims.
  const poolAuto = await T(K, 'compute_pool_shares', { frozen_account: 'rk.services2@gammabank', frozen_amount: 10000 });
  assert.deepEqual(poolAuto.json.shares, []);
  assert.equal(poolAuto.json.allocated, 0);

  const poolManual = await T(K, 'compute_pool_shares', {
    frozen_account: 'mohan.traders@alphabank',
    frozen_amount: 10000,
    claims: [
      { case_id: v1Id, traced_amount: 10000, loss: 48000 },
      { case_id: v3Id, traced_amount: 10000, loss: 62000 },
      { case_id: 'CASE-UNKNOWN', traced_amount: 10000, loss: 50000 },
    ],
  });
  assert.deepEqual(poolManual.json.shares.map((s) => s.case_id), [v1Id]);
  assert.equal(poolManual.json.shares[0].share, 10000);

  // 5. dashboardState hides withdrawn trail/score fields while preserving ordinary info, freezes, and audit records.
  const dash = await (await fetch(`${app.base}/api/state`)).json();
  const dashV3 = dash.cases.find((c) => c.case_id === v3Id);
  assert.equal(dashV3.stage, 'paused_consent_withdrawn');
  assert.equal(dashV3.consent.trace, false);
  assert.equal(dashV3.top_account, null);
  assert.equal(dashV3.expected_recoverable, null);
  assert.equal(dashV3.verified, null);
  const dashRing = dash.rings.find((r) => r.ring_id === 'RING-001');
  assert.ok(!dashRing.edges.some((e) => e.case_id === v3Id));
  assert.ok(!dashRing.accounts.some((a) => a.account === 'rk.services2@gammabank'));
  assert.ok(dash.freezes.some((f) => f.case_id === v3Id), 'historical freeze request remains preserved');
  assert.ok(dash.audit.some((a) => a.action === 'consent_changed' && a.case_id === v3Id));

  // If all cases in a ring withdraw trace consent, ring edges/accounts become empty cleanly.
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: v1Id, scope: 'trace', value: false }),
  });
  const dashAllWithdrawn = await (await fetch(`${app.base}/api/state`)).json();
  const emptyRing = dashAllWithdrawn.rings.find((r) => r.ring_id === 'RING-001');
  assert.deepEqual(emptyRing.edges, []);
  assert.deepEqual(emptyRing.accounts, []);

  // 6. Restoring trace consent reveals the preserved historical trail and scores again.
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: v1Id, scope: 'trace', value: true }),
  });
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: v3Id, scope: 'trace', value: true }),
  });
  const restoredCase = await T(K, 'get_case', { case_id: v3Id });
  assert.equal(restoredCase.json.trace_redacted, undefined);
  assert.equal(restoredCase.json.stage, 'freeze_sent');
  assert.deepEqual(restoredCase.json.trail, originalTrail);
  assert.deepEqual(restoredCase.json.scores, originalScores);
  assert.equal(restoredCase.json.verified, originalVerified);

  const restoredV1 = await T(K, 'get_case', { case_id: v1Id });
  assert.equal(restoredV1.json.stage, 'linked');

  const restoredRing = await T(K, 'get_ring', { ring_id: 'RING-001' });
  assert.ok(restoredRing.json.accounts.some((a) => a.account === 'rk.services2@gammabank'));
});

test('find_transaction enforces case linkage, consent, ambiguity, and rejects spoofed or downstream lookups', async () => {
  const v1Id = caseOf['SUB-001'];
  const v1Utr = subs['SUB-001'].first_payment_utr;
  const v2Utr = subs['SUB-002'].first_payment_utr;

  // Authorized consenting case lookup succeeds.
  const okTx = await T(L, 'find_transaction', { case_id: v1Id, utr: v1Utr });
  assert.equal(okTx.isError, false);
  assert.equal(okTx.json.id, v1Utr);

  // Spoofed case_id (using V1's consenting case to read V2's UTR) is rejected.
  const spoofed = await T(L, 'find_transaction', { case_id: v1Id, utr: v2Utr });
  assert.equal(spoofed.isError, true);
  assert.equal(spoofed.json.error, 'unauthorized_utr');

  // Spoofed pre-UTR case_id (V9) trying to read V2's UTR is rejected.
  const spoofedPreUtr = await T(L, 'find_transaction', { case_id: caseOf['SUB-009'], utr: v2Utr });
  assert.equal(spoofedPreUtr.isError, true);
  assert.equal(spoofedPreUtr.json.error, 'unauthorized_utr');

  // Downstream collector-to-layer hop transaction cannot be queried via find_transaction.
  const v1Case = await T(K, 'get_case', { case_id: v1Id });
  const hopTxId = v1Case.json.trail.edges.find((e) => e.tx_id !== v1Utr)?.tx_id;
  assert.ok(hopTxId, 'expected a downstream hop edge in SUB-001 trail');
  const downstream = await T(L, 'find_transaction', { case_id: v1Id, utr: hopTxId });
  assert.equal(downstream.isError, true);
  assert.equal(downstream.json.error, 'unauthorized_utr');

  // Unrelated ordinary P2P transaction is rejected.
  const p2pTx = ledgerData.transactions.find((t) => t.memo === 'p2p');
  assert.ok(p2pTx?.id, 'expected an ordinary p2p ledger transaction');
  const unrelated = await T(L, 'find_transaction', { case_id: caseOf['SUB-009'], utr: p2pTx.id });
  assert.equal(unrelated.isError, true);
  assert.equal(unrelated.json.error, 'unauthorized_utr');

  // Unknown case_id fails closed.
  const badCase = await T(L, 'find_transaction', { case_id: 'CASE-999', utr: v1Utr });
  assert.equal(badCase.isError, true);
  assert.equal(badCase.json.error, 'case_not_found');

  // Ambiguous UTR (SUB-004 was duplicated in earlier test) is rejected.
  const ambig = await T(L, 'find_transaction', { case_id: caseOf['SUB-004'], utr: subs['SUB-004'].first_payment_utr });
  assert.equal(ambig.isError, true);
  assert.equal(ambig.json.error, 'ambiguous_utr');

  // Withdrawing trace consent blocks find_transaction and restoring re-enables it.
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: v1Id, scope: 'trace', value: false }),
  });
  const withdrawn = await T(L, 'find_transaction', { case_id: v1Id, utr: v1Utr });
  assert.equal(withdrawn.isError, true);
  assert.equal(withdrawn.json.error, 'consent_missing');
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: v1Id, scope: 'trace', value: true }),
  });
});

test('get_account_transactions restricts access to pre-UTR consenting victim outbound intake and blocks downstream scraping', async () => {
  // Downstream mule/merchant queries are blocked.
  const downstream = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-001'], account: 'mohan.traders@alphabank', direction: 'out' });
  assert.equal(downstream.isError, true);
  assert.equal(downstream.json.error, 'utr_already_known');

  const downstreamPreUtr = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-009'], account: 'mohan.traders@alphabank', direction: 'out' });
  assert.equal(downstreamPreUtr.isError, true);
  assert.equal(downstreamPreUtr.json.error, 'account_mismatch');

  // Victim account mismatch with spoofed case_id is blocked.
  const mismatch = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-009'], account: subs['SUB-002'].victim_account, direction: 'out' });
  assert.equal(mismatch.isError, true);
  assert.equal(mismatch.json.error, 'account_mismatch');

  // Inbound/bidirectional queries are rejected by schema validation.
  const inbound = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-009'], account: subs['SUB-009'].victim_account, direction: 'in' });
  assert.equal(inbound.isError, true);
  const both = await T(L, 'get_account_transactions', { case_id: caseOf['SUB-009'], account: subs['SUB-009'].victim_account, direction: 'both' });
  assert.equal(both.isError, true);

  // Pre-UTR web submission without reported_time (as from /submit.html) succeeds while consented, then blocks after withdrawal.
  const webSubRes = await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Web Pre-UTR', victim_account: 'victim.anita@alphabank', scam_text: 'lost money', consent: { trace: true, share: true, link: true } }),
  });
  const webSub = await webSubRes.json();
  const webCaseRes = await T(K, 'create_case', { submission_id: webSub.submission_id });
  const webCaseId = webCaseRes.json.case_id;

  // Withdraw V1 trace consent and verify V1's UTR is filtered from shared-victim-account intake lookup.
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: caseOf['SUB-001'], scope: 'trace', value: false }),
  });
  const sharedRes = await T(L, 'get_account_transactions', { case_id: webCaseId, account: 'victim.anita@alphabank', direction: 'out' });
  assert.equal(sharedRes.isError, false);
  assert.ok(!sharedRes.json.transactions.some((t) => t.id === subs['SUB-001'].first_payment_utr));
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: caseOf['SUB-001'], scope: 'trace', value: true }),
  });

  // Withdrawing trace consent on the pre-UTR case itself blocks get_account_transactions.
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: webCaseId, scope: 'trace', value: false }),
  });
  const blockedWeb = await T(L, 'get_account_transactions', { case_id: webCaseId, account: 'victim.anita@alphabank', direction: 'out' });
  assert.equal(blockedWeb.isError, true);
  assert.equal(blockedWeb.json.error, 'consent_missing');
});

test('verify_recoverability enforces trace consent on V7 and minimizes counter-evidence output', async () => {
  const v7Id = caseOf['SUB-007'];
  const v7Utr = subs['SUB-007'].first_payment_utr;

  const vrBefore = await T(L, 'verify_recoverability', { origin_utrs: [v7Utr] });
  assert.equal(vrBefore.isError, false);
  const row = vrBefore.json.ranking[0];
  assert.equal(row.account, 'sharma.tea@alphabank');
  assert.equal(row.bank, 'alphabank');
  assert.equal(row.tau_source, 'account history');
  assert.equal(row.counter_evidence.merchant_like, true);

  // V1 mule account should not have merchant_like counter-evidence.
  const vrV1 = await T(L, 'verify_recoverability', { origin_utrs: [subs['SUB-001'].first_payment_utr] });
  assert.equal(vrV1.isError, false);
  assert.ok(vrV1.json.ranking.every((r) => r.counter_evidence.merchant_like === false));

  // Consent is never weakened for V7.
  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: v7Id, scope: 'trace', value: false }),
  });
  const vrDenied = await T(L, 'verify_recoverability', { origin_utrs: [v7Utr] });
  assert.equal(vrDenied.isError, true);
  assert.equal(vrDenied.json.error, 'consent_missing');

  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: v7Id, scope: 'trace', value: true }),
  });
});

test('update_case_fields blocks protected fields and confirm_origin_payment enforces origin validation', async () => {
  const v1Id = caseOf['SUB-001'];
  const v1Utr = subs['SUB-001'].first_payment_utr;

  // Protected fields cannot be mutated through update_case_fields.
  for (const [k, v] of [
    ['victim_account', 'mohan.traders@alphabank'],
    ['first_payment_utr', subs['SUB-002'].first_payment_utr],
    ['amount_lost', 999999],
  ]) {
    const res = await T(K, 'update_case_fields', { case_id: caseOf['SUB-009'], fields: { [k]: v } });
    assert.equal(res.isError, true, `${k} must be blocked`);
    assert.equal(res.json.error, 'field_not_allowed');
  }

  // Already-confirmed origin UTR cannot be replaced via confirm_origin_payment.
  const replaceConfirmed = await T(K, 'confirm_origin_payment', { case_id: v1Id, utr: subs['SUB-002'].first_payment_utr });
  assert.equal(replaceConfirmed.isError, true);
  assert.equal(replaceConfirmed.json.error, 'utr_already_confirmed');

  // Cannot use a consenting web case to substitute a mule victim_account and read its outbound transactions.
  const webSubRes = await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Attacker Test', victim_account: 'victim.anita@alphabank', scam_text: 'test', consent: { trace: true, share: true, link: true } }),
  });
  const webSub = await webSubRes.json();
  const webCase = await T(K, 'create_case', { submission_id: webSub.submission_id });
  const webId = webCase.json.case_id;

  const swapAcct = await T(K, 'update_case_fields', { case_id: webId, fields: { victim_account: 'mohan.traders@alphabank' } });
  assert.equal(swapAcct.isError, true);
  assert.equal(swapAcct.json.error, 'field_not_allowed');
  const muleQuery = await T(L, 'get_account_transactions', { case_id: webId, account: 'mohan.traders@alphabank', direction: 'out' });
  assert.equal(muleQuery.isError, true);
  assert.equal(muleQuery.json.error, 'account_mismatch');

  // Downstream hop transaction cannot be confirmed as origin UTR.
  const v1Case = await T(K, 'get_case', { case_id: v1Id });
  const hopTxId = v1Case.json.trail.edges.find((e) => e.tx_id !== v1Utr)?.tx_id;
  assert.ok(hopTxId, 'expected downstream hop edge');
  const confirmHop = await T(K, 'confirm_origin_payment', { case_id: webId, utr: hopTxId });
  assert.equal(confirmHop.isError, true);
  assert.equal(confirmHop.json.error, 'unauthorized_utr');

  // Another victim's UTR or ordinary unrelated P2P transaction cannot be confirmed as origin UTR.
  const confirmOther = await T(K, 'confirm_origin_payment', { case_id: webId, utr: subs['SUB-002'].first_payment_utr });
  assert.equal(confirmOther.isError, true);
  assert.equal(confirmOther.json.error, 'unauthorized_utr');

  const p2pTx = ledgerData.transactions.find((t) => t.memo === 'p2p');
  assert.ok(p2pTx?.id, 'expected ordinary p2p transaction');
  const confirmP2p = await T(K, 'confirm_origin_payment', { case_id: webId, utr: p2pTx.id });
  assert.equal(confirmP2p.isError, true);
  assert.equal(confirmP2p.json.error, 'unauthorized_utr');

  // Unknown case_id and withdrawn trace consent remain rejected.
  const unknownCase = await T(K, 'confirm_origin_payment', { case_id: 'CASE-999', utr: v1Utr });
  assert.equal(unknownCase.isError, true);
  assert.equal(unknownCase.json.error, 'case_not_found');

  await fetch(`${app.base}/api/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ case_id: webId, scope: 'trace', value: false }),
  });
  const withdrawnConfirm = await T(K, 'confirm_origin_payment', { case_id: webId, utr: v1Utr });
  assert.equal(withdrawnConfirm.isError, true);
  assert.equal(withdrawnConfirm.json.error, 'consent_missing');
});

test('submissions ignore supplied first_payment_utr, createCase initializes it to null, and confirm_origin_payment is sole path', async () => {
  const p2ps = ledgerData.transactions.filter((t) => t.memo === 'p2p');
  assert.ok(p2ps.length >= 5, 'expected at least 5 p2p ledger transactions');
  const [txWrongAmt, txOutWindow, txWrongSender, txPreUtrWindow, txValidP2p] = p2ps;

  // 1. Submitting a downstream hop UTR via POST /api/submit leaves submission & case first_payment_utr as null and cannot enable tracing.
  const v1Case = await T(K, 'get_case', { case_id: caseOf['SUB-001'] });
  const hopTxId = v1Case.json.trail.edges.find((e) => e.tx_id !== subs['SUB-001'].first_payment_utr)?.tx_id;
  assert.ok(hopTxId, 'expected downstream hop edge');
  const hopSub = await (await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Hop Submit', victim_account: 'victim.anita@alphabank', first_payment_utr: hopTxId, scam_text: 'x', consent: { trace: true, share: true, link: true } }),
  })).json();
  assert.equal((await T(K, 'get_submission', { submission_id: hopSub.submission_id })).json.first_payment_utr, null);
  const hopCase = await T(K, 'create_case', { submission_id: hopSub.submission_id });
  assert.equal(hopCase.json.first_payment_utr, null);
  const traceHop = await T(L, 'trace_funds', { origin_utr: hopTxId });
  assert.equal(traceHop.isError, true);
  assert.equal(traceHop.json.error, 'case_not_found');

  // 2. Valid submission -> create_case leaves first_payment_utr null -> confirm_origin_payment establishes it -> tracing works.
  const validSub = await (await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Valid Confirm', victim_account: txValidP2p.from, amount_lost: txValidP2p.amount, reported_time: txValidP2p.time, first_payment_utr: txValidP2p.id, scam_text: 'x', consent: { trace: true, share: true, link: true } }),
  })).json();
  const validCase = await T(K, 'create_case', { submission_id: validSub.submission_id });
  assert.equal(validCase.json.first_payment_utr, null);
  const preConfirmTrace = await T(L, 'trace_funds', { origin_utr: txValidP2p.id });
  assert.equal(preConfirmTrace.isError, true);
  assert.equal(preConfirmTrace.json.error, 'case_not_found');
  const confirmed = await T(K, 'confirm_origin_payment', { case_id: validCase.json.case_id, utr: txValidP2p.id });
  assert.equal(confirmed.isError, false);
  const postConfirmTrace = await T(L, 'trace_funds', { origin_utr: txValidP2p.id });
  assert.equal(postConfirmTrace.isError, false);
  assert.equal(postConfirmTrace.json.found, true);

  // 3. Invalid negative/non-numeric amount_lost on submission is rejected rather than silently disabling checks.
  const badAmtRes = await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Bad Amt', victim_account: txWrongAmt.from, amount_lost: -50, scam_text: 'x', consent: { trace: true } }),
  });
  assert.equal(badAmtRes.status, 400);
  const badAmtJson = await badAmtRes.json();
  assert.equal(badAmtJson.error, 'invalid_amount');

  // 4. Wrong amount_lost blocks confirm_origin_payment and (defense-in-depth) assertTraceConsent.
  const s1 = await (await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Wrong Amt', victim_account: txWrongAmt.from, amount_lost: txWrongAmt.amount + 100, scam_text: 'x', consent: { trace: true, share: true, link: true } }),
  })).json();
  const c1 = await T(K, 'create_case', { submission_id: s1.submission_id });
  const confWrongAmt = await T(K, 'confirm_origin_payment', { case_id: c1.json.case_id, utr: txWrongAmt.id });
  assert.equal(confWrongAmt.isError, true);
  assert.equal(confWrongAmt.json.error, 'unauthorized_utr');
  db().cases[c1.json.case_id].first_payment_utr = txWrongAmt.id;
  const trWrongAmt = await T(L, 'trace_funds', { origin_utr: txWrongAmt.id });
  assert.equal(trWrongAmt.isError, true);
  assert.equal(trWrongAmt.json.error, 'unauthorized_utr');
  const vrWrongAmt = await T(L, 'verify_recoverability', { origin_utrs: [txWrongAmt.id] });
  assert.equal(vrWrongAmt.isError, true);
  assert.equal(vrWrongAmt.json.error, 'unauthorized_utr');

  // 5. Out-of-window reported_time blocks confirm_origin_payment and assertTraceConsent.
  const s2 = await (await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Out Window', victim_account: txOutWindow.from, amount_lost: txOutWindow.amount, reported_time: '2026-11-01T00:00:00+05:30', scam_text: 'x', consent: { trace: true, share: true, link: true } }),
  })).json();
  const c2 = await T(K, 'create_case', { submission_id: s2.submission_id });
  const confOutWin = await T(K, 'confirm_origin_payment', { case_id: c2.json.case_id, utr: txOutWindow.id });
  assert.equal(confOutWin.isError, true);
  assert.equal(confOutWin.json.error, 'unauthorized_utr');
  db().cases[c2.json.case_id].first_payment_utr = txOutWindow.id;
  const trOutWindow = await T(L, 'trace_funds', { origin_utr: txOutWindow.id });
  assert.equal(trOutWindow.isError, true);
  assert.equal(trOutWindow.json.error, 'unauthorized_utr');

  // 6. Out-of-window also blocks confirm_origin_payment on pre-UTR case.
  const s4 = await (await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Pre-UTR Out Window', victim_account: txPreUtrWindow.from, amount_lost: txPreUtrWindow.amount, reported_time: '2026-11-01T00:00:00+05:30', scam_text: 'x', consent: { trace: true, share: true, link: true } }),
  })).json();
  const c4 = await T(K, 'create_case', { submission_id: s4.submission_id });
  const confirmOutWin = await T(K, 'confirm_origin_payment', { case_id: c4.json.case_id, utr: txPreUtrWindow.id });
  assert.equal(confirmOutWin.isError, true);
  assert.equal(confirmOutWin.json.error, 'unauthorized_utr');

  // 7. Missing amount_lost and reported_time still enforces mandatory victim_account sender check.
  const s3 = await (await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Wrong Sender', victim_account: 'victim.nobody@alphabank', scam_text: 'x', consent: { trace: true, share: true, link: true } }),
  })).json();
  const c3 = await T(K, 'create_case', { submission_id: s3.submission_id });
  const confWrongSender = await T(K, 'confirm_origin_payment', { case_id: c3.json.case_id, utr: txWrongSender.id });
  assert.equal(confWrongSender.isError, true);
  assert.equal(confWrongSender.json.error, 'unauthorized_utr');
  db().cases[c3.json.case_id].first_payment_utr = txWrongSender.id;
  const trWrongSender = await T(L, 'trace_funds', { origin_utr: txWrongSender.id });
  assert.equal(trWrongSender.isError, true);
  assert.equal(trWrongSender.json.error, 'unauthorized_utr');

  // 8. record_trail rejects missing first_payment_utr (V9) and mismatched trail.origin_id.
  const recNoUtr = await T(K, 'record_trail', { case_id: caseOf['SUB-009'], trail: { origin_id: '123' }, scores: {}, verified: false });
  assert.equal(recNoUtr.isError, true);
  assert.equal(recNoUtr.json.error, 'missing_origin_utr');

  const recMismatch = await T(K, 'record_trail', { case_id: caseOf['SUB-001'], trail: { origin_id: subs['SUB-002'].first_payment_utr }, scores: {}, verified: false });
  assert.equal(recMismatch.isError, true);
  assert.equal(recMismatch.json.error, 'unauthorized_utr');
});

test('consent withdrawal and restoration preserve stage transitions, repeated toggles, and independent progress', async () => {
  // 1. Restoration from 'received' stage + repeated withdrawal/restoration idempotency.
  const sRec = await (await fetch(`${app.base}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ victim_display: 'Stage Received', victim_account: 'victim.anita@alphabank', scam_text: 'x', consent: { trace: true, share: true, link: true } }),
  })).json();
  const cRec = await T(K, 'create_case', { submission_id: sRec.submission_id });
  const recId = cRec.json.case_id;
  assert.equal(cRec.json.stage, 'received');

  // Withdraw twice in a row; stage_before_pause must not be overwritten with paused_consent_withdrawn.
  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: recId, scope: 'trace', value: false }) });
  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: recId, scope: 'trace', value: false }) });
  assert.equal((await T(K, 'get_case', { case_id: recId })).json.stage, 'paused_consent_withdrawn');

  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: recId, scope: 'trace', value: true }) });
  assert.equal((await T(K, 'get_case', { case_id: recId })).json.stage, 'received');

  // 2. Restoration from 'traced' stage + repeated toggle on SUB-006.
  const v6Id = caseOf['SUB-006'];
  assert.equal((await T(K, 'get_case', { case_id: v6Id })).json.stage, 'traced');

  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: v6Id, scope: 'trace', value: false }) });
  assert.equal((await T(K, 'get_case', { case_id: v6Id })).json.stage, 'paused_consent_withdrawn');
  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: v6Id, scope: 'trace', value: true }) });
  assert.equal((await T(K, 'get_case', { case_id: v6Id })).json.stage, 'traced');

  // Repeat withdrawal and restoration.
  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: v6Id, scope: 'trace', value: false }) });
  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: v6Id, scope: 'trace', value: true }) });
  const v6Restored = await T(K, 'get_case', { case_id: v6Id });
  assert.equal(v6Restored.json.stage, 'traced');
  assert.ok(v6Restored.json.consent_log.length >= 5, 'consent_log keeps full audit history');

  // 3. Case with historical freeze preserves stage ('freeze_sent') and freeze records across withdrawal/restoration.
  const v3Id = caseOf['SUB-003'];
  const v3Dash = await (await fetch(`${app.base}/api/state`)).json();
  const freezeCountBefore = v3Dash.freezes.filter((f) => f.case_id === v3Id).length;
  assert.ok(freezeCountBefore >= 1);
  assert.equal((await T(K, 'get_case', { case_id: v3Id })).json.stage, 'freeze_sent');

  // 4. Independent workflow action while trace consent is withdrawn does not get overwritten by restoration.
  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: v6Id, scope: 'trace', value: false }) });
  const frz = await T(K, 'send_freeze_request', { case_id: v6Id, account: 'sunil.tradelink@alphabank', reason: 'Freeze request while trace paused', evidence_summary: 'Prior consented freeze evaluation' });
  assert.equal(frz.isError, false);
  assert.equal((await T(K, 'get_case', { case_id: v6Id })).json.stage, 'freeze_sent');

  await fetch(`${app.base}/api/consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ case_id: v6Id, scope: 'trace', value: true }) });
  assert.equal((await T(K, 'get_case', { case_id: v6Id })).json.stage, 'freeze_sent');
});
