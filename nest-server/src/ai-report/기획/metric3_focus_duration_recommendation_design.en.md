# Weekly AI Report — Metric 3 Design: Focus Duration Recommendation Calculation (v1)

> **Purpose**: Combine the outputs of Metric 1 (focus efficiency) and Metric 2 (pause causes and planned-vs-actual completion / early-end analysis) to rigorously define a **v1 rule-based calculation that recommends an appropriate next-week single-session focus duration (in ms / minutes)**.
>
> **Related Documents**:
>
> - **Korean Original**: [지표3_적절한_집중시간_추천_계산_설계.md](./지표3_적절한_집중시간_추천_계산_설계.md)
> - **Metric 1 (Time Breakdown & Focus Efficiency)**: [제공하려는_통계치_구하기.md](./제공하려는_통계치_구하기.md)
> - **Metric 2A/2B (Pause & Early-End Analysis)**: [지표2_일시정지_및_조기종료_분석.md](./지표2_일시정지_및_조기종료_분석.md)
> - **Initial Design Memo (Architecture Position & Basic Guardrails)**: [적절한_집중시간_제안_및_예측.md](./적절한_집중시간_제안_및_예측.md)

---

## 1. Purpose & v1 Scope (Scope & Non-Goals)

### 1.1 Position in the Overall Pipeline

```text
[1. Extract]               [2. Analyze]                               [3. Recommend (v1)]
Extract slices/sessions →  Metric 1  (PomoSessionAnalysis)        →   Compute recommended focus duration
                           Metric 2A (PomoPauseAnalysis)              + direction (increase / maintain / decrease)
                           Metric 2B (PomoCompletionAnalysis)         + triggered reason codes & distraction causes
```

### 1.2 Confirmed v1 Scope & Non-Goals

1. **Scope — Start rigorously with a weekly-level (single-scope) recommendation**:
   - First build a pure function that takes weekly analysis results (`weekly`) and produces **1 single recommendation**.
   - Because the inputs are the 3 analysis result objects for a single scope (`PomoSessionAnalysis`, `PomoPauseAnalysis`, `PomoCompletionAnalysis`), expanding later to per-time-period (morning/afternoon/evening) or per-day-of-week recommendations only requires adding a thin wrapper.
2. **Non-Goal — Exclude ISLP statistical/predictive model integration signatures**:
   - At this stage, do not introduce regression/classification predictive models or over-engineered abstractions (such as model-swapping adapter interfaces) for future statistical models.
   - Instead, focus on making the mathematical/statistical rationale, boundary conditions, and edge-case handling of the v1 rule-based heuristic airtight.
3. **Fixed 5-Minute Snap (Rounding)**:
   - Round the final recommended duration to `5-minute` increments for timer setup convenience and lower cognitive load.
   - Variations of 1–4 minutes mostly reflect same-day condition or willpower noise, so we avoid **False Precision** (e.g., recommending `27 min`).

---

## 2. Input Data Contract (Reusing Metrics in `session-analysis/types.ts`)

The recommender does not re-scan raw DB sessions (`DbTimerSession[]`). Instead, it directly accepts the **3 unit-tested analysis result objects** already defined in [types.ts](../session-analysis/types.ts).

### 2.1 Input Fields Used

| Source Type                        | Fields Used                                         | Role                                                                                          |
| :--------------------------------- | :-------------------------------------------------- | :-------------------------------------------------------------------------------------------- |
| `PomoSessionAnalysis` (Metric 1)   | `sessionCount`                                      | Unique `pomo` sessions on the slice lane (denominator for `pausesPerSession`)                 |
| `PomoSessionAnalysis` (Metric 1)   | `totalFocusDurationMs`, `totalPauseDurationMs`      | Reference cumulative durations and optional explanation context                               |
| `PomoSessionAnalysis` (Metric 1)   | `focusRatio`                                        | Intra-session focus density (`0 ~ 1`, `null` when denominator is `0`)                         |
| `PomoPauseAnalysis` (Metric 2A)    | `pauseCount`                                        | Unique `pause` events in scope (numerator for `pausesPerSession`)                             |
| `PomoPauseAnalysis` (Metric 2A)    | `medianPauseDurationMs`, `maxPauseDurationMs`       | Distinguish normal pauses vs. overnight-abandoned pause outliers                              |
| `PomoPauseAnalysis` (Metric 2A)    | `pauseReasonStats` (`PauseReasonStat[]`)             | Top pause causes attached when maintaining/decreasing duration                                |
| `PomoCompletionAnalysis` (Metric 2B) | `totalPomoSessionCount`                           | `pomo` session count on the session lane (basis for Cold Start sample gate)                   |
| `PomoCompletionAnalysis` (Metric 2B) | `plannedSessionCount`, `planMissRate`             | Planned session count and plan-miss rate (`shortened + genuineEarlyEnded`)                    |
| `PomoCompletionAnalysis` (Metric 2B) | `genuineEarlyEndReasonStats` (`EarlyEndReasonStat[]`) | Top genuine early-end causes attached when maintaining/decreasing duration                    |
| `PomoCompletionAnalysis` (Metric 2B) | `medianFocusDurationMs`                           | Median actual focus time (`timeCountedDown`) across all `pomo` sessions (**Baseline Candidate A**) |

### 2.2 Note: Lane Consistency (`sessionCount` vs `totalPomoSessionCount`)

`session-analysis/` is split into two lanes depending on whether time-boundary splitting applies:

- **Slice Lane (`PomoSessionAnalysis.sessionCount`)**: Unique sessions that overlap the weekly range `[startMs, endMs)` by **at least 1ms** (e.g., includes a session starting Sunday 23:50 → ending Monday 00:15).
- **Session Lane (`PomoCompletionAnalysis.totalPomoSessionCount`)**: Sessions whose **`session.startTime` falls inside `[startMs, endMs)`**.

  - _QQQ1)_ Even in the example above (`Sunday 23:50 start → Monday 00:15 end`), wouldn't that session be included under both lanes? What actually ends up different?

When no session crosses the weekly midnight boundary, both numbers match; when one crosses midnight, they can differ by 1–2 sessions. To avoid mixing lanes, we separate their responsibilities:

- **Cold Start minimum sample check**: Use `totalPomoSessionCount` (consistent with `medianFocusDurationMs` and `planMissRate`, which come from the session lane).
- **Pauses per session (`pausesPerSession`)**: Use `pauseAnalysis.pauseCount / sessionAnalysis.sessionCount` (keeps numerator and denominator on the slice lane; `null` if `sessionCount === 0`).

---

## 3. Calculation Pipeline Overview (5 Steps)

```text
[Inputs: sessionAnalysis, pauseAnalysis, completionAnalysis, config]
   │
   ▼
Step 0. Cold Start (Insufficient Sample) Gate
   │  └─ totalPomoSessionCount < minSessionCount (default 5)
   │     OR medianFocusDurationMs === null OR focusRatio === null
   │     → Return status: 'insufficient_data', recommendedDurationMs: null
   ▼
Step 1. Extract Baseline Duration
   │  └─ baselineDurationMs = completionAnalysis.medianFocusDurationMs
   ▼
Step 2. Multi-Metric Branching Decision + Extreme Pause Outlier Check
   │  ├─ Metric 1:  focusRatio (density)
   │  ├─ Metric 2B: planMissRate (plan adherence / endurance)
   │  ├─ Metric 2A: pausesPerSession (disruption frequency) + maxPauseDurationMs/medianPauseDurationMs (outlier)
   │  └─ decision ∈ { 'increase', 'maintain', 'decrease' } + reasonCodes[] + hasExtremePauseOutlier
   ▼
Step 3. 5-Minute Snap (Rounding) & Bounds Clamping
   │  ├─ snappedBaselineMs = roundToStep(baselineDurationMs, 5 min)
   │  ├─ rawTargetMs = snappedBaselineMs + deltaMs (+5 min / 0 min / -5 min)
   │  └─ recommendedDurationMs = clamp(rawTargetMs, minDurationMs, maxDurationMs)
   ▼
Step 4. Attach Evidence Metrics & Cause Feedback
      └─ topPauseReasons (from pauseReasonStats) + topGenuineEarlyEndReasons (from genuineEarlyEndReasonStats)
```

---

## 4. Step 0: Cold Start (Insufficient Sample) Gate

### 4.1 Statistical Rationale

The weekly recommendation ultimately relies on proportions (`focusRatio`, `planMissRate`) and a median (`medianFocusDurationMs`). Statistically, the standard error of a binomial proportion scales with `sqrt(p × (1 - p) / n)`.

- For instance, with only `n = 2` planned sessions in a week, a single off day swings `planMissRate` from `0% → 50%` (worst-case standard error up to `±35.4%p`).
- Likewise, a median from 1–3 sessions effectively mirrors a single noisy session, so aggressively increasing or cutting duration on tiny samples hurts user trust.

### 4.2 Gate Conditions

If any of the following holds, skip numeric recommendation and return `status: 'insufficient_data'`:

1. `completionAnalysis.totalPomoSessionCount < config.minSessionCount` (default `5`)
2. `completionAnalysis.medianFocusDurationMs === null` or `<= 0`

- _QQQ2)_ How is it possible for `medianFocusDurationMs` to be `null`?

3. `sessionAnalysis.focusRatio === null` or `sessionAnalysis.sessionCount <= 0`

> Note: Even when `insufficient_data` is returned, basic metrics like `pauseReasonStats` and `totalPomoSessionCount` still exist in the overall report, so the UI/LLM can naturally say *"You have 3 sessions this week — personalized duration recommendations will unlock once 5 or more sessions are recorded."*

---

## 5. Step 1: Choosing the Baseline Duration — Statistical & Product Comparison

We compare 4 candidates for *"From what number of minutes should next week's recommendation start adding or subtracting?"*

> _Personal Note_:
> Candidate C seems to assume the user sets proper plans to begin with, doesn't it? Honestly, for someone who picks a rough plan on a whim and adjusts with the add/subtract buttons, it probably wouldn't work well (in fact, that's kind of how I am because my metacognition isn't great).

| Candidate                                                      | Formula                                                 | Statistical Meaning                                                                                     | Product Meaning ("What This Number Says")                                              | Pros / Critical Limitations                                                                                                                                                  |
| :------------------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Candidate A. Median actual focus time across all `pomo`** *(Recommended)* | `medianFocusDurationMs` (already implemented in Metric 2B) | The middle (50th-percentile) value when sorted. **Robust against extreme outliers**                    | _"This is how long you typically actually sit and focus"_ (**Reality-based starting point**) | Resistant to 1–2 accidental 1-minute stops or 90-minute binge outliers. Works even with 0 completed sessions                                                                 |
| **Candidate B. Mean actual focus time across all `pomo`**      | `totalFocusDurationMs ÷ sessionCount`                   | Arithmetic average; weights every session equally                                                       | _"Average focus output per session last week"_                                         | 25 min × 8 + 1 min accidental stop × 2 → mean `20.2 min`. Easily dragged down below the user's felt norm (25 min) by outliers                                                  |
| **Candidate C. Median `plannedDuration`**                      | `median(plannedDuration)`                               | Representative value of the **initial target**, not actual performance                                  | _"We will nudge up/down from the goal you set"_ (**Goal-adjustment framing**)          | Blind spot: a user who plans 50 min and quits at 15 min every time gets `-5 min` → **45 min recommended**. Fails if all sessions are `unknownPlan`                         |
| **Candidate D. Median of completed sessions only**             | `median(timeCountedDown)` for `completedOrExceeded` only | Conditional median over **success samples only**                                                        | _"The verified safe zone you endured to the end"_                                      | **Survivorship Bias**: planning 50 min, succeeding 1 time and failing 9 times at 15 min still yields a baseline of **50 min**. Fails when 0 sessions succeed                 |

### 5.1 Conclusion: Adopt Candidate A (`medianFocusDurationMs`)

- For the exact same reason we chose `medianPauseDurationMs` in Metric 2A: weekly `pomo` data is typically a **small sample** (`5 ~ 30` sessions) and frequently skewed by outliers (1–2 min accidental exits or 60–90 min late-night deep work).
- From a product standpoint, starting from *"what the user's body actually endured (`medianFocusDurationMs`)"* rather than an over-ambitious `plannedDuration` guides struggling users back to an achievable duration.

---

## 6. Step 2: Multi-Metric Decision Rule & Statistical Principle

### 6.1 What "Branching Conditions" Mean

The branching rule is a 3-way traffic-light decision that determines whether next week's recommendation moves **`increase` (`+5 min`)**, **`maintain` (`0 min`)**, or **`decrease` (`-5 min`)** from the Step 1 baseline (`baselineDurationMs`).

### 6.2 Why Metrics 1, 2A, and 2B Must Be Combined

Each metric captures a **distinct failure axis**. Using any single one leaves a blind spot:

1. **Axis 1 — Metric 1 `focusRatio` (Intra-session time density)**
   - Formula: `totalFocusDurationMs / (totalFocusDurationMs + totalPauseDurationMs)`
   - Catches: Leaving the timer running while spending a large share of time paused.
   - *Blind spot alone*: Planning `50 min` and quitting at `15 min` with zero pauses yields `focusRatio = 100%`, wrongly triggering an increase.
2. **Axis 2 — Metric 2B `planMissRate` (Adherence / endurance vs. plan)**
   - Formula: `(shortenedAndCompletedCount + genuineEarlyEndedCount) / plannedSessionCount` (`null` if `plannedSessionCount === 0`)
   - Catches: Escaping via the `-` button (`shortenedAndCompleted`) or failing mid-way (`genuineEarlyEnded`), directly blocking Metric 1's blind spot.
3. **Axis 3 — Metric 2A `pausesPerSession` (Fragmentation frequency) + cause distributions**
   - Formula: `pausesPerSession = pauseCount / sessionAnalysis.sessionCount`
   - Catches: `focusRatio` only sees **total pause duration**, missing **short, frequent interruptions**. Stopping 5 times for 30 seconds during a 25-minute session totals 2.5 min (`focusRatio = 25 / 27.5 ≈ 90.9%`), which looks great on density even though focus broke every 5 minutes. `pausesPerSession = 5.0` catches this.
   - Companion feedback: Top entries in `pauseReasonStats` (Metric 2A) and `genuineEarlyEndReasonStats` (Metric 2B) are not multiplied into the math, but attached as **actionable cause feedback** when maintaining/decreasing.

### 6.3 Statistical Decision Principle: Rule-Based Decision Tree with Asymmetric Loss

Instead of complex ML regression, v1 uses a **Rule-Based Decision Tree reflecting Asymmetric Loss**:

- **Why asymmetric?**
  - **Cost of a False-Positive Increase is high**: Recommending `+5 min` to someone already struggling triggers more early ends and frustration next week.
  - **Cost of a Conservative Maintain is low**: Having a capable user stay at the same duration for one extra week causes little harm.
- Therefore, **`increase` uses a strict `AND` gate** (all health metrics must pass together), whereas **`decrease` uses a sensitive `OR` gate** (any clear overload signal triggers recovery).

#### Default Branching Rules (Draft Thresholds)

Evaluate **`decrease`** first; if not triggered, evaluate **`increase`**; otherwise return **`maintain`**:

1. **`decrease` (`-5 min`) — `OR` Gate (recover completion confidence if any triggers)**
   - `focusRatio < 0.55` *(Metric 1: >45% time spent paused — subject to Section 6.4 outlier check)*
   - **OR** (`planMissRate !== null` **AND** `planMissRate ≥ 0.45`) *(Metric 2B: ≥45% of planned sessions shortened or genuinely ended early)*
   - **OR** `pausesPerSession ≥ 2.5` *(Metric 2A: ≥2.5 interruptions per session on average)*

2. **`increase` (`+5 min`) — `AND` Gate (allow only when all health signals agree)**
   - `focusRatio ≥ 0.75` *(Metric 1: ≥75% pure focus density)*
   - **AND** `pausesPerSession ≤ 1.0` *(Metric 2A: ≤1 pause per session on average)*
   - **AND** `planMissRate` check *(needs policy decision in Checkpoint 3-4)*:
     - **Option A (Allow `planMissRate === null`)**: `planMissRate === null || planMissRate ≤ 0.20` (unplanned users with strong density & low pause frequency can still advance)
     - **Option B (Require `planMissRate !== null`)**: `planMissRate !== null && planMissRate ≤ 0.20` (cap at `maintain` unless plan adherence is verified)

3. **`maintain` (`0 min`) — All middle / mixed states**
   - Example: `focusRatio = 0.68`, `planMissRate = 0.25`, `pausesPerSession = 1.2` — not failing severely, but needs stabilization and cause improvement before stepping up.

> **Honest Note on Thresholds & Calibration Principle**
> Numbers like `0.75`, `0.55`, `0.20`, `0.45`, `1.0`, `2.5` are **domain-informed priors**, not empirically fitted constants yet.
> Rather than hardcoding magic numbers, keep them in a `DEFAULT_FOCUS_RECOMMENDATION_CONFIG` constant object and return **both the input metric snapshot and triggered `reasonCodes`** so thresholds can be calibrated once 4–8 weeks of real DB data accumulate.

### 6.4 Edge-Case Trap & Handling: Overnight Abandoned `pause` Outlier

This real-world pattern was also noted in [types.ts](../session-analysis/types.ts#L83-L92):

- **Scenario**:
  - A user focuses cleanly for `25 min × 10 = 250 min` all week, but once forgets to resume after hitting `pause` before sleeping, recording one **8-hour (`480 min`)** pause segment overnight.
  - `totalSessionDurationMs` jumps to `250 + 480 = 730 min`, crashing `focusRatio` to `250 / 730 ≈ 0.342 (34.2%)`.
  - Meanwhile, Metrics 2A/2B show `medianPauseDurationMs = 2 min`, `pausesPerSession = 0.8`, and `planMissRate = 0.10`.
- **Detection Condition (Outlier Signal)**:
  - `maxPauseDurationMs !== null && maxPauseDurationMs ≥ config.extremePauseOutlierMs` (e.g., `60 min = 3_600_000ms`)

Two v1 handling options (choose in Checkpoint 3-2):

| Option                                                | Rule Behavior                                                                                                                                                                                                                                                                         | Pros                                                                                                                      | Cons / Risk                                                                                                                      |
| :---------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------- |
| **Option 1. Attach warning flag only**                | Apply `focusRatio < 0.55` as-is, while setting `hasExtremePauseOutlier: true` and `extreme_pause_outlier_detected` in `reasonCodes`                                                                                                                                                   | Simple rule with no branching exceptions; UI/LLM can caveat *"efficiency looks low due to 1 prolonged pause"*             | Still outputs `-5 min` numeric decrease, which may feel unfair to the user                                                       |
| **Option 2. Anti-unfair-decrease brake + warning flag** | When `maxPauseDurationMs ≥ 60 min` **AND** typical pauses are short (`medianPauseDurationMs ≤ 5 min`) **AND** `planMissRate` & `pausesPerSession` are below decrease cutoffs, downgrade a `focusRatio`-only `decrease` to **`maintain`** with `hasExtremePauseOutlier: true` + `low_focus_ratio_masked_by_pause_outlier` | Prevents a single forgotten overnight pause from penalizing an otherwise strong week                                     | Cannot perfectly distinguish a real long slump from a forgotten timer, hence the `medianPauseDurationMs ≤ 5 min` guard           |

---

## 7. Step 3: 5-Minute Snap (Rounding) & Bounds Clamping

Once `decision` is determined, convert `baselineDurationMs` into the final integer-minute recommendation (in `ms`).

### 7.1 Formula

```text
stepMs             = 5 * 60 * 1000                    // 300_000 ms (5 min)
snappedBaselineMs  = Math.round(baselineDurationMs / stepMs) * stepMs

deltaMs =
  - decision === 'increase' → +stepMs (+5 min)
  - decision === 'maintain' →  0      ( 0 min)
  - decision === 'decrease' → -stepMs (-5 min)

rawTargetMs           = snappedBaselineMs + deltaMs
recommendedDurationMs = Math.min(config.maxDurationMs, Math.max(config.minDurationMs, rawTargetMs))
wasClamped            = (recommendedDurationMs !== rawTargetMs)
```

### 7.2 Mathematical Property & Boundary Behavior

1. **Order Invariance Between Snap and Delta**:
   - Because `deltaMs` is an exact integer multiple of `stepMs` (`5 min`), `roundTo5(x) ± 5 min` and `roundTo5(x ± 5 min)` yield the **exact same result for every real number `x`** (including half-step rounding boundaries).
   - Example: `median = 23 min` → `25 + 5 = 30 min`, `(23 + 5 = 28) → 30 min`.
   - Example: `median = 22 min` → `20 + 5 = 25 min`, `(22 + 5 = 27) → 25 min`.
2. **Lower / Upper Clamping (`minDurationMs` ~ `maxDurationMs`)**:
   - **Lower-bound candidates**: `10 min` (`600_000ms`) vs `15 min` (`900_000ms`) — below 10 min makes task warm-up impractical.
   - **Upper-bound candidates (initial draft)**: `60 min` (`3_600_000ms`) vs `90 min` (`5_400_000ms`) — originally added to preserve the Pomodoro rest rhythm.
   - _QQQ3)_: Even though the app is named Pomodoro Timer, fundamentally it is a Study Timer, so I disagree with imposing a 60-minute upper cap just to follow Pomodoro orthodoxy. I even plan to rename it to Study Timer later... This is a critical fact... I will definitely not put any maximum upper cap on it.
   - **Clamping Flag (`wasClamped`)**: Recorded when clamping prevents moving further (originally upper/lower; per QQQ3, lower-bound only once `maxDurationMs` is removed).

---

## 8. Worked Examples by Scenario

Sample draft settings: `minSessionCount = 5`, `step = 5 min`, `clamp = 10 min ~ 60 min` (pre-QQQ3 draft illustration), `focusRatio = 0.75 / 0.55`, `planMissRate = 0.20 / 0.45`, `pausesPerSession = 1.0 / 2.5`.

|   #   | Scenario                                                                     | Key Input Values                                                                                                                                    | Decision & Triggered Evidence                                                                                                                                                                       | Calculation → Final Output                                                  |
| :---: | :--------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------- |
| **1** | **Steady High-Efficiency User**                                              | `10` sessions, `median = 25m`, `focusRatio = 0.88`, `planMissRate = 0.10`, `pausesPerSession = 0.4`                                                 | Passes `focusRatio ≥ 0.75`, `planMissRate ≤ 0.20`, `pausesPerSession ≤ 1.0` → **`increase`**                                                                                                        | `25m + 5m` → **`30m`**                                                      |
| **2** | **Metric 1 Blind-Spot User** (50m plan / zero-pause quits at 15m repeatedly) | `8` sessions, `median = 15m`, `focusRatio = 1.00`, `planMissRate = 0.80`, `pausesPerSession = 0.0`                                                  | `focusRatio` is 100%, but `planMissRate ≥ 0.45` triggers → **`decrease`**                                                                                                                           | `15m - 5m` → **`10m`** *(Metric 1 alone would have wrongly recommended +5m)* |
| **3** | **Micro-Fragmented User** (30s × 5 pauses per session)                       | `8` sessions, `median = 30m`, `focusRatio = 0.91`, `planMissRate = 0.15`, `pausesPerSession = 3.2`                                                  | `focusRatio` and `planMissRate` look good, but `pausesPerSession ≥ 2.5` triggers → **`decrease`**                                                                                                   | `30m - 5m` → **`25m`** *(caught by Metric 2A pause frequency)*              |
| **4** | **Middle Stabilization User**                                                | `9` sessions, `median = 28m`, `focusRatio = 0.68`, `planMissRate = 0.25`, `pausesPerSession = 1.2`                                                  | Triggers neither `increase` nor `decrease` → **`maintain`**                                                                                                                                         | `roundTo5(28m) + 0m` → **`30m`** + top pause/early-end causes               |
| **5** | **Overnight Abandoned `pause` Outlier** (25m × 10 + one 8h overnight pause)  | `10` sessions, `median = 25m`, `focusRatio = 0.34`, `maxPause = 480m`, `medianPause = 2m`, `planMissRate = 0.10`, `pausesPerSession = 0.8`          | - **Option 1**: `focusRatio < 0.55` → **`decrease`** (+ outlier warning)<br>- **Option 2**: `maxPause ≥ 60m` & `medianPause ≤ 5m` & other metrics healthy → **`maintain`** (brake + warning)        | - Option 1: **`20m`** (with warning)<br>- Option 2: **`25m`** (protected)   |
| **6** | **Cold Start (Insufficient Sample)**                                         | `totalPomoSessionCount = 3` (`< 5`)                                                                                                                 | Blocked at Step 0 gate → **`insufficient_data`**                                                                                                                                                    | **`null`** (skip numeric suggestion; show guidance text)                    |

---

## 9. Proposed TypeScript Contract Preview (Implementation Preview)

Once checkpoints are finalized, implementation will follow `nest-server/src/ai-report/session-analysis/` conventions (layered file splitting by call hierarchy, top-down ordering, explicit parameter/return types everywhere, zero `any`):

- Types: [types.ts](../session-analysis/types.ts)
- Analyzer: `nest-server/src/ai-report/session-analysis/analyzers/focus-recommendation.ts`
- Tests: `nest-server/src/ai-report/session-analysis/__tests__/focus-recommendation.spec.ts`
- Public API: [index.ts](../session-analysis/index.ts)

```ts
export type FocusDurationRecommendationDecision =
  'insufficient_data' | 'increase' | 'maintain' | 'decrease';

export type FocusDurationRecommendationReasonCode =
  | 'insufficient_sessions'
  | 'missing_baseline_or_focus_ratio'
  | 'healthy_focus_and_completion'
  | 'low_focus_ratio'
  | 'high_plan_miss_rate'
  | 'frequent_pauses'
  | 'moderate_signals'
  | 'missing_plan_data_blocks_increase'
  | 'extreme_pause_outlier_detected'
  | 'decrease_masked_by_pause_outlier'
  | 'clamped_to_bounds';

export interface FocusDurationRecommendationConfig {
  minSessionCount: number; // default 5
  stepDurationMs: number; // default 5 * 60 * 1000 (5 min)
  minDurationMs: number; // lower bound: 10 min or 15 min
  maxDurationMs: number; // note: per QQQ3, remove upper cap in final implementation
  increaseMinFocusRatio: number; // default 0.75
  increaseMaxPlanMissRate: number; // default 0.20
  increaseMaxPausesPerSession: number; // default 1.0
  allowIncreaseWithoutPlannedSessions: boolean; // Checkpoint 3-4
  decreaseMaxFocusRatio: number; // default 0.55 (strict '<')
  decreaseMinPlanMissRate: number; // default 0.45 ('>=')
  decreaseMinPausesPerSession: number; // default 2.5 ('>=')
  extremePauseOutlierMs: number; // default 60 * 60 * 1000 (60 min)
  preventDecreaseOnPauseOutlier: boolean; // Checkpoint 3-2 (Option 1 false vs Option 2 true)
  outlierMaskMaxMedianPauseMs: number; // Option 2 guard: default 5 * 60 * 1000 (5 min)
  maxFeedbackReasons: number; // top causes to attach (default 3)
}

export interface FocusDurationRecommendation {
  decision: FocusDurationRecommendationDecision;
  baselineDurationMs: number | null; // raw medianFocusDurationMs
  snappedBaselineMs: number | null; // 5-min snapped baseline
  deltaMs: number | null; // pre-clamp adjustment
  recommendedDurationMs: number | null; // final recommended ms (null if insufficient_data)
  wasClamped: boolean;
  hasExtremePauseOutlier: boolean;
  reasonCodes: FocusDurationRecommendationReasonCode[];
  metricsSnapshot: {
    totalPomoSessionCount: number;
    sliceSessionCount: number;
    focusRatio: number | null;
    planMissRate: number | null;
    pausesPerSession: number | null;
    medianPauseDurationMs: number | null;
    maxPauseDurationMs: number | null;
  };
  topPauseReasons: PauseReasonStat[];
  topGenuineEarlyEndReasons: EarlyEndReasonStat[];
}

export function recommendFocusDuration(
  sessionAnalysis: PomoSessionAnalysis,
  pauseAnalysis: PomoPauseAnalysis,
  completionAnalysis: PomoCompletionAnalysis,
  config?: Partial<FocusDurationRecommendationConfig>,
): FocusDurationRecommendation;
```

---

## 10. Open Checkpoints Before Implementation

Finalize the 5 items below before writing the implementation:

- [ ] **3-1. Baseline Duration**:
  - Confirm Candidate **A (`completionAnalysis.medianFocusDurationMs`, median actual focus time across all `pomo` sessions)**?
- [ ] **3-2. Overnight Abandoned `pause` Outlier (`maxPauseDurationMs ≥ 60 min`)**:
  - **Option 1 (Warning flag only)**: Score as-is and attach `hasExtremePauseOutlier: true`
  - **Option 2 (Anti-unfair-decrease brake + warning flag)**: If `medianPauseDurationMs ≤ 5 min` and `planMissRate` / `pausesPerSession` are normal, soften a `focusRatio`-only decrease to `maintain`
- [ ] **3-3. Snap · Bounds · Minimum Sample Count**:
  - Snap step: `5 min`
  - Lower bound (and upper bound removed per QQQ3): **`10 min`** vs **`15 min`** (with no `maxDurationMs`)
  - Cold Start minimum session count: **`5`** (`insufficient_data` if weekly `totalPomoSessionCount < 5`)
- [ ] **3-4. Unplanned Users (`plannedSessionCount === 0`, i.e., `planMissRate === null`)**:
  - In a week with zero planned durations, if `focusRatio ≥ 0.75` and `pausesPerSession ≤ 1.0`:
    - **Option A**: Allow `increase` (`+5 min` / step).
    - **Option B**: Cap at `maintain` since plan adherence is unverified.
- [ ] **3-5. Initial Draft Thresholds**:
  - Increase: `focusRatio ≥ 0.75`, `planMissRate ≤ 0.20`, `pausesPerSession ≤ 1.0`
  - Decrease: `focusRatio < 0.55`, `planMissRate ≥ 0.45`, `pausesPerSession ≥ 2.5`

# My Reflection

## On (Median and) Outliers

It's said that we use the median to avoid being skewed by upper and lower outliers, but aren't upper outliers actually things whose causes we should analyze and try to reproduce? From that perspective, the average seems better than the median in some ways. In other words, upper outliers are worth observing rather than just discarding. Of course, outliers on the extreme low side probably don't reflect my true focus ability (and the same goes for extreme outliers in general, though if extreme low outliers happen repeatedly—not sure if that's even possible since "outlier" implies rarity—would we even need to diagnose their cause?). During a transitional period when someone's focus duration is improving, the median won't capture the variability right before the shift, and only reflects it after the average focus duration has already risen; it misses that early upward twitch. Though I don't even know if there's a statistic specifically for catching that kind of twitch. _Still, combining outliers with the median gives a dual lens covering both everyday baseline ability and standout peaks (probably the strongest explanatory power), and adding the average on top might honestly be near-perfect._

---

## ..

---

## QQQ Answers Summary

### QQQ1) Doesn't a `Sunday 23:50 start → Monday 00:15 end` session fall into BOTH lanes?

**Great catch!** The original sentence omitted **"which week you are evaluating against"**, which made it confusing.

- **Example session**: Starts last Sunday `23:50` → ends this Monday `00:15` (week boundary = Monday `00:00` KST).
- **Evaluated for Last Week `[last Mon 00:00, this Mon 00:00)`**:
  - Slice lane (`sessionCount`): The `23:50 ~ 24:00` (10m) slice overlaps last week → **included (`+1`)**.
  - Session lane (`totalPomoSessionCount`): `session.startTime` is last Sunday `23:50` → **included (`+1`)**.
  - → Both lanes **match** here.
- **Evaluated for This Week `[this Mon 00:00, next Mon 00:00)` (where they diverge!)**:
  - Slice lane (`sessionCount`): The `00:00 ~ 00:15` (15m) slice overlaps this week by >1ms → **included (`+1`)**.
  - Session lane (`totalPomoSessionCount`): `session.startTime` is last Sunday `23:50`, outside `[this Mon 00:00, next Mon 00:00)` → **excluded (`0`)**.
  - → For This Week, `sessionCount` is **1 higher** than `totalPomoSessionCount`.

In short, a midnight-straddling session is counted in **both weeks on the slice lane**, but **only once (its start week) on the session lane**. Keeping `pausesPerSession = pauseCount / sessionCount` on the slice lane and the Cold Start sample check (`totalPomoSessionCount`) on the session lane prevents numerator/denominator mismatch.

### QQQ2) How can `medianFocusDurationMs` ever be `null`?

Looking at the actual implementation ([completion-analysis.ts](../session-analysis/analyzers/completion-analysis.ts) `analyzePomoCompletions` + [stats-utils.ts](../session-analysis/utils/stats-utils.ts) `computeMedian`), `medianFocusDurationMs === null` happens in these cases:

1. **Most common case — `0` `pomo` sessions in scope (`totalPomoSessionCount === 0`)**:
   - With default settings (`minSessionCount = 5`), Condition 1 (`totalPomoSessionCount < 5`) catches this first.
2. **Why Condition 2 still checks `=== null` explicitly (3 reasons)**:
   - **Custom config guard**: If a caller/test passes `config.minSessionCount = 0`, an empty-session input slips past Condition 1 and is safely caught by Condition 2.
   - **Corrupted/non-finite data guard**: `computeMedian()` filters with `Number.isFinite(value)` to drop `NaN` / `Infinity`. If dirty data causes `finiteValues.length === 0` even when `totalPomoSessionCount ≥ 5`, it returns `null`.
   - **TypeScript type narrowing**: `PomoCompletionAnalysis.medianFocusDurationMs` has type `number | null`. Checking `=== null` in Step 0 lets Steps 1–3 operate on a safely narrowed `number` without non-null assertions (`!`). (The `<= 0` check also guards against the degenerate case where all sessions have `0ms` focus.)

### QQQ3) Fundamentally a Study Timer — no `maxDurationMs` upper cap

**Crucial product-identity decision — confirmed! We will remove `maxDurationMs` completely.**

- **Design update**:
  - **Drop `maxDurationMs`**: No artificial 60-min or 90-min Pomodoro ceiling. If a user steadily sustains 90m, 120m, or 150m study blocks, the recommender can naturally step up to `95m`, `125m`, `155m`, etc.
  - **Keep only `minDurationMs` (e.g., `10 min` or `5 min`)**: Prevents physical nonsense like `0 min` or negative durations after subtracting (`recommendedDurationMs = Math.max(config.minDurationMs, rawTargetMs)`).
  - **Simplify `wasClamped`**: Now `true` only when hitting the lower bound.
- **Why no upper cap stays safe**: Because Step 1 starts from the **median** (`medianFocusDurationMs`) rather than the mean, 1–2 accidental 10-hour overnight timer runs cannot blow up the baseline, and upward steps remain bounded per week.
