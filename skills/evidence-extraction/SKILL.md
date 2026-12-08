---
name: evidence-extraction
description: Read a victim's report (any language, possibly a screenshot description or voice transcript) and pull out the facts needed to trace the money. Use at the start of every case.
---
# Evidence extraction

Goal: turn one messy report into structured fields. Never invent a field.

1. Call `get_submission` for the report.
2. Extract: `scam_text_en` (faithful English translation, keep names and numbers), `scammer_phones`, `urls`, `apk` (app or file name), `first_payment_utr` (the transaction ID of the FIRST payment to the scammer), `victim_account`, `amount_lost`.
3. Give `extraction_confidence` as low, medium or high. Use low when any key field was read from a blurry or partial source.
4. If the transaction ID is missing, try to find it: call `get_account_transactions` for the victim's account and match the amount and the time in the story. Say which transaction you matched and why. If more than one fits, do not choose. Ask the victim.
5. If a needed field is still missing, call `request_missing_info` with a short, kind message in the victim's language. The case then waits for the victim. Do not continue to tracing.
6. Save what you found with `update_case_fields`.

Rules
- Amounts and IDs are copied exactly. If a digit is unclear, write it as unclear and ask.
- Assisted cases (a helper filled the form): treat the victim's own words as the source and mention the helper only as the filer.
- Unknown stays Unknown.
