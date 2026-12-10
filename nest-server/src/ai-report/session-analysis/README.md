# `session-analysis/` — 주간 AI 리포트 뽀모도로(`pomo`) 분석 모듈

> **이 문서의 목적**: 처음 읽는 개발자와 이후 이 디렉터리를 참고해 기능을 확장할 **AI 코딩 에이전트**가 파일 구조, 3개 데이터 레인, 도메인 불변식(Invariants), 코딩 규칙을 한눈에 파악하도록 돕는 진입 문서입니다.

---

## 1. 모듈 개요 (Module Overview)

- **100% 순수 TypeScript 계산 모듈**: DB 접근, 네트워크 I/O, LLM 호출, 반올림·단위 변환(Formatter)을 포함하지 않습니다.
- **대상 범위**: `session.kind === 'pomo'` 세션만 집계·분석합니다 (`break` 세션은 제외).
- **책임 분리 원칙 (계산 vs 의미 해석)**:
  - 이 모듈은 1ms 오차 없는 시간 합산, 경계 분할, 원문 문자열(`reason`, `earlyEndReason`) 기준 1차 집계까지만 담당합니다.
  - 자연어 사유의 의미 클러스터링(예: LLM 라벨링) 및 분/시간·`%` 표시는 외부 서비스/Formatter 레이어에서 수행합니다.
- **단일 공개 진입점**: 모듈 외부(`ai-report.service.ts` 등)에서는 반드시 [index.ts](./index.ts)를 통해서만 import합니다.

---

## 2. 디렉터리 구조 및 파일별 책임

```text
nest-server/src/ai-report/session-analysis/
├── README.md                        # 모듈 구조·계약·확장 가이드 (현재 파일)
├── index.ts                         # 유일한 Barrel 진입점 (외부 공개 API re-export)
├── types.ts                         # 공용 도메인·입출력 타입 (지표 1 + 2A + 2B + 4)
├── utils/                           # [Level 0] 도메인 비종속 순수 유틸 (namespace import 대상)
│   ├── kst-time.ts                  #   KST(Asia/Seoul) 요일·시간대 버킷·경계 시각 계산
│   ├── reason-utils.ts              #   사유 문자열 정규화(trim / "" → null) 및 정렬 비교자
│   └── stats-utils.ts               #   비파괴 중앙값(computeMedian) 계산
├── extractors/                      # [Level 1~2] 정규화 및 스코프 추출·그룹핑
│   ├── slice-normalizer.ts          #   [Level 1 - 조각 레인] DB 세션 → PomoTimeSlice[] 평탄화·클램핑·KST 분할
│   ├── slice-extractors.ts          #   [Level 2 - 조각 레인] PomoTimeSlice 범위·요일·시간대 추출/그룹핑
│   ├── session-extractors.ts        #   [Level 2 - 세션 레인] DbTimerSession(startTime 기준) 추출/그룹핑
│   ├── focus-run-normalizer.ts      #   [Level 1 - Focus Run 레인] 내부 focus 병합 + < 1분 break 스킵 이어붙이기
│   └── focus-run-extractors.ts      #   [Level 2 - Focus Run 레인] PomoFocusRun(run.startTime 기준) 추출/그룹핑
├── analyzers/                       # [Level 2] 지표별 분석기
│   ├── focus-efficiency.ts          #   [지표 1]  집중·일시정지 시간, 고유 sessionCount, 효율 비율
│   ├── pause-analysis.ts            #   [지표 2A] segmentId 재합산 기반 pause 빈도·길이·중위수·사유 분포
│   ├── completion-analysis.ts       #   [지표 2B] 계획 대비 4-상태 완주·조기종료, 사유 2중 분석, 중앙값
│   └── focus-run-analysis.ts        #   [지표 4]  >= 1분 Focus Run 중앙값·최장 기록·3단계 추천 집중시간
└── __tests__/                       # Jest 단위 테스트
    ├── focus-efficiency.spec.ts     #   지표 1 & 정규화/경계 분할 테스트 (12건)
    ├── pause-analysis.spec.ts       #   지표 2A 테스트 (8건)
    ├── completion-analysis.spec.ts  #   지표 2B & 세션 추출기 테스트 (8건)
    └── focus-run-analysis.spec.ts   #   지표 4 Focus Run 정규화·추출·추천 테스트 (8건)
```

### 파일별 계층 · 레인 · 주요 심볼 요약

| 파일                                                                       | 계층    | 레인      | 핵심 Export 심볼                                                                                                                                                          |
| -------------------------------------------------------------------------- | ------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [types.ts](./types.ts)                                                     | 공용    | 전체      | `PomoTimeSlice`, `PomoSessionAnalysis`, `PomoPauseAnalysis`, `PomoCompletionAnalysis`, `PomoFocusRun`, `PomoFocusRunAnalysis`, `FocusDurationRecommendations`, `Grouped*` |
| [utils/kst-time.ts](./utils/kst-time.ts)                                   | Level 0 | 공용      | `getDayOfWeek`, `getTimePeriodBucket`, `getNextDayOrTimePeriodStartMs`                                                                                                    |
| [utils/reason-utils.ts](./utils/reason-utils.ts)                           | Level 0 | 공용      | `normalizeReason`, `compareNullableReason`                                                                                                                                |
| [utils/stats-utils.ts](./utils/stats-utils.ts)                             | Level 0 | 공용      | `computeMedian`                                                                                                                                                           |
| [extractors/slice-normalizer.ts](./extractors/slice-normalizer.ts)         | Level 1 | 조각      | `toPomoTimeSlices`, `clampPomoSlicesToRange`, `splitPomoSlicesByDayAndTimePeriod`                                                                                         |
| [extractors/slice-extractors.ts](./extractors/slice-extractors.ts)         | Level 2 | 조각      | `extractPomoSlicesInRange`, `extractPomoSlicesByDayOfWeek`, `extractPomoSlicesByTimePeriod`, `groupPomoSlicesByTimePeriod`, `groupPomoSlicesByDayOfWeek`                  |
| [extractors/session-extractors.ts](./extractors/session-extractors.ts)     | Level 2 | 세션      | `extractPomoSessionsInRange`, `extractPomoSessionsByDayOfWeek`, `extractPomoSessionsByTimePeriod`, `groupPomoSessionsByTimePeriod`, `groupPomoSessionsByDayOfWeek`        |
| [extractors/focus-run-normalizer.ts](./extractors/focus-run-normalizer.ts) | Level 1 | Focus Run | `INTER_SESSION_STITCH_THRESHOLD_MS`, `toPomoFocusRuns`                                                                                                                    |
| [extractors/focus-run-extractors.ts](./extractors/focus-run-extractors.ts) | Level 2 | Focus Run | `extractPomoFocusRunsInRange`, `extractPomoFocusRunsByDayOfWeek`, `extractPomoFocusRunsByTimePeriod`, `groupPomoFocusRunsByTimePeriod`, `groupPomoFocusRunsByDayOfWeek`   |
| [analyzers/focus-efficiency.ts](./analyzers/focus-efficiency.ts)           | Level 2 | 조각      | `analyzePomoSlices`, `analyzeGroupedPomoSlices`                                                                                                                           |
| [analyzers/pause-analysis.ts](./analyzers/pause-analysis.ts)               | Level 2 | 조각      | `analyzePomoPauses`, `analyzeGroupedPomoPauses`                                                                                                                           |
| [analyzers/completion-analysis.ts](./analyzers/completion-analysis.ts)     | Level 2 | 세션      | `PLAN_COMPLETION_TOLERANCE_MS`, `classifyPomoSessionCompletion`, `analyzePomoCompletions`, `analyzeGroupedPomoCompletions`                                                |
| [analyzers/focus-run-analysis.ts](./analyzers/focus-run-analysis.ts)       | Level 2 | Focus Run | `MIN_VALID_FOCUS_RUN_MS`, `buildFocusDurationRecommendations`, `analyzePomoFocusRuns`, `analyzeGroupedPomoFocusRuns`                                                      |

---

## 3. 데이터 흐름: 3개의 평행 레인 (Slice Lane / Session Lane / Focus Run Lane)

원천 입력은 모두 [report-payload.types.ts](../report-payload.types.ts)의 `DbTimerSession[]`이며, 지표 성격에 따라 세 레인으로 나뉩니다.

```text
DbTimerSession[] (기간 조회된 DB timer_sessions + 정렬된 segments)
  │
  ├──▶ [1. 조각 단위 레인 — PomoTimeSlice[] (경계 clamping & KST 00/12/18 분할)]
  │      extractPomoSlicesInRange({ sessions, range })
  │        ├── 스코프 추출/그룹핑 (slice-extractors.ts)
  │        ├── 지표 1  : analyzePomoSlices / analyzeGroupedPomoSlices
  │        └── 지표 2A : analyzePomoPauses / analyzeGroupedPomoPauses
  │
  ├──▶ [2. 세션 단위 레인 — DbTimerSession[] (분할 불가 세션 고유 속성, startTime 귀속)]
  │      extractPomoSessionsInRange({ sessions, range })
  │        ├── 스코프 추출/그룹핑 (session-extractors.ts)
  │        └── 지표 2B : analyzePomoCompletions / analyzeGroupedPomoCompletions
  │
  └──▶ [3. 무중단 집중 구간 레인 — PomoFocusRun[] (내부 병합 + < 1분 이어붙이기, run.startTime 귀속)]
         extractPomoFocusRunsInRange({ sessions, range })
           ├── 스코프 추출/그룹핑 (focus-run-extractors.ts)
           └── 지표 4  : analyzePomoFocusRuns / analyzeGroupedPomoFocusRuns
```

### 외부 호출부 사용 예시

```ts
import {
  analyzeGroupedPomoCompletions,
  analyzeGroupedPomoFocusRuns,
  analyzeGroupedPomoPauses,
  analyzeGroupedPomoSlices,
  analyzePomoCompletions,
  analyzePomoFocusRuns,
  analyzePomoPauses,
  analyzePomoSlices,
  extractPomoFocusRunsInRange,
  extractPomoSessionsInRange,
  extractPomoSlicesInRange,
  groupPomoFocusRunsByTimePeriod,
  groupPomoSessionsByTimePeriod,
  groupPomoSlicesByTimePeriod,
  type GroupedPomoAnalysis,
  type GroupedPomoCompletionAnalysis,
  type GroupedPomoFocusRunAnalysis,
  type GroupedPomoPauseAnalysis,
  type PomoCompletionAnalysis,
  type PomoFocusRun,
  type PomoFocusRunAnalysis,
  type PomoPauseAnalysis,
  type PomoSessionAnalysis,
  type PomoTimeSlice,
  type TimePeriodBucket,
} from './session-analysis';

// 1) 조각 레인 (지표 1 + 지표 2A)
const weeklySlices: PomoTimeSlice[] = extractPomoSlicesInRange({
  sessions,
  range,
});
const focusWeekly: PomoSessionAnalysis = analyzePomoSlices(weeklySlices);
const pauseWeekly: PomoPauseAnalysis = analyzePomoPauses(weeklySlices);
const focusByPeriod: GroupedPomoAnalysis<TimePeriodBucket> =
  analyzeGroupedPomoSlices(groupPomoSlicesByTimePeriod(weeklySlices));
const pauseByPeriod: GroupedPomoPauseAnalysis<TimePeriodBucket> =
  analyzeGroupedPomoPauses(groupPomoSlicesByTimePeriod(weeklySlices));

// 2) 세션 레인 (지표 2B)
const weeklySessions = extractPomoSessionsInRange({ sessions, range });
const completionWeekly: PomoCompletionAnalysis =
  analyzePomoCompletions(weeklySessions);
const completionByPeriod: GroupedPomoCompletionAnalysis<TimePeriodBucket> =
  analyzeGroupedPomoCompletions(groupPomoSessionsByTimePeriod(weeklySessions));

// 3) 무중단 집중 구간 레인 (지표 4)
const weeklyFocusRuns: PomoFocusRun[] = extractPomoFocusRunsInRange({
  sessions,
  range,
});
const focusRunWeekly: PomoFocusRunAnalysis =
  analyzePomoFocusRuns(weeklyFocusRuns);
const focusRunByPeriod: GroupedPomoFocusRunAnalysis<TimePeriodBucket> =
  analyzeGroupedPomoFocusRuns(groupPomoFocusRunsByTimePeriod(weeklyFocusRuns));
```

---

## 4. 핵심 도메인 계약 및 불변식 (Invariants)

> 코드를 수정하거나 새 지표를 추가할 때 아래 계약을 깨뜨리지 않아야 합니다.

1. **원본 단위 & `null` 규칙**
   - 모든 시간 반환값은 반올림 없는 밀리초(`ms`), 모든 비율은 `0 ~ 1` 소수입니다.
   - 분모가 `0`이거나 표본이 `0건`이면 비율/평균/중위수/최대값은 `0`이나 `NaN`이 아니라 **`null`**을 반환합니다.
2. **지표 1 분모 정의 (후보 B)**
   - `totalSessionDurationMs = totalFocusDurationMs + totalPauseDurationMs` (벽시계 `endTime - startTime` 아님). 따라서 `totalSessionDurationMs > 0`일 때 `focusRatio + pauseRatio === 1`이 항상 성립합니다.
3. **조각 경계 분할 및 메타데이터 보존**
   - 모든 조각은 반열린 구간 `[startMs, endMs)`로 클램핑되고 KST `00:00`, `12:00`, `18:00` 경계에서 분할됩니다.
   - `clampPomoSlicesToRange`와 `splitPomoSliceByDayAndTimePeriod`는 `{ ...slice, startTime, endTime, durationMs }` 스프레드로 `segmentId`, `reason`, `categoryName`, `taskId`, `taskContent`를 손실 없이 보존해야 합니다.
   - `morning` / `afternoon` / `evening` 합계와 `sun`~`sat` 합계는 `weekly`의 `totalFocusDurationMs`, `totalPauseDurationMs`, `totalSessionDurationMs`와 `0ms` 오차로 일치합니다.
4. **지표 2A `segmentId` 재합산 규칙**
   - `analyzePomoPauses(slices)` 내부의 `mergePauseSlices`는 **전달된 `slices` 범위 안에서 동일한 비-null `segmentId`를 가진 pause 조각의 `durationMs`를 먼저 합산**한 뒤 `pauseCount`, `avg`, `median`, `max`, `pauseReasonStats`을 계산합니다.
   - 이를 통해 `weeklySlices`에서는 정오/자정으로 분할된 pause가 원천 길이로 자동 복원되고, 시간대·요일 버킷에서도 `avg ≤ max ≤ total` 및 `avg × pauseCount === totalPauseDurationMs` 일관성이 유지됩니다.
   - `segments`가 비어 있는 레거시 fallback 조각은 `segmentId: null`이며 서로 병합하지 않고 개별 건으로 유지합니다.
5. **세션 레인(`startTime` 귀속)과 지표 1 `sessionCount`의 의도된 차이**
   - `session-extractors.ts`는 모든 세션(범위, 요일, 시간대)을 **`session.startTime` 기준 단일 소속**으로 귀속합니다. 따라서 주간 경계에 걸친 세션(예: 일 `23:30` ~ 월 `00:30`)은 `extractPomoSessionsInRange`에서는 제외될 수 있지만 `extractPomoSlicesInRange`의 `sessionCount`에는 포함될 수 있습니다. 이는 이중 집계를 막기 위한 의도된 정의 차이입니다.
6. **지표 2B 4-상태 분류 및 1초 쿠션**
   - `plannedDuration === null || <= 0` → `'unknownPlan'` (완주율 분모 `plannedSessionCount`에서 제외, `medianFocusDurationMs` 모수에는 포함)
   - `timeCountedDown + PLAN_COMPLETION_TOLERANCE_MS (1_000) >= plannedDuration` → `'completedOrExceeded'` (`+` 연장 후 중단되어 DB에 `isEarlyEnded: true`가 찍혔더라도 원래 계획을 채웠으면 달성으로 판정)
   - 그 외 + `isEarlyEnded === true` → `'genuineEarlyEnded'` (진짜 조기종료)
   - 그 외 + `isEarlyEnded === false` → `'shortenedAndCompleted'` (`-` 버튼 축소 후 완주한 숨은 미달)
   - 조기종료 사유는 `allEarlyEndReasonStats`(`isEarlyEnded === true` 전체)와 `genuineEarlyEndReasonStats`(`genuineEarlyEnded`만 분리) 두 가지를 모두 제공합니다.
7. **사유 문자열 정규화 & 레거시 fallback**
   - `reason`과 `earlyEndReason`은 `reasonUtils.normalizeReason`으로 `.trim()` 및 빈 문자열 → `null` 정규화를 적용합니다.
   - `session.segments.length === 0`인 레거시 `pomo` 세션도 `timeCountedDown` / `totalPauseLength`로 fallback 조각을 생성하며, 이때 5개 메타 필드(`segmentId`, `reason`, `categoryName`, `taskId`, `taskContent`)는 모두 `null`입니다.
8. **지표 4 Focus Run 2단계 복원 및 길이 합산 규칙**
   - **1단계(세션 내부 병합)**: 같은 `pomo` 세션 내 중간 `pause` 없이 연속된 양수 `focus` 세그먼트를 병합합니다. 백필 구간에 존재하는 1~58.8초 내부 gap 때문에 `endTime - startTime`이 아니라 **`sum(seg.duration)`**으로 `durationMs`를 계산합니다.
   - **2단계(`< 1분 break` 스킵 이어붙이기)**: 시간순 인접한 두 `pomo` 세션에서 앞 세션이 `focus`로 끝나고(`endsWithFocus === true`), 뒤 세션이 `focus`로 시작하며(`startsWithFocus === true`), 두 Run 사이 간격이 `0 ≤ nextRun.startTime - prevRun.endTime < 60_000ms`일 때 하나로 이어붙입니다(3회 이상 연쇄 가능). `endsWithFocus` 조건은 앞 세션 끝 장시간 `pause` 뒤 재시작(실측 26건)의 오탐 병합을 차단합니다.
9. **지표 4 `< 1분` 필터 · `run.startTime` 귀속 · 초미니멀 출력 · 소표본 허용**
   - `FocusRun`은 KST `00:00`/`12:00`/`18:00` 경계에서 절대 자르지 않고 **`run.startTime` 기준**으로 범위·요일·시간대에 단일 귀속합니다(`extractPomoFocusRunsInRange`는 세션 경계 이어붙이기를 보존하기 위해 전체 입력에 `toPomoFocusRuns`를 먼저 실행한 뒤 필터링합니다).
   - 안 A에 따라 `< 60_000ms`(1분 미만) 오클릭/즉시종료 노이즈는 중앙값·최장 기록·추천 산출에서 제외하고 `excludedShortRunCount`로 별도 보고합니다. 출력은 필수 2개(`medianFocusRunMs`, `recommendations`) + 보조 3개(`validRunCount`, `excludedShortRunCount`, `maxFocusRunMs`) 총 5개 필드만 유지합니다. 유효 Run이 `0건`일 때만 `medianFocusRunMs`·`maxFocusRunMs`·`recommendations`가 `null`이며, `1~2건` 소표본은 `validRunCount`와 함께 그대로 산출합니다.
10. **지표 4 3단계 집중시간 추천 규칙 (Study Timer, 상한 없음)**
    - 유효 Run 중앙값 `medianFocusRunMs`를 5분 단위(`300_000ms`)로 반올림하고 최소 하한 `10분`(`600_000ms`)을 먼저 적용해 `conservativeMs`를 구한 뒤, `+5분`(`recommendedMs`)과 `+10분`(`challengeMs`)을 더합니다. 하한 클램핑 후 가산하므로 저점에서도 3개 선택지가 겹치지 않으며, Study Timer 특성상 최대 상한(`maxDurationMs`)은 두지 않습니다.

---

## 5. 확장 및 코드 작성 가이드 (사람 · AI 에이전트 공용)

### 새 기능 추가 위치

- **새 Level 0 순수 유틸** (시간·문자열·통계 헬퍼): [utils/](./utils) 아래에 추가하고, 호출 파일에서는 `import * as fooUtils from '../utils/foo-utils'`처럼 네임스페이스 import를 사용합니다.
- **새 조각 기반 지표** (예: `categoryName`별 집계, `taskId`별 focus TOP N):
  - `PomoTimeSlice`에는 이미 `categoryName`, `taskId`, `taskContent`가 실려 있으므로 `slice-normalizer.ts`를 수정할 필요 없이 [types.ts](./types.ts)에 출력 타입만 정의하고 [analyzers/](./analyzers) 아래에 새 분석기 파일을 추가합니다.
  - 주의: DB의 `pause` 세그먼트에 `categoryName` / `taskId`가 `null`일 수 있는지 확인하고, 태스크 단위는 표본 희소성을 고려해 효율(%)보다 순수 `focus` 시간·세션 수 중심으로 설계하는 것을 권장합니다.
- **새 세션/시퀀스 기반 지표** (예: 향후 `Work Bout` / `break + 공백` 분석):
  - [extractors/](./extractors)에 추출기를 두고 [analyzers/](./analyzers)에 분석기를 추가한 뒤, [index.ts](./index.ts)에 re-export합니다.
- **단위 테스트**: [**tests**/](./__tests__) 아래에 `*.spec.ts`로 추가합니다.

### 반드시 지킬 코드/구조 규칙

1. **Barrel 제한**: 하위 폴더(`utils/`, `extractors/`, `analyzers/`) 안에는 `index.ts`를 만들지 않습니다. 모듈 내부 파일끼리는 절대 `../index`나 `./index`를 import하지 않고 형제 파일 경로를 직접 import합니다.
2. **TypeScript 명시적 타입 (예외 없음)**: 모든 함수 선언, 메서드, 화살표 함수, 인라인 콜백(`.filter`, `.map`, `.flatMap`, `.reduce`, `.forEach`, `.sort`, Jest `describe`/`it` 포함)에 매개변수 타입과 반환 타입을 명시합니다. `any`는 사용하지 않습니다.
3. **Top-Down 배치 & 주석 보존**: 각 파일 상단에 `export` 공개 함수를 배치하고, 내부 전용 헬퍼는 파일 하단에 호이스팅되는 `function` 선언문으로 둡니다. 기존 주석(`QQQ`, `ANSWER`, `NOTE`, `IMPT`, `[x]`)은 삭제하거나 축약하지 않습니다.

### 검증 명령어 (`nest-server/` 기준)

```bash
cd nest-server && \
npx tsc -p tsconfig.build.json --noEmit && \
npx jest src/ai-report/session-analysis/ && \
npx eslint src/ai-report/session-analysis/
```

---

## 6. 관련 기획 문서

- [제공하려는_통계치_구하기.md](../기획/제공하려는_통계치_구하기.md) — 모듈화 원칙(추출/분석 분리) & 지표 1 설계
- [지표2_일시정지_및_조기종료_분석.md](../기획/지표2_일시정지_및_조기종료_분석.md) — 지표 2A + 2B 기획, 확정 체크포인트, 구현 계획
- [지표2_설계_QnA_및_상세설명.md](../기획/지표2_설계_QnA_및_상세설명.md) — 설계 질의응답(`QQQ1`~`QQQ8`) 및 상세 예시
- [지표4_무중단_집중_구간_및_추천_초안.md](../기획/지표4_무중단_집중_구간_및_추천_초안.md) — 지표 4 무중단 집중 구간(`Focus Run`) · DB EDA 검증 · 3단계 추천 설계
- [적절한_집중시간_제안_및_예측.md](../기획/적절한_집중시간_제안_및_예측.md) — Closed-loop 3단계 집중시간 제안 기획
- [참고_RAG_및_Tool_Calling_적용_가능성.md](../기획/참고_RAG_및_Tool_Calling_적용_가능성.md) — 향후 Tool Calling / `pgvector` RAG 확장 메모
