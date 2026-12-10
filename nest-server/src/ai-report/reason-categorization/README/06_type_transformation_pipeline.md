# 06. 사유 분류 파이프라인 타입 변환 가이드 (LLM 입력 → 최종 출력)

2단계 사유 분류(`reason-categorization/`)에서 **LLM에게 넘기는 입력부터, 응답을 가공해 최종 주간 오케스트레이터 출력까지** 데이터가 어떤 타입으로 변해가는지 한 파일로 정리한 문서입니다.

> 아래 모든 단계는 동일한 예시 입력(`uniqueReasons`) 4개가 끝까지 어떻게 변환되는지 기준으로 추적합니다.

---

## 1. 전체 타입 변환 흐름 한눈에 보기

```text
[Step 0] 고유 원문 사유 수집 (reason-collector.ts)
  PauseReasonSource / EarlyEndReasonSource
    └─▶ uniqueReasons: ReasonText[]

[Step 1] LLM User Prompt 직렬화 (reason-classifier-prompt.ts → buildReasonClassificationUserPrompt)
  uniqueReasons: ReasonText[]
    └─▶ IndexedReasonText[]   ({ reasonId, text }[])
          └─▶ JSON 문자열로 LLM(Gemini)에 전달

[Step 2] LLM Structured Output 수신 (gemini-reason-classifier.ts → generateText + Zod)
  LLM JSON 응답 (ReasonClassificationOutputSchema 검증 완료)
    └─▶ ReasonClassificationLlmOutput
          ├─ categories: IndexedCategoryLabel[]   ({ id, label }[])
          └─ assignments: ReasonIdToCategoryId[]  ({ reasonId, categoryId }[])

[Step 3] ID 기반 응답 → 텍스트 Map 확정 (reason-classifier-prompt.ts → resolveReasonToCategoryMap)
  (uniqueReasons, ReasonClassificationLlmOutput)
    ├─ 3-1. createCategoryIdToLabelMap()
    │         IndexedCategoryLabel[] ──▶ categoryIdToLabelMap: Map<number, CategoryLabel>
    ├─ 3-2. createReasonToCategoryMap()
    │         (uniqueReasons, ReasonIdToCategoryId[], categoryIdToLabelMap)
    │         ──▶ { reasonToCategoryMap: Map<ReasonText, CategoryLabel>, assignedValidCount }
    └─ 3-3. fillOmittedReasonsWithFallback()
              누락·무효 항목에 '기타' 보정 ──▶ omittedFallbackCount
    └─▶ ReasonToCategoryMapResult
          { reasonToCategoryMap, assignedValidCount, omittedFallbackCount }

[Step 4] 재시도·상태·Fallback 포장 (reason-classifier.ts → classifyReasonList)
  ReasonToCategoryMapResult (또는 0건 스킵 / 재시도 실패)
    └─▶ ReasonClassificationOutcome (ReasonClassificationMeta + reasonToCategoryMap)
          ├─ ReasonClassificationMeta: { eventKind, status, isFallback, errorMessage, omittedFallbackCount }
          └─ reasonToCategoryMap: ReadonlyMap<ReasonText, CategoryLabel>

[Step 5] 카테고리별 통계 재합산 (reason-reaggregator.ts → buildPauseCategorizationResult / buildEarlyEndCategorizationResult)
  (1단계 원본 stats, ReasonClassificationOutcome)
    ├─ pause    ──▶ PauseReasonCategorizationResult      (stats: CategorizedPauseReasonStat[], rawStats)
    └─ earlyEnd ──▶ EarlyEndReasonCategorizationResult   (stats: CategorizedEarlyEndReasonStat[], rawStats)

[Step 6] 주간 최종 오케스트레이터 출력 (categorize-reasons.ts → categorizeWeeklyReasons)
  ├─ buildWeeklyPauseSection()    ──▶ pause    (total + 선택적 byTimePeriod / byDayOfWeek)
  ├─ buildWeeklyEarlyEndSection() ──▶ earlyEnd (total + 선택적 byTimePeriod / byDayOfWeek)
  └─ return { hasAnyFallback, pause, earlyEnd }
    └─▶ WeeklyReasonCategorizationResult
```

### 1-1. 중첩 박스 흐름도 (Mermaid — 네모 안의 네모)

실제 실행 시에는 단일 입구인 `categorizeWeeklyReasons()` 안에서 `pause` 팀과 `earlyEnd` 팀이 `Promise.all`로 나뉘어 각자 동일한 파이프라인을 통과한 뒤, 마지막에 다시 합쳐집니다.

> 브라우저에서 각 네모와 화살표를 클릭해 입출력 예시 JSON을 직접 확인하려면 [06_pipeline_visualizer.html](./06_pipeline_visualizer.html)을 열어보세요.

```mermaid
flowchart TD
  In["WeeklyReasonCategorizationInput (단일 입력: 주간 전체 + 선택적 그룹)"]

  subgraph Orchestrator["categorizeWeeklyReasons() — categorize-reasons.ts (단일 진입점)"]
    direction TB

    subgraph PauseTeam["pause 팀 (Promise.all 병렬 분기 1)"]
      direction TB
      P0["collectUniquePauseReasons() — reason-collector.ts"]

      subgraph PClassify["classifyReasonList('pause') — reason-classifier.ts"]
        direction TB
        subgraph PExec["executor: createGeminiReasonClassifier() — gemini-reason-classifier.ts"]
          direction TB
          P1["buildReasonClassificationSystemPrompt() + UserPrompt()"]
          P2["generateText() + Output.object(Zod Schema)"]
          P1 -->|"IndexedReasonText[] JSON"| P2
        end

        subgraph PResolve["resolveReasonToCategoryMap() — reason-classifier-prompt.ts"]
          direction TB
          P3a["3-1. createCategoryIdToLabelMap()"]
          P3b["3-2. createReasonToCategoryMap()"]
          P3c["3-3. fillOmittedReasonsWithFallback()"]
          P3a -->|"Map(number → CategoryLabel)"| P3b
          P3b -->|"Map(ReasonText → CategoryLabel)"| P3c
        end

        PExec -->|"ReasonClassificationLlmOutput"| PResolve
      end

      subgraph PSection["buildWeeklyPauseSection() — categorize-reasons.ts"]
        direction TB
        P5["buildPauseCategorizationResult() / buildGroupedPauseCategorization()"]
      end

      P0 -->|"ReasonText[]"| PClassify
      PClassify -->|"ReasonClassificationOutcome"| PSection
    end

    subgraph EarlyEndTeam["earlyEnd 팀 (Promise.all 병렬 분기 2)"]
      direction TB
      E0["collectUniqueEarlyEndReasons() — reason-collector.ts"]

      subgraph EClassify["classifyReasonList('earlyEnd') — reason-classifier.ts"]
        direction TB
        EExec["executor (Prompt + Gemini + Zod)"]
        EResolve["resolveReasonToCategoryMap() (3-1 → 3-2 → 3-3)"]
        EExec -->|"ReasonClassificationLlmOutput"| EResolve
      end

      subgraph ESection["buildWeeklyEarlyEndSection() — categorize-reasons.ts"]
        direction TB
        E5["buildEarlyEndCategorizationResult() / buildGroupedEarlyEndCategorization()"]
      end

      E0 -->|"ReasonText[]"| EClassify
      EClassify -->|"ReasonClassificationOutcome"| ESection
    end

    Merge["return { hasAnyFallback, pause, earlyEnd }"]
    PSection -->|"pause 섹션"| Merge
    ESection -->|"earlyEnd 섹션"| Merge
  end

  Out["WeeklyReasonCategorizationResult (최종 주간 출력)"]

  In -->|"input.pauseAnalysis"| P0
  In -->|"input.completionAnalysis"| E0
  Merge --> Out
```

---

## 2. 단계별 타입 변환 상세 (예시 데이터 추적)

### 도메인 기본 타입 별칭 (`types.ts`)

`Map<string, string>`처럼 키·값이 같은 원시 타입일 때 혼동을 막기 위해 의미 별칭을 사용합니다.

```ts
type ReasonText = string; // 사용자가 입력한 정규화된 원문 사유 (예: "점심식사")
type CategoryLabel = string; // LLM이 생성하거나 '기타'로 보정된 상위 카테고리 (예: "식사·간식")
```

---

### Step 0. 고유 원문 사유 수집

- **함수**: `collectUniquePauseReasons` / `collectUniqueEarlyEndReasons` (`reason-collector.ts`)
- **변환**: `PauseReasonSource` / `EarlyEndReasonSource` → `ReasonText[]`
- **역할**: `null`(미기입)을 제외하고, 공백 정규화·중복 제거된 고유 원문 사유 배열을 만듭니다.

```ts
// uniqueReasons: ReasonText[]
const uniqueReasons: ReasonText[] = [
  '점심식사',
  '빵사먹으러',
  '의자 삐그덕거려서 자리 옮김',
  '알수없는 사유',
];
```

---

### Step 1. LLM에 전달할 입력 생성 (`IndexedReasonText[]`)

- **함수**: `buildReasonClassificationUserPrompt(eventKind, uniqueReasons)` (`reason-classifier-prompt.ts`)
- **변환**: `readonly ReasonText[]` → `IndexedReasonText[]` → JSON 문자열
- **왜 인덱스를 붙이는가?**
  - LLM이 원문 사유 문자열을 응답에 _다시 타이핑하게 두면_ 오타·공백 변형으로 원본 매칭이 깨질 수 있습니다.
  - 배열 인덱스(`0, 1, 2, ...`)를 `reasonId`로 부여해 LLM이 숫자 ID로만 응답하도록 강제합니다.

```ts
interface IndexedReasonText {
  reasonId: number;
  text: ReasonText;
}

// LLM user prompt에 들어가는 JSON
[
  { reasonId: 0, text: '점심식사' },
  { reasonId: 1, text: '빵사먹으러' },
  { reasonId: 2, text: '의자 삐그덕거려서 자리 옮김' },
  { reasonId: 3, text: '알수없는 사유' },
];
```

---

### Step 2. LLM Structured Output 수신 (`ReasonClassificationLlmOutput`)

- **함수**: `createGeminiReasonClassifier(...)` (`gemini-reason-classifier.ts`)
- **변환**: Gemini HTTP 응답 JSON → Zod(`ReasonClassificationOutputSchema`) 검증 → `ReasonClassificationLlmOutput`
- **왜 `categories` 사전과 `assignments` 매핑으로 분리했는가?**
  - 사유마다 카테고리 문자열을 직접 쓰게 하면 `"식사/간식"` vs `"식사 / 간식"`처럼 표기 흔들림(label drift)이 생겨 재합산 시 카테고리가 쪼개집니다.
  - `categories`에 사전을 한 번만 정의하고, `assignments`는 숫자 쌍(`reasonId → categoryId`)만 참조하게 구조적으로 차단합니다.

```ts
interface IndexedCategoryLabel {
  id: number;
  label: CategoryLabel;
}

interface ReasonIdToCategoryId {
  reasonId: number;
  categoryId: number;
}

interface ReasonClassificationLlmOutput {
  categories: IndexedCategoryLabel[];
  assignments: ReasonIdToCategoryId[];
}

// 예시 LLM 응답 (Zod는 타입/구조만 검증하고 0..N-1 누락·범위초과까지는 못 막으므로, LLM 특성상 드물게 생길 수 있는 누락·오배정 케이스 가정)
const llmOutput: ReasonClassificationLlmOutput = {
  categories: [
    { id: 0, label: '  식사·간식  ' },
    { id: 1, label: '좌석·환경' },
  ],
  assignments: [
    { reasonId: 0, categoryId: 0 },
    { reasonId: 1, categoryId: 0 },
    { reasonId: 2, categoryId: 1 },
    { reasonId: 99, categoryId: 0 }, // 범위 초과 → Step 3-2에서 무시
    // reasonId: 3 누락 → Step 3-3에서 '기타'로 보정
  ],
};
```

> **왜 누락/범위 초과가 가능한가?**
> Zod / Structured Output은 `{ reasonId: number, categoryId: number }` 형태만 보장할 뿐, LLM이 입력 `0..N-1`을 빠짐없이 정확히 1번씩 출력했는지는 강제하지 못합니다. 확률적으로 토큰을 생성하는 **LLM 특성상** 입력이 길어지거나 경량 모델을 쓸 때 드물게 누락·오배정이 발생할 수 있어, 경계면 방어를 위해 Step 3에서 보정합니다.

---

### Step 3. ID 기반 LLM 응답 → 텍스트 매핑 Map 확정 (`ReasonToCategoryMapResult`)

- **함수**: `resolveReasonToCategoryMap(uniqueReasons, llmOutput)` (`reason-classifier-prompt.ts`)
- **변환**: `(readonly ReasonText[], ReasonClassificationLlmOutput)` → `ReasonToCategoryMapResult`

내부적으로 3개 헬퍼 함수가 순서대로 처리합니다.

#### 3-1. `createCategoryIdToLabelMap(llmOutput.categories)`

- **변환**: `IndexedCategoryLabel[]` → `Map<number, CategoryLabel>`
- 라벨 앞뒤·연속 공백을 정리하고, 중복 `id`는 최초 항목 우선으로 조회용 Map 생성.

```ts
// categoryIdToLabelMap: Map<number, CategoryLabel>
Map {
  0 => '식사·간식',
  1 => '좌석·환경',
}
```

#### 3-2. `createReasonToCategoryMap(uniqueReasons, llmOutput.assignments, categoryIdToLabelMap)`

- **변환**: `(readonly ReasonText[], readonly ReasonIdToCategoryId[], ReadonlyMap<number, CategoryLabel>)` → `{ reasonToCategoryMap: Map<ReasonText, CategoryLabel>, assignedValidCount: number }`
- `uniqueReasons[pair.reasonId]`와 `categoryIdToLabelMap.get(pair.categoryId)`를 조인해 유효한 항목만 first-win으로 적재.

```ts
// reasonToCategoryMap (3-2 직후)
Map {
  '점심식사' => '식사·간식',
  '빵사먹으러' => '식사·간식',
  '의자 삐그덕거려서 자리 옮김' => '좌석·환경',
}
// assignedValidCount = 3
```

#### 3-3. `fillOmittedReasonsWithFallback(uniqueReasons, reasonToCategoryMap)`

- **변환**: `reasonToCategoryMap`에 없는 `uniqueReasons` 원소를 `'기타'`(`FALLBACK_OTHER_CATEGORY_LABEL`)로 보정하고 보정 건수(`omittedFallbackCount: number`) 반환.

```ts
// 최종 ReasonToCategoryMapResult
interface ReasonToCategoryMapResult {
  reasonToCategoryMap: Map<ReasonText, CategoryLabel>;
  assignedValidCount: number;
  omittedFallbackCount: number;
}

const resolved: ReasonToCategoryMapResult = {
  reasonToCategoryMap: Map {
    '점심식사' => '식사·간식',
    '빵사먹으러' => '식사·간식',
    '의자 삐그덕거려서 자리 옮김' => '좌석·환경',
    '알수없는 사유' => '기타',
  },
  assignedValidCount: 3,
  omittedFallbackCount: 1,
};
```

---

### Step 4. 재시도·상태·Fallback 메타데이터 결합 (`ReasonClassificationOutcome`)

- **함수**: `classifyReasonList(eventKind, uniqueReasons, executor, options)` (`reason-classifier.ts`)
- **변환**: `ReasonToCategoryMapResult` (또는 빈 입력 스킵 / 재시도 소진 실패) → `ReasonClassificationOutcome`
- **핵심 방어 로직**:
  - `uniqueReasons.length === 0` → LLM 호출 생략 (`status: 'skipped_empty'`)
  - `resolved.assignedValidCount === 0` → 전체 누락/무효 응답으로 간주해 throw → 재시도
  - 모든 재시도 실패 시 예외를 던지지 않고 `status: 'fallback_raw'`, `isFallback: true` 반환 (주간 리포트 전체 중단 방지 + 영구 캐싱 방지 신호)

```ts
type ReasonCategorizationStatus =
  'categorized' | 'skipped_empty' | 'fallback_raw';

// 실행 상태·진단 메타데이터
interface ReasonClassificationMeta {
  eventKind: ReasonEventKind; // 'pause' | 'earlyEnd'
  status: ReasonCategorizationStatus; // 'categorized'
  isFallback: boolean; // false
  errorMessage: string | null; // null
  omittedFallbackCount: number; // 1
}

// 메타데이터 + 핵심 매핑 결과 조합
interface ReasonClassificationOutcome extends ReasonClassificationMeta {
  reasonToCategoryMap: ReadonlyMap<ReasonText, CategoryLabel>;
}
```

---

### Step 5. 1단계 원문 통계를 카테고리별로 재합산 (`PauseReasonCategorizationResult` / `EarlyEndReasonCategorizationResult`)

- **함수**: `buildPauseCategorizationResult`, `buildEarlyEndCategorizationResult` (`reason-reaggregator.ts`)
- **변환**: `(1단계 원본 통계, ReasonClassificationOutcome)` → 카테고리별 재합산 결과
- **핵심 불변식**:
  - `null`(미기입) 사유는 LLM을 거치지 않고 `category: null` 버킷으로 독립 유지.
  - 같은 카테고리로 묶인 사유들의 `count` / `totalDurationMs`를 1ms 오차 없이 합산하고, 세부 원문은 `rawReasons` 배열에 그대로 보존.
  - `status === 'fallback_raw'`이면 억지로 '기타 100%'를 만들지 않고 `stats: []`, `rawStats: 원본`으로 정직하게 반환.

```ts
// pause 예시 (CategorizedPauseReasonStat[])
interface CategorizedPauseReasonStat {
  category: CategoryLabel | null;
  count: number;
  totalDurationMs: number;
  durationRatio: number; // 0 ~ 1 소수
  rawReasons: PauseReasonStat[]; // 1단계 원문 통계 그대로 보존
}

// earlyEnd 예시 (CategorizedEarlyEndReasonStat[])
interface CategorizedEarlyEndReasonStat {
  category: CategoryLabel | null;
  count: number;
  countRatio: number; // 0 ~ 1 소수
  rawReasons: EarlyEndReasonStat[]; // 1단계 원문 통계 그대로 보존
}

// 단일 스코프 결과 래퍼 (pause 기준)
interface PauseReasonCategorizationResult {
  status: ReasonCategorizationStatus;
  isFallback: boolean;
  errorMessage: string | null;
  stats: CategorizedPauseReasonStat[];
  rawStats: PauseReasonStat[];
}
```

---

### Step 6. 최상위 주간 오케스트레이터 최종 출력 (`WeeklyReasonCategorizationResult`)

- **함수**: `categorizeWeeklyReasons(input, executor, options)` + 내부 헬퍼 `buildWeeklyPauseSection()`, `buildWeeklyEarlyEndSection()` (`categorize-reasons.ts`)
- **변환**: `WeeklyReasonCategorizationInput` → `WeeklyReasonCategorizationResult`
- `pause`와 `earlyEnd`를 `Promise.all`로 병렬 분류한 뒤, `buildWeeklyPauseSection()` / `buildWeeklyEarlyEndSection()`이 각각 `total` 및 전달된(`undefined`가 아닌) 선택적 그룹(`byTimePeriod`·`byDayOfWeek`) 재합산 결과를 조립하고, `categorizeWeeklyReasons`는 `{ hasAnyFallback, pause, earlyEnd }`로 최종 반환합니다.

```ts
interface WeeklyReasonCategorizationResult {
  hasAnyFallback: boolean; // pause 또는 earlyEnd 중 하나라도 fallback_raw이면 true
  pause: {
    status: ReasonCategorizationStatus;
    isFallback: boolean;
    errorMessage: string | null;
    total: PauseReasonCategorizationResult;
    byTimePeriod?: Record<TimePeriodBucket, PauseReasonCategorizationResult>;
    byDayOfWeek?: Record<DayOfWeekKst, PauseReasonCategorizationResult>;
  };
  earlyEnd: {
    status: ReasonCategorizationStatus;
    isFallback: boolean;
    errorMessage: string | null;
    total: EarlyEndReasonCategorizationResult;
    byTimePeriod?: Record<TimePeriodBucket, EarlyEndReasonCategorizationResult>;
    byDayOfWeek?: Record<DayOfWeekKst, EarlyEndReasonCategorizationResult>;
  };
}
```

---

## 3. 타입 요약 치트시트

| 단계           | 타입명                                                         | 형태 / 핵심 필드                                                                             | 역할                                             |
| -------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 입력 원문      | `ReasonText`                                                   | `string`                                                                                     | 정규화된 사용자 원문 사유                        |
| 카테고리명     | `CategoryLabel`                                                | `string`                                                                                     | LLM 생성 또는 `'기타'` 보정 카테고리 라벨        |
| LLM 입력       | `IndexedReasonText`                                            | `{ reasonId, text }`                                                                         | 원문 사유에 숫자 인덱스를 붙인 LLM 입력 단위     |
| LLM 출력(사전) | `IndexedCategoryLabel`                                         | `{ id, label }`                                                                              | LLM이 정의한 카테고리 사전 항목                  |
| LLM 출력(배정) | `ReasonIdToCategoryId`                                         | `{ reasonId, categoryId }`                                                                   | 개별 사유 → 카테고리 숫자 ID 매핑 쌍             |
| LLM 응답 전체  | `ReasonClassificationLlmOutput`                                | `{ categories, assignments }`                                                                | Zod 검증을 통과한 LLM Structured Output 전체     |
| 내부 조회 Map  | `categoryIdToLabelMap`                                         | `Map<number, CategoryLabel>`                                                                 | `categoryId` → 정규화된 라벨 빠른 조회용         |
| 확정 결과      | `ReasonToCategoryMapResult`                                    | `{ reasonToCategoryMap, assignedValidCount, omittedFallbackCount }`                          | 텍스트 Map 조인 + 누락분 `'기타'` 보정 완료 결과 |
| 실행 메타데이터 | `ReasonClassificationMeta`                                     | `{ eventKind, status, isFallback, errorMessage, omittedFallbackCount }`                      | 분류 실행 과정의 상태·진단 메타데이터            |
| 단일 사건 결과 | `ReasonClassificationOutcome`                                  | `ReasonClassificationMeta` + `{ reasonToCategoryMap }`                                       | 메타데이터와 핵심 매핑표를 결합한 최종 분류 결과 |
| 재합산 항목    | `CategorizedPauseReasonStat` / `CategorizedEarlyEndReasonStat` | `{ category, count, ..., rawReasons }`                                                       | 카테고리별로 재합산된 통계 + 원문 보존           |
| 최종 주간 출력 | `WeeklyReasonCategorizationResult`                             | `{ hasAnyFallback, pause, earlyEnd }`                                                        | 2단계 오케스트레이터의 최종 반환 계약            |
