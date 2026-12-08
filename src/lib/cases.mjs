// Business logic for cases, rings, consent, freeze requests and restitution.
// The MCP tools and the HTTP pages both call these functions, so the rules live in one place.
import { db, save, nextId, audit } from './store.mjs';
import { similarity, SCRIPT_LINK_THRESHOLD } from './similarity.mjs';
import { poolShares } from './restitution.mjs';
import { isSink, bankOf, findTransaction } from './ledger.mjs';

export class CaseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const must = (cond, code, msg) => {
  if (!cond) throw new CaseError(code, msg);
};

export function getCase(case_id) {
  const c = db().cases[case_id];
  must(c, 'case_not_found', `No case ${case_id}`);
  return c;
}

export function getCaseView(case_id) {
  const c = getCase(case_id);
  if (c.consent?.trace === true) return c;
  return { ...c, trail: null, scores: null, verified: null, trace_redacted: true };
}

const compact = (c) => ({ case_id: c.case_id, victim_display: c.victim_display, amount_lost: c.amount_lost, language: c.language, stage: c.stage, ring_id: c.ring_id, consent: c.consent, needs: c.needs });

// ---------- submissions ----------
export function addSubmission(input) {
  const d = db();
  const clientReqId = typeof input.client_request_id === 'string' ? input.client_request_id.trim().slice(0, 80) : '';
  const normalized = {
    victim_display: String(input.victim_display || 'Anonymous').slice(0, 80),
    victim_account: input.victim_account ? String(input.victim_account).slice(0, 80) : null,
    amount_lost: normalizeOptionalAmount(input.amount_lost),
    first_payment_utr: null,
    language: input.language || 'en',
    reported_time: normalizeOptionalReportedTime(input.reported_time),
    scam_text: String(input.scam_text || '').slice(0, 4000),
    scammer_phones: (input.scammer_phones || []).slice(0, 5),
    urls: (input.urls || []).slice(0, 5),
    apk: input.apk || null,
    consent: { trace: !!input.consent?.trace, share: !!input.consent?.share, link: !!input.consent?.link },
    assisted: !!input.assisted,
  };
  if (clientReqId) {
    const existing = Object.values(d.submissions).find((s) => s.client_request_id === clientReqId);
    if (existing) {
      const matches = Object.keys(normalized).every((k) => {
        if (k === 'consent' || Array.isArray(normalized[k])) {
          return JSON.stringify(existing[k] ?? null) === JSON.stringify(normalized[k]);
        }
        return (existing[k] ?? null) === (normalized[k] ?? null);
      });
      must(matches, 'idempotency_conflict', 'A different report already used this request ID.');
      return existing;
    }
  }
  const id = nextId('SUB-WEB');
  d.submissions[id] = {
    submission_id: id,
    ...(clientReqId ? { client_request_id: clientReqId } : {}),
    ...normalized,
    status: 'pending',
    received_at: new Date().toISOString(),
  };
  audit({ actor: 'victim-form', action: 'submission_received', submission_id: id });
  save();
  return d.submissions[id];
}

export function listSubmissions(status = null) {
  return Object.values(db().submissions)
    .filter((s) => !status || s.status === status)
    .map((s) => ({ submission_id: s.submission_id, status: s.status, language: s.language, victim_display: s.victim_display, amount_lost: s.amount_lost, assisted: s.assisted, has_transaction_id: !!s.first_payment_utr }));
}

export function getSubmission(id) {
  const s = db().submissions[id];
  must(s, 'submission_not_found', `No submission ${id}`);
  return s;
}

// ---------- cases ----------
export function createCase(submission_id) {
  const d = db();
  const s = getSubmission(submission_id);
  must(s.consent.trace, 'consent_missing', 'The victim has not consented to tracing, so no case can be opened.');
  const existing = Object.values(d.cases).find((c) => c.submission_id === submission_id);
  if (existing) return existing;
  const case_id = nextId('CASE');
  d.cases[case_id] = {
    case_id,
    submission_id,
    victim_display: s.victim_display,
    victim_account: s.victim_account,
    amount_lost: s.amount_lost,
    first_payment_utr: null,
    language: s.language,
    reported_time: s.reported_time,
    scam_text: s.scam_text,
    scam_text_en: null,
    scammer_phones: s.scammer_phones,
    urls: s.urls,
    apk: s.apk,
    consent: { ...s.consent },
    consent_log: [{ at: new Date().toISOString(), scope: 'all', note: 'given at submission', value: s.consent }],
    assisted: s.assisted,
    stage: 'received',
    needs: [],
    trail: null,
    scores: null,
    verified: false,
    ring_id: null,
    created_at: new Date().toISOString(),
    notes: [],
  };
  s.status = 'picked';
  audit({ actor: 'agent', action: 'case_created', case_id, submission_id });
  save();
  return d.cases[case_id];
}

export function listCases() {
  return Object.values(db().cases).map(compact);
}

const ALLOWED_FIELDS = new Set(['scam_text_en', 'scammer_phones', 'urls', 'apk', 'extraction_confidence', 'note']);
export function updateCaseFields(case_id, fields) {
  const c = getCase(case_id);
  for (const [k, v] of Object.entries(fields)) {
    must(ALLOWED_FIELDS.has(k), 'field_not_allowed', `Field ${k} cannot be changed here`);
    if (k === 'note') c.notes.push({ at: new Date().toISOString(), text: String(v) });
    else c[k] = v;
  }
  if (c.stage === 'received') c.stage = 'extracted';
  if (c.stage === 'paused_consent_withdrawn' && c.stage_before_pause === 'received') c.stage_before_pause = 'extracted';
  audit({ actor: 'agent', action: 'case_fields_updated', case_id, keys: Object.keys(fields) });
  save();
  return c;
}

export function confirmOriginPayment(case_id, rawUtr) {
  const c = getCase(case_id);
  must(c.consent?.trace === true, 'consent_missing', `Case ${c.case_id} does not have active trace consent.`);
  must(!normalizeUtr(c.first_payment_utr), 'utr_already_confirmed', `Case ${c.case_id} already has a confirmed first_payment_utr.`);
  const utr = normalizeUtr(rawUtr);
  must(utr, 'invalid_utr', 'A transaction ID (utr) is required.');

  const tx = findTransaction(utr);
  must(tx, 'not_found', `No transaction with ID ${utr}.`);
  validateOriginTransaction(c, tx);

  const { cases: otherCases, unpickedSubs } = findUtrMatches(utr, c.case_id);
  if (otherCases.some((x) => x.consent?.trace !== true) || unpickedSubs.some((s) => s.consent?.trace !== true)) {
    throw new CaseError('consent_missing', 'This transaction belongs to a case or submission without trace consent.');
  }
  must(otherCases.length + unpickedSubs.length === 0, 'ambiguous_utr', `Multiple records match transaction ID ${utr}. Confirmation is blocked.`);

  c.first_payment_utr = utr;
  if (c.stage === 'received' || c.stage === 'waiting_for_victim') c.stage = 'extracted';
  if (c.stage === 'paused_consent_withdrawn' && (c.stage_before_pause === 'received' || c.stage_before_pause === 'waiting_for_victim')) {
    c.stage_before_pause = 'extracted';
  }
  audit({ actor: 'agent', action: 'origin_payment_confirmed', case_id: c.case_id, utr });
  save();
  return compact(c);
}

export function requestMissingInfo(case_id, items, message) {
  const c = getCase(case_id);
  c.needs = items;
  c.needs_message = message;
  c.stage = 'waiting_for_victim';
  audit({ actor: 'agent', action: 'missing_info_requested', case_id, items });
  save();
  return { case_id, stage: c.stage, needs: items };
}

export function recordTrail(case_id, trail, scores, verified) {
  const c = getCase(case_id);
  must(c.consent?.trace === true, 'consent_missing', 'The victim has not consented to tracing, or has withdrawn consent. Trail was not recorded.');
  const utr = normalizeUtr(c.first_payment_utr);
  must(utr, 'missing_origin_utr', `Case ${c.case_id} does not have a confirmed first_payment_utr.`);
  if (trail?.origin_id != null) {
    must(normalizeUtr(trail.origin_id) === utr, 'unauthorized_utr', `Trail origin_id does not match case ${c.case_id}'s first_payment_utr.`);
  }
  const verifiedCase = assertTraceConsent(utr);
  must(verifiedCase.case_id === c.case_id, 'ambiguous_utr', `Transaction ${utr} does not uniquely match case ${c.case_id}.`);
  c.trail = trail;
  c.scores = scores;
  c.verified = !!verified;
  c.needs = [];
  c.stage = 'traced';
  delete c.stage_before_pause;
  audit({ actor: 'agent', action: 'trail_recorded', case_id, verified: !!verified });
  save();
  return compact(c);
}

export const trailAccounts = (c) => {
  const set = new Set();
  if (c?.consent?.trace !== true) return set;
  for (const e of c.trail?.edges || []) {
    set.add(e.from);
    set.add(e.to);
  }
  set.delete(c.victim_account);
  return set;
};

// ---------- consent ----------
export function setConsent(case_id, scope, value, actor = 'victim') {
  const c = getCase(case_id);
  must(['trace', 'share', 'link'].includes(scope), 'bad_scope', 'Scope must be trace, share or link');
  c.consent[scope] = !!value;
  c.consent_log.push({ at: new Date().toISOString(), scope, value: !!value, actor });
  let note = null;
  if (scope === 'link' && !value && c.ring_id) {
    const ring = db().rings[c.ring_id];
    if (ring) {
      ring.case_ids = ring.case_ids.filter((id) => id !== case_id);
      ring.withdrawn = [...(ring.withdrawn || []), { case_id, at: new Date().toISOString() }];
      note = `Removed from ${ring.ring_id}`;
    }
    c.ring_id = null;
  }
  if (scope === 'trace' && !value) {
    if (c.stage !== 'paused_consent_withdrawn') {
      c.stage_before_pause = c.stage;
      c.stage = 'paused_consent_withdrawn';
    }
  } else if (scope === 'trace' && value) {
    if (c.stage === 'paused_consent_withdrawn') {
      let restored = c.stage_before_pause || 'received';
      if (restored === 'traced' && c.ring_id) restored = 'linked';
      else if (restored === 'linked' && !c.ring_id) restored = c.trail ? 'traced' : 'received';
      c.stage = restored;
    }
    delete c.stage_before_pause;
  }
  audit({ actor, action: 'consent_changed', case_id, scope, value: !!value, note });
  save();
  return { case_id, consent: c.consent, note };
}

const normalizeUtr = (utr) => (typeof utr === 'string' ? utr.trim() : '');
const normalizeAccount = (acct) => (typeof acct === 'string' ? acct.trim() : '');
const INTAKE_LOOKBACK_MS = 48 * 3600 * 1000;
const INTAKE_LOOKAHEAD_MS = 1 * 3600 * 1000;

function normalizeOptionalAmount(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  must(Number.isFinite(num) && num > 0, 'invalid_amount', 'Case amount_lost must be a positive number.');
  return num;
}

function normalizeOptionalReportedTime(val) {
  if (val === null || val === undefined || val === '') return null;
  must(typeof val === 'string', 'invalid_reported_time', 'Case reported_time must be an ISO timestamp string.');
  const ms = Date.parse(val);
  must(Number.isFinite(ms), 'invalid_reported_time', 'Case reported_time is not a valid timestamp.');
  return val;
}

function reportedTimeWindow(reportedTime) {
  const valid = normalizeOptionalReportedTime(reportedTime);
  if (!valid) return { minMs: null, maxMs: null };
  const ms = Date.parse(valid);
  return { minMs: ms - INTAKE_LOOKBACK_MS, maxMs: ms + INTAKE_LOOKAHEAD_MS };
}

function findUtrMatches(utr, excludeCaseId = null) {
  const d = db();
  const caseSubIds = new Set(Object.values(d.cases).map((x) => x.submission_id));
  const cases = Object.values(d.cases).filter((x) => x.case_id !== excludeCaseId && normalizeUtr(x.first_payment_utr) === utr);
  const unpickedSubs = Object.values(d.submissions).filter(
    (s) => !caseSubIds.has(s.submission_id) && normalizeUtr(s.first_payment_utr) === utr
  );
  return { cases, unpickedSubs };
}

function validateOriginTransaction(c, tx) {
  const victimAcct = normalizeAccount(c.victim_account);
  must(
    victimAcct && normalizeAccount(tx.from) === victimAcct,
    'unauthorized_utr',
    `Transaction ${tx.id} is not an outbound payment from case ${c.case_id}'s victim_account.`
  );
  const expectedAmount = normalizeOptionalAmount(c.amount_lost);
  if (expectedAmount != null) {
    must(
      Number(tx.amount) === expectedAmount,
      'unauthorized_utr',
      `Transaction ${tx.id} does not match case ${c.case_id}'s reported amount_lost.`
    );
  }
  const win = reportedTimeWindow(c.reported_time);
  if (win.minMs != null) {
    const txMs = Date.parse(tx.time);
    must(
      txMs >= win.minMs && txMs <= win.maxMs,
      'unauthorized_utr',
      `Transaction ${tx.id} is outside case ${c.case_id}'s reported time window.`
    );
  }
}

function nonConsentingRecordUtrs(excludeCaseId = null) {
  const d = db();
  const caseSubIds = new Set(Object.values(d.cases).map((c) => c.submission_id));
  const blocked = new Set();
  for (const c of Object.values(d.cases)) {
    if (c.case_id !== excludeCaseId && c.consent?.trace !== true) {
      const u = normalizeUtr(c.first_payment_utr);
      if (u) blocked.add(u);
    }
  }
  for (const s of Object.values(d.submissions)) {
    if (!caseSubIds.has(s.submission_id) && s.consent?.trace !== true) {
      const u = normalizeUtr(s.first_payment_utr);
      if (u) blocked.add(u);
    }
  }
  return blocked;
}

export function assertTraceConsent(origin_utr) {
  const utr = normalizeUtr(origin_utr);
  must(utr, 'invalid_utr', 'A transaction ID (origin_utr) is required before tracing.');
  const { cases, unpickedSubs } = findUtrMatches(utr);
  must(
    cases.length + unpickedSubs.length <= 1,
    'ambiguous_utr',
    `Multiple records (${[...cases.map((c) => c.case_id), ...unpickedSubs.map((s) => s.submission_id)].join(', ')}) match transaction ID ${utr}. Tracing is blocked.`
  );
  if (cases.length === 1) {
    const c = cases[0];
    must(c.consent?.trace === true, 'consent_missing', `Case ${c.case_id} does not have trace consent (current consent is false or withdrawn).`);
    const tx = findTransaction(utr);
    must(tx, 'not_found', `No transaction with ID ${utr}.`);
    validateOriginTransaction(c, tx);
    return c;
  }

  // Fail closed when no case exists; surface consent_missing if an unpicked submission explicitly denied trace consent.
  if (unpickedSubs.length === 1 && unpickedSubs[0].consent?.trace !== true) {
    throw new CaseError('consent_missing', 'The victim has not consented to tracing, so this transaction cannot be traced.');
  }
  throw new CaseError('case_not_found', `No open case matches transaction ID ${utr}.`);
}

export function assertFindTransactionAuthorized(case_id, rawUtr) {
  const c = getCase(case_id);
  must(c.consent?.trace === true, 'consent_missing', `Case ${c.case_id} does not have active trace consent.`);
  const utr = normalizeUtr(rawUtr);
  must(utr, 'invalid_utr', 'A transaction ID (utr) is required.');

  const { cases: otherCases, unpickedSubs } = findUtrMatches(utr, c.case_id);
  const knownUtr = normalizeUtr(c.first_payment_utr);
  if (knownUtr) {
    must(utr === knownUtr, 'unauthorized_utr', `Transaction ${utr} does not match case ${c.case_id}.`);
    must(
      otherCases.length + unpickedSubs.length === 0,
      'ambiguous_utr',
      `Multiple records match transaction ID ${utr}. Lookup is blocked.`
    );
    const tx = findTransaction(utr);
    if (tx) validateOriginTransaction(c, tx);
    return { case: c, tx };
  }

  const tx = findTransaction(utr);
  if (!tx) {
    if (otherCases.some((x) => x.consent?.trace !== true) || unpickedSubs.some((s) => s.consent?.trace !== true)) {
      throw new CaseError('consent_missing', 'The victim has not consented to tracing, so this transaction cannot be verified.');
    }
    must(otherCases.length + unpickedSubs.length === 0, 'ambiguous_utr', `Multiple records match transaction ID ${utr}. Lookup is blocked.`);
    return { case: c, tx: null };
  }

  validateOriginTransaction(c, tx);
  if (otherCases.some((x) => x.consent?.trace !== true) || unpickedSubs.some((s) => s.consent?.trace !== true)) {
    throw new CaseError('consent_missing', 'This transaction belongs to a case or submission without trace consent.');
  }
  must(
    otherCases.length + unpickedSubs.length === 0,
    'ambiguous_utr',
    `Multiple records match transaction ID ${utr}. Lookup is blocked.`
  );
  return { case: c, tx };
}

export function assertAccountTxIntakeAuthorized(case_id, rawAccount, direction = 'out') {
  const c = getCase(case_id);
  must(c.consent?.trace === true, 'consent_missing', `Case ${c.case_id} does not have active trace consent.`);
  must(direction === 'out', 'direction_not_allowed', 'Only outbound victim transactions (direction "out") are allowed during intake.');
  must(!normalizeUtr(c.first_payment_utr), 'utr_already_known', `Case ${c.case_id} already has a first_payment_utr; use trace_funds instead.`);

  const acct = normalizeAccount(rawAccount);
  const victimAcct = normalizeAccount(c.victim_account);
  must(acct && victimAcct && acct === victimAcct, 'account_mismatch', `Account does not match case ${c.case_id}'s victim_account.`);

  return {
    case: c,
    account: acct,
    amountLost: normalizeOptionalAmount(c.amount_lost),
    timeWindow: reportedTimeWindow(c.reported_time),
    blockedUtrs: nonConsentingRecordUtrs(c.case_id),
  };
}

// ---------- linking ----------
export function findRelated(case_id) {
  const d = db();
  const me = getCase(case_id);
  must(me.consent.link, 'consent_missing', 'This victim has not consented to linking their case to others.');
  const myAccts = trailAccounts(me);
  const myText = me.scam_text_en || me.scam_text;
  const matches = [];
  let excluded = 0;
  for (const other of Object.values(d.cases)) {
    if (other.case_id === me.case_id) continue;
    if (!other.consent.link) {
      excluded++;
      continue;
    }
    const signals = [];
    for (const a of trailAccounts(other)) if (myAccts.has(a)) signals.push({ type: 'shared_account', value: a });
    for (const p of me.scammer_phones || []) if ((other.scammer_phones || []).includes(p)) signals.push({ type: 'shared_phone', value: p });
    for (const u of me.urls || []) if ((other.urls || []).includes(u)) signals.push({ type: 'shared_url', value: u });
    if (me.apk && me.apk === other.apk) signals.push({ type: 'shared_app_package', value: me.apk });
    const sim = similarity(myText, other.scam_text_en || other.scam_text);
    if (sim >= SCRIPT_LINK_THRESHOLD) signals.push({ type: 'similar_script', score: Math.round(sim * 100) / 100 });
    if (!signals.length) continue;
    const strong = signals.some((s) => s.type !== 'similar_script');
    matches.push({ case_id: other.case_id, victim_display: other.victim_display, ring_id: other.ring_id, strength: strong ? 'strong' : 'weak', signals, note: strong ? 'Exact shared identifier.' : 'Script similarity only. Needs officer review before treating as the same ring.' });
  }
  matches.sort((a, b) => (a.strength === b.strength ? 0 : a.strength === 'strong' ? -1 : 1));
  audit({ actor: 'agent', action: 'related_cases_searched', case_id, found: matches.length, excluded_for_consent: excluded });
  save();
  return { case_id, matches, excluded_for_consent: excluded };
}

export function proposeRing(case_ids, basis, ring_id = null) {
  const d = db();
  const included = [];
  const skipped = [];
  for (const id of case_ids) {
    const c = getCase(id);
    if (!c.consent.link) skipped.push({ case_id: id, reason: 'link consent not given or withdrawn' });
    else included.push(c);
  }
  must(included.length >= 2 || (ring_id && included.length >= 1), 'not_enough_cases', 'A ring needs at least two consenting cases.');
  let ring = ring_id ? d.rings[ring_id] : null;
  if (!ring) ring = included.map((c) => d.rings[c.ring_id]).find(Boolean) || null;
  if (!ring) {
    const id = nextId('RING');
    ring = d.rings[id] = { ring_id: id, status: 'suspected', case_ids: [], basis: [], created_at: new Date().toISOString(), withdrawn: [] };
  }
  for (const c of included) {
    if (!ring.case_ids.includes(c.case_id)) ring.case_ids.push(c.case_id);
    c.ring_id = ring.ring_id;
    if (c.stage === 'traced') c.stage = 'linked';
  }
  ring.basis.push({ at: new Date().toISOString(), basis });
  audit({ actor: 'agent', action: 'ring_proposed', ring_id: ring.ring_id, case_ids: ring.case_ids, skipped });
  save();
  return { ring_id: ring.ring_id, status: ring.status, case_ids: ring.case_ids, skipped };
}

export function getRing(ring_id) {
  const d = db();
  const ring = d.rings[ring_id];
  must(ring, 'ring_not_found', `No ring ${ring_id}`);
  const cases = ring.case_ids.map((id) => compact(d.cases[id]));
  const accounts = new Set();
  for (const id of ring.case_ids) for (const a of trailAccounts(d.cases[id])) accounts.add(a);
  const accountList = [...accounts].map((a) => ({ account: a, bank: bankOf(a), confirmed_mule: !!d.confirmed_mules[a] }));
  return { ...ring, cases, accounts: accountList };
}

export function listRings() {
  return Object.values(db().rings).map((r) => ({ ring_id: r.ring_id, status: r.status, case_ids: r.case_ids }));
}

// ---------- restitution ----------
export function computePool(frozen_account, frozen_amount, claims = null) {
  const d = db();
  let list = claims;
  if (!list) {
    list = [];
    for (const c of Object.values(d.cases)) {
      if (c.consent?.trace !== true || !c.trail) continue;
      const into = (c.trail.edges || []).filter((e) => e.to === frozen_account).reduce((s, e) => s + e.amount, 0);
      if (into > 0) list.push({ case_id: c.case_id, traced_amount: into, loss: c.amount_lost });
    }
  } else {
    list = list.filter((cl) => d.cases[cl?.case_id]?.consent?.trace === true);
  }
  return poolShares(frozen_amount, list);
}

export function updateClaim(case_id, status, amount = null, note = '') {
  const c = getCase(case_id);
  const d = db();
  d.claims[case_id] = d.claims[case_id] || { case_id, history: [] };
  d.claims[case_id].status = status;
  d.claims[case_id].history.push({ at: new Date().toISOString(), status, amount, note });
  audit({ actor: 'agent', action: 'claim_status', case_id, status });
  save();
  return { case_id, victim: c.victim_display, ...d.claims[case_id] };
}

// ---------- irreversible actions (the tools that call these are approval-gated) ----------
export function sendFreezeRequest(p) {
  const d = db();
  const c = getCase(p.case_id);
  must(c.consent.share, 'consent_missing', 'The victim has not consented to sharing their case with a bank, or has withdrawn consent. Nothing was sent.');
  must(!isSink(p.account), 'invalid_account', 'A cash-out point cannot be frozen by a bank.');
  must(p.reason && p.evidence_summary, 'incomplete_request', 'A reason and an evidence summary are required.');
  const ref = nextId('FRZ');
  const rec = { ref, sent_at: new Date().toISOString(), case_id: p.case_id, account: p.account, bank: p.bank || bankOf(p.account), amount_at_risk: p.amount_at_risk ?? null, expected_recoverable: p.expected_recoverable ?? null, reason: p.reason, evidence_summary: p.evidence_summary, counter_evidence: p.counter_evidence || null, status: 'sent (simulated)' };
  d.freezes.push(rec);
  c.stage = 'freeze_sent';
  audit({ actor: 'agent', action: 'freeze_request_sent', case_id: p.case_id, account: p.account, ref });
  save();
  return rec;
}

export function fileComplaintPacket(case_id, packet) {
  const d = db();
  const c = getCase(case_id);
  must(c.consent.share, 'consent_missing', 'The victim has not consented to sharing their case, or has withdrawn consent. Nothing was filed.');
  const ref = nextId('PKT');
  d.packets.push({ ref, filed_at: new Date().toISOString(), case_id, packet, status: 'filed (simulated)' });
  c.stage = 'complaint_filed';
  audit({ actor: 'agent', action: 'complaint_packet_filed', case_id, ref });
  save();
  return { ref, case_id, status: 'filed (simulated)' };
}

export function notifyLinkedVictims(ring_id, message) {
  const d = db();
  const ring = d.rings[ring_id];
  must(ring, 'ring_not_found', `No ring ${ring_id}`);
  const sent = [];
  const skipped = [];
  for (const id of ring.case_ids) {
    const c = d.cases[id];
    if (!c.consent.link) {
      skipped.push({ case_id: id, reason: 'link consent withdrawn' });
      continue;
    }
    d.notifications.push({ at: new Date().toISOString(), ring_id, case_id: id, message });
    sent.push(id);
  }
  audit({ actor: 'agent', action: 'linked_victims_notified', ring_id, sent, skipped });
  save();
  return { ring_id, notified: sent, skipped };
}

export function confirmMule(account, evidence, ring_id = null) {
  const d = db();
  must(!isSink(account), 'invalid_account', 'A cash-out point is not an account.');
  must(evidence, 'incomplete_request', 'Evidence is required to confirm a mule account.');
  d.confirmed_mules[account] = { account, confirmed_at: new Date().toISOString(), ring_id, evidence };
  audit({ actor: 'agent', action: 'mule_confirmed', account, ring_id });
  save();
  return d.confirmed_mules[account];
}

// ---------- reads for the pages ----------
export function auditLog(case_id = null, limit = 100) {
  const list = db().audit.filter((a) => !case_id || a.case_id === case_id);
  return list.slice(-limit);
}

export function dashboardState() {
  const d = db();
  const rings = Object.values(d.rings).map((r) => {
    const edges = [];
    for (const id of r.case_ids) {
      const c = d.cases[id];
      if (c?.consent?.trace !== true) continue;
      for (const e of c.trail?.edges || []) edges.push({ ...e, case_id: id });
    }
    return { ...getRing(r.ring_id), edges };
  });
  return {
    cases: Object.values(d.cases).map((c) => {
      const allowTrace = c.consent?.trace === true;
      return {
        ...compact(c),
        victim_account: c.victim_account,
        assisted: c.assisted,
        verified: allowTrace ? c.verified : null,
        top_account: allowTrace ? (c.scores?.ranking?.[0]?.account || null) : null,
        expected_recoverable: allowTrace ? (c.scores?.total_expected_recoverable ?? null) : null,
      };
    }),
    submissions_pending: Object.values(d.submissions).filter((s) => s.status === 'pending').length,
    rings,
    freezes: d.freezes,
    packets: d.packets.map((p) => ({ ref: p.ref, case_id: p.case_id, filed_at: p.filed_at, status: p.status })),
    notifications: d.notifications,
    claims: Object.values(d.claims),
    confirmed_mules: Object.values(d.confirmed_mules),
    audit: d.audit.slice(-60),
  };
}

export function victimView(case_id) {
  const c = getCase(case_id);
  return {
    case_id: c.case_id,
    stage: c.stage,
    needs: c.needs,
    needs_message: c.needs_message || null,
    consent: c.consent,
    assisted: c.assisted,
    freeze_requests: db().freezes.filter((f) => f.case_id === case_id).map((f) => ({ ref: f.ref, status: f.status, sent_at: f.sent_at })),
    claim: db().claims[case_id] || null,
    linked_to_other_cases: !!c.ring_id,
  };
}
