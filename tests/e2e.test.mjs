import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempStore, startApp, tool, rpc } from './helpers.mjs';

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
  assert.deepEqual(l.tools.map((t) => t.name).sort(), ['find_transaction', 'get_account_profile', 'get_account_transactions', 'trace_funds', 'verify_recoverability']);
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

test('V7 paid a real shop: the profile shows counter-evidence and no ring links it', async () => {
  const r = await process('SUB-007');
  assert.equal(r.tr.still_traced_in_accounts[0].account, 'sharma.tea@alphabank');
  const p = await T(L, 'get_account_profile', { account: 'sharma.tea@alphabank' });
  assert.ok(p.json.unique_payers >= 20);
  const rel = await T(K, 'find_related_cases', { case_id: caseOf['SUB-007'] });
  assert.equal(rel.json.matches.length, 0);
});

test('V8 has no transaction ID: found by searching the victim account', async () => {
  const s = subs['SUB-008'];
  assert.equal(s.first_payment_utr, null);
  const q = await T(L, 'get_account_transactions', { account: s.victim_account, direction: 'out' });
  assert.equal(q.json.total, 1);
  assert.equal(q.json.transactions[0].amount, s.amount_lost);
});

test('V9 has a mistyped account: nothing found, so the agent asks the victim', async () => {
  const s = subs['SUB-009'];
  const q = await T(L, 'get_account_transactions', { account: s.victim_account, direction: 'out' });
  assert.equal(q.json.total, 0);
  const missing = await T(L, 'find_transaction', { utr: '123456789012' });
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
