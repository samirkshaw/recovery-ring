// Generates the public synthetic demo UPI ledger and victim submissions.
// Everything here is synthetic demonstration data; no evaluation ground-truth file is emitted.
// Run: node src/data/generateDemo.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mulberry32 } from '../lib/rng.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, '../../data/demo');

export const MIN = 60000;
export const T0 = Date.parse('2026-10-10T00:00:00+05:30');
export const NOW = Date.parse('2026-10-12T16:00:00+05:30');
const at = (iso) => Date.parse(iso);
export const ist = (t) => new Date(Math.round(t / 1000) * 1000 + 330 * 60000).toISOString().slice(0, 19) + '+05:30';

export function generateDemo(seed = 20260915) {
  const rng = mulberry32(seed);
  const rnd = () => rng();
  const ri = (a, b) => Math.floor(a + rnd() * (b - a + 1));
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

  const txs = [];
  const usedIds = new Set();
  const accounts = {};

  const newId = () => {
    let id;
    do id = String(ri(700000000000, 999999999999));
    while (usedIds.has(id));
    usedIds.add(id);
    return id;
  };
  const bankOf = (acct) => (acct.startsWith('CASHOUT:') ? 'cash' : acct.split('@')[1]);
  const reg = (acct, display) => {
    if (!accounts[acct]) accounts[acct] = { bank: bankOf(acct), display };
  };
  const emit = (from, to, amount, t, memo) => {
    const id = newId();
    txs.push({ id, time: ist(t), from, to, amount, channel: 'UPI', memo });
    return id;
  };

  // ---------- ordinary accounts and background P2P noise ----------
  const first = ['aarav', 'bhavna', 'charu', 'deepak', 'elena', 'farhan', 'gauri', 'harsh', 'ira', 'jatin', 'kavya', 'lokesh', 'mahek', 'navin', 'ojas', 'padmini', 'qasim', 'rohan', 'sakshi', 'tanmay', 'uma', 'varun', 'wriddhi', 'yash', 'zara', 'aditi', 'chirag', 'divya', 'gaurav', 'hema'];
  const banks = ['eastbank', 'westbank', 'northbank'];
  const ordinary = [];
  const seen = new Set();
  while (ordinary.length < 55) {
    const a = `${pick(first)}${ri(10, 99)}@${pick(banks)}`;
    if (seen.has(a)) continue;
    seen.add(a);
    ordinary.push(a);
    reg(a, `${a.split('@')[0]} (demo)`);
  }
  for (let i = 0; i < 310; i++) {
    const from = pick(ordinary);
    let to = pick(ordinary);
    while (to === from) to = pick(ordinary);
    emit(from, to, Math.round(ri(60, 2800) / 10) * 10, T0 + ri(0, NOW - T0 - 1), 'p2p');
  }

  // ---------- legitimate look-alike merchants ----------
  const merchants = [
    { acct: 'patel.kirana@eastbank', display: 'Patel Kirana Store (demo)', payers: 42, lo: 25, hi: 150, sweepTo: 'city.grocers@westbank', sweepName: 'City Grocers (demo)' },
    { acct: 'metro.bakery@northbank', display: 'Metro Bakery (demo)', payers: 30, lo: 45, hi: 190, sweepTo: 'sunrise.dairy@eastbank', sweepName: 'Sunrise Dairy (demo)' },
  ];
  for (const m of merchants) {
    reg(m.acct, m.display);
    reg(m.sweepTo, m.sweepName);
    const perDay = {};
    for (let i = 0; i < m.payers; i++) {
      const day = ri(0, 2);
      const t = T0 + day * 24 * 60 * MIN + ri(8 * 60, 20 * 60) * MIN;
      if (t > NOW - 3 * 60 * MIN) continue;
      const amt = Math.round(ri(m.lo, m.hi) / 5) * 5;
      emit(pick(ordinary), m.acct, amt, t, 'shop payment');
      perDay[day] = (perDay[day] || 0) + amt;
    }
    for (const [day, total] of Object.entries(perDay)) {
      const t = T0 + Number(day) * 24 * 60 * MIN + 21 * 60 * MIN;
      if (t < NOW) emit(m.acct, m.sweepTo, Math.round(total * 0.94), t, 'daily settlement');
    }
  }

  // ---------- synthetic demo scam rings (without mule role tags) ----------
  const SINK = (n) => `CASHOUT:${n}`;
  const rings = {
    A: {
      c1a: 'fastag.desk@westbank',
      c1b: 'fastag.help2@northbank',
      l1a: 'apex.enterprises@eastbank',
      l1b: 'zenith.supplies@westbank',
      x1: 'metro.remit@northbank',
      sink: SINK('ATM-DEL-12'),
    },
    B: {
      c2a: 'parcel.pay@eastbank',
      l2a: 'horizon.cargo@northbank',
      x2: 'swift.payout@westbank',
      sink: SINK('WALLET-42'),
    },
    C: {
      c3a: 'toll.agency@northbank',
      l3a: 'kiran.ventures@eastbank',
      sink: SINK('ATM-MUM-08'),
    },
  };
  for (const v of Object.values(rings)) {
    for (const a of Object.values(v)) {
      if (typeof a === 'string' && a.includes('@')) reg(a, `${a.split('@')[0]} (demo)`);
    }
    reg(v.sink, v.sink);
  }

  const stagesA = (c) => [
    { accts: [{ a: c, f: 1 }], retain: 0.02 },
    { accts: [{ a: rings.A.l1a, f: 0.6 }, { a: rings.A.l1b, f: 0.4 }], retain: 0.04 },
    { accts: [{ a: rings.A.x1, f: 1 }], retain: 0.08 },
    { accts: [{ a: rings.A.sink, f: 1 }], final: true },
  ];
  const stagesB = [
    { accts: [{ a: rings.B.c2a, f: 1 }], retain: 0.02 },
    { accts: [{ a: rings.B.l2a, f: 1 }], retain: 0.04 },
    { accts: [{ a: rings.B.x2, f: 1 }], retain: 0.06 },
    { accts: [{ a: rings.B.sink, f: 1 }], final: true },
  ];
  const stagesC = [
    { accts: [{ a: rings.C.c3a, f: 1 }], retain: 0.02 },
    { accts: [{ a: rings.C.l3a, f: 1 }], retain: 0.05 },
    { accts: [{ a: rings.C.sink, f: 1 }], final: true },
  ];

  function pass(amount, t, acct, i, stages, holds) {
    const stage = stages[i];
    if (stage.final) return;
    const hold = holds[i];
    if (hold == null) return;
    const tOut = t + (hold + ri(0, 3)) * MIN;
    if (tOut > NOW) return;
    const moveAmt = Math.round(amount * (1 - stage.retain));
    const next = stages[i + 1];
    for (const target of next.accts) {
      const part = Math.round(moveAmt * target.f);
      emit(acct, target.a, part, tOut, 'transfer');
      pass(part, tOut, target.a, i + 1, stages, holds);
    }
  }

  const reporters = [];
  function reporter(spec) {
    reg(spec.account, spec.display);
    const firstAcct = spec.stages[0].accts[0].a;
    const t = at(spec.time);
    const id = emit(spec.account, firstAcct, spec.amount, t, spec.memo || 'upi payment');
    pass(spec.amount, t, firstAcct, 0, spec.stages, spec.holds);
    reporters.push({ ...spec, utr: id });
    return id;
  }

  reporter({ key: 'D1', display: 'Nandini Roy (demo)', account: 'victim.nandini@eastbank', amount: 36000, time: '2026-10-11T09:10:00+05:30', stages: stagesA(rings.A.c1a), holds: [20, 70, 280] });
  reporter({ key: 'D2', display: 'Rakesh Verma (demo)', account: 'victim.rakesh@westbank', amount: 22500, time: '2026-10-12T10:30:00+05:30', stages: stagesA(rings.A.c1a), holds: [25, 85, null] });
  reporter({ key: 'D3', display: 'Meera Nair (demo)', account: 'victim.meera@northbank', amount: 54000, time: '2026-10-12T14:40:00+05:30', stages: stagesA(rings.A.c1b), holds: [18, null, null] });
  reporter({ key: 'D4', display: 'Arjun Mehta (demo)', account: 'victim.arjun@westbank', amount: 8600, time: '2026-10-12T11:15:00+05:30', stages: stagesB, holds: [32, 90, null] });
  reporter({ key: 'D5', display: 'Kavita Joshi (demo)', account: 'victim.kavita@eastbank', amount: 12400, time: '2026-10-12T13:10:00+05:30', stages: stagesB, holds: [24, null, null] });
  reporter({ key: 'D6', display: 'Zainab Ali (demo)', account: 'victim.zainab@westbank', amount: 19500, time: '2026-10-12T15:15:00+05:30', stages: stagesC, holds: [22, null] });
  reporter({ key: 'D8', display: 'Suresh Iyer (demo)', account: 'victim.suresh@northbank', amount: 6800, time: '2026-10-12T14:05:00+05:30', stages: stagesB, holds: [null] });

  // Mistyped payment that landed on a legitimate merchant
  reg('victim.prakash@eastbank', 'Prakash Das (demo)');
  const d7 = emit('victim.prakash@eastbank', 'patel.kirana@eastbank', 1800, at('2026-10-12T12:00:00+05:30'), 'upi payment');
  reporters.push({ key: 'D7', display: 'Prakash Das (demo)', account: 'victim.prakash@eastbank', amount: 1800, utr: d7 });

  // Mistyped own UPI handle so no ledger match exists
  reporters.push({ key: 'D9', display: 'Swapna Sen (demo)', account: 'victim.swapna@northbnk', amount: 4200, utr: null });

  txs.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.id < b.id ? -1 : 1));

  const consentAll = { trace: true, share: true, link: true };
  const byKey = Object.fromEntries(reporters.map((r) => [r.key, r]));
  const sub = (n, key, extra) => ({
    submission_id: `SUB-00${n}`,
    victim_display: byKey[key].display,
    victim_account: byKey[key].account,
    amount_lost: byKey[key].amount,
    first_payment_utr: byKey[key].utr,
    consent: consentAll,
    assisted: false,
    status: 'pending',
    ...extra,
  });

  const submissions = [
    sub(1, 'D1', {
      language: 'bn',
      reported_time: '2026-10-11T09:10:00+05:30',
      scam_text: 'আপনার ফাস্ট্যাগ প্রোফাইল আজ রাতেই বন্ধ হবে। জরিমানা এড়াতে এখনই এই নম্বরে কল করুন এবং ওটিপি বলুন, নইলে অ্যাকাউন্ট ব্লক হবে।',
      scammer_phones: ['+91-90001-10101'],
      urls: [],
      apk: null,
    }),
    sub(2, 'D2', {
      language: 'hi',
      reported_time: '2026-10-12T10:30:00+05:30',
      scam_text: 'आपका फास्टैग प्रोफाइल आज रात बंद हो जाएगा। जुर्माना से बचने के लिए तुरंत इस नंबर पर कॉल करें और ओटीपी बताएं, वरना खाता ब्लॉक होगा।',
      scammer_phones: ['+91-90001-10101'],
      urls: [],
      apk: null,
    }),
    sub(3, 'D3', {
      language: 'en',
      reported_time: '2026-10-12T14:40:00+05:30',
      scam_text: 'Dear driver, your FASTag toll profile will expire tonight. Call this helpline immediately and share the OTP to avoid your tag being blocked.',
      scammer_phones: ['+91-90001-10101'],
      urls: [],
      apk: null,
    }),
    sub(4, 'D4', {
      language: 'en',
      reported_time: '2026-10-12T11:15:00+05:30',
      scam_text: 'Your courier parcel is held at customs for an unpaid handling charge. Install the Parcel Clear app from this link and pay now to release delivery.',
      scammer_phones: ['+91-90001-20201'],
      urls: ['https://parcel-fee-demo.example/pay'],
      apk: 'com.parcel.clear.demo',
    }),
    sub(5, 'D5', {
      language: 'en',
      reported_time: '2026-10-12T13:10:00+05:30',
      scam_text: 'Delivery hub notice: parcel dispatch is paused today for customs charge. Download the Parcel Clear app using the link and pay immediately.',
      scammer_phones: ['+91-90001-20202'],
      urls: ['https://parcel-fee-demo.example/pay'],
      apk: 'com.parcel.clear.demo',
    }),
    sub(6, 'D6', {
      language: 'en',
      reported_time: '2026-10-12T15:15:00+05:30',
      scam_text: 'Your toll tag profile is expiring today. To stop your tag from getting blocked, please call us right now and share the OTP we send you.',
      scammer_phones: ['+91-90001-30301'],
      urls: [],
      apk: null,
    }),
    sub(7, 'D7', {
      language: 'en',
      reported_time: '2026-10-12T12:00:00+05:30',
      scam_text: 'A caller said I must pay a Rs 1800 registration verification fee. I sent it to the UPI ID he gave me, but I may have typed it wrongly.',
      scammer_phones: ['+91-90001-40401'],
      urls: [],
      apk: null,
    }),
    sub(8, 'D8', {
      language: 'en',
      reported_time: '2026-10-12T14:05:00+05:30',
      first_payment_utr: null,
      scam_text: 'Your courier parcel charge is overdue and return will start today. Use the Parcel Clear app link to clear the fee quickly.',
      scammer_phones: ['+91-90001-20203'],
      urls: ['https://parcel-fee-demo.example/pay'],
      apk: 'com.parcel.clear.demo',
    }),
    sub(9, 'D9', {
      language: 'bn',
      assisted: true,
      reported_time: '2026-10-12T15:00:00+05:30',
      first_payment_utr: null,
      scam_text: 'কেউ ফোন করে বলল পুরস্কার জিতেছি, প্রসেসিং ফি বাবদ ৪২০০ টাকা পাঠাতে হবে। আমি পাঠিয়েছি কিন্তু আর যোগাযোগ করা যাচ্ছে না।',
      scammer_phones: [],
      urls: [],
      apk: null,
    }),
  ];

  return {
    ledger: { as_of: ist(NOW), note: 'All data is synthetic public demo data.', accounts, transactions: txs },
    submissions,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ledger, submissions } = generateDemo();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'ledger.json'), JSON.stringify(ledger, null, 1));
  fs.writeFileSync(path.join(outDir, 'submissions.json'), JSON.stringify(submissions, null, 1));
  console.log(`Wrote ${ledger.transactions.length} transactions, ${Object.keys(ledger.accounts).length} accounts, ${submissions.length} submissions to ${outDir}`);
}
