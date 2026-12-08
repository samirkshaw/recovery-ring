import { CaseError } from '../lib/cases.mjs';
import { flushStore } from '../lib/store.mjs';

export const ok = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 1) }] });
export const fail = (code, message) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: code, message }) }] });

// Wraps a tool handler so business-rule errors come back as clear tool errors, not crashes.
export const safe = (fn) => async (args) => {
  try {
    const result = await fn(args);
    await flushStore();
    return ok(result);
  } catch (e) {
    if (e instanceof CaseError) return fail(e.code, e.message);
    console.error(e);
    return fail('internal_error', 'Something went wrong inside the tool server.');
  }
};

export const READ_ONLY = { readOnlyHint: true };
// These tools cannot be undone or affect other people. TrueForge pauses before them for approval.
export const IRREVERSIBLE = { readOnlyHint: false, destructiveHint: true };
