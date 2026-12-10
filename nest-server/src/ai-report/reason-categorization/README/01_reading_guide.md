# `reason-categorization/` — Reading Guide

> **What this module does**: Stage 1 ([`../session-analysis/`](../../session-analysis/)) counts pause and early-end reasons by exact raw string (e.g., `"자리 옮김"`, `"의자 불편해서 자리 옮김"`, `"화장실"`).
> This Stage 2 module groups those messy raw strings into clean high-level categories using Gemini, then **re-sums all counts, durations (ms), and ratios in pure TypeScript** so the LLM never does arithmetic.

---

## 1. Where Is the Entry Point?

Start with **two functions** re-exported from [index.ts](../index.ts):

1. **`categorizeWeeklyReasons(input, executor, options?)`** in [categorize-reasons.ts](../categorize-reasons.ts) — the main entry point that runs the entire 3-step pipeline.
2. **`createGeminiReasonClassifier({ apiKey, ... })`** in [gemini-reason-classifier.ts](../gemini-reason-classifier.ts) — creates the Gemini `executor` function you pass into `categorizeWeeklyReasons()`.

> **Current integration status**: As of now, `categorizeWeeklyReasons()` is **not wired into [`../ai-report.service.ts`](../../ai-report.service.ts) or any NestJS controller yet**. Only the unit tests under [`__tests__/`](../__tests__/) call it. If you grep for callers and stop at `categorize-reasons.ts`, that is expected.

---

## 2. Recommended Reading Order

If you want to understand this folder top-down without getting lost in helpers, read the files in this order:

| Order | File | Role | What to look for |
| :---: | :--- | :--- | :--- |
| **1** | [categorize-reasons.ts](../categorize-reasons.ts) | **Entry point** | The entire pipeline in ~90 lines: Step 1 (collect) → Step 2 (classify in parallel) → Step 3 (re-aggregate). |
| **2** | [types.ts](../types.ts) | **Data contracts** | Check `WeeklyReasonCategorizationInput` and `WeeklyReasonCategorizationResult` at the bottom first; check `PauseReasonSource` / `EarlyEndReasonSource` at the top to see what it picks from `session-analysis`. |
| **3** | [reason-collector.ts](../reason-collector.ts) | **Step 1: Collect** | Flattens `total` + optional grouped maps (`byTimePeriod`, `byDayOfWeek`) and extracts deduplicated, trimmed, non-null reason strings. |
| **4** | [reason-classifier.ts](../reason-classifier.ts) | **Step 2a: Retry & fallback** | Calls the injected `executor` with 0-item skip, automatic retry (`maxRetries = 1`, i.e., 2 attempts total), and safe fallback (`status: 'fallback_raw'`). Pure TS — no Gemini SDK imports. |
| **5** | [reason-classifier-prompt.ts](../reason-classifier-prompt.ts) | **Step 2b: Prompt, schema, parser** | Builds prompts for `pause` vs `earlyEnd`, defines the Zod schema (`categories` + `assignments`), and parses the response into `Map<rawReason, categoryLabel>`. |
| **6** | [gemini-reason-classifier.ts](../gemini-reason-classifier.ts) | **Step 2c: Gemini adapter** | The **only** file in this folder that imports `ai` / `@ai-sdk/google`. Implements `ReasonClassificationExecutor`. |
| **7** | [reason-reaggregator.ts](../reason-reaggregator.ts) | **Step 3: Re-sum stats** | Pure TS math: merges `rawStats` into category buckets (`count`, `totalDurationMs`, ratios), sorts deterministically, and preserves original `rawReasons`. |

Skip [index.ts](../index.ts) while reading — it is just a barrel file re-exporting public symbols for external callers.

---

## 3. End-to-End Pipeline Diagram

```text
Caller (future: ai-report.service.ts / current: tests)
  │
  ├─ createGeminiReasonClassifier({ apiKey })          [gemini-reason-classifier.ts]
  │    └─ returns executor(eventKind, reasons)
  │
  └─ categorizeWeeklyReasons(input, executor)          [categorize-reasons.ts]
       │
       ├─ Step 1: Collect unique raw reasons           [reason-collector.ts]
       │    ├─ flattenPauseAnalyses(total, [byTimePeriod, byDayOfWeek])
       │    │    └─ collectUniquePauseReasons()        → string[]
       │    └─ flattenCompletionAnalyses(total, [byTimePeriod, byDayOfWeek])
       │         └─ collectUniqueEarlyEndReasons()     → string[]
       │
       ├─ Step 2: Classify via LLM (Promise.all × 2)   [reason-classifier.ts]
       │    ├─ classifyReasonList('pause', ...)
       │    └─ classifyReasonList('earlyEnd', ...)
       │         ├─ 0 reasons → status: 'skipped_empty' (0 LLM calls)
       │         ├─ executor({ eventKind, reasons })   [gemini-reason-classifier.ts]
       │         │    └─ prompts + Zod schema          [reason-classifier-prompt.ts]
       │         ├─ resolveReasonToCategoryMap()        → Map<rawReason, categoryLabel>
       │         └─ retries failed → status: 'fallback_raw' (no exception thrown)
       │
       └─ Step 3: Re-aggregate counts & ms (pure TS)   [reason-reaggregator.ts]
            ├─ buildPauseCategorizationResult()        (total)
            ├─ buildGroupedPauseCategorization()       (byTimePeriod, byDayOfWeek)
            ├─ buildCompletionCategorizationResult()   (total: all + genuine)
            └─ buildGroupedCompletionCategorization()  (byTimePeriod, byDayOfWeek)
```

---

## 4. Where Do the Inputs (and `groupedList`) Come From?

Every field in `WeeklyReasonCategorizationInput` comes directly from **Stage 1 ([`../session-analysis/`](../../session-analysis/))**:

| Input field | Stage 1 producer (`../session-analysis/`) | Shape |
| :--- | :--- | :--- |
| `pauseAnalysis` | `analyzePomoPauses(weeklySlices)` | Single `PomoPauseAnalysis` |
| `pauseByTimePeriod` *(optional)* | `analyzeGroupedPomoPauses(groupPomoSlicesByTimePeriod(weeklySlices))` | `{ morning, afternoon, evening }` map |
| `pauseByDayOfWeek` *(optional)* | `analyzeGroupedPomoPauses(groupPomoSlicesByDayOfWeek(weeklySlices))` | `{ sun, mon, tue, wed, thu, fri, sat }` map |
| `completionAnalysis` | `analyzePomoCompletions(weeklySessions)` | Single `PomoCompletionAnalysis` |
| `completionByTimePeriod` *(optional)* | `analyzeGroupedPomoCompletions(groupPomoSessionsByTimePeriod(weeklySessions))` | `{ morning, afternoon, evening }` map |
| `completionByDayOfWeek` *(optional)* | `analyzeGroupedPomoCompletions(groupPomoSessionsByDayOfWeek(weeklySessions))` | `{ sun, mon, tue, wed, thu, fri, sat }` map |

### Example: Wiring Stage 1 → Stage 2

```ts
import {
  analyzeGroupedPomoCompletions,
  analyzeGroupedPomoPauses,
  analyzePomoCompletions,
  analyzePomoPauses,
  extractPomoSessionsInRange,
  extractPomoSlicesInRange,
  groupPomoSessionsByDayOfWeek,
  groupPomoSessionsByTimePeriod,
  groupPomoSlicesByDayOfWeek,
  groupPomoSlicesByTimePeriod,
} from '../session-analysis';
import {
  categorizeWeeklyReasons,
  createGeminiReasonClassifier,
} from './index';

const weeklySlices = extractPomoSlicesInRange({ sessions, range });
const weeklySessions = extractPomoSessionsInRange({ sessions, range });

const executor = createGeminiReasonClassifier({ apiKey });

const result = await categorizeWeeklyReasons(
  {
    pauseAnalysis: analyzePomoPauses(weeklySlices),
    pauseByTimePeriod: analyzeGroupedPomoPauses(
      groupPomoSlicesByTimePeriod(weeklySlices),
    ),
    pauseByDayOfWeek: analyzeGroupedPomoPauses(
      groupPomoSlicesByDayOfWeek(weeklySlices),
    ),
    completionAnalysis: analyzePomoCompletions(weeklySessions),
    completionByTimePeriod: analyzeGroupedPomoCompletions(
      groupPomoSessionsByTimePeriod(weeklySessions),
    ),
    completionByDayOfWeek: analyzeGroupedPomoCompletions(
      groupPomoSessionsByDayOfWeek(weeklySessions),
    ),
  },
  executor,
);
```

### Why `flattenPauseAnalyses` / `flattenCompletionAnalyses` exist in `reason-collector.ts`

In [categorize-reasons.ts](../categorize-reasons.ts), `input.pauseByTimePeriod` and `input.pauseByDayOfWeek` are both optional (`undefined` allowed) and have different key types (`TimePeriodBucket` vs `DayOfWeekKst`). `flattenPauseAnalyses(total, [byTimePeriod, byDayOfWeek])` simply ignores `undefined` entries, pulls out `Object.values(...)` from each map, and returns one flat `PauseReasonSource[]` array so `collectUniquePauseReasons()` can scan every scope in one loop.

Even though `byTimePeriod` and `byDayOfWeek` normally come from subsets of the same `weeklySlices` as `total`, flattening all scopes defensively guarantees that Step 3 (`reason-reaggregator.ts`) will never encounter a reason string inside a grouped bucket that wasn't sent to the classifier.

---

## 5. Key Design Details to Know While Reading

- **Two separate parallel LLM calls (`pause` vs `earlyEnd`)**:
  Pause reasons (short mid-session interruptions) and early-end reasons (ending a session early) have different semantics, so `categorizeWeeklyReasons()` classifies them separately in parallel via `Promise.all`.
- **Dictionary + index-assignment schema (no label drift)**:
  In [reason-classifier-prompt.ts](../reason-classifier-prompt.ts), the LLM must return:
  - `categories`: `[{ id: 0, label: "좌석·환경" }, ...]` (1 to `MAX_GENERATED_CATEGORIES` = 6 categories, max 20 chars each)
  - `assignments`: `[{ reasonId: 0, categoryId: 0 }, ...]`
  By forcing numeric ID references instead of repeating strings, lightweight models (`gemini-3.5-flash-lite`) cannot accidentally drift spelling (e.g., `"식사/간식"` vs `"식사 / 간식"`).
- **Three result statuses (`ReasonCategorizationStatus`)**:
  - `'categorized'`: LLM succeeded; `stats` contains re-summed categories and `rawStats` preserves Stage 1 originals.
  - `'skipped_empty'`: 0 non-null reasons existed; LLM was skipped; `stats` still contains the `category: null` bucket if blank/unfilled entries existed.
  - `'fallback_raw'`: Failed even after retries. Does **not** throw and does **not** fabricate a fake `"기타 100%"` bucket — returns `isFallback: true`, `stats: []`, and untouched `rawStats`. Top-level `result.hasAnyFallback` becomes `true` so downstream caching won't permanently save a degraded result.
- **How `null` vs unmapped reasons are handled**:
  - `reason === null` or whitespace-only strings are never sent to the LLM and always stay in their own `category: null` (unfilled) bucket.
  - If the LLM omits a valid `reasonId` or outputs an invalid `categoryId`, `resolveReasonToCategoryMap()` assigns it to `'기타'` (`FALLBACK_OTHER_CATEGORY_LABEL`) and increments `omittedFallbackCount` so ratios still sum to 100%.
  - If **zero** valid assignments come back (`assignedValidCount === 0`), `classifyReasonList()` treats the attempt as a failure and triggers a retry.
- **Original raw reasons are always kept**:
  Each category item carries `rawReasons` (the original Stage 1 stat rows inside that category), so the final report LLM or UI can still read the exact user-written details.

---

## 6. Directory Map & Tests

```text
nest-server/src/ai-report/reason-categorization/
├── README/
│   ├── 01_reading_guide.md              # This guide
│   ├── 02_gemini_adapter_and_closure.md # Gemini adapter, closure & LLM SDK reference
│   ├── 03_ports_and_adapters.md         # Ports & Adapters architecture walkthrough
│   ├── 04_system_vs_user_prompt.md      # Why `system` and `prompt` are separated
│   └── 05_zod_and_json_schema.md        # Zod history, Type Erasure & JSON Schema flow
├── index.ts                           # Public barrel exports
├── types.ts                           # All shared types & constants
├── categorize-reasons.ts              # Entry point (Step 1 → 2 → 3)
├── reason-collector.ts                # Step 1: flatten & collect unique reasons
├── reason-classifier.ts               # Step 2a: skip / retry / fallback controller
├── reason-classifier-prompt.ts        # Step 2b: prompts, Zod schema, output parser
├── gemini-reason-classifier.ts        # Step 2c: Gemini SDK adapter (Vercel AI SDK)
├── reason-reaggregator.ts             # Step 3: deterministic pure-TS re-aggregation
└── __tests__/
    ├── categorize-reasons.spec.ts     # End-to-end pipeline tests (mocked executor)
    ├── reason-collector.spec.ts       # Flatten & unique reason collection tests
    ├── reason-reaggregator.spec.ts    # Re-aggregation, sorting, null/fallback tests
    └── gemini-reason-classifier.spec.ts # Gemini adapter unit tests
```

Run the module's tests from `nest-server/`:

```bash
npm test -- reason-categorization
```
