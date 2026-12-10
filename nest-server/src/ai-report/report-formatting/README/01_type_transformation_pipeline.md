# 01. 주간 리포트 포매팅 파이프라인 타입 변환 가이드 (DB 세션 → 최종 `WeeklyReportPayload`)

3단계 포매팅(`report-formatting/`)에서 **0단계 DB 세션 입력을 받아 1단계 통계 + 2단계 사유 분류 결과를 결합하고, 최종 LLM·프론트엔드 공용 페이로드(`WeeklyReportPayload`)로 변환하기까지** 데이터가 어떤 타입으로 변해가는지 한 파일로 정리한 문서입니다.

> 아래 모든 단계는 동일한 예시 주간 세션(목요일 오전 25분 계획 뽀모도로, 5분 일시정지 `'점심식사'`, 15분 집중 후 조기종료 `'갑작스러운 미팅'`) 1건이 끝까지 어떻게 변환되는지 기준으로 추적합니다.

---

## 1. 전체 타입 변환 흐름 한눈에 보기

```text
[Step 0] 3단계 입력 수신 (ai-report.service.ts → format-weekly-report.ts)
  BuildWeeklyReportPayloadParams
    { startDate, endDate, range: EpochTimeRange, sessions: DbTimerSession[], reasonClassifierExecutor }

[Step 1] 1단계 순수 통계 분석 호출 (session-analysis/)
  ScopedSessionsInput ({ sessions, range })
    ├─ slices    (PomoTimeSlice[])  ──▶ total / byTimePeriod / byDayOfWeek
    │     ├─▶ 지표 1  : PomoSessionAnalysis          (ms, 0~1 비율)
    │     └─▶ 지표 2A : PomoPauseAnalysis            (ms, raw reasonStats 포함)
    ├─ sessions  (DbTimerSession[]) ──▶ total / byTimePeriod / byDayOfWeek
    │     └─▶ 지표 2B : PomoCompletionAnalysis       (ms, 0~1 비율, raw earlyEndReasonStats 포함)
    └─ focusRuns (PomoFocusRun[])   ──▶ total / byTimePeriod / byDayOfWeek
          └─▶ 지표 4  : PomoFocusRunAnalysis         (ms, recommendations ms)

[Step 2] 2단계 사유 카테고리화 호출 (reason-categorization/categorize-reasons.ts)
  ({ pauseAnalysis: totalPause, completionAnalysis: totalCompletion }, reasonClassifierExecutor)
    └─▶ WeeklyReasonCategorizationResult  (total 전용; 고유 사유 0건이면 LLM 호출 0회 스킵)
          ├─ hasAnyFallback: boolean
          ├─ pause.total:    PauseReasonCategorizationResult      (stats, rawStats — ms / 0~1)
          └─ earlyEnd.total: EarlyEndReasonCategorizationResult   (stats, rawStats — 0~1)

[Step 3] 3단계 단위 포맷팅 & 필드 정규화 (format-weekly-report.ts)
  ├─ 3-A. 그룹핑 숫자 지표 (formatGroupedSection → total + byTimePeriod + byDayOfWeek)
  │     ├─ PomoSessionAnalysis    ──(formatFocusEfficiency)───▶ FormattedFocusEfficiency
  │     ├─ PomoPauseAnalysis      ──(formatPauseMetrics)──────▶ FormattedPauseMetrics       (사유 배열 제외)
  │     ├─ PomoCompletionAnalysis ──(formatCompletionMetrics)─▶ FormattedCompletionMetrics  (사유 배열 제외)
  │     └─ PomoFocusRunAnalysis   ──(formatFocusRunMetrics)───▶ FormattedFocusRunMetrics
  │
  └─ 3-B. 주간 전체(total) 사유 카테고리화 포맷 (ms → 분, 0~1 → %, 키 이름 직관화)
        ├─ PauseReasonCategorizationResult    ──(formatPauseReasonCategorization)────▶ FormattedPauseReasonCategorization
        └─ EarlyEndReasonCategorizationResult ──(formatEarlyEndReasonCategorization)─▶ FormattedEarlyEndReasonCategorization

[Step 4] 최종 페이로드 조립 (format-weekly-report.ts → buildWeeklyReportPayload)
  └─▶ WeeklyReportPayload  (4단계 최종 AI 리포트 LLM + 프론트엔드 공용 계약)
```

### 1-1. 중첩 박스 흐름도 (Mermaid — 네모 안의 네모)

> 브라우저에서 각 네모와 화살표를 클릭해 입출력 예시 JSON을 직접 확인하려면 [01_pipeline_visualizer.html](./01_pipeline_visualizer.html)을 열어보세요.

```mermaid
flowchart TD
  In["BuildWeeklyReportPayloadParams (DB 세션 + KST 기간 + LLM 실행기)"]

  subgraph Stage3["buildWeeklyReportPayload() — report-formatting/format-weekly-report.ts"]
    direction TB

    subgraph Step1["Step 1: 1단계 순수 통계 [session-analysis/]"]
      direction TB
      S1Slices["slices → analyzePomoSlices() & analyzePomoPauses()"]
      S1Sessions["sessions → analyzePomoCompletions()"]
      S1Runs["focusRuns → analyzePomoFocusRuns()"]
    end

    subgraph Step2["Step 2: 2단계 사유 분류 [reason-categorization/]"]
      direction TB
      S2Cat["categorizeWeeklyReasons() — total 전용 (0건 시 LLM 0회)"]
    end

    subgraph Step3["Step 3: 단위 변환 & 구조 조립 (ms → 분, 0~1 → %, 소수점 1자리)"]
      direction TB

      subgraph GroupFmt["3-A. formatGroupedSection() — total / byTimePeriod / byDayOfWeek"]
        direction TB
        F1["formatFocusEfficiency() → FormattedFocusEfficiency"]
        F2A["formatPauseMetrics() → FormattedPauseMetrics"]
        F2B["formatCompletionMetrics() → FormattedCompletionMetrics"]
        F4["formatFocusRunMetrics() → FormattedFocusRunMetrics"]
      end

      subgraph ReasonFmt["3-B. 사유 카테고리화 포매터 — total 전용"]
        direction TB
        RP["formatPauseReasonCategorization() → FormattedPauseReasonCategorization"]
        RE["formatEarlyEndReasonCategorization() → FormattedEarlyEndReasonCategorization"]
      end
    end

    Merge["return WeeklyReportPayload ({ period, hasData, hasAnyReasonFallback, focusEfficiency, pause, completion, focusRun })"]

    Step1 -->|"totalPause, totalCompletion"| Step2
    Step1 -->|"4개 지표 total + grouped"| GroupFmt
    Step2 -->|"categorization.pause.total"| RP
    Step2 -->|"categorization.earlyEnd.total"| RE
    GroupFmt --> Merge
    ReasonFmt --> Merge
  end

  Out["WeeklyReportPayload (4단계 LLM & FE 최종 계약)"]

  In --> Step1
  Merge --> Out
```

---

## 2. 단계별 타입 변환 상세 (예시 데이터 추적)

### 단위 변환 유틸 규칙 (`format-weekly-report.ts`)

3단계는 1·2단계의 기계 친화적 단위(`ms`, `0~1` 비율)를 사람·LLM 친화적 단위(**분**, **%**, 소수점 1자리 반올림)로 통일합니다.

| 유틸 함수 | 입력 타입 | 출력 타입 | 사용처 (Nullability 규칙) |
| --- | --- | --- | --- |
| `msToMinutes` | `number` | `number` | 합계처럼 0건일 때도 `0`이 보장되는 필드 (`totalFocusDurationMs`, `totalPauseDurationMs` 등) |
| `msToNullableMinutes` | `number \| null` | `number \| null` | 표본 0건일 때 수학적으로 정의 불가한 평균·중앙값·최댓값 (`avgPauseDurationMs` 등) |
| `ratioToPercent` | `number` | `number` | 사유 항목이 존재할 때만 만들어지는 비중 (`durationRatio`, `countRatio`) |
| `ratioToNullablePercent` | `number \| null` | `number \| null` | 분모가 0일 때 `null`이 되는 비율 (`focusRatio`, `plannedCompletionRate` 등) |
| `roundToOneDecimal` | `number` | `number` | `Math.round(value * 10) / 10 \|\| 0` (`-0` 방지 포함) |

---

### Step 0. 3단계 파이프라인 입력 (`BuildWeeklyReportPayloadParams`)

- **파일**: `report-formatting/types.ts`
- **호출자**: `AiReportService.getWeeklyReport()` (`ai-report.service.ts`)
- **역할**: DB에서 조회한 주간 `pomo` 세션 배열과 KST 반열린 기간 `[startMs, endMs)`, 그리고 2단계용 LLM 실행기를 단일 객체로 전달합니다.

```ts
const params: BuildWeeklyReportPayloadParams = {
  startDate: '2026-11-02', // KST 월요일 (inclusive)
  endDate: '2026-11-08',   // KST 일요일 (inclusive)
  range: { startMs: 1762009200000, endMs: 1762614000000 },
  sessions: [/* DbTimerSession 1건: 목요일 오전, 계획 25분, 집중 15분, 일시정지 5분('점심식사'), 조기종료('갑작스러운 미팅') */],
  reasonClassifierExecutor,
};
```

---

### Step 1. 1단계 원시 통계 출력 (`session-analysis/`)

- **함수**: `extractPomoSlicesInRange`, `extractPomoSessionsInRange`, `extractPomoFocusRunsInRange` + 각 `analyze*` / `analyzeGrouped*`
- **역할**: 동일한 `scopedInput`에서 3가지 뷰(`slices`, `pomoSessions`, `focusRuns`)를 추출하고 `total` / `byTimePeriod` / `byDayOfWeek` 3종 스코프의 원시 통계를 계산합니다.
- **이 단계의 단위**: 모든 시간은 `ms`, 모든 비율은 `0~1` 소수.

```ts
// 예시: totalEfficiency (PomoSessionAnalysis)
{
  sessionCount: 1,
  totalSessionDurationMs: 1_200_000, // 20분
  totalFocusDurationMs: 900_000,     // 15분
  totalPauseDurationMs: 300_000,     // 5분
  focusRatio: 0.75,
  pauseRatio: 0.25,
}

// 예시: totalPause (PomoPauseAnalysis)
{
  pauseCount: 1,
  totalPauseDurationMs: 300_000,
  avgPauseDurationMs: 300_000,
  medianPauseDurationMs: 300_000,
  maxPauseDurationMs: 300_000,
  reasonStats: [
    { reason: '점심식사', count: 1, totalDurationMs: 300_000, durationRatio: 1 },
  ],
}
```

---

### Step 2. 2단계 사유 카테고리화 출력 (`WeeklyReasonCategorizationResult`)

- **함수**: `categorizeWeeklyReasons({ pauseAnalysis: totalPause, completionAnalysis: totalCompletion }, reasonClassifierExecutor)` (`reason-categorization/categorize-reasons.ts`)
- **핵심 스코프 결정**: MVP에서는 토큰 절약과 노이즈 방지를 위해 **`total`만** 2단계로 넘깁니다(`byTimePeriod` / `byDayOfWeek`는 넘기지 않음).
- **세션 0건 / 사유 0건일 때**: 2단계 내부에서 자동으로 `status: 'skipped_empty'`를 반환하며 LLM 호출은 0회입니다.

```ts
// 예시: categorization.pause.total (PauseReasonCategorizationResult)
{
  status: 'categorized',
  isFallback: false,
  errorMessage: null,
  stats: [ // ← 카테고리별 재합산 결과 (CategorizedPauseReasonStat[])
    {
      category: '식사·간식',
      count: 1,
      totalDurationMs: 300_000,
      durationRatio: 1,
      rawReasons: [
        { reason: '점심식사', count: 1, totalDurationMs: 300_000, durationRatio: 1 },
      ],
    },
  ],
  rawStats: [ // ← 1단계 원문 그대로 (PauseReasonStat[])
    { reason: '점심식사', count: 1, totalDurationMs: 300_000, durationRatio: 1 },
  ],
}
```

---

### Step 3-A. 그룹핑 숫자 지표 포매팅 (`formatGroupedSection`)

- **함수**: `formatGroupedSection({ total, byTimePeriod, byDayOfWeek, formatter })` (`format-weekly-report.ts`)
- **변환**: `(TIn, Record<TimePeriodBucket, TIn>, Record<DayOfWeekKst, TIn>)` → `GroupedMetricSection<TOut>`
- **왜 그룹별(`byTimePeriod`, `byDayOfWeek`)에서 사유 배열을 제거하는가?**
  - 1단계 `PomoPauseAnalysis` / `PomoCompletionAnalysis`에는 그룹마다 `reasonStats` / `earlyEndReasonStats`가 들어있지만, `formatPauseMetrics()`와 `formatCompletionMetrics()`는 **숫자 지표만** 추려 `FormattedPauseMetrics` / `FormattedCompletionMetrics`로 변환합니다.
  - 덕분에 시간대(4개) + 요일(7개) = 11개 버킷에 원문 사유 배열이 중복 직렬화되는 토큰 폭발을 차단합니다.

```ts
// 지표 1: PomoSessionAnalysis → FormattedFocusEfficiency
{
  sessionCount: 1,
  totalSessionMinutes: 20,
  totalFocusMinutes: 15,
  totalPauseMinutes: 5,
  focusRatePercent: 75,
  pauseRatePercent: 25,
}

// 지표 2A: PomoPauseAnalysis → FormattedPauseMetrics (reasonStats 제외)
{
  pauseCount: 1,
  totalPauseMinutes: 5,
  avgPauseMinutes: 5,
  medianPauseMinutes: 5,
  maxPauseMinutes: 5,
}

// 지표 4: PomoFocusRunAnalysis → FormattedFocusRunMetrics
{
  validRunCount: 1,
  excludedShortRunCount: 0,
  medianFocusRunMinutes: 15,
  maxFocusRunMinutes: 15,
  recommendations: {
    conservativeMinutes: 12,
    recommendedMinutes: 15,
    challengeMinutes: 18,
  },
}
```

---

### Step 3-B. 사유 카테고리화 포매팅 (`formatPauseReasonCategorization` / `formatEarlyEndReasonCategorization`)

2단계 타입과 3단계 출력 타입의 **필드 이름 매핑**이 가장 헷갈리기 쉬운 구간입니다. 3단계는 LLM과 프론트엔드가 JSON만 보고도 즉시 이해할 수 있도록 `stats` → `categories`로, 카테고리 내부의 원천 사유는 `rawReasons` → `sourceReasons`로 바꾸고, 바깥쪽 전체 원시 집계는 `rawStats` 이름을 그대로 유지합니다.

#### 필드 이름 & 타입 1:1 변환 표 (Pause 기준)

| 2단계 입력 (`PauseReasonCategorizationResult`) | 3단계 출력 (`FormattedPauseReasonCategorization`) | 변환 방식 |
| --- | --- | --- |
| `status` / `isFallback` / `errorMessage` | `status` / `isFallback` / `errorMessage` | 그대로 통과 |
| `stats: CategorizedPauseReasonStat[]` | `categories: FormattedCategorizedPauseReason[]` | **키 이름 변경** + 단위 변환 |
| ↳ `item.totalDurationMs` | ↳ `totalMinutes` | `msToMinutes()` |
| ↳ `item.durationRatio` | ↳ `durationSharePercent` | `ratioToPercent()` |
| ↳ `item.rawReasons: PauseReasonStat[]` | ↳ `sourceReasons: FormattedRawPauseReason[]` | **키 이름 변경** + `formatRawPauseReason()` 매핑 |
| `rawStats: PauseReasonStat[]` | `rawStats: FormattedRawPauseReason[]` | **키 이름 유지** + `formatRawPauseReason()` 매핑 |

> EarlyEnd(`formatEarlyEndReasonCategorization`)도 동일한 구조이며, 시간 대신 횟수 비중(`countRatio` → `countSharePercent`)만 다릅니다.

```ts
// 최종 변환 결과: FormattedPauseReasonCategorization
{
  status: 'categorized',
  isFallback: false,
  errorMessage: null,
  categories: [
    {
      category: '식사·간식',
      count: 1,
      totalMinutes: 5,
      durationSharePercent: 100,
      sourceReasons: [
        { reason: '점심식사', count: 1, totalMinutes: 5, durationSharePercent: 100 },
      ],
    },
  ],
  rawStats: [
    { reason: '점심식사', count: 1, totalMinutes: 5, durationSharePercent: 100 },
  ],
}
```

---

### Step 4. 최종 주간 리포트 페이로드 (`WeeklyReportPayload`)

- **함수**: `buildWeeklyReportPayload(...)` (`format-weekly-report.ts`)
- **역할**: 4단계 최종 AI 리포트 LLM과 프론트엔드 통계 페이지가 **동일하게 소비하는 단일 계약**입니다.

```ts
interface WeeklyReportPayload {
  period: {
    startDate: string;      // '2026-11-02'
    endDate: string;        // '2026-11-08'
    timezone: 'Asia/Seoul';
  };
  hasData: boolean;              // 주간 pomo 세션 1건 이상이면 true, 0건이면 false
  hasAnyReasonFallback: boolean; // pause 또는 earlyEnd 중 하나라도 fallback_raw이면 true
  focusEfficiency: GroupedMetricSection<FormattedFocusEfficiency>;
  pause: GroupedMetricSection<FormattedPauseMetrics> & {
    reasons: FormattedPauseReasonCategorization;
  };
  completion: GroupedMetricSection<FormattedCompletionMetrics> & {
    earlyEndReasons: FormattedEarlyEndReasonCategorization;
  };
  focusRun: GroupedMetricSection<FormattedFocusRunMetrics> & {
    distributionBins: FormattedFocusRunDistributionBin[];
    sortedRunMinutes: number[];
  };
}
```

#### 특수 상태 동작 요약
- **주간 세션 0건**: `hasData: false`, `hasAnyReasonFallback: false`, `reasons.status === 'skipped_empty'`, `earlyEndReasons.status === 'skipped_empty'` (LLM 호출 0회, HTTP 200 정상 반환).
- **2단계 LLM 실패 (`fallback_raw`)**: `hasAnyReasonFallback: true`, 해당 섹션의 `categories: []`, `rawStats: [원문 통계]`. 4단계 영구 스냅샷 캐싱을 막는 안전 신호로 사용됩니다.

---

## 3. 타입 요약 치트시트

| 구분 | 타입명 (`report-formatting/types.ts`) | 핵심 필드 | 역할 |
| --- | --- | --- | --- |
| 3단계 입력 | `BuildWeeklyReportPayloadParams` | `{ startDate, endDate, range, sessions, reasonClassifierExecutor }` | `AiReportService` → 3단계 진입 입력 계약 |
| 공용 그룹 래퍼 | `GroupedMetricSection<TMetrics>` | `{ total, byTimePeriod, byDayOfWeek }` | 4개 지표 공통의 3종 스코프 컨테이너 |
| 공용 사유 래퍼 | `FormattedReasonCategorization<TCategory, TRaw>` | `{ status, isFallback, errorMessage, categories, rawStats }` | Pause/EarlyEnd 사유 카테고리화 포맷 공통 구조 |
| 지표 1 | `FormattedFocusEfficiency` | `sessionCount`, `total*Minutes`, `*RatePercent` | 집중/일시정지 효율 지표 (분·%) |
| 지표 2A 숫자 | `FormattedPauseMetrics` | `pauseCount`, `*PauseMinutes` | 그룹별 공용 일시정지 숫자 지표 (사유 제외) |
| 지표 2A 사유 | `FormattedRawPauseReason` / `FormattedCategorizedPauseReason` | `reason` / `category`, `count`, `totalMinutes`, `durationSharePercent` | 주간 전체(`total`) 일시정지 원문·카테고리 사유 |
| 지표 2A 묶음 | `FormattedPauseReasonCategorization` | `FormattedReasonCategorization<...>` 별칭 | `payload.pause.reasons` 타입 |
| 지표 2B 숫자 | `FormattedCompletionMetrics` | `*Count`, `*RatePercent`, `medianFocusMinutes` | 그룹별 공용 완주/조기종료 숫자 지표 (사유 제외) |
| 지표 2B 사유 | `FormattedRawEarlyEndReason` / `FormattedCategorizedEarlyEndReason` | `reason` / `category`, `count`, `countSharePercent` | 주간 전체(`total`) 조기종료 원문·카테고리 사유 |
| 지표 2B 묶음 | `FormattedEarlyEndReasonCategorization` | `FormattedReasonCategorization<...>` 별칭 | `payload.completion.earlyEndReasons` 타입 |
| 지표 4 분포 버킷 | `FormattedFocusRunDistributionBin` | `label`, `count`, `sharePercent` | 주간 전체(`total`) 10분 단위 무중단 집중 구간 히스토그램 버킷 |
| 지표 4 추천 | `FormattedFocusDurationRecommendations` | `conservativeMinutes`, `recommendedMinutes`, `challengeMinutes` | 다음 주 3단계 목표 집중시간 추천 (`p50 / p65 / p75` 분위수 기반, 분) |
| 지표 4 전체 | `FormattedFocusRunMetrics` | `validRunCount`, `excludedShortRunCount`, `min/q1/median/mean/q3/max/iqrFocusRunMinutes`, `recommendations` | 무중단 집중 구간 5수 요약·평균·IQR & 추천 시간 지표 |
| 3단계 최종 출력 | `WeeklyReportPayload` | `period`, `hasData`, `hasAnyReasonFallback`, `focusEfficiency`, `pause`, `completion`, `focusRun` | 4단계 LLM & 프론트엔드 공용 최종 계약 |
