// Business logic for cases, rings, consent, freeze requests and restitution.
// The MCP tools and the HTTP pages both call these functions, so the rules live in one place.
import { db, save, nextId, audit } from './store.mjs';
import { similarity, SCRIPT_LINK_THRESHOLD } from './similarity.mjs';
import { poolShares } from './restitution.mjs';
import { isSink, bankOf } from './ledger.mjs';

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

const compact = (c) => ({ case_id: c.case_id, victim_display: c.victim_display, amount_lost: c.amount_lost, language: c.language, stage: c.stage, ring_id: c.ring_id, consent: c.consent, needs: c.needs });

// ---------- submissions ----------
export function addSubmission(input) {
  const d = db();
  const id = nextId('SUB-WEB');
  d.submissions[id] = {
    submission_id: id,
    victim_display: String(input.victim_display || 'Anonymous').slice(0, 80),
    victim_account: input.victim_account ? String(input.victim_account).slice(0, 80) : null,
    amount_lost: Number(input.amount_lost) || null,
    first_payment_utr: input.first_payment_utr ? String(input.first_payment_utr).slice(0, 30) : null,
    language: input.language || 'en',
    reported_time: input.reported_time || null,
    scam_text: String(input.scam_text || '').slice(0, 4000),
    scammer_phones: (input.scammer_phones || []).slice(0, 5),
    urls: (input.urls || []).slice(0, 5),
    apk: input.apk || null,
    consent: { trace: !!input.consent?.trace, share: !!input.consent?.share, link: !!input.consent?.link },
    assisted: !!input.assisted,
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
    first_payment_utr: s.first_payment_utr,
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

const ALLOWED_FIELDS = new Set(['scam_text_en', 'scammer_phones', 'urls', 'apk', 'first_payment_utr', 'victim_account', 'amount_lost', 'extraction_confidence', 'note']);
export function updateCaseFields(case_id, fields) {
  const c = getCase(case_id);
  for (const [k, v] of Object.entries(fields)) {
    must(ALLOWED_FIELDS.has(k), 'field_not_allowed', `Field ${k} cannot be changed here`);
    if (k === 'note') c.notes.push({ at: new Date().toISOString(), text: String(v) });
    else c[k] = v;
  }
  if (c.stage === 'received') c.stage = 'extracted';
  audit({ actor: 'agent', action: 'case_fields_updated', case_id, keys: Object.keys(fields) });
  save();
  return c;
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
  c.trail = trail;
  c.scores = scores;
  c.verified = !!verified;
  c.needs = [];
  c.stage = 'traced';
  audit({ actor: 'agent', action: 'trail_recorded', case_id, verified: !!verified });
  save();
  return compact(c);
}

export const trailAccounts = (c) => {
  const set = new Set();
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
  if (scope === 'trace' && !value) c.stage = 'paused_consent_withdrawn';
  audit({ actor, action: 'consent_changed', case_id, scope, value: !!value, note });
  save();
  return { case_id, consent: c.consent, note };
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
      if (!c.trail) continue;
      const into = (c.trail.edges || []).filter((e) => e.to === frozen_account).reduce((s, e) => s + e.amount, 0);
      if (into > 0) list.push({ case_id: c.case_id, traced_amount: into, loss: c.amount_lost });
    }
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
    for (const id of r.case_ids) for (const e of d.cases[id].trail?.edges || []) edges.push({ ...e, case_id: id });
    return { ...getRing(r.ring_id), edges };
  });
  return {
    cases: Object.values(d.cases).map((c) => ({ ...compact(c), victim_account: c.victim_account, assisted: c.assisted, verified: c.verified, top_account: c.scores?.ranking?.[0]?.account || null, expected_recoverable: c.scores?.total_expected_recoverable ?? null })),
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
