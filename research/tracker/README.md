# Expense tracker: simulated statements and the sorting benchmark

**Outcome (1 December 2026).** On 50 simulated bank accounts (31,605 payments with known categories), a first import sorts 90% of the payments, 99.8% of them right, and leaves about 10 to 14 choices per account (one per payee the rules don't know). After that, 99% of each month's payments are sorted, 99.9% right: about one choice every two months. Two settings of `site/static/tracker.js` come from this benchmark:

- **The model's evidence rule.** The naive Bayes model only sorts a payment when one of its words has been seen almost only (90% of the time) with the predicted category. At 50% ("mostly"), a word shared by many payees, such as a district in a card payment's name, passed for evidence: twice the wrong categories each month, and 8 instead of 1 per account at the first import. Without the rule, 29 per account.
- **Branch numbers in the payee key.** "VINZENZMURR 22" and "VINZENZMURR 07" are one payee now, so the payee memory (100% right) sorts what the model used to guess.

With the model off, the visitor has 0.86 choices a month instead of 0.53; the model sorts 1.1% of payments, 96.8% of them right.

**Question.** How much of the sorting do the rules, the payee memory and the model each do, how often are they wrong without anyone noticing, and how much work is left for the visitor?

## Files

- `sample.mjs`: one household's year of payments, employed or freelance, with the true category of each. Real chains (the rules know most of them) and local places they can't know. `node research/tracker/sample.mjs` writes the page's two examples (`site/data/tracker-*.csv`, DKB and Sparkasse formats). With `{vary: true}` shops' names change between payments the way card payments do.
- `benchmark.mjs`: reads each simulated year back through its bank's CSV format and sorts it with the page's own code, first all at once and then month by month with a visitor who fixes each month's mistakes. `node research/tracker/benchmark.mjs [households per kind]` writes `benchmark.md` (the tables) and `benchmark.json` (the counts).

## Limits

Simulated statements are tidier than real ones: fewer shops, fewer one-off payees, one person per account. The figures compare the parts and the settings; they don't promise an accuracy on any one account. The page's own measure is in its Your data tab: how many of the tracker's choices the visitor changed.
