"""Browser checks for the expense tracker (/tracker/): reading ten banks' exports, sorting and learning, the month's
figures and advice, regular payments, tax figures against a second version of the rules, exports, storage, the
optional link with the risk check, and the layout in English and German on a desktop and a phone.

    python build_page.py && python site/build_site.py && python tests/test_tracker.py

"Today" is fixed with window.TR_TODAY, so the examples (which always end in the running month) give fixed figures.
"""
import json
import math
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright  # noqa: E402
from test_page import check, est_2026, failures, page_with, serve  # noqa: E402

HERE = pathlib.Path(__file__).resolve().parent
BANKS = HERE / "fixtures" / "banks"
TODAY = "window.TR_TODAY = '2026-11-30';"


def soli(e, joint=False):
    f = 40700 if joint else 20350
    return 0 if e <= f else min(0.055 * e, 0.119 * (e - f))


def est(x, joint=False):
    return 2 * est_2026(math.floor(max(0, x) / 2)) if joint else est_2026(x)


def est_2025(x):
    """§ 32a EStG as it stood for 2025 (Steuerfortentwicklungsgesetz), written out again from the law"""
    x = math.floor(max(0, x))
    y, z = (x - 12096) / 1e4, (x - 17443) / 1e4
    if x <= 12096:
        return 0
    if x <= 17443:
        return math.floor((932.30 * y + 1400) * y)
    if x <= 68480:
        return math.floor((176.64 * z + 2397) * z + 1015.13)
    return math.floor(0.42 * x - 10911.92 if x <= 277825 else 0.45 * x - 19246.67)


LEDGERS = """() => [...document.querySelectorAll('#tBody table.ledger')].map(tb => [...tb.querySelectorAll('tbody tr')].map(r =>
    [r.querySelector('th').firstChild.textContent.trim(), +r.querySelector('td').textContent.replace(/[.,\\s]/g, '').replace('\u2212', '-'), r.className]))"""


def tracker(browser, base, lang="en", width=1280, example=None, today=TODAY):
    pg = page_with(browser, base + ("tracker/de/" if lang == "de" else "tracker/"), width, init=today)
    if example:
        pg.click(f"[data-ex={example}]")
        pg.wait_for_selector("#app:not([hidden])")
    return pg


def test_banks(browser, base):
    print("tracker: ten banks' exports")
    pg = tracker(browser, base)
    want = {  # file: (payments, pending or other currency left out, what the first payment is)
        "ing.csv": (3, 0, ("2026-11-28", 3184.55, "salary")), "n26.csv": (4, 0, ("2026-11-28", 3184.55, "salary")),
        "comdirect.csv": (3, 1, ("2026-11-28", -23.45, "groceries")), "deutschebank.csv": (3, 0, ("2026-11-28", -23.45, "groceries")),
        "commerzbank.csv": (2, 0, ("2026-11-28", -23.45, "groceries")), "volksbank.csv": (2, 0, ("2026-11-28", -23.45, "groceries")),
        "revolut.csv": (3, 2, ("2026-11-28", -23.45, "groceries")), "generic-en.csv": (2, 0, ("2026-11-28", -23.45, "groceries")),
        "sparkasse-old-latin1.csv": (2, 0, ("2026-11-28", -4.2, "groceries")),
    }
    for f, (n, skipped, first) in want.items():
        r = pg.evaluate("""([bytes]) => { const C = TR_TEST.CORE, r = C.parseBank(C.decode(new Uint8Array(bytes)));
            if (r.error) return {error: r.error};
            const S = {profile: 'employee', tx: C.withIds(r.tx), budgets: {}}; C.sortAll(S);
            return {n: r.tx.length, skipped: r.skipped.pending + r.skipped.currency, tx: r.tx.map(x => [x.d, x.a, x.cat, x.who, x.what])}; }""", [list((BANKS / f).read_bytes())])
        ok = not r.get("error") and r["n"] == n and r["skipped"] == skipped and tuple(r["tx"][0][:3]) == first
        check(ok, f"{f}: {n} payments, {skipped} left out, first {first} ({r.get('error') or r['tx'][0][:3]})")
    r = pg.evaluate("([b]) => TR_TEST.CORE.parseBank(TR_TEST.CORE.decode(new Uint8Array(b))).tx.map(x => x.who + ' | ' + x.what)", [list((BANKS / "sparkasse-old-latin1.csv").read_bytes())])
    check(any("Bäckerei" in x for x in r), f"a Windows-1252 export keeps its umlauts ({r[0]!r})")
    r = pg.evaluate("([b]) => TR_TEST.CORE.parseBank(TR_TEST.CORE.decode(new Uint8Array(b))).tx.map(x => [x.who, x.what])", [list((BANKS / "comdirect.csv").read_bytes())])
    check(r[1][0].startswith("Isarblick") and r[1][1] == "Miete Dezember", f"comdirect: payee and text are taken apart from the booking text ({r[1]})")
    r = pg.evaluate("([b]) => TR_TEST.CORE.parseBank(TR_TEST.CORE.decode(new Uint8Array(b))).tx.map(x => [x.d, x.a, x.who])", [list((BANKS / "n26.csv").read_bytes())])
    check(r[3] == ["2026-11-25", -4.62, "Starbucks Seattle"], f"N26: a card payment abroad counts in euros ({r[3]})")
    n = pg.evaluate("""() => { const C = TR_TEST.CORE;
        return [['1.234,56', ';'], ['1,234.56', ','], ['-23,45', ';'], ['23,45-', ';'], ['−1.180,00', ';'], ['1.150', ';'], ['12,5', ';'], ['23,45 S', ';'], ['(5.00)', ',']].map(([v, d]) => C.toNum(v, d)); }""")
    check(n == [1234.56, 1234.56, -23.45, -23.45, -1180, 1150, 12.5, -23.45, -5], f"amounts in German and English formats {n}")
    d = pg.evaluate("() => ['28.11.26', '28.11.2026', '2026-11-28 09:00:00', '28/11/2026', 'offen', '31.02.2026'].map(TR_TEST.CORE.parseDate)")
    check(d == ["2026-11-28"] * 4 + [None, None], f"dates in the banks' formats, and no 31 February {d}")
    # a file whose columns can't be found gets the form to name them
    pg.set_input_files("#file", str(BANKS / "unknown-columns.csv"))
    pg.wait_for_selector("#mapper:not([hidden])")
    check("weren't recognised" in pg.inner_text("#status"), "unknown columns: the page asks for them")
    pg.select_option("#mapHead", index=0)
    pg.select_option("#mapDate", index=1); pg.select_option("#mapWho", index=2); pg.select_option("#mapAmount", index=3)
    pg.click("#mapper button[type=submit]")
    r = pg.evaluate("() => TR_TEST.S && TR_TEST.S.tx.map(x => [x.d, x.a, x.who, x.cat])")
    check(r == [["2026-11-28", -3.2, "Bäckerei Rischart", "groceries"], ["2026-11-27", 2000, "Lohn November", "salary"]], f"named, the columns are read and sorted ({r})")
    check(not pg.errors, f"no console errors {pg.errors[:2]}")
    pg.close()


def test_example(browser, base):
    print("tracker: the employee example, its month, advice and regular payments")
    pg = tracker(browser, base, example="employee")
    s = pg.evaluate("""() => { const S = TR_TEST.S, I = TR_TEST.I, x = S.tx;
        return {n: x.length, last: I.last, first: I.first, unsorted: x.filter(y => !y.cat).length, user: x.filter(y => y.how === 'user').length,
          memory: x.filter(y => y.how === 'memory').length, rule: x.filter(y => y.how === 'rule').length, nov: I.fig['2026-11'],
          stored: !!localStorage.getItem('mrm-tracker')}; }""")
    check(s["n"] == 582 and s["first"] == "2025-12" and s["last"] == "2026-11", f"a year of one account, Dec 2025 to Nov 2026 ({s['n']} payments)")
    check(s["unsorted"] <= 2 and s["user"] >= 5 and s["memory"] > 20 and s["rule"] > 500, f"rules sort most; a few hand choices sort the local payees ({s['rule']} rule, {s['user']} hand, {s['memory']} same payee, {s['unsorted']} left)")
    nov = s["nov"]
    check(abs(nov["income"] - 4424.55) < 0.01 and abs(nov["left"] - (nov["income"] - nov["spend"] - nov["tax"])) < 0.01, f"November: income with the Christmas bonus, left over adds up ({nov['income']:.2f}, {nov['left']:.2f})")
    check(s["stored"], "the payments are kept in this browser")
    advice = pg.inner_text("#mAdvice")
    check("Shopping" in advice and "MediaMarkt" in advice, "advice: shopping ran over, mostly one MediaMarkt payment")
    check("Eating out" in advice, "advice: eating out ran over (the example's November does)")
    check("New regular payment: Disney Plus" in advice and "Netflix International B.V. (PayPal) went up from €13.99 to €15.99" in advice,
          "advice: a new subscription, and a price rise named by the shop behind PayPal")
    regs = pg.evaluate("() => [...document.querySelectorAll('#mRegs tbody tr')].map(r => r.cells[0].innerText.split('\\n')[0])")
    check(len(regs) >= 12 and any("Isarblick" in r for r in regs) and not any("Filmstadt" in r for r in regs), f"regular payments: rent and contracts, not a place visited now and then ({len(regs)})")
    cats = pg.inner_text("#mCats")
    check("Rent and housing" in cats and re.search(r"Shopping\s*over", cats), "by category: shopping flagged over, like the advice")
    led = [r.split("\t") for r in pg.inner_text("#mLedger").split("\n") if "\t" in r][1:]
    vals = [float(r[1].replace(",", "").replace("−", "-")) for r in led]
    check(abs(sum(vals[:-1]) - vals[-1]) <= 2, f"the month as a statement adds up ({vals})")
    check(not pg.errors, f"no console errors {pg.errors[:2]}")
    pg.close()


def test_pace(browser, base):
    print("tracker: overspending only when the month really runs ahead")
    pg = tracker(browser, base)
    r = pg.evaluate("""() => { const C = TR_TEST.CORE, tx = [];
        // six months: a €63 ticket on the 1st and fuel later in the month; eating out spread over the month
        for (let m = 5; m <= 10; m++) { const ym = '2026-' + String(m).padStart(2, '0');
          tx.push({d: ym + '-01', a: -63, who: 'MVG', what: 'Deutschlandticket', kind: ''}, {d: ym + '-20', a: -57, who: 'ARAL', what: '', kind: ''});
          for (const d of [5, 12, 19, 26]) tx.push({d: ym + '-' + String(d).padStart(2, '0'), a: -40, who: 'Trattoria', what: '', kind: ''}); }
        tx.push({d: '2026-11-01', a: -63, who: 'MVG', what: 'Deutschlandticket', kind: ''}, {d: '2026-11-02', a: -40, who: 'Trattoria', what: '', kind: ''}, {d: '2026-11-02', a: -45, who: 'Trattoria', what: '', kind: ''});
        const S = {profile: 'employee', tx: C.withIds(tx), budgets: {}}; C.sortAll(S);
        const I = C.index(S, '2026-11-02'), A = C.alertsFor(S, I, '2026-11', '2026-11-02', []);
        return {A: A.map(a => [a.type, a.cat]), share: C.spreadOf(I, '2026-11', 'transport', 2), usual: C.usualOf(I, '2026-11', f => f.out.eatingout || 0)}; }""")
    check(not any(c == "transport" for _, c in r["A"]), f"a ticket paid on the 1st is not overspending on the 2nd (transport usually {r['share']:.0%} spent by then)")
    check(["over", "eatingout"] in r["A"], f"€85 of a usual €{r['usual']:.0f} eating out by the 2nd is ({r['A']})")
    pg.close()


def test_learning(browser, base):
    print("tracker: sorting by hand, the same payee following, undo, and a rule overridden only when asked")
    pg = tracker(browser, base, example="employee")
    pg.click("#tab-pay")
    # an unknown local payee: a new one, sorted by hand, takes the others with it
    r = pg.evaluate("""() => { const S = TR_TEST.S;
        const add = [{d: '2026-11-03', a: -18.5, who: 'Weinhandlung Kreutzer', what: 'Kartenzahlung', kind: ''}, {d: '2026-11-17', a: -24.9, who: 'Weinhandlung Kreutzer', what: 'Kartenzahlung', kind: ''},
                     {d: '2026-11-24', a: -12.0, who: 'Weinhandlung Kreutzer', what: 'Kartenzahlung', kind: ''}];
        TR_TEST.addTx(add, 'test', {}, {quiet: true});
        return TR_TEST.S.tx.filter(x => x.who === 'Weinhandlung Kreutzer').map(x => [x.id, x.cat]); }""")
    check(all(c is None for _, c in r), "a payee no rule knows waits under Not sorted")
    pg.evaluate("(id) => TR_TEST.setCat(id, 'groceries')", r[0][0])
    after = pg.evaluate("() => TR_TEST.S.tx.filter(x => x.who === 'Weinhandlung Kreutzer').map(x => [x.cat, x.how])")
    check(after[0] == ["groceries", "user"] and all(a == ["groceries", "memory"] for a in after[1:]), f"one choice sorts the other payments to that payee ({after})")
    check("2 other payments" in pg.inner_text("#pStatus"), "the page says how many followed")
    pg.click("#undoBtn")
    after = pg.evaluate("() => TR_TEST.S.tx.filter(x => x.who === 'Weinhandlung Kreutzer').map(x => x.cat)")
    check(after == [None, None, None], f"undo puts them back ({after})")
    # a payee a rule knows: one change stays one change until the visitor says all
    r = pg.evaluate("() => TR_TEST.S.tx.filter(x => x.m === 'amazon eu').map(x => x.id)")
    pg.evaluate("(id) => TR_TEST.setCat(id, 'work')", r[0])
    cats = pg.evaluate("() => TR_TEST.S.tx.filter(x => x.m === 'amazon eu').map(x => x.cat)")
    check(cats.count("work") == 1 and cats.count("shopping") == len(cats) - 1, "changing one Amazon payment leaves the other Amazon payments to the rule")
    check(pg.locator("#allBtn").count() == 1, "and offers to sort all Amazon payments that way")
    pg.click("#allBtn")
    cats = pg.evaluate("() => TR_TEST.S.tx.filter(x => x.m === 'amazon eu').map(x => x.cat)")
    check(set(cats) == {"work"}, "asked, all of them follow")
    # the choice is used for a new payment too: the quick form says where it will go
    pg.fill("#qWhat", "Weinhandlung Kreutzer")
    pg.fill("#qAmount", "9,90")
    pg.dispatch_event("#qWhat", "input")
    check("Not sorted" in pg.inner_text("#qHint") or "sorted as" in pg.inner_text("#qHint"), f"the quick form tells where a payment will go ({pg.inner_text('#qHint')!r})")
    check(not pg.errors, f"no console errors {pg.errors[:2]}")
    pg.close()


def test_cash(browser, base):
    print("tracker: cash paid by hand moves out of 'cash, not itemised'")
    pg = tracker(browser, base, example="employee")
    before = pg.evaluate("() => TR_TEST.I.fig['2026-11'].out")
    pg.fill("#qAmount", "12,50")
    pg.fill("#qWhat", "Wochenmarkt Elisabethplatz")
    pg.fill("#qDate", "2026-11-28")
    pg.click("#quick button[type=submit]")
    after = pg.evaluate("() => TR_TEST.I.fig['2026-11'].out")
    check(abs((before["cash"] - after["cash"]) - 12.5) < 0.01 and abs((after["groceries"] - before["groceries"]) - 12.5) < 0.01,
          f"€12.50 at the market: groceries up, cash not itemised down, spending the same ({before['cash']:.2f} -> {after['cash']:.2f})")
    check("Groceries" in pg.inner_text("#status"), "the payment is sorted by the rules (Wochenmarkt)")
    pg.click("#tab-pay")
    pg.locator("tr:has-text('Wochenmarkt Elisabethplatz') .del").click()
    check(pg.evaluate("() => !TR_TEST.S.tx.some(x => x.who === 'Wochenmarkt Elisabethplatz')"), "a payment added by hand can be deleted")
    pg.close()


def test_tax(browser, base):
    print("tracker: tax figures against a second version of the 2026 rules")
    pg = tracker(browser, base, example="employee")
    x = pg.evaluate("""() => { const S = TR_TEST.S; S.set = {km: 23, days: 205, hoDays: 30, zve: 41000}; return TR_TEST.CORE.employeeTax(S, TR_TEST.I, '2026'); }""")
    commute = 23 * 0.38 * 205
    check(abs(x["commute"] - commute) < 0.01 and abs(x["home"] - 180) < 0.01, f"commuting at €0.38 from the first km ({x['commute']:.2f}), €6 a home-office day")
    check(abs(x["union"] - 11 * 27.3) < 0.01, f"ver.di's fee, eleven months of 2026, is a union fee ({x['union']:.2f})")
    check(abs(x["extra"] - (max(0, x["wk"] - 1230) + x["union"])) < 0.01 and x["wk"] > 1230,
          f"other work costs count above the €1,230 allowance, union fees on top of it from 2026 ({x['wk']:.0f} -> {x['extra']:.0f})")
    want = est(41000) + soli(est(41000)) - est(41000 - x["extra"] - x["sa"]) - soli(est(41000 - x["extra"] - x["sa"]))
    check(abs(x["save"] - want) < 0.01, f"the saving is the 2026 tariff on the deductions ({x['save']:.2f} against {want:.2f})")
    check(abs(x["credit"] - 0.2 * 386.75) < 0.01 and abs(x["craftPaid"] - 386.75) < 0.01, f"§ 35a: the electrician is a tradesperson, 20% of what was paid by transfer ({x['credit']:.2f})")
    low = pg.evaluate("""() => { const C = TR_TEST.CORE, S = {profile: 'employee', set: {}, tx: C.withIds([
        {d: '2026-03-02', a: -27.3, who: 'IG Metall Vorstand', what: 'Mitgliedsbeitrag 03/2026', kind: ''},
        {d: '2026-04-10', a: -9000, who: 'Dachdecker Meier GmbH', what: 'Rechnung Dachreparatur', kind: ''},
        {d: '2026-05-10', a: -26000, who: 'Helpling GmbH', what: 'Reinigung Mai', kind: ''},
        {d: '2026-06-10', a: -3000, who: 'Minijob-Zentrale', what: 'Haushaltsscheck', kind: ''}])};
        C.sortAll(S); return C.employeeTax(S, C.index(S, '2026-11-30'), '2026'); }""")
    check(abs(low["extra"] - 27.3) < 0.01 and low["wk"] < 1230, f"a union fee counts even when the other work costs stay below the allowance ({low['extra']:.2f})")
    check(abs(low["credit"] - (1200 + 4000 + 510)) < 0.01 and abs(low["craftPaid"] - 9000) < 0.01 and abs(low["miniPaid"] - 3000) < 0.01,
          f"§ 35a: €1,200 at most for tradespeople, €4,000 for services, €510 for a mini-job ({low['credit']:.0f})")
    pg.click("#tab-tax")
    wk, sa = pg.evaluate(LEDGERS)[:2]
    v = [r[1] for r in wk]
    check(sum(v[:4]) == v[4] and v[4] + sum(v[5:-1]) == v[-1] and v[-1] == round(x["extra"]),
          f"the work costs add up as shown, rounding included ({v})")
    check(sa[0][1] + sa[1][1] == sa[2][1], f"so do the special expenses ({[r[1] for r in sa]})")
    y = pg.evaluate("""() => { const C = TR_TEST.CORE; return [[30000, {}], [75000, {}], [90000, {joint: true}], [60000, {form: 'trade', hebesatz: 400}], [120000, {form: 'trade', hebesatz: 490, joint: true, partner: 30000}]]
        .map(([p, set]) => C.taxOnProfit(set, p)); }""")
    check([v["est"] for v in y[:2]] == [4217, 20364], f"published examples: €4,217 on €30,000, €20,364 on €75,000 ({[v['est'] for v in y[:2]]})")
    check(abs(y[2]["est"] - est(90000, True)) < 0.01, "splitting for couples")
    g = math.floor(60000 / 100) * 100 - 24500
    check(abs(y[3]["gew"] - g * 0.035 * 4) < 0.01 and abs(y[3]["credit"] - min(4 * g * 0.035, g * 0.035 * 4, est(60000))) < 0.01,
          f"trade tax at 400% with the § 35 credit ({y[3]['gew']:.2f}, credit {y[3]['credit']:.2f})")
    j = y[4]
    alone = est(30000, True) + soli(est(30000, True), True)
    check(abs(j["own"] - (j["total"] - alone)) < 0.01, "filing jointly: the business carries only the tax it adds to the partner's")
    pg.close()
    pg = tracker(browser, base, "de", example="freelancer")
    pg.click("#tab-tax")
    t = pg.evaluate("() => TR_TEST.CORE.selfTax(TR_TEST.S, TR_TEST.I, '2026', '2026-11-30')")
    net = 1 / 1.19
    check(abs(t["incNet"] - t["inc"] * net) < 0.01 and t["vat"], "a freelancer who charges VAT: income net of 19%")
    check(abs(t["ded"] - (t["gross"] - t["costs"]["meals"] * 0.3) * net) < 0.01, "business costs net of VAT, meals at 70%")
    check(t["n"] == 11 and abs(t["full"] - t["profit"] * 12 / 11) < 0.01, f"the year extrapolated from 11 months ({t['full']:.0f})")
    check(abs(t["t"]["est"] - est(t["full"])) < 0.01 and abs(t["keep"] - max(0, t["t"]["own"] * 11 / 12 - t["paid"])) < 0.01, f"income tax on it, less the prepayments paid ({t['keep']:.0f} to put aside)")
    check(len(t["big"]) == 1, "the laptop over €952 is flagged for depreciation")
    body = pg.inner_text("#tBody")
    check("Steuerrücklage" in body and "Noch zurückzulegen" in body and "%" in body, "the German tax tab shows the reserve and the share to put aside")
    eur_, res = pg.evaluate(LEDGERS)[:2]
    v, r = [x[1] for x in eur_], [x[1] for x in res]
    check(sum(v[:-1]) == v[-1] and abs(v[-1] - t["profit"]) <= 0.5, f"the profit statement adds up as shown ({v})")
    check(sum(r[1:-4]) == r[-4] and r[-3] + r[-2] == r[-1], f"so does the reserve ({r})")
    hint = pg.inner_text("#tIn")
    check("Kranken- und Pflegeversicherung in Ihren Zahlungen: etwa 7.176" in hint, f"the health insurance among the payments is offered as the personal deductions ({hint[-120:]!r})")
    pg.click("[data-ded]")
    t2 = pg.evaluate("() => [TR_TEST.S.set.ded, TR_TEST.CORE.selfTax(TR_TEST.S, TR_TEST.I, '2026', '2026-11-30')]")
    check(t2[0] == 7176 and abs(t2[1]["t"]["est"] - est(t2[1]["full"] - 7176)) < 0.01 and t2[1]["keep"] < t["keep"],
          f"taken over, it lowers the tax to put aside ({t['keep']:.0f} -> {t2[1]['keep']:.0f})")
    check(not pg.errors, f"no console errors {pg.errors[:2]}")
    pg.close()


def test_tax_years(browser, base):
    print("tracker: each year's tax rules, and a year whose rules aren't in yet")
    pg = tracker(browser, base, example="employee")
    r = pg.evaluate("""() => { const C = TR_TEST.CORE, S = TR_TEST.S; S.set = {km: 23, days: 205};
        return {y25: C.employeeTax(S, TR_TEST.I, '2025'), est: [30000, 75000, 300000].map(x => [C.estBase(x, C.RY[2025]), C.estBase(x, C.RY[2026])]),
                soli: [C.soliOf(20000, false, C.RY[2025]), C.soliOf(20000, false, C.RY[2026])], r27: C.rulesFor('2027'), r24: C.rulesFor('2024'),
                self25: C.taxOnProfit({}, 50000, C.RY[2025]).est}; }""")
    check(all(a == est_2025(x) and b == est_2026(x) for (a, b), x in zip(r["est"], [30000, 75000, 300000])), f"the 2025 and 2026 tariffs against the law written out again ({r['est']})")
    check(r["soli"][0] > 0 and r["soli"][1] == 0 and r["self25"] == est_2025(50000), "the surcharge's exemption limit: €19,950 in 2025, €20,350 in 2026")
    y = r["y25"]
    check(abs(y["commute"] - (20 * 0.30 + 3 * 0.38) * 205) < 0.01, f"2025 commuting: €0.30 for the first 20 km, €0.38 from the 21st ({y['commute']:.2f})")
    check(y["union"] == 0 and y["work"] > 0, "2025: union fees stay inside the allowance")
    check(r["r27"]["year"] == 2026 and not r["r27"]["exact"] and r["r24"]["year"] == 2025, "a year without its rules takes the nearest year's")
    pg.close()
    # in 2027 the example runs into a year whose rules aren't in yet: the tax tab says so
    pg = tracker(browser, base, example="employee", today="window.TR_TODAY = '2027-02-15';")
    pg.click("#tab-tax")
    note = pg.inner_text("#tRules")
    check("2027 rules aren't in the tracker yet" in note and "2026" in note, f"the tax tab says which year's rules it used ({note!r})")
    pg.click("[data-ty='2026']")
    check(pg.locator("#tRules").is_hidden(), "and says nothing for a year whose rules are in")
    check(not pg.errors, f"no console errors {pg.errors[:2]}")
    pg.close()


def test_exports(browser, base):
    print("tracker: CSV, backup and PDF")
    pg = tracker(browser, base, example="employee")
    pg.click("#tab-data")
    with pg.expect_download() as d:
        pg.click("#dCsv")
    lines = pathlib.Path(d.value.path()).read_text(encoding="utf-8-sig").strip().split("\n")
    check(len(lines) == 583 and lines[0].startswith("date,payee,text"), f"all payments as CSV with a header ({len(lines)} lines)")
    with pg.expect_download() as d:
        pg.click("#dBackup")
    backup = json.loads(pathlib.Path(d.value.path()).read_text(encoding="utf-8"))
    check(backup["app"] == "mrm-tracker" and len(backup["data"]["tx"]) == 582 and not any(k.startswith("_") for k in backup["data"]["tx"][0]), "a backup holds every payment and nothing internal")
    for b, label in (("#dPdfM", "month"), ("#dPdfY", "year")):
        with pg.expect_download() as d:
            pg.click(b)
        data = pathlib.Path(d.value.path()).read_bytes()
        check(data[:4] == b"%PDF" and len(data) > 3000, f"the {label} report is a PDF ({len(data):,} bytes)")
    pg.click("#tab-tax")
    with pg.expect_download() as d:
        pg.click("#tCsv")
    tax = pathlib.Path(d.value.path()).read_text(encoding="utf-8-sig").strip().split("\n")
    check(len(tax) > 10 and all(("Werbungskosten" in l or "Sonderausgaben" in l or "35a" in l or "extraordinary" in l.lower()) for l in tax[1:]), f"the year list for the tax return has only lines that may count ({len(tax) - 1})")
    # restore the backup into an empty page
    pg.evaluate("() => localStorage.clear()")
    pg.reload(wait_until="networkidle")
    check(pg.locator("#app").is_hidden(), "after clearing the storage the page is empty")
    pg.set_input_files("#file", files=[{"name": "backup.json", "mimeType": "application/json", "buffer": json.dumps(backup).encode()}])
    pg.wait_for_selector("#app:not([hidden])")
    n = pg.evaluate("() => [TR_TEST.S.tx.length, TR_TEST.S.tx.filter(x => x.how === 'user').length]")
    check(n[0] == 582 and n[1] == sum(1 for x in backup["data"]["tx"] if x.get("how") == "user"), f"the backup comes back with the hand choices ({n})")
    # the visitor's verdict: payments the tracker sorted, and how many of them the visitor changed
    pg.click("#tab-data")
    kept = pg.inner_text("#dSort")
    m = re.search(r"sorted (\d+) payments itself and you changed (\d+) of them: ([\d.]+%) kept", kept)
    check(m and int(m[1]) > 570 and m[2] == "0" and m[3] == "100.0%", f"the example's hand choices were all payments no rule knew ({m and m[0]!r})")
    pg.evaluate("() => { const x = TR_TEST.S.tx.find(y => y.m === 'amazon eu'); TR_TEST.setCat(x.id, 'work'); }")
    pg.click("#tab-data")
    kept = pg.inner_text("#dSort")
    check("you changed 1 of them" in kept, "changing a payment a rule sorted counts against the tracker")
    pg.click("#tab-pay")
    pg.click("#undoBtn")
    pg.click("#tab-data")
    check("you changed 0 of them" in pg.inner_text("#dSort"), "undo takes the change back")
    check(not pg.errors, f"no console errors {pg.errors[:2]}")
    pg.close()


def test_storage(browser, base):
    print("tracker: overlapping imports, a later month, deleting")
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    ctx.add_init_script("window.TR_TODAY = '2027-02-15';")
    pg = ctx.new_page()
    pg.goto(base + "tracker/", wait_until="networkidle")
    check(pg.evaluate("() => localStorage.getItem('mrm-tracker')") is None, "nothing is stored before the first import")
    pg.click("[data-ex=employee]")
    pg.wait_for_selector("#app:not([hidden])")
    r = pg.evaluate("() => ({last: TR_TEST.I.last, max: TR_TEST.S.tx.map(x => x.d).sort().pop()})")
    check(r["last"] == "2027-02" and r["max"] <= "2027-02-15", f"the example always ends in the running month ({r})")
    csv = (pathlib.Path(__file__).resolve().parent.parent / "docs" / "tracker" / "example-employee.csv").read_bytes()
    pg.evaluate("() => { const S = TR_TEST.S; S.example = null; }")
    pg.set_input_files("#file", files=[{"name": "export.csv", "mimeType": "text/csv", "buffer": csv}])
    st = pg.inner_text("#status")
    check("were already here" in st or "new payments" in st, f"loading an export again reports what was already there ({st[:80]!r})")
    pg.click("#tab-data")
    pg.click("#dDelete")
    check("again" in pg.inner_text("#dDelete"), "delete asks for a second click")
    pg.click("#dDelete")
    left = pg.evaluate("() => ['mrm-tracker', 'mrm-link', 'mrm-link-back'].map(k => localStorage.getItem(k))")
    check(left == [None, None, None] and pg.locator("#app").is_hidden(), "delete everything removes the tracker's storage")
    ctx.close()


def test_link(browser, base):
    print("tracker: the optional link with the risk check")
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, bypass_csp=True)
    ctx.add_init_script(TODAY)
    pg = ctx.new_page()
    pg.goto(base + "tracker/", wait_until="networkidle")
    pg.click("[data-ex=freelancer]")
    pg.wait_for_selector("#app:not([hidden])")
    pg.click("#tab-data")
    check(pg.evaluate("() => localStorage.getItem('mrm-link')") is None, "the link is off until turned on")
    pg.check("#linkOn")
    L = pg.evaluate("() => JSON.parse(localStorage.getItem('mrm-link'))")
    check(L and L["source"] == "tracker" and L["from"] == "2025-12" and L["to"] == "2026-10" and L["rev"] > 40000 and L["ebit"] < L["rev"], f"on: yearly totals, never single payments ({L and {k: L[k] for k in ('rev', 'ebit', 'rent')}})")
    check(set(L) <= {"v", "source", "at", "from", "to", "months", "form", "rev", "food", "rent", "fuel", "ebit", "cash", "surplus"}, "only totals are shared")
    tool = ctx.new_page()
    tool.goto(base + "?from=tracker", wait_until="networkidle")
    check(tool.evaluate("() => !$('upModal').hidden && !$('upApply').disabled"), "the risk check opens its import with the tracker's totals, on any plan")
    tool.click("#upApply")
    tool.wait_for_function("() => frame === 0")
    v = tool.evaluate("() => ({rev: V.rev, ebit: V.ebit, payroll: V.payroll, loan: V.loan, form: V.taxForm, note: $('presetNote').textContent})")
    check(v["rev"] == L["rev"] and v["ebit"] == L["ebit"] and v["payroll"] == 0 and v["loan"] == 0 and v["form"] == "free", f"the risk check uses them; what the tracker can't know starts at zero ({v})")
    check(v["note"] == "From the expense tracker", "and says where its figures came from")
    back = tool.evaluate("() => JSON.parse(localStorage.getItem('mrm-link-back'))")
    lost = tool.evaluate("() => Math.round(Math.max(0, -LAST.hero.p5) / 100) * 100")
    check(back and back["lost"] == lost and back["asOf"], f"the bad year goes back to the tracker ({back and back['lost']})")
    pg.reload(wait_until="networkidle")
    pg.click("#tab-data")
    check("a bad year could cost your business" in pg.inner_text("#dLink"), "the tracker shows it as a buffer to save for")
    tool.click("#presets button >> nth=0")
    tool.wait_for_function("() => frame === 0")
    check(tool.evaluate("() => JSON.parse(localStorage.getItem('mrm-link-back')).lost") == lost, "an example in the risk check doesn't overwrite it")
    pg.uncheck("#linkOn")
    check(pg.evaluate("() => localStorage.getItem('mrm-link')") is None, "off again: the totals are gone")
    tool.reload(wait_until="networkidle")
    check(tool.evaluate("() => $('trackerBtn').hidden"), "and the risk check no longer offers them")
    ctx.close()
    pg = tracker(browser, base, example="employee")
    pg.click("#tab-data")
    check(pg.locator("#linkOn").count() == 0 and "Freelancer" in pg.inner_text("#dLink"), "for the employed the link explains itself instead")
    pg.close()


def test_prices(browser, base):
    print("tracker: what prices do to the household's spending")
    pg = tracker(browser, base, example="employee")
    pg.click("#tab-year")
    pg.wait_for_function("() => document.querySelector('#yPrices').textContent.includes('%')")
    r = pg.evaluate("""async () => { const D = await (await fetch('../data.json')).json(), p = TR_TEST.CORE.prices(TR_TEST.I, D), c = D.current;
        return {p, c: {food: c.food, hicp: c.hicp, elec: c.elec, gas: c.gas}}; }""")
    p, c = r["p"], r["c"]
    want = p["shares"]["groceries"] * c["food"] + p["shares"]["energy"] * (c["elec"] + c["gas"]) / 2 + p["shares"]["rest"] * c["hicp"]
    check(abs(p["rate"] - want) < 1e-9 and abs(sum(p["shares"].values()) - 1) < 1e-9, f"the household's rate weights the latest price changes by its own spending ({p['rate']:.2f}% against {c['hicp']}%)")
    check(abs(p["extra"] - p["spend"] * p["rate"] / 100) < 0.01, "and next year's extra cost follows from it")
    pg.close()


def test_pages(browser, base):
    print("tracker: English and German, desktop and phone, counts")
    for path in ("tracker/", "tracker/de/"):
        for width in (1440, 390):
            pg = page_with(browser, base + path, width, init=TODAY)
            pg.click("[data-ex=freelancer]")
            pg.wait_for_selector("#app:not([hidden])")
            for tab in ("month", "pay", "year", "tax", "data"):
                pg.click(f"#tab-{tab}")
                pg.wait_for_timeout(60)
                text = pg.inner_text("body")
                bad = re.findall(r"undefined|NaN|\{\d\}|\bc_[a-z_]+\b|\b[a-z]{1,4}[A-Z][a-z]{2,}[a-zA-Z]*\b", text)   # a key shown for a missing text: tKeep, aOverRun
                check(not bad, f"{path} {tab} at {width}px: no broken text or untranslated keys {bad[:3]}")
                check(pg.evaluate("document.documentElement.scrollWidth") <= width, f"{path} {tab} at {width}px: no sideways scroll")
            if width == 1440:
                lang = "de" if path.endswith("de/") else "en"
                check(pg.evaluate("document.documentElement.lang") == lang and pg.evaluate("document.querySelectorAll('h1').length") == 1, f"{path}: lang={lang}, one h1")
                tabs = pg.evaluate("() => [...document.querySelectorAll('[role=tab]')].map(b => [b.getAttribute('aria-selected'), b.getAttribute('aria-controls')])")
                check(len(tabs) == 5 and sum(1 for s, _ in tabs if s == "true") == 1, "five tabs, one selected")
                pg.focus("#tab-data")
                pg.keyboard.press("ArrowRight")
                check(pg.evaluate("document.activeElement.id") == "tab-month", "arrow keys move between the tabs")
            check(not pg.errors, f"{path} at {width}px: no console errors {pg.errors[:2]}")
            pg.close()
    spy = "window.__beacons = []; navigator.sendBeacon = (u, d) => { window.__beacons.push(JSON.parse(String(d))); return true; }; window.MRM_COUNT_ANYWHERE = true;" + TODAY
    pg = page_with(browser, base + "tracker/de/", init=spy)
    pg.click("[data-ex=employee]")
    pg.wait_for_selector("#app:not([hidden])")
    pg.set_input_files("#file", str(BANKS / "ing.csv"))
    pg.wait_for_function("() => window.__beacons.length >= 2")
    b = pg.evaluate("window.__beacons")
    check(b == [{"page": "tracker", "event": "view", "lang": "de"}, {"page": "tracker", "event": "import", "lang": "de"}], f"anonymous counts: the view and a bank file read, not the example {b}")
    pg.close()
    pg = page_with(browser, base + "tracker/", init=spy.replace("window.MRM_COUNT_ANYWHERE = true;", ""))
    check(pg.evaluate("window.__beacons.length") == 0, "nothing is counted off the live site")
    pg.close()


if __name__ == "__main__":
    base = serve()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for t in (test_banks, test_example, test_pace, test_learning, test_cash, test_tax, test_tax_years, test_exports, test_storage, test_link, test_prices, test_pages):
            t(browser, base)
        browser.close()
    print(f"\n{len(failures)} failed" if failures else "\nall checks passed")
    sys.exit(1 if failures else 0)
