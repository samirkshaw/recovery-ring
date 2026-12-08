// Generates a synthetic UPI ledger, victim submissions and a ground-truth file.
// Everything here is fake: names, handles, banks, phone numbers and URLs.
// Run: node src/data/generate.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mulberry32 } from '../lib/rng.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, '../../data');

export const MIN = 60000;
export const T0 = Date.parse('2026-12-01T00:00:00+05:30');
export const NOW = Date.parse('2026-12-03T16:00:00+05:30');
const at = (iso) => Date.parse(iso);
// All times are written in Indian Standard Time so they are easy to read.
export const ist = (t) => new Date(Math.round(t / 1000) * 1000 + 330 * 60000).toISOString().slice(0, 19) + '+05:30';

export function generate(seed = 20261208) {
  const rng = mulberry32(seed);
  const rnd = () => rng();
  const ri = (a, b) => Math.floor(a + rnd() * (b - a + 1));
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

  const txs = [];
  const usedIds = new Set();
  const origins = {}; // hidden truth: tx id -> id of the victim payment it carries
  const accounts = {};

  const newId = () => {
    let id;
    do id = String(ri(400000000000, 699999999999));
    while (usedIds.has(id));
    usedIds.add(id);
    return id;
  };
  const bankOf = (acct) => (acct.startsWith('CASHOUT:') ? 'cash' : acct.split('@')[1]);
  const reg = (acct, display, type) => {
    if (!accounts[acct]) accounts[acct] = { bank: bankOf(acct), display, type };
  };
  const emit = (from, to, amount, t, memo, origin) => {
    const id = newId();
    txs.push({ id, time: ist(t), from, to, amount, channel: 'UPI', memo });
    if (origin) origins[id] = origin;
    return id;
  };

  // ---------- ordinary accounts and noise ----------
  const first = ['asha', 'ravi', 'meena', 'sanjay', 'pooja', 'kiran', 'arun', 'lata', 'vikram', 'rina', 'joy', 'tapan', 'mitali', 'subir', 'payel', 'rahul', 'sima', 'dev', 'anil', 'nita', 'ishan', 'tara', 'omar', 'kabir', 'zoya', 'nikhil', 'sudha', 'prem', 'rekha', 'ajay'];
  const banks = ['alphabank', 'betabank', 'gammabank'];
  const ordinary = [];
  const seen = new Set();
  while (ordinary.length < 60) {
    const a = `${pick(first)}${ri(10, 99)}@${pick(banks)}`;
    if (seen.has(a)) continue;
    seen.add(a);
    ordinary.push(a);
    reg(a, `${a.split('@')[0]} (synthetic)`, 'person');
  }
  for (let i = 0; i < 320; i++) {
    const from = pick(ordinary);
    let to = pick(ordinary);
    while (to === from) to = pick(ordinary);
    emit(from, to, Math.round(ri(50, 3000) / 10) * 10, T0 + ri(0, NOW - T0 - 1) , 'p2p', null);
  }

  // ---------- legitimate look-alike merchants ----------
  const merchants = [
    { acct: 'sharma.tea@alphabank', display: 'Sharma Tea Stall (synthetic)', payers: 45, lo: 20, hi: 120, sweepTo: 'mahajan.wholesale@betabank', sweepName: 'Mahajan Wholesale (synthetic)' },
    { acct: 'campus.canteen@gammabank', display: 'Campus Canteen (synthetic)', payers: 32, lo: 40, hi: 180, sweepTo: 'fresh.supplies@alphabank', sweepName: 'Fresh Supplies (synthetic)' },
  ];
  for (const m of merchants) {
    reg(m.acct, m.display, 'merchant');
    reg(m.sweepTo, m.sweepName, 'merchant');
    const perDay = {};
    for (let i = 0; i < m.payers; i++) {
      const day = ri(0, 2);
      const t = T0 + day * 24 * 60 * MIN + ri(8 * 60, 20 * 60) * MIN;
      if (t > NOW - 3 * 60 * MIN) continue;
      const amt = Math.round(ri(m.lo, m.hi) / 5) * 5;
      emit(pick(ordinary), m.acct, amt, t, 'shop payment', null);
      perDay[day] = (perDay[day] || 0) + amt;
    }
    for (const [day, total] of Object.entries(perDay)) {
      const t = T0 + Number(day) * 24 * 60 * MIN + 21 * 60 * MIN;
      if (t < NOW) emit(m.acct, m.sweepTo, Math.round(total * 0.95), t, 'daily settlement', null);
    }
  }

  // ---------- fraud rings ----------
  const SINK = (n) => `CASHOUT:${n}`;
  const rings = {
    R1: {
      name: 'Fake KYC-expiry call ring',
      c1a: 'rk.services@betabank',
      c1b: 'rk.services2@gammabank',
      l1a: 'mohan.traders@alphabank',
      l1b: 'neha.exports@betabank',
      x1: 'quickpay.hub@gammabank',
      sink: SINK('ATM-KOL-04'),
    },
    R2: {
      name: 'Fake electricity-bill APK ring',
      c2a: 'bijli.support@alphabank',
      l2a: 'ramesh.logistics@gammabank',
      x2: 'fastcash.point@betabank',
      sink: SINK('WALLET-77'),
    },
    R3: {
      name: 'Lone collector (script look-alike of R1)',
      c3a: 'manoj.stores@gammabank',
      l3a: 'sunil.tradelink@alphabank',
      sink: SINK('ATM-HWH-09'),
    },
  };
  for (const [k, v] of Object.entries(rings)) {
    for (const [f, a] of Object.entries(v)) if (typeof a === 'string' && a.includes('@')) reg(a, `${a.split('@')[0]} (synthetic)`, 'mule');
    reg(v.sink, v.sink, 'sink');
  }

  // stages: each stage is the set of accounts holding the money at that step.
  const stagesR1 = (c) => [
    { accts: [{ a: c, f: 1 }], retain: 0.02 },
    { accts: [{ a: rings.R1.l1a, f: 0.6 }, { a: rings.R1.l1b, f: 0.4 }], retain: 0.04 },
    { accts: [{ a: rings.R1.x1, f: 1 }], retain: 0.08 },
    { accts: [{ a: rings.R1.sink, f: 1 }], final: true },
  ];
  const stagesR2 = [
    { accts: [{ a: rings.R2.c2a, f: 1 }], retain: 0.02 },
    { accts: [{ a: rings.R2.l2a, f: 1 }], retain: 0.04 },
    { accts: [{ a: rings.R2.x2, f: 1 }], retain: 0.06 },
    { accts: [{ a: rings.R2.sink, f: 1 }], final: true },
  ];
  const stagesR3 = [
    { accts: [{ a: rings.R3.c3a, f: 1 }], retain: 0.02 },
    { accts: [{ a: rings.R3.l3a, f: 1 }], retain: 0.05 },
    { accts: [{ a: rings.R3.sink, f: 1 }], final: true },
  ];

  function pass(origin, amount, t, acct, i, stages, holds) {
    const stage = stages[i];
    if (stage.final) return;
    const hold = holds[i];
    if (hold == null) return; // the money is still sitting here
    const tOut = t + (hold + ri(0, 3)) * MIN;
    if (tOut > NOW) return;
    const moveAmt = Math.round(amount * (1 - stage.retain));
    const next = stages[i + 1];
    for (const target of next.accts) {
      const part = Math.round(moveAmt * target.f);
      emit(acct, target.a, part, tOut, 'transfer', origin);
      pass(origin, part, tOut, target.a, i + 1, stages, holds);
    }
  }

  const victims = [];
  function victim(spec) {
    reg(spec.account, `${spec.display}`, 'victim');
    const first = spec.stages[0].accts[0].a;
    const t = at(spec.time);
    const id = emit(spec.account, first, spec.amount, t, spec.memo || 'upi payment', 'self');
    origins[id] = id;
    pass(id, spec.amount, t, first, 0, spec.stages, spec.holds);
    victims.push({ ...spec, utr: id });
    return id;
  }

  victim({ ref: 'V1', ring: 'R1', display: 'Anita Das (synthetic)', account: 'victim.anita@alphabank', amount: 48000, time: '2026-12-02T09:10:00+05:30', stages: stagesR1(rings.R1.c1a), holds: [18, 75, 300] });
  victim({ ref: 'V2', ring: 'R1', display: 'Bikash Roy (synthetic)', account: 'victim.bikash@betabank', amount: 27500, time: '2026-12-03T10:40:00+05:30', stages: stagesR1(rings.R1.c1a), holds: [22, 80, null] });
  victim({ ref: 'V3', ring: 'R1', display: 'Chitra Sen (synthetic)', account: 'victim.chitra@gammabank', amount: 62000, time: '2026-12-03T14:50:00+05:30', stages: stagesR1(rings.R1.c1b), holds: [15, null, null] });
  victim({ ref: 'V4', ring: 'R2', display: 'Dipak Pal (synthetic)', account: 'victim.dipak@betabank', amount: 9800, time: '2026-12-03T11:20:00+05:30', stages: stagesR2, holds: [30, 95, null] });
  victim({ ref: 'V5', ring: 'R2', display: 'Esha Ghosh (synthetic)', account: 'victim.esha@alphabank', amount: 14200, time: '2026-12-03T13:05:00+05:30', stages: stagesR2, holds: [25, null, null] });
  victim({ ref: 'V6', ring: 'R3', display: 'Farida Khan (synthetic)', account: 'victim.farida@betabank', amount: 21000, time: '2026-12-03T15:20:00+05:30', stages: stagesR3, holds: [20, null] });

  victim({ ref: 'V8', ring: 'R2', display: 'Hari Sahu (synthetic)', account: 'victim.hari@gammabank', amount: 7400, time: '2026-12-03T14:10:00+05:30', stages: stagesR2, holds: [null] });

  // V7 is a trap: the payment really went to a legitimate merchant (mistyped UPI ID).
  reg('victim.gopal@alphabank', 'Gopal Mitra (synthetic)', 'victim');
  const v7 = emit('victim.gopal@alphabank', 'sharma.tea@alphabank', 2500, at('2026-12-03T12:00:00+05:30'), 'upi payment', 'self');
  origins[v7] = v7;
  victims.push({ ref: 'V7', ring: null, display: 'Gopal Mitra (synthetic)', account: 'victim.gopal@alphabank', amount: 2500, utr: v7 });

  // V9 mistyped their own account handle, so nothing in the ledger matches them.
  victims.push({ ref: 'V9', ring: null, display: 'Indrani Bose (synthetic)', account: 'victim.indrani@gammabnk', amount: 5000, utr: null });

  txs.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.id < b.id ? -1 : 1));

  // ---------- ground truth, used only to evaluate the agent, never exposed by a tool ----------
  const bal = {};
  for (const t of txs) {
    if (accounts[t.to]?.type === 'mule' || accounts[t.to]?.type === 'sink') bal[t.to] = (bal[t.to] || 0) + t.amount;
    if (accounts[t.from]?.type === 'mule') bal[t.from] = (bal[t.from] || 0) - t.amount;
  }
  const truth = { as_of: ist(NOW), mule_balances: bal, origins, rings: Object.fromEntries(Object.entries(rings).map(([k, v]) => [k, { name: v.name, victims: victims.filter((x) => x.ring === k).map((x) => x.ref) }])) };

  // ---------- victim submissions (what a victim types into the form) ----------
  const consentAll = { trace: true, share: true, link: true };
  const byRef = Object.fromEntries(victims.map((v) => [v.ref, v]));
  const sub = (n, ref, extra) => ({
    submission_id: `SUB-00${n}`,
    victim_ref: ref,
    victim_display: byRef[ref].display,
    victim_account: byRef[ref].account,
    amount_lost: byRef[ref].amount,
    first_payment_utr: byRef[ref].utr,
    consent: consentAll,
    assisted: false,
    status: 'pending',
    ...extra,
  });
  const submissions = [
    sub(1, 'V1', {
      language: 'bn',
      reported_time: '2026-12-02T09:10:00+05:30',
      scam_text: 'আপনার ব্যাংক KYC আজ রাতেই মেয়াদ শেষ হবে। অ্যাকাউন্ট বন্ধ হওয়া এড়াতে এখনই এই নম্বরে কল করুন এবং আপনার OTP বলুন। দেরি করলে অ্যাকাউন্ট ব্লক হবে।',
      scammer_phones: ['+91-90000-11122'],
      urls: [],
      apk: null,
    }),
    sub(2, 'V2', {
      language: 'hi',
      reported_time: '2026-12-03T10:40:00+05:30',
      scam_text: 'आपका बैंक KYC आज रात समाप्त हो जाएगा। खाता बंद होने से बचाने के लिए तुरंत इस नंबर पर कॉल करें और OTP बताएं। देर करने पर खाता ब्लॉक हो जाएगा।',
      scammer_phones: ['+91-90000-11122'],
      urls: [],
      apk: null,
    }),
    sub(3, 'V3', {
      language: 'en',
      reported_time: '2026-12-03T14:50:00+05:30',
      scam_text: 'Dear customer, your bank KYC will expire tonight. Call this number immediately and share the OTP to avoid your account being blocked.',
      scammer_phones: ['+91-90000-11122'],
      urls: [],
      apk: null,
    }),
    sub(4, 'V4', {
      language: 'en',
      reported_time: '2026-12-03T11:20:00+05:30',
      scam_text: 'Your electricity connection will be cut tonight because of an unpaid bill. Install the Bijli Update app from this link to pay now and avoid disconnection.',
      scammer_phones: ['+91-90000-22201'],
      urls: ['https://bijli-update.example/pay'],
      apk: 'com.billpay.update',
    }),
    sub(5, 'V5', {
      language: 'en',
      reported_time: '2026-12-03T13:05:00+05:30',
      scam_text: 'Electricity department notice: power will be disconnected today for pending bill. Download the Bijli Update app using the link and pay the amount immediately.',
      scammer_phones: ['+91-90000-22202'],
      urls: ['https://bijli-update.example/pay'],
      apk: 'com.billpay.update',
    }),
    sub(6, 'V6', {
      language: 'en',
      reported_time: '2026-12-03T15:20:00+05:30',
      scam_text: 'Your account KYC is expiring today. To stop your account from getting blocked, please call us right now and tell the OTP we send you.',
      scammer_phones: ['+91-90000-33301'],
      urls: [],
      apk: null,
    }),
    sub(7, 'V7', {
      language: 'en',
      reported_time: '2026-12-03T12:00:00+05:30',
      scam_text: 'A caller said I must pay a Rs 2500 courier clearance fee. I sent it to the UPI ID he gave me, but I may have typed it wrongly.',
      scammer_phones: ['+91-90000-44401'],
      urls: [],
      apk: null,
    }),
    sub(8, 'V8', {
      language: 'en',
      reported_time: '2026-12-03T14:10:00+05:30',
      first_payment_utr: null,
      scam_text: 'Your electricity bill is overdue and the supply will be stopped today. Use the Bijli Update app link to clear the amount quickly.',
      scammer_phones: ['+91-90000-22203'],
      urls: ['https://bijli-update.example/pay'],
      apk: 'com.billpay.update',
    }),
    sub(9, 'V9', {
      language: 'bn',
      assisted: true,
      reported_time: '2026-12-03T15:00:00+05:30',
      first_payment_utr: null,
      scam_text: 'কেউ ফোন করে বলল লটারি জিতেছি, ট্যাক্স বাবদ ৫০০০ টাকা পাঠাতে হবে। আমি পাঠিয়েছি কিন্তু আর যোগাযোগ করা যাচ্ছে না।',
      scammer_phones: [],
      urls: [],
      apk: null,
    }),
  ];

  return { ledger: { as_of: ist(NOW), note: 'All data is synthetic.', accounts, transactions: txs }, truth, submissions, victims };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ledger, truth, submissions } = generate();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'ledger.json'), JSON.stringify(ledger, null, 1));
  fs.writeFileSync(path.join(outDir, 'truth.json'), JSON.stringify(truth, null, 1));
  fs.writeFileSync(path.join(outDir, 'submissions.json'), JSON.stringify(submissions, null, 1));
  console.log(`Wrote ${ledger.transactions.length} transactions, ${Object.keys(ledger.accounts).length} accounts, ${submissions.length} submissions to ${outDir}`);
}
