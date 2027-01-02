# CubeBox Architecture

This document describes how CubeBox is structured.

## Overview

CubeBox is a React single-page application built with Vite, organized into three
layers:

1. **UI (React/JSX)** - components in `src/components` plus the `App.jsx` shell
   handle the timer, inspection, dashboard, and charts. Session and solve state
   (including offline-first Firestore sync) is extracted into the
   `useSolveSessions` hook (`src/hooks`), which components call into rather than
   owning that state themselves.
2. **Analytics (TypeScript)** - `src/analytics` is a pure, framework-free module
   that computes every solve statistic, including personal-record detection
   (`records.ts`). It has no React, Firebase, or browser dependencies.
3. **Persistence** - `src/storage` owns durable local data behind a small
   typed repository interface backed by IndexedDB; `src/firebase` initializes
   Firebase Authentication and Cloud Firestore. When Firebase is unconfigured,
   or the user is offline or signed out, the app runs entirely on the local
   repository. Small synchronous values (UI preferences, the active session
   id, the offline write queues) stay in `localStorage`.

```mermaid
flowchart TD
    subgraph UI["UI layer - src/components + App.jsx"]
        Timer["Timer / InspectionTimer"]
        Dashboard["Dashboard (stats, charts, Records tab)"]
        SolveList["SolveList"]
    end

    Hook["useSolveSessions hook - src/hooks"]

    subgraph Analytics["Analytics layer - src/analytics (pure TS)"]
        Averages["averages.ts / sessionStats.ts"]
        Records["records.ts"]
    end

    subgraph Persistence["Persistence layer"]
        Repository["IndexedDB repository - src/storage (signed out)"]
        Firestore["Cloud Firestore (signed in)"]
    end

    Timer -- "completed solve" --> Hook
    Hook -- "allSolves / eventSolves" --> Dashboard
    Hook -- "allSolves" --> SolveList
    Dashboard -- "solves" --> Averages
    Dashboard -- "solves" --> Records
    Hook <--> Repository
    Hook <--> Firestore
```

Data flows one way through the analytics layer: components pass solve arrays
in and get back plain, presentation-ready results - nothing in `src/analytics`
ever reaches back into React state or storage. The heavy computations run in
a dedicated Web Worker (see "Analytics worker" below); the module itself is
identical on both threads.

## Analytics module

All statistics are derived from a list of solves. A solve has the shape:

```ts
{ millis: number; penalty?: "DNF" | "+2" | null }
```

Functions are pure and return a discriminated result rather than mixing numbers
and strings:

```ts
type AverageResult =
  | { status: "ok"; valueMs: number }
  | { status: "dnf" }
  | { status: "insufficient" };
```

Consumers decide presentation: the dashboard renders `dnf` and `insufficient` as
text, while charts map them to gaps (`null`). All computation is done in
milliseconds; UI consumers convert to seconds for display.

### Statistic semantics (WCA-style)

- **mean** - arithmetic mean of all valid solves. DNFs are excluded; +2 penalties
  are applied.
- **mo3** - arithmetic mean of three solves, no trimming. Any DNF makes the result
  a DNF.
- **aoN** (ao5, ao12, ao50, ao100) - drop the fastest and slowest `ceil(5%)`
  solves and average the remainder. DNFs sort as the slowest, so they are trimmed
  first; the result is a DNF only when a DNF survives the trim (i.e. there are more
  DNFs than the trim count).
- **best / worst** - fastest / slowest single valid solve, with +2 applied.

### Personal records (`records.ts`)

A record is fully derivable from the solve list itself - it doesn't need any
data that isn't already sitting on each solve (`id`, time, penalty,
timestamp). `computeRecordHistory` replays a chronologically-sorted solve
list once and reuses `rollingAverageOfN` (rather than a second averaging
implementation) to find every point where a new best was set, for the single
time and each aoN window.

The worker keeps one volatile [record cache](../../src/worker/recordCache.ts)
for an event with 256 or more supported solves. The full, versioned dataset
remains authoritative. A full snapshot requires a validation scan and an
exact chronological prefix comparison on ID, time, penalty and timestamp.
Interleaved sessions first go through a stable chronological sort.

For a successful patch the worker can often skip both scans. The
[record update plan](../../src/worker/recordPatch.ts) describes the current
chronological history as a committed prefix plus at most 1,024 pending rows,
or a committed history with one deferred older edit.
Only the matching worker-owned array can consume this plan. Multiple updates
may arrive between record queries. The C++ windows change only on a query.

- For ordered data, a suffix replacement keeps the prefix before the cut.
  The replacement must be chronological and start no earlier than that prefix ends.
- Even for interleaved sessions, a new batch later than the current maximum
  time can append chronologically. A tie with that maximum is safe at the
  physical end. In the middle, stable sorting may change which solve wins.
- A single removed solve can be the chronological last row even in the
  middle of the flattened array. The worker checks that its timestamp
  equals the maximum and strictly exceeds the second newest timestamp.
  It reads those positions from the pending queue and committed prefix,
  ignoring any earlier removals still awaiting a query. A match cuts one
  chronological row. The replacement batch must follow the retained
  history, with a tie at the boundary allowed only at the physical end.
  The raw array remains marked unordered.
- For a tied maximum, a single removal, correction or insertion in the
  middle can preserve stable order if the complete tie group surrounds
  the edit. The worker counts equal-time neighbors on both sides of the
  patch, excluding inserted rows and including the displaced maximum
  when present. Subtracting this count from the old length must give
  the first chronological position with that timestamp. The preceding
  timestamp must be strictly smaller, or the group must begin at zero.
  This check uses the committed prefix and any pending edits.
- Within that group, stable sorting preserves the raw order. The worker
  retains the earlier neighbors and queues the insertion followed by the
  later neighbors. It checks that any replacement fits between the two
  sides. Split groups, more than 1,024 old ties or an oversized replay
  queue trigger the full check. See the [tie benchmarks](worker-delivery.md#stable-replay-for-tied-timestamps).
- For a single earlier deletion or a correction at the same timestamp,
  the pending queue can replay up to 1,024 rows. Ordered input gives the exact
  position even with ties. Otherwise a binary search finds the first row
  at the displaced timestamp across the committed prefix and pending queue.
  A check just before the search range catches ties spanning its boundary.
  A match inside the queue changes only that queue. A match in the prefix
  moves the surviving suffix ahead of any queued edits for replay.
  See [recent edit measurements](worker-delivery.md#repairing-recent-solves).
- When several earlier solves share a timestamp, the worker counts equal
  neighbors on either side of the edit in session order. The count plus
  the displaced solve must cover the entire chronological group. It checks
  the last timestamp in that span and the one immediately after it.
  Stable sorting then places the edited solve at the first matching index
  plus the number of left neighbors. Split groups still need a full check.
  See [shared timestamp measurements](worker-delivery.md#recent-edits-with-shared-timestamps).
- For an isolated edit at least 1,024 solves back, the worker can instead
  retain a single replacement or deletion at a known chronological index.
  It uses the raw index for ordered rows or searches the committed history
  and verifies tie order for merged sessions. The committed array and
  stream stay untouched until a query. Another structural change before
  that query invalidates the deferred edit and requires exact comparison.
- A metadata edit preserves the plan only if all four record fields still
  match at every replaced position. Other edits, backfills, nonfinite
  timestamps or excess pending work require full checking on the next query.
  A rejected patch changes neither the plan nor the dataset.

The record stream owns [one Wasm instance](../../cpp/records.md) containing
four C++ rolling windows. Each arrival returns a bitmask indicating strict
improvements to ao5, ao12, ao50 and ao100. TypeScript reads only those
averages and stores IDs, timestamps and previous marks in the timeline.
A single-solve record appears first when several marks improve together.

On rewind the worker discards records from the cut and restores the four
thresholds from the surviving timeline. It sends up to 99 chronological
prefix solves to Wasm once each. C++ routes each input to windows that
need it, for at most 163 internal window updates. The worker then replays
the changed suffix. Position-based checkpoints handle
repeated IDs and timestamps. Switching the requested event, removing an event
or restarting the worker drops the state. Short histories, unsupported times
and unavailable Wasm use full replay.

When a query drains the queue, the worker also considers the older-edit
strategy if the cut has at least 160 newer solves in the committed history.
The queue must describe a single net replacement or deletion at the cut.
The worker checks its length and compares every following row with the
corresponding committed row, using identity or all four record fields.
A mismatch keeps the full suffix replay. Several updates to the same row
can still qualify. This comparison is bounded by the queue size and adds
no per-solve index. See the [crossover experiment](worker-delivery.md#measuring-the-replay-crossover).

For a qualifying edit, the [record stream](../../src/analytics/recordStream.ts)
can stop replay early. A replacement at index i can affect only windows
ending at i through i + 99. Deleting i removes that ending and leaves at
most 99 later affected endings. Subsequent windows have identical inputs.
The stream checks whether the old interval contains any record. If it does
not, the worker restores thresholds from just before i and checks the
changed interval for new records. If either timeline has a record in that
interval, the worker replays from i to the end because later thresholds
can differ. Otherwise it retains the timeline, adjusts positions after a
deletion and seeds the live tail for the next append.

This bounds the number of affected window endings for edits that leave
the interval free of records. Scanning and copying the record timeline
still costs up to O(P), and deleting a row shifts later array entries.
See [timings and fallback cases](worker-delivery.md#historical-record-repair).

The cache retains four fields per solve plus one position per personal record.
It references the worker's existing array and queues only bounded extra row
references. A validated append of K solves takes O(K + P) amortized work for
record updates and the detached response with P record events. For one
dense session, locating a tracked edit takes constant time plus any
adjacent run of identical references. For S dense sessions, identifying
the unchanged outer sessions takes O(S). Copying and merging immutable
arrays still takes O(N) for N solves.

A private event array can already contain the next version when the record
cache sees a patch. The prior length is the sum of the committed prefix
length and pending count. The cache checks that applying the range to that
length gives the observed new length before queueing a chronological update.
Old values come from the displaced rows or the detached prior array.
This prevents a penalty edit from comparing equal to itself and lets
review flags change without replaying the timeline. In-place truncation
returns no displaced rows. If the array is unordered, that case needs
the full check. See [worker storage measurements](worker-delivery.md#private-worker-arrays)
and [correction benchmarks](worker-delivery.md#correcting-the-newest-solve).

### Competition performance prediction (`competitionPrediction.ts`)

`predictCompetitionResult` extrapolates from practice data to a likely
official result: for every past `CompetitionResult`, it compares the
practice average in the `computePracticeWindow` immediately before that
competition against the official average, and averages that gap
(`computeAdjustmentFactor`) into a single, fully transparent adjustment
factor - applied to the current practice window to produce a prediction.
Confidence (`computeConfidence`) is a fixed rule ladder over sample size and
gap variance, not a fitted score. Like `records.ts`, this reuses existing
analytics (`mean`, `rollingAverageOfN`, `computeSessionStats`) rather than
re-deriving them, and computes nothing that isn't already derivable from
solves and competition results.

This is surfaced in the Dashboard's Competition tab (`CompetitionTab.jsx`)
as the Prediction card and Why? section. `CompetitionResult`s can be
entered manually or imported from the WCA public API (see "WCA competition
import" below) - either way, this module only ever sees the same
persisted shape and treats both sources identically.

### Prediction backtesting (`backtesting.ts`)

`runBacktest` and model training use the same chronological iterator.
It filters unusable results, sorts by timestamp and groups ties. A group
shares one practice window and the adjustment from earlier competitions.
The iterator exposes a forecast before it adds any labels in that group.
A missing forecast leaves the last scored absolute error unchanged. Live
and historical predictions use `forecastFromPractice` for the adjustment,
confidence level and interval.

For ordered practice sessions the start and end of each window move
forward together. Solves exactly at the lower bound count. Solves at
the competition timestamp do not. Unordered or undated imports use
the original time filter in input order. A request for an earlier cutoff
also falls back to filtering, leaving the cursors intact.

Metrics (average/median absolute error, RMSE, bias) are plain arithmetic
over the resulting per-competition errors - see the formulas documented
directly in `backtesting.ts`. This is surfaced as the Competition tab's
Prediction Quality section, including a "Prediction Error Over Time" chart
built with the same Chart.js/lazy-load pattern as the Trend tab's
`StatsChart`.

### Prediction explainability (`predictionExplanation.ts`)

`explainPrediction` turns an already-computed `PredictionResult` and
`BacktestSummary` into a structured explanation - it recomputes nothing,
every field is either a direct passthrough (practice average, adjustment
factor, confidence level/interval, competitions used, DNF rate) or a plain
arithmetic reading of one (e.g. `historicalAverageErrorPct` is
`BacktestSummary.averageAbsoluteErrorPct`, reused rather than re-derived).

The one genuinely new computation is "Prediction Factors": five relative
contribution percentages (Practice performance, Historical adjustment,
Consistency, DNF history, Competition history) that sum to 100%. The
underlying prediction formula (`predicted = practiceAverage * (1 +
adjustmentFactor)`) only has two real terms, so this is **not** a
mathematically exact decomposition of that arithmetic - there's no way to
split a two-term product into five independent shares. It's a documented,
fixed-weight heuristic instead: each factor gets a plain score from fields
already on `PredictionResult` (adjustment factor magnitude, coefficient of
variation of recent practice, DNF rate, a saturating function of
competitions used, and a constant baseline for practice performance since
every prediction is unconditionally anchored to it), and the five scores
are normalized to sum to 100%. The exact formula for every score, and why
each was chosen, is documented inline in `predictionExplanation.ts` - there
is deliberately no ML, fitting, or hidden weighting here.

This is surfaced as the Competition tab's Prediction Breakdown (a detailed
summary-row card, one level more detailed than the Why? section above) and
Prediction Factors (a bar-chart breakdown reusing the same track/fill
markup as the Dashboard's Distribution tab - no new visual language).

### Model comparison (`predictionFeatures.ts`, `predictionModels.ts`, `modelComparison.ts`)

A second, additional way to predict a competition result, evaluated
side-by-side with the rule-based model above rather than replacing it.

**Feature engineering** (`predictionFeatures.ts`) turns solve + competition
history, as of one point in time, into a fixed `FeatureVector`: practice
mean/ao5/ao12/ao50, solve count, stddev, DNF/+2 rate, practice best, days
since the previous competition, the average gap between prior
competitions, prior competition count, and the rule-based model's error on
the most recent prior competition it could score. For a single request,
`buildFeatureVector` filters and sorts prior results and runs the backtest.
In batch evaluation the iterator supplies the last scored error directly.
Both paths use `featuresForWindow` to project the same values.

**Models** (`predictionModels.ts`), both operating on that same feature
vector:

- **Linear regression** - ridge regression (closed-form, standardized
  features) over practice mean, stddev, DNF rate, and prior competition
  count. Plain OLS was not an option: training rows are competitions, and
  most events have far fewer competitions than the four features, which
  OLS can't solve at all. A fixed ridge penalty (`RIDGE_LAMBDA = 1` on
  standardized, unit-variance columns) keeps the fit well-defined and
  numerically stable regardless of how few rows exist.
- **Nearest-neighbor** - weighted k-NN (`DEFAULT_KNN_NEIGHBORS = 3`) over
  the same standardized feature space, so no single raw feature (a
  practice mean in the thousands of ms vs. a 0-100 DNF rate) dominates the
  distance. An exact match is returned outright rather than diluted by a
  1/distance blend with farther neighbors.

Both degrade to `null` - never a fabricated number - exactly like the
rule-based model does with too little data.

**Evaluation** (`modelComparison.ts`) gives each target a training prefix
containing only earlier rows. Each row's features reflect what was known
at its own cutoff. A running sum and count supply the all-history mean
for ordered solves. Interleaved sessions use the original summation order.
`compareModels` scores three baselines, the rule predictor, ridge regression
and weighted k-NN on MAE, median absolute error, RMSE, MAPE and bias.
Each evaluated count reflects only the competitions it actually had enough data to score,
so a stricter model (e.g. linear regression needs 2+ usable training rows)
can legitimately evaluate fewer cases than a looser one. The best model is
the lowest MAE, tie-broken by evaluated count, then a fixed model-priority
order for full determinism. `explainBestModel` returns a fixed
sentence for which model won - a deterministic lookup, not generated
prose.

No external ML library: three models over at most a handful of
competitions per event don't need one, and a plain, from-scratch
implementation keeps every formula inspectable in the same way the
rule-based model already is.

Dataset construction (`mlDataset.ts`), the shared error metrics
(`mlEvaluation.ts`), and interval calibration (`calibration.ts`) are
documented in [`docs/architecture/model-evaluation.md`](model-evaluation.md).

This is surfaced as the Competition tab's Feature Snapshot (the live
feature vector, compact) and Model Comparison (the metrics table, with the
best model highlighted and its one-line explanation) - both sit alongside,
not instead of, the existing Prediction card and Prediction Quality
sections.

**Limitation:** with only a handful of competitions per event (the common
case), all three models are working with very little data, and their
relative ranking can shift as more competitions are added. The rule-based
model remains the default anywhere only one prediction is shown (the
Prediction card, Why?, Prediction Breakdown/Factors) - Model Comparison is
an additional, opt-in view of how the alternatives are doing, not a
replacement for it.

### Practice coach (`trainingSignals.ts`, `practiceCoach.ts`)

Answers "what should I practice next, and why?" with fixed rules over
observed data. `computeTrainingSignals` aggregates numbers only: practice
mean/stddev/DNF/+2 rate straight from `buildFeatureVector`, the
competition gap straight from `predictCompetitionResult.adjustmentFactorPct`
(never recomputed), backtest error from `runBacktest`, and days since the
last PB from `computeRecordHistory`. The only new computation is momentum -
a comparison between two adjacent 7-day practice windows. `practiceCoach.ts`
turns those signals into a readiness score (five equally-weighted
subscores), up to three focus areas from a fixed rule table (hardcoded
priority and drill per rule, array order as tie-break), and a list of
limitations when data is missing. Surfaced as the Dashboard's Coach tab.
Nothing here is persisted - it's recomputed from existing solves and
competition results on every render, the same way Model Comparison is.

Two small additions build on this without introducing any new persistence
or a bigger "engine": `trainingPlan.ts` reshapes `FocusArea[]` into Act
now / This week / Before competition buckets (the last only when a
competition date is supplied - there's no persisted "upcoming
competition" concept yet, so the Coach tab always passes `null` today).
`recommendationEvaluation.ts` replays each rule's own trigger condition
over a 60-day lookback, the same walk-forward shape as `backtesting.ts`,
to check whether the metric that fired a rule later crossed back past its
own threshold within a 14-day horizon. This is a retrospective rule check,
not a causal claim - output is "resolved" / "still active" / "not enough
later data," never "this recommendation worked."

### Analytics context (`platform/context.ts`, `platform/registry.ts`)

`createAnalyticsContext` is the single derived-data boundary between the
UI and the modules above: one immutable context per (event, solves,
competitions, now), with every output - records, prediction, backtest,
features, explanation, model comparison, signals, coach, plan, review -
computed lazily on first read and memoized for the context's lifetime.
CompetitionTab and CoachTab previously each assembled the same
filter → collapse-rounds → predict → backtest wiring by hand; both now
read from one context, so consumers can't drift apart or recompute shared
inputs. `registry.ts` lists each capability as a pipeline with an explicit
`dependencies` array mirroring the real module-level call structure, with
tests pinning that the graph is complete and acyclic. Outputs remain
deterministic and are never persisted.

### WCA competition import (`wcaImport.ts`, `wcaApi.js`, `useWcaImport.js`)

Lets a user pull their own past results from the WCA's public API instead
of typing every competition in by hand. Read-only, unauthenticated, no WCA
OAuth - `GET /api/v0/persons/{wcaId}/results` (every result the person has
ever recorded) and `GET /api/v0/competitions/{id}` (name + date, since
`/results` doesn't include either). Both were verified against the live
API before writing any code:

- **CORS is open** (`access-control-allow-origin: *` on every endpoint
  used) - a direct browser `fetch()` works with no proxy or backend. This
  was verified with `curl` and an explicit `Origin` header, since `curl`
  itself isn't subject to CORS (a browser-enforced restriction, not a
  server one) - a bare `curl` response can look CORS-less even when the
  server would happily answer a real cross-origin browser request. This is
  unauthenticated best-effort public access, not a documented SLA, which is
  why every call is wrapped with a timeout and a clear error message
  (`src/hooks/wcaApi.js`) rather than assumed to always succeed.
- There's no bulk competition-lookup endpoint, so competition metadata is
  fetched once per unique `competition_id` the person has relevant results
  for. This is capped at `WCA_METADATA_FETCH_CONCURRENCY` (4) requests in
  flight at once (`mapWithConcurrency`) rather than a single `Promise.all`,
  and a 429 is retried with backoff (honoring `Retry-After` when present)
  before that competition's results are given up on. Both were added after
  importing a real WCA ID with 100+ competitions reproduced live 429s from
  an unbounded `Promise.all` - concurrency limiting plus retry roughly
  doubled the import's success rate for that profile, but for a competitor
  with an unusually long history the WCA API can still out-throttle the
  retry budget for a handful of competitions; those results are skipped
  (`missing-competition-metadata`, counted and shown to the user) rather
  than silently dropped or blocking the rest of the import. This is a
  known limitation of relying on unauthenticated best-effort public access
  rather than a documented, rate-limit-free API.
- WCA times are centiseconds, with `-1` = DNF, `-2` = DNS, `0` = an unused
  attempt slot. A result whose *official average* is missing or DNF/DNS is
  skipped entirely rather than imported with a fabricated time -
  `CompetitionResult` has no separate DNF concept, and inventing one would
  mean teaching the rest of the Competition tab's UI to render it. `-1`/`-2`
  (`dnf-or-dns-average`) and `0`/other (`no-average`) are tracked as
  distinct `SkipReason`s, not merged, because they mean different things to
  a user reviewing why a result didn't import: one says "you DNF'd/DNS'd
  that round," the other says "that round never had an average to import in
  the first place" (e.g. a Bo1/Bo3 format that only records a best).
- A `(competition, event)` pair can have multiple rounds. The one WCA
  itself treats as "the" result is reliably the highest `round_id` in that
  group (verified against real multi-round data: first rounds always have
  a lower `round_id` than that competition's final round for the same
  event) - no need to hardcode WCA's round-type taxonomy. This is stated
  explicitly in the UI itself (the "Import from WCA" card), not just here,
  so a user isn't left guessing why an earlier round's result isn't the one
  that came in.
- Only WCA's four NxNxN speedsolving events CubeBox already supports
  (`222`/`333`/`444`/`555`) are mapped; every other WCA event (blindfolded,
  one-handed, FMC, ...) has no CubeBox equivalent and its results are
  skipped, reported to the user as a count rather than silently dropped.

All of this - ID validation, event mapping, time conversion, round
selection, and the duplicate/conflict policy below - lives in
`analytics/wcaImport.ts` as pure functions (same "no React, Firebase, or
browser dependencies" bar as the rest of `src/analytics`, even though the
subject matter is import rather than solve statistics). The actual
`fetch()` calls live in `src/hooks/wcaApi.js` instead, mirroring how the
impure Firestore REST helpers live in `firestoreRest.js` rather than in
analytics. `useWcaImport.js` orchestrates fetch → convert → dedupe →
persist and owns the import's loading/summary/error state; it calls the
exact same `addCompetitionResult`/`updateCompetitionResult` manual entry
uses, so imported results go through the same offline-first persistence
path as everything else in this document - never a second storage system.
Imported records carry `source: "wca-import"` and `wcaCompetitionId` (the
stable identifier future imports match against).

**Duplicate and conflict policy** (`checkForDuplicateOrConflict`,
`decideImportAction`) - deterministic, no fuzzy matching beyond a simple
normalized-word-overlap name check:

1. Same `wcaCompetitionId` + event as a previous import: identical values
   are skipped as `skip-already-imported`; different values (a late WCA
   results correction) deterministically update that same record - safe
   specifically because it's the same `wcaCompetitionId`, not a different
   competition being folded into an existing one.
2. Otherwise, compared against every existing record (manual or imported)
   for the same event and calendar day: identical times mean it's already
   present, tracked as `skip-duplicate`; a similar competition name with
   *different* times is a conflict, surfaced to the user rather than
   silently overwritten. Event+date matching an unrelated competition name
   is treated as two genuinely different results that happen to share a
   date. `skip-already-imported` and `skip-duplicate` are deliberately
   distinct `ImportDecision` variants, not one merged "duplicate" bucket -
   "you already imported this exact result" and "this matches something
   else you already had" are different findings, and the import summary
   explains both rather than a single opaque "skipped N."
3. The same primitive runs in the other direction: the manual "Add
   competition" form (`CompetitionTab.jsx`) checks a new entry against
   every existing record, including past imports. An exact duplicate is
   blocked outright; a conflict shows a warning and requires the user to
   resubmit unchanged to confirm - any field edit clears the pending
   warning, so a stale confirmation can never submit different data than
   what was actually reviewed. Editing an already-imported record through
   this same form no longer resets its `source` to `"manual"`, specifically
   so re-importing the same WCA result later still recognizes and updates
   it instead of creating a duplicate.

A manual record's own values are never rewritten by an import without the
user explicitly resubmitting through the conflict-confirmation flow above.

**Empty states and event scope.** Every section of the Competition tab
(prediction, historical calibration, results list, Prediction Quality) is
scoped to the currently selected cube event (`competitions.filter(c =>
c.event === cubeDimension)`) - the same selector that drives the timer and
scrambles. A note at the top of the tab states which event is in view and,
only when it would otherwise be non-obvious (`competitions.length >
competitionsForEvent.length`), that other events have results too - so a
user who just imported results across several events doesn't mistake "not
shown for 2x2x2 right now" for "wasn't imported." The prediction and
historical-calibration empty states go further than a bare "not enough
data": both build the actual sentence from the real counts (e.g. "CubeBox
found 5 3x3x3 competitions, but 0 have practice solves recorded in the
`DEFAULT_PRACTICE_WINDOW_DAYS` days before the competition date"), repeat
those counts as a small breakdown, and the prediction card adds a concrete
next step ("Add past practice solves near those competition dates, or
record future practice before your next competition") - see "Backfilling
practice solves" below for the UI that instruction points at.

### Backfilling practice solves (`SolveList.jsx`, `useSolveSessions.js`)

Importing WCA history is only useful to the prediction model if there's
practice data near each competition's date - for anyone who started using
CubeBox after those competitions happened, that data doesn't exist yet.
Two additions close that gap, both living in `SolveList.jsx` (the same file
that already handled solve deletion) rather than a new component, since
they're really the same "manage past solves" concern:

- **Delete is now always reachable, not just on hover/focus.** The
  hover/keyboard-revealed action bar (+2, DNF, delete) still exists for
  quick access, but every row also renders a persistent, smaller delete
  button (`Delete solve N`, a distinct accessible name from the action
  bar's plain `Delete solve`) whenever that fuller bar isn't showing. Touch
  devices have no hover state at all, so without this a delete control
  would have been practically unreachable there - keyboard deletion
  (arrow-key row focus + Delete/Backspace) and the "Undo last solve" button
  are both unchanged.
- **"+ Add past solve"** (in the list header and the empty state) opens a
  form - event, date, penalty (none/+2/DNF), time in seconds - and calls
  the exact same `addSolve` the live timer uses, through the exact same
  offline-first write-queue path (`useSolveSessions.js`) - no second
  storage mechanism. A DNF always stores `millis: 0` (matching how the live
  timer records one) and disables the time field, since a DNF's raw time
  isn't meaningful; a +2 stores the raw time as-is, with the 2000ms penalty
  applied later by `effectiveMillis()` exactly like a live +2 solve, never
  added at write time. The date input sets `localCreatedAt` directly (the
  same field `computePracticeWindow` filters on), so a backfilled solve
  participates in prediction/calibration exactly like one the timer
  recorded on that date.

  `addSolve` gained an optional second argument, an explicit event
  override, specifically for this form: the live timer's `addSolve(solve)`
  still implicitly targets whatever cube size is currently selected in the
  header, but a backfilled solve needs to target whichever event the user
  picks in the form - which may not be the header's current selection (a
  4x4x4 competition backfill shouldn't require switching the header away
  from 3x3x3 first). `deleteSolve`/`updateSolve` didn't need the same
  treatment - they only ever operate on rows already visible in
  `SolveList`, which is always the active event's solves.

## Analytics worker

The main thread owns React state, storage, Firestore, authentication,
imports, the dataset version counter and the time supplied to analytics.
The worker owns its input snapshot and an incremental record cache. Other
analytics nodes use a fresh context per request. A source-scan test checks
that the core avoids storage, Firebase, the DOM, logging and clock reads.

### Shared session views

[`useSolveSessions`](../../src/hooks/useSolveSessions.js) owns one
[session selector](../../src/worker/sessionProjection.ts) per mounted hook.
The dashboard reads the selected event from the same object that
`useAnalyticsDataset` passes to the worker client. Changing the selected
puzzle alone leaves the dataset version unchanged.

The selector compares the ordered sequence of nonempty session arrays for
each event by identity. A match reuses the previous event array, so the
patch sender can skip every row in that group. Renaming a session or adding
an empty session preserves the entire view. When inputs change, one dense
array can be borrowed directly and multiple arrays are concatenated in
session order. Sparse imports use the original hole-skipping semantics.
The selector keeps one snapshot and replaces it only after preparing all
events successfully.

Consumers must treat the view as read-only, including nested solve data.
Sorting or editing the borrowed arrays in place would also change React
state and could hide an edit from the patch sender. A worker still receives
a structured clone. See the [paired timings](worker-delivery.md#session-preparation-and-record-updates).

### Versioned updates

The [client](../../src/worker/analyticsClient.ts) sends an initial snapshot
after hydration. The React hook opts into immutable updates. Edits must
replace affected solve objects and their enclosing arrays, including edits
to nested metadata. Other producers default to full snapshots.

For consecutive immutable inputs, [datasetMessage](../../src/worker/datasetPatch.ts)
first checks for a direct edit. The [session operations](../../src/storage/solveEdits.ts)
assign a unique token to each immutable dense array. An append, replacement
or removal records just the parent token and edit index against the new
array in a weak map. Tokens have no back pointers. Dropping a snapshot
allows its array to be collected even while the next snapshot is live.

When merging dense sessions, the selector counts rows in the shared
leading and trailing session arrays. For a single changed segment it
also checks the local edit token. For instance, appending to the first
of two 50,000-row arrays leaves 50,000 unchanged rows on each side.
A batched change can still skip entire untouched neighboring sessions.

A weak map associates those counts with the new merged array and a token
for its exact parent. The sender checks the parent against the last
dataset it actually sent. A skipped render, new owner or sparse import
can cause a miss, which uses the original positional comparison. Neither
tokens nor session metadata travel to the worker.

The sender starts at the known prefix and compares row identities until
the first mismatch. If the same row repeats across a session boundary,
this walk can consume part of the known suffix. Clamping the suffix to
the remaining rows preserves the original scan's replacement position.
See the [layout tests](../../src/worker/__tests__/mergedEdits.test.ts)
and [paired results](worker-delivery.md#merged-session-updates).

Each event gets at most one contiguous replacement. This also handles a
solve added in the middle of the flattened history. Duplicate IDs and
timestamps do not affect detection. Changed competitions travel as a full
list. Event key changes and updates exceeding 1,024 inserted rows use a
full snapshot. This allocation cap bounds temporary slices on bulk imports.

The worker checks the exact base version, unique events and valid ranges,
then publishes all changes together. Unchanged events share existing arrays.
A single append clones one solve across the boundary. Each initialization
creates a fresh ownership tracker. The first edit of a group creates a private
array, isolating the sender and any other event that shared its input array.
Only these new arrays enter a weak set, so tracking does not keep discarded
versions alive.

When a patch affects one private group and inserts and removes at most
1,024 rows each, the worker edits that array in place. Appends use push,
tail deletions shorten the array and other changes splice the range.
Appends are amortized constant time per row after detachment, though the
runtime may resize storage. Middle edits can still shift a linear suffix.
Multi-event and large changes use immutable replacements, so a failed range
check leaves every event and the accepted dataset version intact.

FIFO delivery lets queries follow updates without waiting for an acknowledgement.
The client checks the version on every response. After a rejected update or a
version mismatch on the latest query it resends the authoritative snapshot,
reissues pending current queries with fresh IDs and uses full snapshots
for the rest of that client’s lifetime. A second mismatch rejects the query.
Older responses cannot satisfy the reissued requests.

Stale results: the consuming hook (`useWorkerAnalytics`) applies a result
only when it is the newest request that hook issued and its datasetVersion
still equals the client's current version; an event switch clears results
immediately so another event's numbers are never shown. In-flight requests
are never cancelled, only ignored; bursts of dataset changes coalesce into
a single follow-up request.

Failure: on the first worker error the client logs it, terminates and
recreates the worker once, and re-initializes it from the latest
main-thread state. On repeated failure, or where Worker construction is
unavailable, it runs the identical core in-process (still behind
structured-clone message boundaries), which preserves behavior exactly at
the cost of main-thread time. There is no retry loop.

Kept on the main thread deliberately: active-session stats (a small slice
the worker state does not hold), the solve-list PB badge (a linear min),
chart data mapping, all display formatting, and peer comparison (network
bound, infrequent).

## Differential testing

Why this exists: future work will optimize how analytics state is
maintained, and every optimization must prove it produces byte-identical
outputs. The oracle for that proof lives in `src/differential/`.

The reference implementation (`referenceState.ts`) is an intentionally
simple, unoptimized state transition: (previous state, operation) -> next
state, applying the Phase 1 operation vocabulary with the exact semantics
the main-thread hooks implement (append solves, merge patches by id,
filter deletes, re-sort competitions by date on add). It never caches,
never maintains statistics incrementally, and never mutates its input.

The harness (`differential.ts`) generates seeded random operation
sequences (`operationGenerator.ts` over the PRNG in `prng.ts`: solves
across events, +2 and DNF penalties, edits, deletes, sessions, manual and
import-shaped competition results). After every operation it computes all
fourteen analytics nodes twice: once through the reference state fed
straight into the pure analytics functions, and once through the
production worker core driven by its real protocol with structured-clone
message boundaries. The production side uses the same session selector as
the dashboard. The reference side independently flattens every event from
scratch. Queries include events whose last solve just disappeared, so a
stale record cannot hide behind an empty group. Comparison is deep
equality with no tolerances.

For a wider run, execute `DIFFERENTIAL_SEEDS=100 npm run test:run -- src/differential`.
This exercises 100 sequences of 40 operations plus the fixed regressions.
The [projection replay tests](../../src/worker/__tests__/projectionReplay.test.ts)
also start above the incremental engine threshold and compare complete
record histories with full replay after session mutations.

Determinism and replay: nothing in `src/differential/` reads a clock or
calls Math.random; every decision derives from the seed, so any failure
is reproducible from `runDifferential({ seed, operationCount })` alone.
A failure reports the seed, operation index, operation, prior state, the
failing node, and the first differing path. The standard suite runs a
fixed set of seeds; `DIFFERENTIAL_SEEDS=n` widens the sweep for longer
local runs.

Deterministic replay (`replay.ts`): an initial snapshot plus an ordered
operation list reproduces the identical final state by folding the
reference reducer, and from that state the exact worker dataset and all
fourteen analytics nodes. Everything a mutation needed from the
environment at capture time (crypto ids, wall-clock timestamps, generated
session names) travels inside operation payloads, so replay itself never
touches a clock or random source. The operation semantics are proven
equivalent to the application's own mutation paths by tests that drive
the real hooks and require deep equality with the replayed state
(`hookReplayEquivalence.test.jsx`), covering solve adds in all three
shapes (timer, backfill, import), penalty and DNF edits, deletes
including the undo path, session creation and removal, and manual plus
WCA-import competition changes. Replay's boundaries are snapshots: initial
hydration, the default-session bootstrap, and signed-in Firestore
deliveries start a new snapshot rather than appearing as operations, and
no operation log is persisted in production.

## Persistence and offline behavior

`localStorage` keys are prefixed `cubeboxtimer_*`. These are storage keys, not
branding - renaming them would orphan existing users' local data, so they are kept
stable.

### Storage boundary (src/storage)

Durable signed-out data - sessions with their solves, and competition
results - lives in IndexedDB behind `StorageRepository`
(`src/storage/repository.ts`): four methods (`loadSessions`,
`saveSessions`, `loadCompetitions`, `saveCompetitions`) shaped by how the
app actually uses persistence - hydrate everything once at startup, then
write the full snapshot after each change. Saves are replace-all inside one
IndexedDB transaction, which preserves the exact semantics the old
localStorage blobs had (deletes need no separate call; a failed write
leaves the previous snapshot intact). Two implementations exist: the
IndexedDB one (`indexedDb.ts`, database `cubeboxtimer` version 1, object
stores `sessions` and `competitions` with insertion-ordered keys and no
secondary indexes - every real read is a full hydration) and an in-memory
one (`repository.ts`) for tests and future differential harnesses. Shape
coercion for persisted records lives in `src/storage/normalize.ts`, shared
by the hooks, the migration, and any future consumer.

The hooks hydrate asynchronously and gate their persist effects until
hydration lands, so the initial empty React state can never overwrite the
stored snapshot. Both hooks expose this as a `hydrated` flag - the
signed-out analog of `firestoreLoading`.

### Migration from localStorage

The first signed-out hydration migrates the legacy `cubeboxtimer_sessions`
and `cubeboxtimer_competitions` blobs into IndexedDB
(`src/storage/migration.ts`). A three-state marker
(`cbt_idb_migration`: absent / `in-progress` / `complete`) makes the copy
safe against a page death at any point: the marker is set to `in-progress`
before the first write, and to `complete` only after reading the data back
and verifying it matches - until then the legacy keys remain the source of
truth and every retry redoes the whole copy (replace-all writes make that
idempotent). After `complete`, IndexedDB owns the data and legacy is never
consulted again, since re-copying would resurrect records the user deleted.
The legacy keys themselves are never removed or rewritten; they stay behind
as a frozen pre-migration snapshot. Malformed individual records are
dropped with a log line rather than aborting the migration around the valid
ones; an unparseable whole blob behaves like it always did (start fresh,
keep the blob).

### Operation vocabulary (src/storage/operations.ts)

Every durable mutation the app can perform has exactly one typed,
serializable operation shape (`AddSolve`, `UpdateSolve`, `DeleteSolve`,
`AddSession`, `RemoveSession`, `AddCompetitionResult`,
`UpdateCompetitionResult`, `DeleteCompetitionResult`), validated by
`validateOperation`. Nothing consumes these yet beyond their tests; they
exist so the randomized differential tests, the reference reducer, and
deterministic replay share one mutation format instead of growing
incompatible ones. Operations carry no wall-clock reads - timestamps appear
only where the caller supplied them - so replaying an operation later
produces the identical record.

### Firestore conflict semantics

Concurrent writes resolve as last-write-wins at Firestore document
granularity, ordered by arrival at the server: the REST flush PATCHes whole
documents for creates and field-masked patches for updates, with no
client-clock or version comparison anywhere. The `ts` field on write-queue
entries only feeds `createdAt`/`localCreatedAt` defaults; it is never
compared. On the read side, each `onSnapshot` delivery replaces local state
wholesale, with still-pending queue entries overlaid on top. Nothing here
is conflict-free multi-device merging and the code does not claim to be.

Offline-first sync works through a write queue rather than an optimistic
network call: every `addSolve`/`updateSolve`/`deleteSolve` action updates
local React state immediately (so the UI never waits on a network round
trip) and appends an entry to a queue stored under the `cbt_write_queue`
localStorage key. When the user is signed in and online, `useSolveSessions`
flushes that queue against the Firestore REST API and removes each entry as
it succeeds; if a flush fails partway through (offline, a token error), the
remaining entries stay queued and retry automatically once the app detects
it's back online. This means solving works identically whether or not
Firebase is configured, signed in, or reachable - the only thing that
changes is whether writes eventually reach Firestore or stay local.

`CompetitionResult` (used by the prediction module above) is persisted the
same way, via `useCompetitionResults` (`src/hooks`): its own localStorage
key (`cubeboxtimer_competitions`), its own write queue
(`cbt_competition_write_queue`), and the same Firestore-REST flush loop.
The Firestore REST helpers (`toFirestoreValue`, `firestoreRestRequest`,
etc.) are shared between both hooks via `src/hooks/firestoreRest.js` rather
than duplicated, since they have no solve- or competition-specific
knowledge. Unlike solves, competitions aren't nested under a session - each
is a flat document under `users/{uid}/competitions/{id}` - so there's no
per-session solve-subcollection listener or embedded-solve migration to
mirror; the equivalent "migration readiness" seam is
`normalizeCompetitionDoc`, the same defensive-shape-coercion role
`normalizeSolveDoc` plays for solves.

## Testing

The analytics module (including record detection) is unit-tested with Vitest
in `src/analytics/__tests__`. Because the module is pure, the tests are fast
and need no DOM or network. Components and hooks have their own
`__tests__` directories alongside them, using `@testing-library/react` with
a `// @vitest-environment jsdom` pragma per file.

## Observability

Logging and performance instrumentation are covered separately in
[`docs/architecture/observability.md`](observability.md).
