/* How well the expense tracker sorts payments, measured on simulated bank statements whose true categories are known
   (sample.mjs). The tracker's own code is used (site/static/tracker.js), and every statement goes through the bank's
   CSV format and back, as on the page.

   Two ways of using it:
   - first import: a year's export is loaded at once, nothing sorted by hand yet. What do the rules (and the model,
     trained on the rule hits only) get right?
   - month by month: each month's payments arrive, the tracker sorts them with what it learned so far, and the visitor
     then fixes every payment that is wrong or not sorted (accepting "sort all payments to this payee that way" when a
     rule was wrong). Measured before the visitor's fixes, over months 2 to 12.

   Shops' names stay the same from payment to payment (as in the examples on the page), or change the way card
   payments do (a branch number, a district): the case where the payee memory misses and the model has to generalise.
   The model's threshold (MODEL.MIN_P) and its evidence rule (MODEL.EVIDENCE) are varied to see where they belong.

   node research/tracker/benchmark.mjs [households per kind, default 25]
   writes research/tracker/benchmark.md and benchmark.json */
import {createRequire} from 'node:module';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {simulate, toDKB, toSparkasse} from './sample.mjs';

const require = createRequire(import.meta.url);
const CORE = require('../../site/static/tracker.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const N = Math.max(1, +(process.argv[2] || 25));
const KINDS = ['employee', 'freelancer'];
const DEFAULT = {...CORE.MODEL};

// one household's year, read back from its bank's export; truth carried over by position (exports list newest first)
function household(kind, seed, vary) {
  const tx = simulate(kind, seed, '2026-11', {vary, noBig: false});
  const text = kind === 'employee' ? toDKB(tx) : toSparkasse(tx);
  const r = CORE.parseBank(text), back = [...tx].reverse();
  if (r.error || r.tx.length !== back.length) throw new Error(`${kind} ${seed}: read ${r.tx.length} of ${back.length}`);
  r.tx.forEach((x, i) => {
    if (x.d !== back[i].d || Math.abs(x.a - back[i].a) > 0.005) throw new Error(`${kind} ${seed}: row ${i} out of order`);
    x.truth = back[i].truth;
  });
  return CORE.withIds(r.tx).reverse();
}

const blank = () => ({n: 0, auto: 0, right: 0, eur: 0, eurRight: 0, fixes: 0, months: 0, how: {}, payees: new Set(), actions: 0});
function tally(T, x) {
  T.n++; T.eur += Math.abs(x.a);
  // one choice sorts every payment to the same payee (payee memory), so the visitor's work is a choice per payee
  const fix = () => { T.fixes++; if (!x.m) T.actions++; else if (!T.payees.has(x.m)) { T.payees.add(x.m); T.actions++; } };
  if (!x.cat) { fix(); return; }
  const ok = x.cat === x.truth, h = T.how[x.how] || (T.how[x.how] = {n: 0, right: 0});
  T.auto++; h.n++;
  if (ok) { T.right++; h.right++; T.eurRight += Math.abs(x.a); } else fix();
}

function run(kind, seed, cfg) {
  Object.assign(CORE.MODEL, DEFAULT, cfg.model || {});
  const all = household(kind, seed, cfg.vary);
  const first = blank(), steady = blank();
  // first import: everything at once, nothing sorted by hand
  const S0 = {profile: kind, tx: all.map(x => ({...x})), force: []};
  CORE.sortAll(S0);
  S0.tx.forEach(x => tally(first, x));
  // month by month, with the visitor's fixes
  const S = {profile: kind, tx: [], force: []};
  const months = [...new Set(all.map(x => x.d.slice(0, 7)))].sort();
  months.forEach((ym, k) => {
    const add = all.filter(x => x.d.startsWith(ym)).map(x => ({...x}));
    S.tx.push(...add);
    CORE.sortAll(S);
    if (k > 0) { steady.payees = new Set(); add.forEach(x => tally(steady, x)); steady.months++; }
    for (const x of add) if (x.cat !== x.truth) {
      if (x.how === 'rule' && x.m && !S.force.includes(x.m)) S.force.push(x.m);
      x.cat = x.truth; x.how = 'user';
    }
  });
  return {first, steady};
}

function sum(rs) {
  const out = blank();
  for (const r of rs) {
    for (const k of ['n', 'auto', 'right', 'eur', 'eurRight', 'fixes', 'months', 'actions']) out[k] += r[k];
    for (const [h, v] of Object.entries(r.how)) { const o = out.how[h] || (out.how[h] = {n: 0, right: 0}); o.n += v.n; o.right += v.right; }
  }
  return out;
}
function config(cfg) {
  const firsts = [], steadies = [];
  for (const kind of KINDS) for (let s = 1; s <= N; s++) { const r = run(kind, 1000 * (kind === 'employee' ? 1 : 2) + s, cfg); firsts.push(r.first); steadies.push(r.steady); }
  return {first: sum(firsts), steady: sum(steadies)};
}
const pc = (a, b, d = 1) => b ? (100 * a / b).toFixed(d) + '%' : '–';
const share = (T, h) => T.how[h] ? T.how[h].n : 0;
const prec = (T, h) => T.how[h] ? pc(T.how[h].right, T.how[h].n) : '–';

const t0 = Date.now();
const CFG = {
  same: {vary: false},
  vary: {vary: true},
  noModel: {vary: true, model: {MIN_P: 2}},
  mostly: {vary: true, model: {PURITY: 0.5}},
  noEvidence: {vary: true, model: {EVIDENCE: false}},
  p50: {vary: true, model: {MIN_P: 0.5}},
  p90: {vary: true, model: {MIN_P: 0.9}},
};
const R = Object.fromEntries(Object.entries(CFG).map(([k, c]) => [k, config(c)]));
Object.assign(CORE.MODEL, DEFAULT);
const secs = ((Date.now() - t0) / 1000).toFixed(1);

const per = (v, T) => (v / Math.max(1, T.months)).toFixed(2);
const line = (label, T) => `| ${label} | ${pc(T.auto, T.n)} | ${pc(T.right, T.auto)} | ${pc(T.eurRight, T.eur)} | ${per(T.auto - T.right, T)} | ${per(T.n - T.auto, T)} | ${per(T.actions, T)} |`;
const sweep = (label, k) => { const T = R[k].steady; return `| ${label} | ${pc(share(T, 'model'), T.n)} | ${prec(T, 'model')} | ${pc(T.auto, T.n)} | ${per(T.auto - T.right, T)} | ${per(T.n - T.auto, T)} | ${per(T.actions, T)} |`; };
const households = 2 * N, payments = R.same.first.n;
const md = `# Sorting benchmark

How well the expense tracker sorts payments, on simulated bank statements whose true categories are known:
${households} households (${N} employed, ${N} freelancers), twelve months each, ${payments.toLocaleString('en')} payments, read
through the DKB and Sparkasse CSV formats. Made by \`node research/tracker/benchmark.mjs ${N}\` (${secs} s); the
statements come from \`sample.mjs\`, the sorting from \`site/static/tracker.js\` as it runs on the page.

Columns: sorted = share of payments the tracker put in a category; right = share of those in the true category;
euros = share of all the money that ended up in the right category; wrong = payments sorted into the wrong category
(the silent errors: nothing points at them); not sorted = payments left for the visitor; choices = what the visitor
has to do, one choice per payee, since a choice sorts the other payments to that payee too. Counts are per household
for the first import and per household and month after that.

## First import: a year at once, nothing sorted by hand

| shops' names | sorted | right | euros | wrong | not sorted | choices |
|---|---|---|---|---|---|---|
${line('stay the same', {...R.same.first, months: households})}
${line('change (branch, district)', {...R.vary.first, months: households})}

## Month by month, after the visitor fixes each month (months 2 to 12)

| shops' names | sorted | right | euros | wrong | not sorted | choices |
|---|---|---|---|---|---|---|
${line('stay the same', R.same.steady)}
${line('change (branch, district)', R.vary.steady)}

By method, names changing (share of payments, right):
${['rule', 'memory', 'model'].map(h => `- ${h}: ${pc(share(R.vary.steady, h), R.vary.steady.n)} of payments, ${prec(R.vary.steady, h)} right`).join('\n')}

## The model's settings (names changing, month by month)

| model | sorted by the model | model right | sorted | wrong | not sorted | choices |
|---|---|---|---|---|---|---|
${sweep('off (rules and payee memory only)', 'noModel')}
${sweep('the page: evidence 90%, at least 70% sure', 'vary')}
${sweep('evidence 90%, at least 50% sure', 'p50')}
${sweep('evidence 90%, at least 90% sure', 'p90')}
${sweep('evidence 50% ("mostly"), at least 70% sure', 'mostly')}
${sweep('no evidence rule, at least 70% sure', 'noEvidence')}

First import with the same settings (per household, names changing): ${['noModel', 'vary', 'mostly', 'noEvidence'].map(k => `${{noModel: 'model off', vary: 'the page', mostly: 'evidence 50%', noEvidence: 'no evidence rule'}[k]} ${per(R[k].first.auto - R[k].first.right, {months: households})} wrong and ${per(R[k].first.n - R[k].first.auto, {months: households})} not sorted`).join('; ')}.

The evidence rule: the model only sorts a payment when one of its own words (payee, payment text, the bank's
category) has been seen almost only (90% of the time) with that category. Without it, naive Bayes falls back on the
most common category for payments of that size and sign; at 50% a word shared by many payees, such as a district in
the card payment's name, passes for evidence.

Simulated data: real statements are messier (more shops, more one-off payees, shared accounts), so read these as
how the parts compare, not as a promise for any one account.
`;
writeFileSync(path.join(HERE, 'benchmark.md'), md);
writeFileSync(path.join(HERE, 'benchmark.json'), JSON.stringify({households: N, results: R}, (k, v) => v instanceof Set ? undefined : v, 1));
console.log(md);
