// MCP server 2: the shared case store. Reads and bookkeeping tools run freely.
// The four irreversible tools carry destructiveHint so TrueForge pauses for human approval.
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as C from '../lib/cases.mjs';
import { safe, READ_ONLY, IRREVERSIBLE } from './util.mjs';

const consentNote = ' Fails if the victim has not consented or has withdrawn consent.';

export function buildCaseServer() {
  const server = new McpServer({ name: 'case-store', version: '1.0.0' });
  const reg = (name, description, inputSchema, annotations, fn) => {
    const cfg = { description, inputSchema };
    if (annotations) cfg.annotations = annotations;
    server.registerTool(name, cfg, safe(fn));
  };

  // ----- intake -----
  reg('list_submissions', 'List victim submissions waiting to be processed. Optionally filter by status (pending or picked).', { status: z.enum(['pending', 'picked']).optional() }, READ_ONLY, ({ status }) => C.listSubmissions(status || null));
  reg('get_submission', 'Read one victim submission in full: evidence text, scammer phone numbers, links, app name, language, whether it was submitted by a helper, and the consent choices.', { submission_id: z.string() }, READ_ONLY, ({ submission_id }) => C.getSubmission(submission_id));
  reg('create_case', 'Open a case from a submission. Fails if the victim did not consent to tracing.', { submission_id: z.string() }, null, ({ submission_id }) => C.createCase(submission_id));
  reg('get_case', 'Read one case in full.', { case_id: z.string() }, READ_ONLY, ({ case_id }) => C.getCaseView(case_id));
  reg('list_cases', 'List all cases with their stage, ring and consent.', {}, READ_ONLY, () => C.listCases());
  reg(
    'update_case_fields',
    'Save fields the Extractor found: scam_text_en (English translation of the scam message), scammer_phones, urls, apk, extraction_confidence, note. Only those fields are allowed.',
    { case_id: z.string(), fields: z.record(z.any()) },
    null,
    ({ case_id, fields }) => C.updateCaseFields(case_id, fields)
  );
  reg(
    'confirm_origin_payment',
    'Confirm and link a pre-UTR consenting case\'s first_payment_utr after verifying the ledger transaction matches victim_account, amount_lost, and reported_time.',
    { case_id: z.string(), utr: z.string() },
    null,
    ({ case_id, utr }) => C.confirmOriginPayment(case_id, utr)
  );
  reg('request_missing_info', 'Ask the victim for specific missing items (for example the transaction ID). The victim sees this on their status page. Never guess a missing value.', { case_id: z.string(), items: z.array(z.string()).min(1), message: z.string().describe('Short plain-language message for the victim') }, null, ({ case_id, items, message }) => C.requestMissingInfo(case_id, items, message));

  // ----- tracing results and linking -----
  reg('record_trail', 'Save the traced trail and the recoverability scores for a case. Set verified true when trail and scores come directly from server trace_funds and verify_recoverability.', { case_id: z.string(), trail: z.record(z.any()), scores: z.record(z.any()), verified: z.boolean() }, null, ({ case_id, trail, scores, verified }) => C.recordTrail(case_id, trail, scores, verified));
  reg('find_related_cases', 'Find other cases that share an account, phone number, link, app name or a similar scam script with this case. Strong = exact shared identifier. Weak = script similarity only, which needs officer review.' + consentNote, { case_id: z.string() }, READ_ONLY, ({ case_id }) => C.findRelated(case_id));
  reg('propose_ring', 'Group consenting cases into a suspected ring with the basis for it. Cases without link consent are skipped and reported.', { case_ids: z.array(z.string()).min(1), basis: z.string().describe('Which signals link them'), ring_id: z.string().optional() }, null, ({ case_ids, basis, ring_id }) => C.proposeRing(case_ids, basis, ring_id || null));
  reg('get_ring', 'Read a ring: its cases and the accounts seen across their trails.', { ring_id: z.string() }, READ_ONLY, ({ ring_id }) => C.getRing(ring_id));
  reg('list_rings', 'List all suspected rings.', {}, READ_ONLY, () => C.listRings());

  // ----- restitution -----
  reg('compute_pool_shares', 'If a bank freezes an amount in an account, work out each linked victim\'s fair share (pro-rata by the amount of their money that reached that account, capped at their loss). Leave claims empty to use the saved trails.', { frozen_account: z.string(), frozen_amount: z.number().positive(), claims: z.array(z.object({ case_id: z.string(), traced_amount: z.number(), loss: z.number().optional() })).optional() }, READ_ONLY, ({ frozen_account, frozen_amount, claims }) => C.computePool(frozen_account, frozen_amount, claims || null));
  reg('update_claim_status', 'Record the recovery stage of a victim\'s claim: frozen_pool_identified, court_order_pending, released, or closed.', { case_id: z.string(), status: z.enum(['frozen_pool_identified', 'court_order_pending', 'released', 'closed']), amount: z.number().optional(), note: z.string().optional() }, null, ({ case_id, status, amount, note }) => C.updateClaim(case_id, status, amount ?? null, note || ''));
  reg('get_audit_log', 'Read the audit log, optionally for one case.', { case_id: z.string().optional(), limit: z.number().int().min(1).max(200).optional() }, READ_ONLY, ({ case_id, limit }) => C.auditLog(case_id || null, limit || 100));

  // ----- irreversible actions: approval-gated -----
  reg(
    'send_freeze_request',
    'IRREVERSIBLE. Send a freeze request for one account to its bank. Always include the evidence summary and any counter-evidence. A human officer must approve before this runs.' + consentNote,
    { case_id: z.string(), account: z.string(), bank: z.string().optional(), amount_at_risk: z.number().optional(), expected_recoverable: z.number().optional(), reason: z.string(), evidence_summary: z.string(), counter_evidence: z.string().optional() },
    IRREVERSIBLE,
    (a) => C.sendFreezeRequest(a)
  );
  reg('file_complaint_packet', 'IRREVERSIBLE. File the complaint packet for a case. A human officer must approve before this runs.' + consentNote, { case_id: z.string(), packet: z.record(z.any()) }, IRREVERSIBLE, ({ case_id, packet }) => C.fileComplaintPacket(case_id, packet));
  reg('notify_linked_victims', 'IRREVERSIBLE. Tell the victims in a ring that their cases are linked. Victims who withdrew link consent are skipped. A human officer must approve before this runs.', { ring_id: z.string(), message: z.string() }, IRREVERSIBLE, ({ ring_id, message }) => C.notifyLinkedVictims(ring_id, message));
  reg('confirm_mule', 'IRREVERSIBLE. Record an account as a confirmed mule. Until this runs it stays only "suspected". A human officer must approve before this runs.', { account: z.string(), evidence: z.string(), ring_id: z.string().optional() }, IRREVERSIBLE, ({ account, evidence, ring_id }) => C.confirmMule(account, evidence, ring_id || null));

  return server;
}
