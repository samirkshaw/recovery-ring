---
name: evidence-extraction
description: Read a victim's report (any language, possibly a screenshot description or voice transcript) and pull out the facts needed to trace the money. Use at the start of every case.
---
# Evidence extraction

Goal: turn one messy report into structured fields. Never invent a field.

1. Call `get_submission` for the report.
2. Extract: `scam_text_en` (faithful English translation, keep names and numbers), `scammer_phones`, `urls`, `apk` (app or file name), `extraction_confidence`. (`victim_account` and `amount_lost` come from the victim's submission and cannot be overwritten via `update_case_fields`.)
3. Give `extraction_confidence` as low, medium or high. Use low when any key field was read from a blurry or partial source.
4. `create_case` opens the case with `first_payment_utr: null`. If the submission included a transaction ID, verify it with `find_transaction` (`{ case_id, utr }`) and confirm it with `confirm_origin_payment` (`{ case_id, utr }`). If the transaction ID is missing, call `get_account_transactions` with `{ case_id, account: victim_account, direction: "out" }` and match the amount and the time in the story. Say which transaction you matched and why. If more than one fits, do not choose. Ask the victim. Once verified, confirm it with `confirm_origin_payment` (`{ case_id, utr }`).
5. If a needed field is still missing (such as a mistyped `victim_account` or unclear `amount_lost`), call `request_missing_info` with a short, kind message in the victim's language. The case then waits for the victim. Do not continue to tracing.
6. Save extracted notes and scam metadata with `update_case_fields` (`scam_text_en`, `scammer_phones`, `urls`, `apk`, `extraction_confidence`, `note`).

Rules
- Amounts and IDs are copied exactly. If a digit is unclear, write it as unclear and ask.
- Assisted cases (a helper filled the form): treat the victim's own words as the source and mention the helper only as the filer.
- Unknown stays Unknown.
