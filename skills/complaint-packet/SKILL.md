---
name: complaint-packet
description: Assemble and file a complaint packet (summary, evidence, trail, requests made) for a case or a whole ring. Use after freeze requests are decided.
---
# Complaint packet

Content, in this order: case summary; victim loss; first transaction ID; the traced trail table; recoverability ranking; freeze requests sent and their status; linked cases (only those with link consent); open questions.

1. Write the packet text. Mark every statement from the ledger as such and every guess as an estimate.
2. Call `file_complaint_packet` (officer approval required). It needs share consent.
3. If the ring has other consenting victims, ask the officer before `notify_linked_victims`; that message is generic and never names another victim.
