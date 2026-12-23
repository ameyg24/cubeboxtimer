# Model Evaluation

How CubeBox's competition-prediction models are trained and scored. All of
this is pure TypeScript in `src/analytics` - no ML framework, no server,
no persisted model state.

## Why walk-forward evaluation

Competitions are a time series, and features include history-dependent
values (prior competition count, days since the last competition, the
rule-based model's error on the previous competition). A random
train/test split would let a model train on the future of the very
competition it is scored on. Instead, every evaluated competition is
predicted using only competitions strictly before its date - equal timestamps
excluded - and features computed as of that date. The [walk-forward iterator](../../src/analytics/backtesting.ts)
groups equal timestamps and delays label updates until every tied target
has been scored. Tests change future data and verify that earlier
predictions remain identical.

## Dataset builder (`mlDataset.ts`)

One deterministic source of truth for model-ready rows: one row per usable
competition (feature vector as of its date via `featuresForWindow`,
official average as the target), the walk-forward cases built from those
rows, dataset statistics, and a numeric feature-matrix projection in the
exact column order the models train on (`MODEL_FEATURE_KEYS`).
`modelComparison.ts` consumes this instead of assembling rows itself.

## Baselines

Three naive predictors run through the same walk-forward cases as the
models, because a model that can't beat "predict your practice mean"
hasn't earned its complexity: the all-history practice mean, the
rule-based model's own 14-day practice window without its adjustment, and
carrying the previous competition's average forward. On a metrics tie the
simplest predictor wins the best-model selection - a model must strictly
beat the baselines. Baselines produce point predictions only and never
appear in calibration.

## Why ridge regression and k-NN

Per-user, per-event training data is tiny - often fewer competitions than
features. Plain least squares is unsolvable there; ridge (closed-form,
fixed λ=1 on standardized features) stays well-defined at any sample size.
Weighted k-NN is the natural non-parametric counterpart: "competitions
where your form looked like this went like this," on the same
standardized feature space. Both degrade to no-prediction rather than
fabricating a number, and both are compared against the baselines and the
rule-based model (`competitionPrediction.ts`) using the same cutoffs and
metrics (`mlEvaluation.ts`: MAE, median AE, RMSE, MAPE, bias).

## Feature ablation

`runFeatureAblation` builds the chronological dataset once. Each variant
removes one column and refits ridge and weighted k-NN from the earlier
rows in each fold, including recomputing standardization. Baselines and
the rule predictor are independent of those columns and are skipped. Read
the deltas directionally: with this few competition labels, small MAE
differences are noise, and the output deliberately does not rank them.

## Walk-forward performance

From a checkout with baseline commit
[`0909475`](https://github.com/ameyg24/cubeboxtimer/commit/0909475ce5e10922c585a4afefb462847d44a1de)
in the local Git history, run the following commands. The
[runner](../../scripts/walkForwardBench.sh) extracts the prior analytics
code with `git archive` into a temporary directory.

```sh
npm ci
npm run benchmark:walk-forward
npm run verify:forecasts
```

The [paired benchmark](../../scripts/walkForwardBench.ts) runs both revisions
in one process on 25,000 ordered synthetic solves (seed 42, 25 per day, including
+2 and DNF penalties). It uses 14-day practice windows and 24 simulated
competitions spaced 40 days apart, starting at 17,000 ms and increasing by
10 ms each time. It checks the dataset and backtest for exact equality,
then checks the full outputs after each pair outside the timed region.
Each task uses five warm-up pairs and 101 measured pairs, alternating
execution order and timing each call with `performance.now()`.

Local results on an Apple M4 with Node 24.13.0, in milliseconds per call.

| Task | Prior p50 / p95 / p99 | Updated p50 / p95 / p99 | Median speedup |
| --- | --- | --- | --- |
| Six predictors | 197.250 / 207.805 / 217.001 | 3.168 / 3.665 / 3.869 | 62.3× |
| Feature ablation | 987.786 / 1051.985 / 1313.632 | 3.048 / 3.902 / 4.231 | 324.1× |

The prior code rebuilt backtests for individual rows and repeated the full
comparison for each ablation. The new pass groups targets by cutoff, reuses
prior errors and advances two window boundaries through ordered solves.
Ablation now shares the dataset across five feature sets and refits only
ridge and k-NN. Unordered or undated histories retain the original filtering
path to preserve input order. Processing overlapping windows still costs
time, and total training rows across folds can grow quadratically with
competition count.

The separate [verification run](../../scripts/verifyForecasts.ts) compared
1,000 synthetic histories with the baseline. All comparison outputs matched,
including 42,000 forecast entries counting unavailable predictions.
These measurements cover analytics only. They exclude storage, worker
messaging and rendering. Garbage collection and scheduling can affect tail
latency, especially p99. This experiment measures computation time and
preservation of outputs. Real-world forecast accuracy remains unmeasured.

## Matched synthetic forecasts

Run `npm run benchmark:matched` after `npm ci` to print the full precision
metrics. Run `npm run verify:matched` to recompute them and check this
table, including method labels, column order and rounding to two decimals.
The
[study](../../scripts/forecastStudy.ts) replays seeds 1 through 1,000
from the [sample generator](../../scripts/benchmarkData.ts). Each history
contains 272 practice solves and eight simulated competitions. Models are
fit separately for each history. No user data or public WCA results enter
this experiment.

The first competition supplies history and ridge needs two earlier usable
targets. The [matching step](../../scripts/matchedForecasts.ts) keeps only
targets with a prediction from every method. That leaves six forecasts per
history and 6,000 matched targets per method. The application also shows
each method's available-case metrics, which can have different denominators.

| Method | MAE (ms) | RMSE (ms) | MAPE |
|---|---:|---:|---:|
| Historical practice mean | 287.82 | 343.55 | 2.29% |
| 14-day practice mean | 624.56 | 660.83 | 4.87% |
| Previous competition | 325.37 | 377.13 | 2.56% |
| Rule-based | 197.08 | 245.97 | 1.54% |
| Ridge | 370.96 | 1,331.45 | 2.86% |
| Weighted k-NN | 593.58 | 627.46 | 4.69% |

Ridge lowered MAE by 40.6% relative to the 14-day mean. The historical
practice mean and previous competition both beat ridge. Its high RMSE
also shows sensitivity to large errors. The rule predictor had the lowest
MAE. All seeds share a gradual improvement trend and an official result
about 6% slower than the underlying practice level, which favors estimating
a practice-to-competition adjustment. These simulations test the evaluation
pipeline and cannot establish accuracy on real competitors.

## Attribution

Two explanation forms, both model mechanics rather than feature
importance. For ridge, `LinearRegressionFit.explain` returns the exact
additive terms of the fitted formula - intercept (training mean) plus one
signed contribution per feature, summing to the prediction; for a linear
model this is what SHAP reduces to under feature independence, which does
not hold here, so correlated predictors share attribution arbitrarily
under shrinkage. For k-NN, `explainNearestNeighbors` returns the specific
competitions the prediction was averaged from, with distances, normalized
weights, and per-neighbor contributions. Neither says which feature
*matters* - ablation is the predictive-value view; these describe how a
number was computed.

## Error notes

`computeErrorNotes` attaches deterministic flags to each walk-forward
case - few practice solves, high variance, a large applied competition
gap, low confidence at the time, interval miss - using the coach's
existing thresholds, no new ones. These are per-case observed
associations, not a failure taxonomy: at this label count there is no
distribution to summarize.

## Benchmark

`npm run benchmark:models` renders the whole pipeline - dataset, model
comparison, calibration, ablation, explanations, error notes - for a
committed synthetic fixture (`scripts/benchmarkData.ts`) and prints to
stdout. The output is labeled as sample data and contains no timestamps;
identical input renders identical text. Real user data is per-user and
local, so the benchmark never sees it - its numbers describe the fixture,
not the product.

## Calibration (`calibration.ts`)

The rule-based prediction ships a confidence interval, so we also measure
whether those intervals deserve confidence: over walk-forward cases, how
often did the interval contain the actual official average (bounds
inclusive), how wide were the intervals, and did misses skew toward under-
or over-prediction. This is empirical coverage on one user's history - not
a significance test, and no causal claim.

## Limitations

- Sample sizes are small (competitions per user per event), so metric
  rankings between models can flip as history grows.
- Single-subject data: nothing here generalizes across users, and there is
  no cross-user corpus by design (local-first storage).
- The four features are correlated, so ridge attribution splits credit
  arbitrarily between them; treat contributions as arithmetic, not
  importance.
- MAPE assumes strictly positive actuals - true for solve averages.
- Intervals come from the rule-based model only; the regression and k-NN
  models produce point estimates without uncertainty.
- Nothing here is causal inference: one subject, no interventions, no
  controls - every output is an observed association.

## What would be tried next

- Interval estimates for the statistical models (e.g. residual-quantile
  bands) so calibration can compare all three.
- A pinball/quantile loss alongside coverage, so interval *width* is
  scored, not just hit rate.
