---
name: freeze-request-format
description: Draft and send a freeze request for one account, with the evidence, the amount at risk and any counter-evidence. Use only after the officer sees the ranked list.
---
# Freeze request

Before calling `send_freeze_request` (officer approval is required) write, in plain text in the chat:
- Intended account, bank, and the case IDs involved.
- Amount at risk and expected recoverable (from the score).
- Reason in two sentences, based only on ledger facts and the victim's report.
- Counter-evidence: anything that suggests the account holder may be innocent (for example money mostly arriving from unrelated sources). If there is none, write "none found". Do not leave this out.

Then call the tool with the same account that you showed. If the officer denies, ask for the reason from the chat and do not retry the same request.

Rules: needs victim `share` consent; sinks (`CASHOUT:`) cannot be frozen; one request per account and case.
