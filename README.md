# CubeBox

[![CI](https://github.com/ameyg24/cubeboxtimer/actions/workflows/ci.yml/badge.svg)](https://github.com/ameyg24/cubeboxtimer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

CubeBox is an offline-first speedcubing performance platform for recording solves, analyzing performance, and helping cubers improve through data-driven insights. It provides a WCA-style timer with inspection and penalties, session management, and rich statistics and charts, with optional cloud sync via Firebase.

## C++20 rolling statistics

CubeBox compiles its [rolling statistics engine](cpp/README.md) to WebAssembly for record-history replay. A fixed-size ring buffer and sorted array handle penalties, duplicate times and disqualifications. On 100,000 synthetic solves, the native engine reduced median 100-solve replay time from **70.0 ms to 4.0 ms** versus sorting each window. The WebAssembly implementation matched TypeScript across **399,837 complete windows**. [Reproduce the benchmarks](cpp/README.md#reproduce).

Replacing two array shifts with one cut native CPU cycles per update by **35.3%** on an Apple M4. The updated WebAssembly kernel reduced median 100-solve window replay time by **30.6%** versus the previous binary. [See hardware counters and paired timings](cpp/profiling.md).

A C++20 reducer now tracks the best and worst averages of five and the best
average of twelve in one pass. Median time for a full session summary fell
from **151.3 ms to 10.9 ms** on 100,000 synthetic solves in Node. Each Wasm
instance now uses one 64 KiB page of linear memory.
[See the paired benchmark and memory tradeoffs](cpp/session.md).

The worker runs four C++ windows in one Wasm instance. A bitmask identifies
new personal bests, so JavaScript reads only the averages that improved.
This cut linear memory per stream from **256 KiB to 64 KiB** and median
record replay time from **30.02 ms to 19.18 ms** on 100,000 synthetic solves
in Node. [See paired measurements and tradeoffs](cpp/records.md#paired-replay).

Earlier optimizations focused on individual updates. On 100,000
synthetic solves, skipping redundant history scans cut median time for
delivery and record computation from **1.21 ms to 0.23 ms** for an ordered
append and **2.72 ms to 0.31 ms** for an append to an earlier session in
the flattened list. [Compare 501 paired trials in Node](docs/architecture/worker-delivery.md#record-updates-after-a-patch)
or [isolate the record computation](cpp/README.md#incremental-record-benchmark).

The dashboard and worker client now share one view of each event. Including
session preparation, a single-session append at 100,000 synthetic solves
fell from **1.7187 ms to 0.2898 ms** median in Node. This wider measurement
includes the same worker code on both sides and excludes browser rendering.
[Reproduce all nine scenarios](docs/architecture/worker-delivery.md#session-preparation-and-record-updates).

After the first edit, the analytics worker reuses its own solve array for
small single-event updates. Across 501 ordered appends starting at 100,000
synthetic solves, median time from patch construction to cloned record
response fell from **0.2140 ms to 0.1503 ms** in Node. This benchmark
uses untracked inputs. [Review first-write costs and latency percentiles](docs/architecture/worker-delivery.md#private-worker-arrays).

For a single populated session, the sender now reuses the edit position
when the previous array matches. Including the immutable array copy,
median append time through the record reply fell from **345.58 µs to 133.87 µs**
at 100,000 synthetic solves in Node. [See latency, fallbacks and CPU counters](docs/architecture/worker-delivery.md#from-session-edits-to-record-replies).

With two populated sessions, the sender skips unchanged groups when
locating edits. For an append to the first session at 100,000 synthetic
solves, median time through the record reply fell from **298.21 µs to 198.88 µs**
in Node. [Compare session layouts, CPU use and memory](docs/architecture/worker-delivery.md#merged-session-updates).

When a timestamp uniquely identifies the newest solve, the worker can
rewind the C++/Wasm record stream even if older sessions follow it.
With 100,000 synthetic solves across two sessions in Node, median time
through the record reply fell **92.0% for penalty edits** and **90.4% for undo**.
[Compare unique timestamps](docs/architecture/worker-delivery.md#correcting-the-newest-solve).
For the same workload with timestamps shared by adjacent pairs, stable
replay cut median penalty time by **92.1%** and undo time by **90.1%**.
[See the tie-group limits and hardware counters](docs/architecture/worker-delivery.md#stable-replay-for-tied-timestamps).

For an edit ten solves back, the worker can locate the affected solve
and replay only the changed suffix. With 100,000 synthetic solves across
two sessions in Node, median time through the record reply fell **92.1%
for penalties** and **90.6% for deletions** with unique timestamps.
[See recent edit timings and where full checks still apply](docs/architecture/worker-delivery.md#repairing-recent-solves).

For adjacent timestamp pairs in the same two-session benchmark ten solves
back, the worker uses the original order to resolve ties. Median time
through the reply fell **91.9% for penalty edits** and **90.7% for deletions**.
[Compare adjacent and separated pairs](docs/architecture/worker-delivery.md#recent-edits-with-shared-timestamps).

For older edits, the worker checks up to 100 affected window endings
before deciding whether later records need replay. On 100,000 synthetic
solves across two sessions in Node, editing 4,096 solves back reduced
median time through the reply by **93.1% for penalties** and **91.9% for deletions**.
[See historical timings, record changes and memory use](docs/architecture/worker-delivery.md#historical-record-repair).

The worker also checks for a single change in a longer queue. On 100,000
synthetic solves across two sessions in Node, 1,023 solves back, median
time through the reply fell **45.2% for penalties** and **39.4% for deletions**.
[See the strategy comparison and tradeoffs](docs/architecture/worker-delivery.md#measuring-the-replay-crossover).

## Features

- **WCA-style timer** - start and stop with the spacebar or a tap, with a visual countdown.
- **Inspection & penalties** - 15-second inspection with automatic +2 and DNF handling per WCA rules.
- **WCA-style scrambles** - random-move scrambles for 2x2x2 through 5x5x5 using standard outer-block-turn notation, with no repeated face and no three consecutive moves on the same axis. This is not the random-state scrambling the WCA uses officially for 2x2x2/3x3x3 (that requires a full cube solver); see [`src/scramble.js`](src/scramble.js) for the exact rules.
- **Session management** - create, switch, and delete sessions; each tracks its own solves.
- **Performance statistics** - best, worst, mean, mo3, ao5, ao12, ao50, ao100, and session/all-time aggregates.
- **Personal records & PB history** - automatic detection of Single/ao5/ao12/ao50/ao100 records across every session, a dedicated Records tab with the full timeline of when each was set, and an in-timer celebration naming exactly which record just broke.
- **Interactive charts** - visualize trends and rolling averages with Chart.js.
- **Competition prediction** - predicts your next official average from recent practice and past results, with confidence intervals, backtesting, and a comparison against baseline and statistical models (see [ML Evaluation](#ml-evaluation)).
- **Practice coach** - deterministic training recommendations (readiness score, focus areas, drills) derived from the same analytics, with a retrospective review of whether past recommendations resolved.
- **WCA import** - pull your official results from the WCA public API, with per-round handling and duplicate/conflict detection.
- **csTimer import** - paste or upload a csTimer export to backfill practice history.
- **Cloud sync & offline mode** - solves persist to Firebase Firestore when signed in, with an automatic local fallback when offline or signed out.
- **Google authentication** - sign in to sync across devices.
- **Responsive UI** - works on desktop and mobile, in light and dark mode.

## Tech Stack

- **Frontend:** React 19 + Vite
- **Analytics:** C++20, WebAssembly, TypeScript and Web Workers
- **Charts:** Chart.js
- **Auth & persistence:** Firebase Authentication + Cloud Firestore
- **Tooling:** ESLint, GitHub Actions CI

## Getting Started

### Prerequisites

- Node.js 20 or later, and npm

### Installation

```sh
git clone https://github.com/ameyg24/cubeboxtimer
cd cubeboxtimer
npm install
```

### Configuration

CubeBox reads its Firebase credentials from environment variables. Copy the example file and fill in the values from your Firebase project console:

```sh
cp .env.example .env
```

Required variables:

| Variable | Description |
| --- | --- |
| `VITE_FIREBASE_API_KEY` | Firebase Web API key |
| `VITE_FIREBASE_AUTH_DOMAIN` | Firebase auth domain |
| `VITE_FIREBASE_PROJECT_ID` | Firebase project ID |
| `VITE_FIREBASE_STORAGE_BUCKET` | Firebase storage bucket |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Firebase messaging sender ID |
| `VITE_FIREBASE_APP_ID` | Firebase app ID |

If Firebase is not configured, CubeBox still runs and stores solves locally in the browser.

If you're pointing at your own Firebase project, also deploy the access rules in [`firestore.rules`](firestore.rules) (`firebase deploy --only firestore:rules`) - without them your Firestore database falls back to whatever default rules your project was created with, which is usually locked down to nobody.

### Running

```sh
npm run dev
```

The app is served at http://localhost:5173 (or the port shown in your terminal).

### Troubleshooting

- **Sign-in button does nothing / shows "Auth config needed".** Firebase environment variables are missing or incomplete - check `.env` against `.env.example`, then restart the dev server (Vite only reads `.env` on startup).
- **Signed in, but nothing syncs.** Firestore rules may not be deployed for your project - see the note above. Check the sync badge in the header; it explains the current state (`offline`, `sign in to sync`, `pending`, `sync failed`, `synced`).
- **Port 5173 is already in use.** Another Vite dev server is probably running; stop it, or pass `--port` to `npm run dev -- --port 5174`.
- **`npm run typecheck` fails on a file outside the TypeScript modules.** That's expected - `tsconfig.json` type-checks `src/analytics`, `src/storage`, `src/worker`, and `src/differential`; the UI layer is plain JS/JSX by design. See [`docs/architecture/overview.md`](docs/architecture/overview.md).
- **Tests fail only in CI, not locally.** Confirm your local Node version matches CI (`node -v`, should be 20+) - see `engines` in `package.json`.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Create a production build |
| `npm run preview` | Preview the production build locally |
| `npm run test:run` | Run the unit test suite (Vitest) |
| `npm run typecheck` | Type-check the TypeScript sources (`tsc --noEmit`) |
| `npm run lint` | Run ESLint |
| `npm run benchmark:crossover` | Compare arrays and AVL trees across 14 window sizes and four input patterns |
| `npm run benchmark:kernel` | Compare current and prior Wasm results and replay percentiles |
| `npm run profile:cpp` | Measure process counters for the prior array, updated array and AVL tree |
| `npm run benchmark:worker-buffers` | Measure worker array reuse, first writes and record update latency |
| `npm run benchmark:record-crossover` | Compare suffix replay and repair on identical edits |
| `npm run benchmark:worker-crossover` | Measure queued edits around the replay cutoff |
| `npm run profile:worker-crossover` | Profile queued edits on macOS |
| `npm run benchmark:historical` | Measure older corrections, including a forced personal best change |
| `npm run profile:historical` | Measure process counters for historical edits on macOS |
| `npm run benchmark:recent-ties` | Measure recent corrections across timestamp group sizes and gaps |
| `npm run profile:recent-ties` | Profile CPU and memory for recent paired timestamps on macOS |
| `npm run benchmark:recent-edits` | Compare recent penalties and deletions across edit distances |
| `npm run profile:recent-edits` | Measure process counters for edits ten solves back on macOS |
| `npm run benchmark:ties` | Compare tied updates across group sizes and session layouts |
| `npm run profile:ties` | Measure CPU and peak memory for paired timestamps on macOS |
| `npm run benchmark:corrections` | Compare record query and total latency for penalties and undo |
| `npm run profile:corrections` | Profile whole-process CPU and peak memory on macOS during corrections |
| `npm run benchmark:merged-edits` | Measure updates across session counts and active positions |
| `npm run profile:merged-edits` | Profile two-session appends with macOS hardware counters |
| `npm run benchmark:solve-edits` | Time immutable appends, penalties and undo through the record response |
| `npm run profile:solve-edits` | Compare macOS sender instructions, cycles and peak memory |
| `npm run benchmark:projection` | Compare dashboard and worker preparation through the cloned record response |
| `npm run benchmark:delivery` | Compare snapshot and patch delivery through two worker cores |
| `npm run verify:record-kernel` | Check masks, marks and timeline against full TypeScript sorting |
| `npm run profile:records` | Measure native counters for separate and combined window layouts |
| `npm run benchmark:record-kernel` | Compare Wasm record replay, suffix edits, calls and linear memory |
| `npm run benchmark:records` | Compare incremental record updates against full replay and measure cloning separately |
| `npm run verify:matched` | Check published forecast errors against 1,000 deterministic histories |
| `npm run benchmark:models` | Walk-forward model benchmark on a committed sample dataset |

## ML Evaluation

CubeBox predicts competition averages using only earlier competition results
and practice solves available before each cutoff. It compares three baselines
(all-time practice mean, recent practice mean and last competition), a rule
based on past competition performance, ridge regression and weighted k-NN.
The app reports each method's available predictions. The
[matched benchmark](docs/architecture/model-evaluation.md#matched-synthetic-forecasts)
scores all six on the same 6,000 simulated targets.

In a [local walk-forward benchmark](docs/architecture/model-evaluation.md#walk-forward-performance)
with 25,000 synthetic solves and 24 competitions, median runtime fell from
197.25 ms to 3.17 ms for all six predictors and from 987.79 ms to 3.05 ms
for feature ablation. Predictions stayed identical to the prior implementation.

```sh
npm run benchmark:models
npm run benchmark:matched
npm run verify:forecasts
npm run benchmark:walk-forward
```

## Architecture

CubeBox is organized into three layers:

- **UI (React)** - the timer, session controls, dashboard, and charts.
- **Analytics** - a pure, framework-free TypeScript module in [`src/analytics/`](src/analytics) that computes all solve statistics and personal records using WCA-style averaging rules. It has no React, Firebase, or browser dependencies. Heavy computations execute in a Web Worker ([`src/worker/`](src/worker)) so the timer never blocks, and correctness is checked by a randomized differential test harness with deterministic replay ([`src/differential/`](src/differential)).
- **Persistence** - IndexedDB behind a typed repository ([`src/storage/`](src/storage)), so the app works offline and without an account; Firebase Authentication and Cloud Firestore add cross-device sync when signed in.

Two deeper documents cover this in more detail, including a diagram and the reasoning behind the offline-first sync design:

- [`docs/architecture/overview.md`](docs/architecture/overview.md) - layers, the analytics/records model, the storage boundary and migration, the analytics worker, differential testing and replay, offline-first sync.
- [`docs/architecture/observability.md`](docs/architecture/observability.md) - logging strategy, what's instrumented and why, and how real telemetry would plug in later.

## Testing

Unit tests run with [Vitest](https://vitest.dev):

```sh
npm run test:run
```

The analytics module - averaging rules, penalties (+2 / DNF), edge cases, and personal-record detection - is tested in isolation with no DOM or network. Components and hooks are covered too: session persistence, offline sync, and reload/session-switching behavior (`useSolveSessions`), keyboard interaction and focus handling in the solve list and dialogs, the inspection timer's warning/penalty timing, the logging layer's dev/production level filtering, and error-boundary recovery.

## Continuous Integration

GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on every push to `main`, installing dependencies and running the tests, type-check, lint, and build. The same four commands (`npm run test:run`, `typecheck`, `lint`, `build`) can be run locally before pushing.

## Project Structure

```
src/
  analytics/    Pure TypeScript stats module: averages, session stats, records (+ unit tests)
  components/   React components (Timer, Dashboard, Header, Modal, …)
  hooks/        Stateful logic extracted out of components (session/solve persistence)
  firebase/     Firebase initialization
  logger.js     The one place console is called directly; everything else logs through it
  scramble.js   WCA-style random-move scramble generator
  App.jsx       Application shell and timer logic
  __tests__/    Tests for App-level modules; each other directory keeps its own
docs/
  architecture/ Layered architecture, offline-first sync, logging & instrumentation
.github/        CI workflow
firestore.rules Firestore security rules (deploy this to your own Firebase project)
.env.example    Example environment variables
```

---

Made with ❤️ for cubers.

## License

Released under the [MIT License](LICENSE).
