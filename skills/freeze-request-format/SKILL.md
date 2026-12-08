---
name: freeze-request-format
description: Draft and send a freeze request for one account, with the evidence, the amount at risk and any counter-evidence. Use only after the officer sees the ranked list.
---
# Freeze request

Before calling `send_freeze_request` (officer approval is required) write, in plain text in the chat:
- Intended account, bank, and the case IDs involved.
- Amount at risk and expected recoverable (from the score).
- Reason in two sentences, based only on ledger facts and the victim's report.
- Counter-evidence: anything from `verify_recoverability`'s `counter_evidence` signals or the case record suggesting the account holder may be innocent (for example `merchant_like: true` with `many_unrelated_payers` and `small_typical_amounts`). Counter-evidence is not proof of innocence and never excludes an account automatically, but must always be reported. If there is none, write "none found". Do not leave this out.

Then call the tool with the same account that you showed. If the officer denies, ask for the reason from the chat and do not retry the same request.

Rules: needs victim `share` consent; sinks (`CASHOUT:`) cannot be frozen; one request per account and case.
