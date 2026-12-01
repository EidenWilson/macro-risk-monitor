/* Simulated bank statements for the expense tracker: the two examples on the page and the data for the sorting
   benchmark (benchmark.mjs). Every payment carries the category it really belongs to, so sorting can be measured.

   Two kinds of household, each twelve months to the end month:
   - employee: a nurse-like salary, rent, contracts, a Deutschlandticket, groceries, eating out, shopping, savings plan
   - freelancer: a designer who charges VAT, client invoices, tax prepayments, coworking, software, plus private life
   Shops are real chains (the rules know most of them) and local places the rules can't know, which only the
   visitor's corrections can teach. Amounts are drawn from log-normal sizes around typical German prices.

   node research/tracker/sample.mjs            writes the two examples into site/data/ (DKB and Sparkasse formats)
   import {simulate} from './sample.mjs'       for the benchmark: simulate(kind, seed, end) -> payments with truth */
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

export function rng(seed) {   // mulberry32
  let a = seed >>> 0;
  return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const pad = n => String(n).padStart(2, '0');
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const ymAdd = (y, m, k) => { const t = y * 12 + (m - 1) + k; return [Math.floor(t / 12), t % 12 + 1]; };
// shops: [payee, payment text maker, median amount, spread, truth]
const card = (who, city = 'Muenchen') => (d, r) => `${who.toUpperCase()}//${city.toUpperCase()}/DE ${d}T${pad(8 + Math.floor(r() * 12))}:${pad(Math.floor(r() * 60))}:${pad(Math.floor(r() * 60))} Debitk.${1 + Math.floor(r() * 30)} ${2028 + Math.floor(r() * 3)}-${pad(1 + Math.floor(r() * 12))}`;
const ref = r => String(Math.floor(1e9 + r() * 9e9));
const paypal = shop => (d, r) => `${ref(r)}${Math.floor(r() * 1e4)} PP.${Math.floor(1000 + r() * 9000)}.PP . ${shop}, Ihr Einkauf bei ${shop}`;

const SHOPS = {
  groceries: [
    ['REWE Markt GmbH', card('REWE SAGT DANKE. 41234567'), 27, .6, 5], ['LIDL DIENSTL. FIL. 4711', card('LIDL DIENSTL. FIL. 4711'), 22, .55, 3],
    ['ALDI SUED', card('ALDI SUED 0815'), 21, .55, 3], ['EDEKA Center Pfeiffer', card('EDEKA PFEIFFER'), 31, .6, 2],
    ['dm-drogerie markt', card('DM-DROGERIE M. 1234'), 14, .5, 2], ['Rossmann', card('ROSSMANN 2345'), 11, .5, 1],
    ['Hofpfisterei', card('HOFPFISTEREI 017'), 6, .4, 2],
  ],
  local_groceries: [['Vinzenzmurr', card('VINZENZMURR 22'), 12, .5], ['Feinkost Yildiz', card('FEINKOST YILDIZ'), 18, .5], ['Konsum Leipzig eG', card('KONSUM LEIPZIG 31', 'Leipzig'), 24, .5],
    ['Bio-Laden Sonnenblume', card('SONNENBLUME NATURKOST'), 19, .5], ['Kaufhaus Kirchberger', card('KIRCHBERGER KG'), 15, .5]],
  eatingout: [['Lieferando.de', (d, r) => `Lieferando ${ref(r)} Bestellung`, 26, .4, 2], ['Wolt Enterprises Oy', (d, r) => `WOLT ${ref(r)}`, 24, .4, 1],
    ['Cafe Luitpold', card('CAFE LUITPOLD'), 14, .5, 1], ['Trattoria da Fausto', card('TRATTORIA DA FAUSTO'), 38, .4, 1], ["Ruff's Burger", card("RUFF'S BURGER"), 19, .3, 1]],
  local_eatingout: [['Zum Franziskaner', card('ZUM FRANZISKANER'), 34, .4], ['Brenner Grill', card('BRENNER GRILL'), 42, .4], ['Pommes Boutique', card('POMMES BOUTIQUE'), 9, .3],
    ['Ganz Anders', card('GANZ ANDERS GMBH'), 28, .4], ['Kaffeerösterei Gang und Gäbe', card('GANG UND GÄBE'), 7, .3]],
  shopping: [['AMAZON EU S.A R.L., NIEDERLASSUNG DEUTSCHLAND', (d, r) => `Amazon.de ${Math.floor(300 + r() * 99)}-${ref(r).slice(0, 7)}-${ref(r).slice(0, 7)}`, 32, .7, 4],
    ['Zalando SE', (d, r) => `Zalando ${ref(r)}`, 59, .5, 1], ['H&M Hennes & Mauritz', card('H+M 123'), 35, .5, 1], ['IKEA Deutschland GmbH', card('IKEA MUENCHEN EICHING'), 64, .7, 0.4]],
  local_shopping: [['Kustermann', card('KUSTERMANN GMBH'), 45, .6], ['Schuh Bertl', card('SCHUH BERTL'), 79, .3], ['Oberpollinger', card('OBERPOLLINGER'), 89, .5],
    ['Sport Schuster', card('SPORT SCHUSTER'), 69, .5]],
  health: [['Isar-Apotheke', card('ISAR APOTHEKE'), 11, .7, 1]],
  leisure: [['CinemaxX Entertainment', card('CINEMAXX MUENCHEN'), 24, .3, 1], ['CTS Eventim', (d, r) => `EVENTIM ${ref(r)}`, 68, .4, 0.3],
    ['Kletterhalle Thalkirchen', card('DAV KLETTERHALLE'), 16, .2, 1]],
  local_leisure: [['Bavaria Filmstadt', card('BAVARIA FILMSTADT'), 29, .2], ['Bergsport Hinterhuber', card('HINTERHUBER BERGSPORT'), 55, .4]],
  transport: [['FREE NOW', (d, r) => `FREE NOW ${ref(r)} Taxi`, 17, .4, 1], ['DB Fernverkehr AG', (d, r) => `DB Vertrieb ${ref(r)} Ticket`, 79, .4, 0.4]],
};

/* one household, twelve months ending in `end` ('YYYY-MM'). Returns payments {d, a, who, what, kind, truth}.
   opts.vary: shops' names change between payments the way card payments do (a branch number, a district, "FIL."),
   so a payee seen once doesn't always come back under the same name (the benchmark's harder case). */
const BRANCH = ['FIL. 07', 'FIL. 12', '22', '31', 'NR. 4', 'PASING', 'SCHWABING', 'GIESING', 'HBF', 'OST', 'SAGT DANKE', 'CENTER'];
export function simulate(kind = 'employee', seed = 1, end = '2026-11', opts = {}) {
  const r = rng(seed), tx = [];
  const ln = (med, s) => +(med * Math.exp(s * (r() * 2 - 1) * 1.1)).toFixed(2);
  const pick = a => a[Math.floor(r() * a.length)];
  const wpick = a => { const tot = a.reduce((s, x) => s + (x[4] ?? 1), 0); let u = r() * tot; for (const x of a) { u -= x[4] ?? 1; if (u <= 0) return x; } return a[a.length - 1]; };
  const [ey, em] = end.split('-').map(Number);
  const months = [];
  for (let k = -11; k <= 0; k++) months.push(ymAdd(ey, em, k));
  const free = kind === 'freelancer';
  const city = free ? 'Leipzig' : 'Muenchen';
  // the local places this household goes to: a few from each pool, so households differ
  const local = k => { const p = [...SHOPS['local_' + k]]; const out = []; const n = 2 + Math.floor(r() * 2); while (out.length < n && p.length) out.push(p.splice(Math.floor(r() * p.length), 1)[0]); return out; };
  const L = {groceries: local('groceries'), eatingout: local('eatingout'), shopping: local('shopping'), leisure: local('leisure')};
  const put = (y, m, d, a, who, what, kindTxt, truth) => {
    d = Math.min(d, dim(y, m));
    tx.push({d: `${y}-${pad(m)}-${pad(d)}`, a: +a.toFixed(2), who, what, kind: kindTxt, truth});
  };
  const day = () => 1 + Math.floor(r() * 28);
  const shop = (y, m, k, list, n, scale = 1) => {
    for (let i = 0; i < n; i++) {
      const s = list === 'local' ? pick(L[k]) : wpick(SHOPS[k]), d = day(), ds = `${y}-${pad(m)}-${pad(Math.min(d, dim(y, m)))}`;
      const who = opts.vary && r() < .7 ? `${s[0].split(/\s+/).slice(0, 2).join(' ')} ${BRANCH[Math.floor(r() * BRANCH.length)]}` : s[0];
      put(y, m, d, -ln(s[2] * scale, s[3]), who, s[1](ds, r), 'Kartenzahlung', k);
    }
  };
  const salary = free ? 0 : 3184.55, rent = free ? 890 : 1180;
  months.forEach(([y, m], i) => {
    const last = i === 11, mm = `${pad(m)}/${y}`;
    if (!free) {
      put(y, m, 28, salary + (m === 11 ? 1240 : 0), 'Nordwind Logistik GmbH', `Lohn/Gehalt ${mm}${m === 11 ? ' inkl. Weihnachtsgeld' : ''}`, 'Gutschrift', 'salary');
      put(y, m, 2, -27.3, 'ver.di Bundesverwaltung', `Mitgliedsbeitrag ${mm} Mitgl.-Nr. 7712345`, 'Lastschrift', 'work');
      if (i === 4) put(y, m, 9, -89.99, 'Udemy Ireland Ltd', 'Udemy Kurs Data Analysis', 'Kartenzahlung', 'work');
    } else {
      // two to four client payments a month, gross with 19% VAT; one client pays without the word "Rechnung"
      const n = 2 + Math.floor(r() * 3);
      for (let k = 0; k < n; k++) {
        const c = pick([['Kranich Digital GmbH', 'Rechnung 2026-%'], ['Atelier Nord UG', 'Rechnung Nr. 2026-% Logo'], ['Fernweh Reisen GmbH', 'Projekt Sommerkampagne'], ['Stadtwerk Kommunikation', 'Zahlung Layout']]);
        const net = ln(1500, .5);
        put(y, m, day(), +(net * 1.19).toFixed(2), c[0], c[1].replace('%', String(40 + i * 3 + k)), 'Gutschrift', 'bizincome');
      }
      if ([3, 6, 9, 12].includes(m)) put(y, m, 10, -1640, 'Finanzamt Leipzig II', `ESt-VZ ${'I'.repeat(Math.ceil(m / 3) % 4 || 4).replace('IIII', 'IV')}/${y} StNr 231/123/45678`, 'Lastschrift', 'taxes');
      put(y, m, 10, -ln(520, .3), 'Finanzamt Leipzig II', `USt-VA ${pad(m === 1 ? 12 : m - 1)}/${m === 1 ? y - 1 : y} StNr 231/123/45678`, 'Lastschrift', 'taxes');
      put(y, m, 1, -598, 'Techniker Krankenkasse', `Beitrag freiw. Mitglied ${mm}`, 'Lastschrift', 'insurance');
      put(y, m, 3, -249, 'Basislager Coworking', `Coworking Fixdesk ${mm}`, 'Lastschrift', 'biz_premises');
      put(y, m, 6, -71.39, 'ADOBE SYSTEMS SOFTWARE IRELAND', `Adobe Creative Cloud ${ref(r)}`, 'Lastschrift', 'biz_equipment');
      put(y, m, 7, -15, 'Figma Inc.', card('FIGMA MONTHLY', 'San Francisco')(`${y}-${pad(m)}-07`, r), 'Kartenzahlung', 'biz_equipment');
      put(y, m, 8, -5.83, 'Hetzner Online GmbH', `Rechnung R00${ref(r).slice(0, 7)}`, 'Lastschrift', 'biz_equipment');
      if (r() < .7) put(y, m, day(), -29, 'Shutterstock', `Shutterstock Abo ${ref(r)}`, 'Kartenzahlung', 'biz_goods');
      if (r() < .3) put(y, m, day(), -ln(240, .5), 'FLYERALARM GmbH', `Auftrag ${ref(r)}`, 'Lastschrift', 'biz_goods');
      if ([1, 4, 7, 10].includes(m)) put(y, m, 20, -357, 'Steuerberatung Klein & Partner', `Rechnung Buchhaltung Q${Math.ceil(m / 3)}`, 'Ueberweisung', 'biz_other');
      if (m === 2) put(y, m, 15, -312.38, 'Hiscox SA', 'Berufshaftpflicht 2026', 'Lastschrift', 'biz_other');
      if (i === 7) put(y, m, 12, -1899, 'Cyberport GmbH', `Bestellung ${ref(r)} MacBook`, 'Kartenzahlung', 'biz_equipment');
      if (i === 9) put(y, m, 4, 2000, 'Jonas Weber', 'Uebertrag vom Tagesgeld', 'Gutschrift', 'savings');
    }
    // housing and contracts
    put(y, m, 1, -rent, free ? 'Wohnungsgenossenschaft Lößnig eG' : 'Isarblick Hausverwaltung GmbH', `Miete ${free ? 'Whg. 12' : 'Wohnung 3.OG links'} ${mm}`, 'Dauerauftrag', 'housing');
    if ([1, 4, 7, 10].includes(m)) put(y, m, 15, -55.08, 'Rundfunk ARD, ZDF, DRadio', `Rundfunkbeitrag ${mm} Beitragsnr. 4711`, 'Lastschrift', 'housing');
    put(y, m, 15, free ? -48 : -64, free ? 'Leipziger Stadtwerke' : 'SWM Versorgungs GmbH', `Abschlag Strom Vertragskonto ${free ? 2234 : 1234}5678`, 'Lastschrift', 'energy');
    if (m === 2) put(y, m, 20, 38.4, free ? 'Leipziger Stadtwerke' : 'SWM Versorgungs GmbH', 'Guthaben Jahresabrechnung Strom', 'Gutschrift', 'energy');
    put(y, m, 3, -39.99, 'Vodafone GmbH', `Kundennr. 123456789 Rechnung ${mm}`, 'Lastschrift', 'telecom');
    put(y, m, 7, -17.99, 'Telefonica Germany GmbH & Co. OHG', `O2 Mobilfunk ${mm}`, 'Lastschrift', 'telecom');
    put(y, m, 1, -8.9, 'Allianz Versicherungs-AG', `Hausratversicherung ${mm}`, 'Lastschrift', 'insurance');
    if (m === 1) put(y, m, 2, -67.53, 'HUK-COBURG', 'Privathaftpflicht 2026', 'Lastschrift', 'insurance');
    if (!free) put(y, m, 1, -63, 'MVG Muenchner Verkehrsgesellschaft', `Deutschlandticket ${mm}`, 'Lastschrift', 'transport');
    put(y, m, 5, i >= 11 ? -15.99 : -13.99, 'PayPal Europe S.a.r.l. et Cie S.C.A', paypal('Netflix International B.V.')(``, r), 'Lastschrift', 'subscriptions');
    put(y, m, 12, -12.99, 'Spotify AB', `Spotify Premium ${ref(r)}`, 'Lastschrift', 'subscriptions');
    if (!free) put(y, m, 4, -64.9, 'Urban Sports GmbH', `Mitgliedschaft M ${mm}`, 'Lastschrift', 'subscriptions');
    if (i >= 10) put(y, m, 19, -9.99, 'Disney Plus', card('DISNEY PLUS', 'Amsterdam')(`${y}-${pad(m)}-19`, r), 'Kartenzahlung', 'subscriptions');
    put(y, m, 2, free ? -300 : -200, free ? 'Scalable Capital GmbH' : 'Trade Republic Bank GmbH', 'Sparplan ETF MSCI World', 'Lastschrift', 'savings');
    put(y, m, 5, -10, 'UNICEF Deutschland', 'Spende Dauerauftrag', 'Dauerauftrag', 'donations');
    put(y, m, dim(y, m), -4.95, 'Stadtsparkasse', 'Entgelt Kontofuehrung', 'Entgelt', 'other');
    // everyday life
    shop(y, m, 'groceries', 'chain', 12 + Math.floor(r() * 5));
    shop(y, m, 'groceries', 'local', 2 + Math.floor(r() * 2));
    shop(y, m, 'eatingout', 'chain', (last ? 9 : 4) + Math.floor(r() * 3), last ? 1.2 : 1);   // the running month runs over: the page should notice
    shop(y, m, 'eatingout', 'local', (last ? 3 : 1) + Math.floor(r() * 2));
    shop(y, m, 'shopping', 'chain', 2 + Math.floor(r() * 3));
    if (r() < .5) shop(y, m, 'shopping', 'local', 1);
    if (r() < .25) put(y, m, day(), ln(40, .4), 'Zalando SE', `Rueckerstattung ${ref(r)}`, 'Gutschrift', 'shopping');
    shop(y, m, 'health', 'chain', 1 + Math.floor(r() * 2));
    shop(y, m, 'leisure', 'chain', 1 + Math.floor(r() * 2));
    if (r() < .6) shop(y, m, 'leisure', 'local', 1);
    shop(y, m, 'transport', 'chain', Math.floor(r() * 3));
    for (let k = 0; k < 2; k++) put(y, m, day(), -(r() < .5 ? 50 : 100), free ? 'Sparkasse Leipzig' : 'Stadtsparkasse Muenchen', `Bargeldauszahlung GA NR${ref(r).slice(0, 8)} ${city}`, 'Bargeldauszahlung', 'cash');
    if (i === 3) put(y, m, 22, -120, 'Zahnarztpraxis Dr. med. dent. Weber', 'Rechnung Prophylaxe', 'Ueberweisung', 'health');
    if (i === 6) { put(y, m, 14, -342.6, 'Booking.com', `Booking.com Hotel Gardasee ${ref(r)}`, 'Kartenzahlung', 'leisure'); put(y, m, 3, -214.9, 'Deutsche Lufthansa AG', `Ticket 220${ref(r).slice(0, 7)}`, 'Kartenzahlung', 'leisure'); }
    if (i === 8) put(y, m, 17, -386.75, 'Elektro Huber GmbH', 'Rechnung 2026-0412 Austausch Sicherungskasten', 'Ueberweisung', 'household');
    if (i === 9 && !free) put(y, m, 12, 641.23, 'Finanzamt Muenchen', 'EST 2025 Erstattung StNr 143/123/45678', 'Gutschrift', 'taxes');
    if (i === 2) put(y, m, 21, -50, 'Aerzte ohne Grenzen e.V.', 'Spende Nothilfe', 'Ueberweisung', 'donations');
    if (last && !opts.noBig) put(y, m, Math.min(18, dim(y, m)), -489, 'MediaMarkt Muenchen-Pasing', card('MEDIAMARKT 1234')(`${y}-${pad(m)}-18`, r), 'Kartenzahlung', 'shopping');
  });
  tx.sort((p, q) => p.d < q.d ? -1 : p.d > q.d ? 1 : 0);
  return tx;
}

/* ---------- bank formats ---------- */
const deNum = v => (v < 0 ? '-' : '') + Math.abs(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const deDate = (d, short) => `${d.slice(8)}.${d.slice(5, 7)}.${short ? d.slice(2, 4) : d.slice(0, 4)}`;
const q = s => `"${String(s).replace(/"/g, '""')}"`;
export function toDKB(tx, owner = 'Lena Hoffmann', end = '2026-11-30') {
  let bal = 2412.37;
  const rows = [...tx].reverse().map(x => { const b = bal; bal = +(bal - x.a).toFixed(2); return [x, b]; });
  const out = [['"Girokonto"', q('DE91 1203 0000 1066 4710 12')].join(';'), '""', [q(`Kontostand vom ${deDate(end)}:`), q(deNum(2412.37) + ' €')].join(';'), '""',
    ['Buchungsdatum', 'Wertstellung', 'Status', 'Zahlungspflichtige*r', 'Zahlungsempfänger*in', 'Verwendungszweck', 'Umsatztyp', 'IBAN', 'Betrag (€)', 'Gläubiger-ID', 'Mandatsreferenz', 'Kundenreferenz'].map(q).join(';')];
  for (const [x] of rows) out.push([deDate(x.d, true), deDate(x.d, true), 'Gebucht', x.a < 0 ? owner : x.who, x.a < 0 ? x.who : owner, x.what, x.a < 0 ? 'Ausgang' : 'Eingang', 'DE' + String(Math.abs(hash(x.who)) % 1e8).padStart(8, '0') + '00000000000000', deNum(x.a), '', '', ''].map(q).join(';'));
  return '﻿' + out.join('\n') + '\n';
}
export function toSparkasse(tx) {
  const head = ['Auftragskonto', 'Buchungstag', 'Valutadatum', 'Buchungstext', 'Verwendungszweck', 'Glaeubiger ID', 'Mandatsreferenz', 'Kundenreferenz (End-to-End)', 'Sammlerreferenz',
    'Lastschrift Ursprungsbetrag', 'Auslagenersatz Ruecklastschrift', 'Beguenstigter/Zahlungspflichtiger', 'Kontonummer/IBAN', 'BIC (SWIFT-Code)', 'Betrag', 'Waehrung', 'Info'];
  const kind = x => ({Kartenzahlung: 'KARTENZAHLUNG', Lastschrift: 'FOLGELASTSCHRIFT', Dauerauftrag: 'DAUERAUFTRAG', Gutschrift: 'GUTSCHR. UEBERWEISUNG', Ueberweisung: 'ONLINE-UEBERWEISUNG',
    Bargeldauszahlung: 'BARGELDAUSZAHLUNG', Entgelt: 'ENTGELTABSCHLUSS'}[x.kind] || x.kind.toUpperCase());
  const out = [head.map(q).join(';')];
  for (const x of [...tx].reverse()) out.push(['DE12860555921090123456', deDate(x.d, true), deDate(x.d, true), kind(x), x.what, '', '', '', '', '', '', x.who, '', '', deNum(x.a), 'EUR', 'Umsatz gebucht'].map(q).join(';'));
  return out.join('\r\n') + '\r\n';
}
function hash(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

/* ---------- the two examples on the page ---------- */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../site/data');
  const emp = simulate('employee', 20261130, '2026-11'), fr = simulate('freelancer', 20261131, '2026-11');
  writeFileSync(path.join(out, 'tracker-employee.csv'), toDKB(emp), 'utf8');
  writeFileSync(path.join(out, 'tracker-freelancer.csv'), Buffer.from(toSparkasse(fr), 'latin1'));   // Sparkasse exports Windows-1252
  console.log(`employee ${emp.length} payments (DKB), freelancer ${fr.length} payments (Sparkasse, Windows-1252), Dec 2025 to Nov 2026`);
}
