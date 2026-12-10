# 지표 2 설계 Q&A 및 상세 설명 (`QQQ1`~`QQQ8`)

> **관련 문서**:
> - 한국어 기획서: [지표2_일시정지_및_조기종료_분석.md](./지표2_일시정지_및_조기종료_분석.md)
> - 원천 DB 스키마: [schema.ts](../../postgresql/schema.ts) (`timerSessions`, `sessionSegments`)
> - 원천 조인 타입: [report-payload.types.ts](../report-payload.types.ts) (`DbSessionSegment`, `DbTimerSession`)
> - 관련 클라이언트 저장 로직: [finishedSessionFields.ts](../../../../client/src/utils/finishedSessionFields.ts), [earlyEndClose.ts](../../../../client/src/Pages/Main/Timer-Related/earlyEndClose.ts)

## 목차

- [QQQ1. `segmentId`와 `reason`은 기존 `DbSessionSegment` 스키마 것을 그대로 사용하나?](#qqq1)
- [QQQ2. 자연어 `reason`을 `gemini 3.5 flash-lite`에 raw slice 채로 넘기면 분류·통계까지 알아서 해줄까?](#qqq2)
- [QQQ3. `targetDuration`의 DB 정의 여부 및 4-상태 분류 표의 대칭성·설계 의도](#qqq3)
- [QQQ4. `allEarlyEndedCount / allEarlyEndedReasons`에서 `/`는 나눗셈인가?](#qqq4)
- [QQQ5. 3번 "Dual Early-End Reason Analysis" 상세 예시 및 설계 의도](#qqq5)
- [QQQ6. 주간 scope에서는 굳이 pause를 정오/자정에서 자를 필요가 없지 않나?](#qqq6)
- [QQQ7. `max`는 unsplit, `avg`는 split으로 계산하면 모순일까? (`segmentId` 재합산 해법)](#qqq7)
- [QQQ8. 지표 2B 리마인드 및 `session.startTime` 귀속(후보 A) 시 `extractors.ts`와의 관계](#qqq8)
- [추가 확정 메모: `2B-2` 1초 쿠션(`1_000ms`) & `2B-4` `category`/`task` 확장 전략](#extra-decisions)

---

<a id="qqq1"></a>
## QQQ1. `segmentId`와 `reason`은 기존 `DbSessionSegment` 스키마 것을 그대로 사용하나?

> **원문 질문 (`metric2_pause_and_early_end_analysis.en.md` L55)**:
> `export type DbSessionSegment = typeof schema.sessionSegments.$inferSelect;` 여기에서 그냥 schema에 있는거 사용한다는 말인듯?

### 결론

**네, 100% 맞습니다. DB 스키마 변경이나 마이그레이션은 전혀 필요 없습니다.**

### 상세 설명

1. **DB 스키마 & Drizzle 타입 현황**
   - [schema.ts](../../postgresql/schema.ts#L438-L464)의 `sessionSegments` 테이블에는 이미 아래 컬럼들이 존재합니다:
     - `id: uuid().defaultRandom().primaryKey()` (L441)
     - `type: sessionSegmentTypeEnum().notNull()` (L447, `'focus' | 'pause'`)
     - `reason: text()` (L463, 일시정지 사유 등)
     - `categoryName: varchar({ length: 255 })` (L454, 추후 카테고리별 분석 시 사용 가능)
   - [report-payload.types.ts](../report-payload.types.ts#L6-L13)의 `DbSessionSegment`가 `typeof schema.sessionSegments.$inferSelect`로 추론되므로, 이미 `segment.id`와 `segment.reason`은 TypeScript 타입 안에 모두 들어 있습니다.

2. **왜 지표 2A에서 `PomoTimeSlice` 확장이 필요한가?**
   - 1차 구현([slice-normalizer.ts](../session-analysis/slice-normalizer.ts))의 `pomoSessionToTimeSlices`는 지표 1(시간·비율 집계)만 계산하면 되었기 때문에 원천 `DbSessionSegment`의 `id`와 `reason`을 복사하지 않고 버리고 있었습니다.
   - 지표 2A를 구현할 때는 `PomoTimeSlice`에 `segmentId: string | null`과 `reason: string | null` 두 필드만 추가해 그대로 전달하면 됩니다.

3. **왜 `segmentId`가 필수인가? (경계 분할 중복 카운트 방지)**
   - 예: 사용자가 `11:50 ~ 12:10`(총 `20분`) 동안 `id: 'seg-100'`, `reason: '전화'`인 pause를 1번 했다고 가정합니다.
   - `splitPomoSlicesByDayAndTimePeriod`를 거치면 정오(`12:00`) 경계에서 아래 2조각으로 나뉩니다:
     - 오전 조각: `{ sessionId: 's1', segmentId: 'seg-100', type: 'pause', startTime: 11:50, endTime: 12:00, durationMs: 10분, reason: '전화' }`
     - 오후 조각: `{ sessionId: 's1', segmentId: 'seg-100', type: 'pause', startTime: 12:00, endTime: 12:10, durationMs: 10분, reason: '전화' }`
   - 이때 `segmentId`가 없으면 주간 전체를 집계할 때 `pauseCount`가 **1회가 아니라 2회**로 잘못 세어집니다. `Set<segmentId>.size`로 집계하면 **오전 `1회`, 오후 `1회`, 주간 전체 `1회`**로 정확히 일치합니다.

4. **레거시 방어 경로 (`session.segments.length === 0`) 처리**
   - 과거 마이그레이션 데이터 중 `segments`가 비어 있고 `timer_sessions.totalPauseLength > 0`만 남은 세션은 원천 `session_segments` 행이 없으므로 `segmentId: null`, `reason: null`로 생성합니다.
   - 이 경우 `segmentId === null`인 레거시 조각은 `Set` 중복 제거 대상에서 제외하고 조각당 1건으로 카운트하는 것이 안전합니다(자정/정오 경계를 넘기지 않는 한 1세션당 최대 1개의 레거시 pause 조각만 생성됨).

---

<a id="qqq2"></a>
## QQQ2. 자연어 `reason`을 `gemini 3.5 flash-lite`에 raw slice 채로 넘기면 분류·통계까지 알아서 해줄까?

> **원문 질문 (`metric2_pause_and_early_end_analysis.en.md` L71)**:
> 혹시 자연어들이니까 각 reason들을 LLM이 인식해서 몇가지로 분할하는거 맞지?... AI가 이럴때 쓰라고 있는 것 같은데... 그러고보니 미리 추출해서 줄 필요는 없지? reason들을?... 그냥 이대로 slice에 포함해서 넘기면 알아서 읽고 즈그들이 추출해서 분류하고 그에따른 통계를 낼 수 있나?... gemini 3.5 flash-lite 사용할건데.

### 결론

- **자연어를 의미 카테고리로 묶는 일(Semantic Clustering)** → **`gemini 3.5 flash-lite`에게 맡기는 것이 매우 적합**합니다.
- **raw slice 배열을 통째로 LLM에 넘겨서 횟수·시간 합산·비율까지 직접 계산시키는 것** → **비추천(특히 경량 모델일수록 오차·누락 위험이 큼)**입니다.
- **"코드로 정확한 1차 집계 → `flash-lite`는 라벨 매핑만 → 코드로 2차 재합산"**하는 **2-Step 하이브리드 구조**가 가장 정확하고 비용도 가장 저렴합니다.

### 왜 raw slice를 그대로 넘기면 안 되는가?

| 작업 유형 | `gemini 3.5 flash-lite` 적합성 | 실제 raw slice 입력 시 생기는 문제 |
|---|---|---|
| **자연어 의미 분류** (`"화장실"` + `"물 마시고 화장실"` → `"생리/휴식"`) | **매우 잘함** | 한국어·영어 혼용, 오타, 구어체 표현을 정규식/코드 없이도 유연하게 묶어냄 |
| **경계 분할된 `segmentId` 중복 제거** | **매우 취약** | 12:00에 잘린 2개 slice가 같은 `segmentId`라는 걸 일관되게 중복 제거하지 못해 `count`가 뻥튀기됨 |
| **ms 단위 합산 및 `durationShare` 계산** | **취약** | 수십~수백 개 slice의 `durationMs`를 더하다가 반올림 오차, 항목 누락, 합계 ≠ 100% 발생 |
| **토큰 비용 및 컨텍스트 노이즈** | **비효율적** | `focus` slice와 중복 타임스탬프까지 다 보내면 입력 토큰이 수배로 증가해 오히려 분류 정확도 하락 |

### 권장 아키텍처: 2-Step 하이브리드 (코드 집계 + LLM 의미 태깅)

```text
[Step 1: TypeScript (analyzePomoPauses)]
  PomoTimeSlice[] (수백 개)
    → 1ms 오차 없이 원문 기준 1차 집계 (중복 제거 + ms 합산 완료)
    → reasonBreakdown: [
        { reason: "화장실",           count: 3, totalDurationMs: 420_000, durationShare: 0.25 },
        { reason: "물 마시고 화장실",  count: 1, totalDurationMs: 180_000, durationShare: 0.11 },
        { reason: "엄마 전화",         count: 1, totalDurationMs: 900_000, durationShare: 0.54 },
        { reason: null,               count: 2, totalDurationMs: 180_000, durationShare: 0.11 }
      ]

[Step 2: gemini 3.5 flash-lite (Structured Output / JSON)]
  입력: 고유 reason 문자열 목록 (보통 주간 5~20개) → ["화장실", "물 마시고 화장실", "엄마 전화"]
  역할: 산수 0%, 오직 의미 라벨 매핑표만 반환
    → {
        "화장실": "생리/수분 섭취",
        "물 마시고 화장실": "생리/수분 섭취",
        "엄마 전화": "외부 연락/방해"
      }

[Step 3: TypeScript 재합산]
  Step 1의 정확한 수치 + Step 2의 라벨 매핑표를 결합
    → { category: "생리/수분 섭취",   count: 4, totalDurationMs: 600_000, durationShare: 0.36 }
    → { category: "외부 연락/방해",   count: 1, totalDurationMs: 900_000, durationShare: 0.54 }
    → { category: "미기입 (null)",    count: 2, totalDurationMs: 180_000, durationShare: 0.11 }
```

### 실무 참고사항

1. **초기 MVP(단순 버전)에서도 Step 1은 필수**
   - Step 2/3(별도 라벨링 호출)을 당장 붙이지 않고 리포트 생성 LLM에 바로 넘기더라도, **raw slice가 아니라 Step 1이 뽑아준 요약 `reasonBreakdown`을 넘겨야** `flash-lite`가 훨씬 적은 토큰으로 정확한 리포트를 작성합니다.
2. **지표 2B(`earlyEndReason`)에도 동일한 패턴 그대로 적용**
   - `analyzePomoCompletions`가 `genuineEarlyEndedReasons`를 원문 문자열 기준으로 정확히 뽑아두면, 이후 `flash-lite`로 `"너무 피곤함"` + `"졸려서 집중 불가"` → `"피로/컨디션 저하"`처럼 의미 카테고리를 묶고 TypeScript로 `count`/`share`를 재합산할 수 있습니다.
3. **LLM 프롬프트 설계 시 주의점**
   - 동일한 원문 `reason`에 대해 매 호출 카테고리가 흔들리지 않도록, 4~6개 내외의 **고정 후보 카테고리 ENUM**(예: `'생리/휴식' | '외부 방해' | '메신저/딴짓' | '업무 전환/일정' | '피로/컨디션' | '기타'`)을 주면 주간 간 추이 비교도 가능해집니다.

---

<a id="qqq3"></a>
## QQQ3. `targetDuration`의 DB 정의 여부 및 4-상태 분류 표의 대칭성·설계 의도

> **원문 질문 (`metric2_pause_and_early_end_analysis.en.md` L101)**:
> 아래의 표에서 Core predicate의 3번째와 4번째 모두 timeCountedDown === plannedDuration이고 둘을 구분하는 것은 targetDuration이라고 네가 계산해서 만들 column이야... 이게 generateAlways인가 하는거로 DB수준에서 직접 정의되었는지는 기억 안나는데, plannedDuration + editedDuration 으로 구할 수 있음. 그리고 마지막에서 두번째인 genuine early end 항목... 이거는 왜 두가지를 하나로 퉁친거지? targetDuration < 0 인 경우와 editedDuration === 0이어서 plannedDuration === targetDuration인 경우 두가지로 되어야 하는데... 뭐... 합쳐 놓을 수도 있고 그렇게 계산할 수도 있는데... 약간 어색해서 너의 의도를 묻는거야.

### 1. `targetDuration`이 DB `generatedAlwaysAs` 컬럼인가?

- **아닙니다.** [schema.ts](../../postgresql/schema.ts#L300-L347) 확인 결과:
  - `generatedAlwaysAs`가 쓰인 곳은 `session_segments.endTime` ([schema.ts#L451-L453](../../postgresql/schema.ts#L451-L453))과 `session_pauses.duration` ([schema.ts#L370-L372](../../postgresql/schema.ts#L370-L372))뿐이며, `timer_sessions`에는 `targetDuration` 컬럼이 존재하지 않습니다.
  - 대신 `timer_sessions`에는 DB 제약 조건 `CHECK (plannedDuration + editedDuration >= 0)` ([schema.ts#L330-L333](../../postgresql/schema.ts#L330-L333))이 걸려 있습니다.
- 따라서:
  1. `targetDuration`은 TypeScript 코드에서 `plannedDuration + (editedDuration ?? 0)`으로 계산하는 파생값입니다.
  2. DB 제약(`>= 0`) 때문에 **`targetDuration < 0`인 경우는 DB 수준에서 원천 차단**됩니다. 질문에서 말씀하신 케이스는 `targetDuration < 0`이 아니라 **`editedDuration < 0`**(즉, 목표를 줄여서 `targetDuration < plannedDuration`이 된 경우)입니다.

### 2. 표에서 3·4행과 7행이 어색하게 보였던 이유 (설계 의도 설명)

원래 표를 작성할 때 전달하고 싶었던 핵심 메시지는 아래 하나였습니다:

> *"원래 사용자 머릿속에서는 `editedDuration > 0 / === 0 / < 0`과 `targetDuration`을 모두 따져 6~7가지 세부 분기가 나오지만, 막상 **코드로 4개 상태(`completedOrExceeded`, `shortenedAndCompleted`, `genuineEarlyEnded`, `unplanned`)를 판별**할 때는 `targetDuration`을 직접 비교하지 않아도 **`timeCountedDown` vs `plannedDuration` + `isEarlyEnded` 딱 2개 조건만으로 전부 갈린다**."*

하지만 설명하는 표에서 **왼쪽 시나리오 열의 7번째 행**에 `edited === 0`(수정 없이 계획 미달 중단)과 `edited > 0`(연장 버튼을 눌러 `targetDuration > plannedDuration`을 만들어 놓고도 정작 원래 `plannedDuration`조차 못 채운 채 중단)을 `"Unedited/extended (edited ≥ 0)"` 한 행으로 퉁쳐 적다 보니, `edited > 0 / === 0 / < 0` 대칭 구조가 무너져 어색하게 보였습니다.

### 3. 완전 대칭형(3축 분리) 매핑 표

`editedDuration`의 부호(`> 0`, `=== 0`, `< 0`)를 하나도 합치지 않고 전부 펼친 대칭 표는 아래와 같습니다 (`plannedDuration > 0`, `targetDuration = plannedDuration + (editedDuration ?? 0)` 기준):

| `editedDuration` 부호 | 세부 시나리오 (`timeCountedDown` vs `target` / `planned`) | DB `isEarlyEnded` | 코드 판별식 (Core Predicate) | 4-상태 분류 키 | 해석 |
|---|---|---|---|---|---|
| **`edited > 0` (연장)** | 연장 후 끝까지 완주 (`timeCountedDown === targetDuration > planned`) | `false` | `timeCountedDown ≥ plannedDuration` | **`completedOrExceeded`** | 계획 달성 + 연장 완주 |
| **`edited > 0` (연장)** | 연장 구간 도중 중단 (`planned < timeCountedDown < targetDuration`) | `true` | `timeCountedDown ≥ plannedDuration` | **`completedOrExceeded`** | DB상 조기종료지만 **원래 계획은 초과 달성** (실패 아님) |
| **`edited > 0` (연장)** | 연장해 놓고 원래 계획 시점에 중단 (`timeCountedDown === planned < targetDuration`) | `true` | `timeCountedDown ≥ plannedDuration` | **`completedOrExceeded`** | 원래 계획 100% 달성 (연장분만 미수행) |
| **`edited > 0` (연장)** | 연장 버튼 눌렀으나 원래 계획도 못 채우고 중단 (`timeCountedDown < planned < targetDuration`) | `true` | `timeCountedDown < plannedDuration && isEarlyEnded` | **`genuineEarlyEnded`** | **진짜 조기종료** (원래 목표 미달) |
| **`edited === 0` (수정 없음)** | 정석 완주 (`timeCountedDown === planned === targetDuration`) | `false` | `timeCountedDown ≥ plannedDuration` | **`completedOrExceeded`** | 수정 없이 정석 완주 |
| **`edited === 0` (수정 없음)** | 계획 미달 중단 (`timeCountedDown < planned === targetDuration`) | `true` | `timeCountedDown < plannedDuration && isEarlyEnded` | **`genuineEarlyEnded`** | **진짜 조기종료** (`마이너스 → 0` 분석 핵심) |
| **`edited < 0` (축소)** | 축소한 목표까지 완주 (`timeCountedDown === targetDuration < planned`) | `false` | `timeCountedDown < plannedDuration && !isEarlyEnded` | **`shortenedAndCompleted`** | DB상 완주지만 **목표를 깎아서 끝낸 숨은 미달** |
| **`edited < 0` (축소)** | 축소하고도 못 채우고 중단 (`timeCountedDown < targetDuration < planned`) | `true` | `timeCountedDown < plannedDuration && isEarlyEnded` | **`genuineEarlyEnded`** | 축소 후에도 못 버틴 **진짜 조기종료** |
| **`plannedDuration === null` or `0`** | 자유 타이머 / 계획 미설정 | `false` / `true` | `plannedDuration === null \|\| plannedDuration <= 0` | **`unplanned`** | 완주율 계산 분모에서 제외 |

> **참고**: 만약 추후 *"연장(`edited > 0`)해 놓고 정작 연장분이나 원래 목표를 못 채워 `isEarlyEnded === true`가 된 비율(과도한 낙관 편향)"*까지 별도로 관찰하고 싶다면, 4-상태 핵심 분류는 그대로 둔 채 보조 카운터(예: `extendedButStoppedEarlyCount`)만 하나 추가하면 기존 분류 체계를 깨지 않고 바로 확장할 수 있습니다.

---

<a id="qqq4"></a>
## QQQ4. `allEarlyEndedCount / allEarlyEndedReasons`에서 `/`는 나눗셈인가?

> **원문 질문 (`metric2_pause_and_early_end_analysis.en.md` L129)**:
> 위의 내용 한번더 자세히 설명해줘... `/`이 나눗셈을 말하는거라면 어떻게 `allEarlyEndedReasons`로 나눌 수 있지?... text잖아...

### 결론

**나눗셈이 아닙니다!** 제가 표기를 헷갈리게 적어서 생긴 오해입니다.

### 왜 헷갈리게 보였는가?

- 바로 위 **2번 항목(Rates)**에서는 `/`를 실제 나눗셈 기호(`completedOrExceededCount / plannedSessionCount`)로 사용했고,
- 바로 아래 **3번 항목**에서는 두 개의 별개 필드를 한 줄에 묶어 나열하려는 뜻(쉼표/and 의미)으로 `allEarlyEndedCount / allEarlyEndedReasons`처럼 `/`를 써버려 문맥상 나눗셈처럼 읽히게 되었습니다.

### 실제 코드에서의 타입 정의

```ts
export interface EarlyEndReasonItem {
  reason: string | null; // 조기종료 사유 원문 (미기입 시 null)
  count: number;         // 해당 사유 건수
  share: number;         // 해당 그룹 전체 건수 대비 비율 (0 ~ 1 소수)
}

// PomoCompletionAnalysis 객체 안에 각각 별도 프로퍼티로 존재:
// allEarlyEndedCount: number;                // isEarlyEnded === true인 전체 세션 수
// allEarlyEndedReasons: EarlyEndReasonItem[]; // 그 세션들의 earlyEndReason 분포
// genuineEarlyEndedReasons: EarlyEndReasonItem[]; // genuineEarlyEnded 세션만 필터링한 earlyEndReason 분포
```

---

<a id="qqq5"></a>
## QQQ5. 3번 "Dual Early-End Reason Analysis" 상세 예시 및 설계 의도

> **원문 질문 (`metric2_pause_and_early_end_analysis.en.md` L132)**:
> 3번에 대해 전반적으로 조금더 elaborate해줘.

### 왜 2중 사유 분석(`all` vs `genuine`)을 두는가?

사용자가 원래 기획 메모에 남긴 요구사항은 다음 두 가지였습니다:
1. **`early end reason`을 이용한 모든 경우 분석** (`allEarlyEndedReasons`)
2. **유의미한 경우만 따로 분리해서 재분석** (`genuineEarlyEndedReasons`)

이 둘을 **모두** 산출하는 이유는, 한쪽만 보면 아래처럼 해석이 왜곡되기 때문입니다.

- **`allEarlyEndedReasons`만 있을 때의 문제 (실패 원인 희석)**
  - 원래 계획(25분)을 이미 넘긴 뒤 연장 구간(35분 목표)에서 *"할 일 끝남"*으로 껐는데도 DB상 `isEarlyEnded === true`로 찍힙니다.
  - 이런 긍정적/중립적 종료가 사유 분포에 섞이면, 정작 고쳐야 할 진짜 중단 원인(예: `"너무 피곤함"`)의 비중이 실제보다 작게 보입니다.
- **`genuineEarlyEndedReasons`만 있을 때의 문제 (DB 기록과의 괴리)**
  - DB 원천 로그에는 `isEarlyEnded === true` 세션이 6건인데 리포트 사유 합계가 4건으로만 나오면 *"나머지 2건은 왜 빠졌지?"* 하는 의문이 생깁니다.
- **둘을 나란히 둘 때의 장점 (완전한 설명력)**
  - 전체 기록의 투명성(`all`)과 실제 개선 타겟의 정확성(`genuine`)을 동시에 확보할 수 있습니다.

### 구체적 숫자 예시

이번 주 계획된 `pomo` 세션이 총 **10건**이고, 그중 **4건**은 수정 없이 정상 완주, 나머지 **6건**에 `isEarlyEnded: true`가 기록되었다고 가정해 봅니다:

| 세션 | `planned` | `edited` | `target` | `timeCountedDown` | `isEarlyEnded` | `earlyEndReason` | 4-상태 판정 |
|---|---|---|---|---|---|---|---|
| S1 | 25분 | +15분 | 40분 | 35분 | `true` | `"할 일 끝남"` | `completedOrExceeded` (초과 달성) |
| S2 | 25분 | +10분 | 35분 | 28분 | `true` | `"회의 시작"` | `completedOrExceeded` (초과 달성) |
| S3 | 50분 | 0분 | 50분 | 20분 | `true` | `"너무 피곤함"` | **`genuineEarlyEnded`** |
| S4 | 50분 | 0분 | 50분 | 25분 | `true` | `"집중 안 됨"` | **`genuineEarlyEnded`** |
| S5 | 50분 | -10분 | 40분 | 18분 | `true` | `"너무 피곤함"` | **`genuineEarlyEnded`** |
| S6 | 50분 | 0분 | 50분 | 30분 | `true` | `null` (미기입) | **`genuineEarlyEnded`** |

#### 실제 산출되는 3번 항목 JSON 결과

```json
{
  "allEarlyEndedCount": 6,
  "allEarlyEndedReasons": [
    { "reason": "너무 피곤함", "count": 2, "share": 0.3333333333333333 },
    { "reason": "할 일 끝남",   "count": 1, "share": 0.16666666666666666 },
    { "reason": "회의 시작",   "count": 1, "share": 0.16666666666666666 },
    { "reason": "집중 안 됨",  "count": 1, "share": 0.16666666666666666 },
    { "reason": null,          "count": 1, "share": 0.16666666666666666 }
  ],
  "genuineEarlyEndedCount": 4,
  "genuineEarlyEndedReasons": [
    { "reason": "너무 피곤함", "count": 2, "share": 0.5 },
    { "reason": "집중 안 됨",  "count": 1, "share": 0.25 },
    { "reason": null,          "count": 1, "share": 0.25 }
  ]
}
```

#### 이 출력이 리포트/LLM 해석 및 3단계 추천으로 이어지는 모습

1. **AI 주간 리포트 내러티브**:
   > *"이번 주 타이머 조기종료는 총 **6건** 기록되었으나, 그중 **2건**(S1, S2)은 원래 계획한 25분을 이미 초과한 뒤 연장 구간에서 마무리한 경우였습니다. 실제로 목표를 채우지 못한 조기종료는 **4건**이며, 사유가 기록된 건(3건) 기준 100%가 `'너무 피곤함'`(2건)과 `'집중 안 됨'`(1건) 등 피로/집중 저하 때문이었습니다."*
2. **`flash-lite` 의미 태깅 연동**:
   - QQQ2의 2-Step 하이브리드와 동일하게, `genuineEarlyEndedReasons`의 `"너무 피곤함"` + `"집중 안 됨"`을 `flash-lite`가 `"피로/컨디션 저하"`로 묶어주면 코드가 합산해 **"계획 미달의 75%가 피로/컨디션 저하"**라고 정확히 계산합니다.
3. **Closed-loop 액션 연결**:
   - S3~S6이 전부 `planned: 50분`에서 무너지고 있으므로, 3단계 집중시간 제안기는 `50분` 유지/상향 대신 **목표 집중시간 하향(예: `35~40분`으로 낮춰 완주감 회복)**을 제안하게 됩니다.

---

<a id="qqq6"></a>
## QQQ6. 주간 scope에서는 굳이 pause를 정오/자정에서 자를 필요가 없지 않나?

> **원문 질문 (`지표2_일시정지_및_조기종료_분석.md` L151)**:
> Are we seeing this pause above separately only when it is supposed to be due to time-scopes such as morning, afternoon, night boundaries? It means that the pause are not needed to be split in the "week" scope?

### 결론

**개념적으로 정확히 맞습니다.** 주간 전체 통계만 구할 때는 정오(`12:00`)나 평일 자정(`00:00`)에서 pause를 자를 필요가 없으며, 일요일 `23:50 ~ 월요일 00:10`처럼 **주간 범위 경계 자체**에 걸친 경우만 잘리면 됩니다.

### 그런데 현재 코드 구조에서는 왜 잘린 채로 들어오는가?

- [extractors.ts](../session-analysis/extractors.ts#L20-L29)의 `extractPomoSlicesInRange`가 호출 시점에 이미 `toPomoTimeSlices` → `clampPomoSlicesToRange` → `splitPomoSlicesByDayAndTimePeriod`까지 한 번에 수행해 `weeklySlices`를 반환합니다.
- 호출부에서는 보통 `weeklySlices` 한 번만 만든 뒤 **주간 전체 분석**과 **시간대별/요일별 분석**에 공통으로 재사용합니다.
- 이 때문에 `weeklySlices` 안에는 이미 정오/자정에 잘린 `10분` + `10분` 조각이 나란히 들어 있게 되고, **`segmentId`로 다시 합쳐 주는 단계가 없으면** 주간 전체 통계에서 1번 쉰 20분짜리 pause가 *"2회, 최장 10분, 평균 10분"*으로 왜곡되는 문제가 생깁니다. (해법은 바로 아래 QQQ7의 `segmentId` 재합산으로 한 번에 해결됩니다.)

---

<a id="qqq7"></a>
## QQQ7. `max`는 unsplit, `avg`는 split으로 계산하면 모순일까? (`segmentId` 재합산 해법)

> **원문 질문 (`지표2_일시정지_및_조기종료_분석.md` L154)**:
> 이거는 그런데, unsplit으로 하는게 맞지 않나?... 그렇게 하고싶긴 한데 다만 마음에 걸리는 것은, 네가 말한 두가지 계산이 consistent하지 않을거라는 거?... 사실 그 계산이 어떻게 돌아가는지도 잘 모르겠음. maxPauseDurationMs는 unsplit으로 하는게 확실히 맞아. 그런데 average는 split으로 해서 그냥 계산식이 맞아 떨어지게 하는게 맞지 않으려나 싶음. 이렇게 하면 좀 모순되려나? 어떻게 생각해?

### 왜 `max = unsplit` + `avg = split` 혼합 시 모순이 생기는가?

하루에 **딱 1번** `11:50 ~ 12:10` (**총 20분**) 일시정지했다고 가정하면:
- 오전 조각: `10분` (`segmentId: 'seg-1'`)
- 오후 조각: `10분` (`segmentId: 'seg-1'`)

만약 오전 리포트에서 `max`만 unsplit(`20분`), `avg`는 split(`10분`)으로 섞어서 계산하면:
- 오전 결과: `pauseCount = 1`, `totalPauseDurationMs = 10분`, `avg = 10분`, **`max = 20분`**
- **"오전에 쉰 전체 시간은 10분인데, 가장 길게 쉰 한 번이 20분"** (`max > total`)이라는 모순된 숫자가 나옵니다.
- 반대로 `avg`까지 unsplit(`20분`)으로 맞추면 *"1번 쉬어서 총 10분인데 평균 20분"* (`avg × count ≠ total`)이라는 또 다른 모순이 생깁니다.

### 확정 해법: `analyzePomoPauses(slices)` 내부에서 `segmentId`별 `durationMs` 재합산

`analyzePomoPauses(slices)`가 **전달받은 `slices` 안에서 같은 `segmentId`를 가진 조각의 `durationMs`를 먼저 합산**한 뒤 `pauseCount`, `avg`, `max`, `reasonBreakdown`을 계산하면 `QQQ6`과 `QQQ7`이 동시에 해결됩니다:

| 호출 스코프 | 전달된 `slices` 내용 | `segmentId: 'seg-1'` 재합산 결과 | 출력 (`count` / `total` / `avg` / `max`) |
|---|---|---|---|
| **주간 전체** (`weeklySlices`) | 오전 `10분` + 오후 `10분` **모두 포함** | `10 + 10 = 20분` (unsplit 원천 길이 자동 복원!) | `1` / `20분` / **`20분`** / **`20분`** |
| **오전 구간** (`morningSlices`) | 오전 `10분`만 포함 | `10분` (오전 몫만 집계) | `1` / `10분` / `10분` / `10분` |
| **주간 경계 걸침** (일 `23:50` ~ 월 `00:10` → 이번 주 `00:00~00:10`) | 이번 주 몫 `10분`만 포함 | `10분` (이번 주에 실제로 속한 시간만 집계) | `1` / `10분` / `10분` / `10분` |

- **보장되는 수학적 일관성**:
  1. 주간 전체에서는 사용자가 기대한 **unsplit 원천 길이(20분)**로 정확히 계산됩니다.
  2. 모든 하위 구간(오전/오후/저녁, 요일별)에서도 항상 **`avg ≤ max ≤ total`** 및 **`avg × pauseCount === totalPauseDurationMs`**가 깨지지 않습니다.
  3. `PomoTimeSlice`에 `originalDurationMs` 같은 중복 필드를 추가할 필요도 없습니다.

---

<a id="qqq8"></a>
## QQQ8. 지표 2B 리마인드 및 `session.startTime` 귀속(후보 A) 시 `extractors.ts`와의 관계

> **원문 질문 (`지표2_일시정지_및_조기종료_분석.md` L162)**:
> 이렇게 나누는 이유가 뭐지?... 어차피 focus와 pause에 대한 기본 계산 우리가 구한 이미 구해 놓은 것들 말고 이 session 자체를 나눠서 뭘 어떻게 할 수 있는건지 잘 모르겠음. 어차피 뭐 대단한 거 아닌 것 같은데 그냥 간단하게 후보 A로 직관적이게 진행할까? 그런데 후보 A로 해도 오차피 지금 `nest-server/src/ai-report/session-analysis/extractors.ts` 이 파일에서 slice를 나누는 것들을 이용해서 계산하면 뭔가 후보 A로 했을때 비슷한 통계량 구하려다가 불일치 생기지 않나? 우선 내가 하룻밤 자고와서 이 고민을 통해서 무슨 통계치를 만들려고 하는지 잘 기억 안남.

### 1. 지표 2B로 만들려는 통계치 리마인드

- **지표 1 / 2A (`PomoTimeSlice` 기반)**: 시간(`ms`) 집계 → *"순수 집중 몇 분, 일시정지 몇 분, 집중 비율 몇 %, 무슨 이유로 몇 분 쉬었는가?"* (시간은 `12:00` / `00:00`에서 자를 수 있음)
- **지표 2B (`DbTimerSession` 기반)**: 세션 단위의 완주·중단 판정 → **"원래 계획(`plannedDuration`)을 몇 번 달성했고(`completedOrExceeded`), 몇 번 축소 완주했고(`shortenedAndCompleted`), 몇 번 진짜 조기종료했는지(`genuineEarlyEnded`) + 진짜 조기종료 사유 + 집중시간 중앙값(`medianFocusDurationMs`)"**
- 완주/조기종료 여부는 정오 경계에서 `0.5번 완주`로 쪼갤 수 없는 세션 단위 사건이므로, 세션 하나를 통째로 어느 주/요일/시간대에 넣을지 기준(`startTime` 등)만 정해 주면 됩니다.

### 2. 후보 A (`session.startTime` 기준)를 썼을 때 `extractors.ts`와 불일치가 생기나?

**네, 주간 경계에 걸친 세션 1건이 있을 때 `sessionCount`가 1건 차이 날 수 있습니다.** (예: 일요일 `23:30 ~ 월요일 00:30` 세션)

| 비교 항목 | 지표 1 (`extractors.ts` 클램핑) | 지표 2B — 후보 A (`session.startTime` 귀속) | 지표 2B — 후보 B (겹치는 세션 포함) |
|---|---|---|---|
| **일 `23:30` ~ 월 `00:30` 세션 포함 여부** | 월 `00:00~00:30` 30분 포함 → **`sessionCount +1`** | 시작이 지난주(일 `23:30`)라 이번 주 2B에서 **제외** | 이번 주에도 포함 → **`+1`** |
| **주간 합계 vs 요일 합계 일치** | 1ms 오차 없이 일치 (조각 분할) | **완벽 일치** (`월~일 합계 === 주간 전체`) | **불일치** (주간에만 들어가고 월요일엔 없음 or 이중 집계) |
| **연속 2주 간 이중 집계** | 시간은 안 겹치나 `sessionCount`는 양쪽 주에 각각 1씩 들어감 | **0건 (한 세션 = 정확히 1주, 1요일, 1시간대)** | **이중 집계 발생** (지난주 실패가 이번 주에도 또 잡힘) |

### 3. 왜 후보 A가 정답인가?

1. **한 세션 = 단 하나의 소속**: 조기종료 1건이 지난주와 이번 주 리포트 양쪽에 중복 보고되는 혼란이 없습니다.
2. **사용자 직관 일치**: 일요일 밤 11시 30분에 시작해서 12시 5분에 끝낸 세션은 사용자 기억상 "일요일 밤 세션"입니다.
3. **지표 1과의 1건 차이는 버그가 아닌 정의의 차이**: 지표 1은 *"이번 주 시간창에 1ms 이상 걸친 세션 수"*, 지표 2B는 *"이번 주에 시작한 세션의 완주/조기종료 통계"*로 명확히 구분하면 됩니다.

---

<a id="extra-decisions"></a>
## 추가 확정 메모: `2B-2` 1초 쿠션(`1_000ms`) & `2B-4` `category`/`task` 확장 전략

### 1. `2B-2`: `1_000ms` (1초 쿠션)의 실제 의미 ([earlyEndClose.ts](../../../../client/src/Pages/Main/Timer-Related/earlyEndClose.ts) · [finishedSessionFields.ts](../../../../client/src/utils/finishedSessionFields.ts) 확인 근거)

- 클라이언트 저장 로직상 `plannedDuration`과 정상 완주 `timeCountedDown`은 분 단위로 계산되어(`분 × 60_000ms`) `0ms` 오차 없이 딱 떨어집니다.
- 하지만 **조기종료 버튼 클릭 시점**에는 `timeCountedDown = nowMs - startTime - closedPauseLength`로 실시간 밀리초가 기록됩니다.
- **예시**: `25분(1_500_000ms)`을 계획하고 `+10분` 연장(`target = 35분`)한 사용자가 타이머 UI상 25분이 다 지난 것처럼 보여 멈췄는데 실제 저장값이 **`24분 59.7초(1_499_700ms)`**였다면:
  - `0ms` 엄밀 비교 → `0.3초` 부족으로 **`genuineEarlyEnded`(계획 미달 실패)** 처리
  - `1_000ms` 쿠션 (`timeCountedDown + 1_000 >= plannedDuration`) → **25분 계획 달성(`completedOrExceeded`)** 인정
- `-` 버튼 축소는 최소 `1분(60_000ms)` 단위로만 발생하므로, `1_000ms` 쿠션을 두어도 `-1분` 축소(`24분`)가 `25분` 달성으로 오판될 위험은 전혀 없습니다.

### 2. `2B-4`: `category` · `task` 메타데이터 선탑재 & 단계적 분석 전략

- **필드는 지금 한 번에 탑재 (`PomoTimeSlice`)**:
  - [session-segment-rows.ts](../../today-records/session-segment-rows.ts#L53-L66)에 이미 `categoryName`, `taskId`, `taskContent`가 저장되어 있으므로, 이번에 `segmentId`, `reason`과 함께 한 번에 복사해 두면 추후 `slice-normalizer.ts`와 테스트를 두 번 고치지 않아도 됩니다.
- **실제 분석기 구현 시 `category`와 `task`를 다르게 다루어야 하는 이유**:
  1. **`pause` 행의 `categoryName`/`taskId` `null` 함정**: 만약 DB `pause` 세그먼트가 `categoryName: null`로 저장되어 있으면, 카테고리별 `focusRatio`를 계산할 때 각 카테고리는 `100%`로 부풀고 `미분류(null)`에만 `pause`가 몰립니다. 따라서 카테고리별 *효율*을 내려면 `pause` 행의 카테고리 저장 실태 확인(또는 직전 `focus` 세그먼트 카테고리 상속)이 선행되어야 합니다.
  2. **표본 크기 차이**: `category`(주간 3~8개)는 효율 비교에 적합하지만, `task`(주간 수십 개 1회성 항목)는 **순수 `focus` 시간 합계 + 세션 수(TOP N)**만 집계하는 편이 노이즈가 없고 코드도 단순합니다.
  3. **세션 단위 조기종료 귀책 불가**: 한 세션 안에서 `[카테고리 X, 태스크 A] → [카테고리 Y, 태스크 B]`로 전환할 수 있으므로(`clientStatesType.ts` L162 메모), 지표 2B(조기종료/완주율)는 카테고리/태스크별로 쪼개지 않고 시간 스코프 단위로만 유지합니다.
