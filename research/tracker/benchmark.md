# Sorting benchmark

How well the expense tracker sorts payments, on simulated bank statements whose true categories are known:
50 households (25 employed, 25 freelancers), twelve months each, 31,605 payments, read
through the DKB and Sparkasse CSV formats. Made by `node research/tracker/benchmark.mjs 25` (17.7 s); the
statements come from `sample.mjs`, the sorting from `site/static/tracker.js` as it runs on the page.

Columns: sorted = share of payments the tracker put in a category; right = share of those in the true category;
euros = share of all the money that ended up in the right category; wrong = payments sorted into the wrong category
(the silent errors: nothing points at them); not sorted = payments left for the visitor; choices = what the visitor
has to do, one choice per payee, since a choice sorts the other payments to that payee too. Counts are per household
for the first import and per household and month after that.

## First import: a year at once, nothing sorted by hand

| shops' names | sorted | right | euros | wrong | not sorted | choices |
|---|---|---|---|---|---|---|
| stay the same | 90.3% | 99.9% | 89.7% | 0.56 | 61.00 | 9.70 |
| change (branch, district) | 90.5% | 99.8% | 89.4% | 0.90 | 60.24 | 13.60 |

## Month by month, after the visitor fixes each month (months 2 to 12)

| shops' names | sorted | right | euros | wrong | not sorted | choices |
|---|---|---|---|---|---|---|
| stay the same | 99.1% | 99.9% | 98.2% | 0.05 | 0.50 | 0.53 |
| change (branch, district) | 99.1% | 99.9% | 98.1% | 0.06 | 0.50 | 0.53 |

By method, names changing (share of payments, right):
- rule: 90.3% of payments, 99.9% right
- memory: 7.7% of payments, 100.0% right
- model: 1.1% of payments, 96.8% right

## The model's settings (names changing, month by month)

| model | sorted by the model | model right | sorted | wrong | not sorted | choices |
|---|---|---|---|---|---|---|
| off (rules and payee memory only) | 0.0% | – | 98.4% | 0.05 | 0.86 | 0.86 |
| the page: evidence 90%, at least 70% sure | 1.1% | 96.8% | 99.1% | 0.06 | 0.50 | 0.53 |
| evidence 90%, at least 50% sure | 1.1% | 96.0% | 99.1% | 0.07 | 0.48 | 0.51 |
| evidence 90%, at least 90% sure | 0.9% | 97.6% | 98.9% | 0.06 | 0.58 | 0.60 |
| evidence 50% ("mostly"), at least 70% sure | 1.2% | 87.8% | 99.2% | 0.12 | 0.44 | 0.53 |
| no evidence rule, at least 70% sure | 3.7% | 82.7% | 99.7% | 0.38 | 0.17 | 0.53 |

First import with the same settings (per household, names changing): model off 0.50 wrong and 61.18 not sorted; the page 0.90 wrong and 60.24 not sorted; evidence 50% 8.24 wrong and 47.48 not sorted; no evidence rule 28.78 wrong and 6.70 not sorted.

The evidence rule: the model only sorts a payment when one of its own words (payee, payment text, the bank's
category) has been seen almost only (90% of the time) with that category. Without it, naive Bayes falls back on the
most common category for payments of that size and sign; at 50% a word shared by many payees, such as a district in
the card payment's name, passes for evidence.

Simulated data: real statements are messier (more shops, more one-off payees, shared accounts), so read these as
how the parts compare, not as a promise for any one account.
