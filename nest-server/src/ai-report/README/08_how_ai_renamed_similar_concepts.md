# DB 스키마(`schema.ts`) 기준 AI Report 개념·네이밍 변천사 가이드

> **이 문서의 목적**
> `nest-server/src/ai-report/`는 실제로는 **`postgresql/schema.ts`의 테이블 3개(`timer_sessions`, `session_segments`, 카테고리/태스크 컬럼)**에서 출발하지만, 파이프라인 단계(DB → 조회 → 계산 엔진 → LLM 입력)를 지날 때마다 이름이 계속 바뀝니다.
> 이 문서는 **"결국 DB의 어떤 테이블 row가 어떤 이름으로 둔갑했는지"**를 추적하고, 앞으로 리팩토링이나 네이밍 변경 시 함께 업데이트하기 위한 기준 사전입니다.

---

## 1. 30초 치트시트 (결국 같은 것들 묶어보기)

- **세션 1개 (`timer_sessions` 1행)**:
  `timerSessions` (DB) → `RawSession` (조회 직후) → `ReportSession` (계산 후) → `FormattedSessionStoryline` (LLM 입력)
- **세션 안의 구간 1개 (`session_segments` 1행)**:
  `sessionSegments` (DB) → `RawSession['segments'][number]` (조회 직후) → `Interval` (엔진 연산용) → `ReportSession['timeline'][number]` (세션 출력) → `FormattedProcessFlowStep` (LLM 입력)
- **연속된 같은 상태 덩어리 (집계용 파생 개념)**:
  `episode` / `episodeSamples` / `focus run` / `pause episode` = 인접한 동일 `state`(`focus` 또는 `pause`)의 `Interval`들을 하나로 합친 구간
- **카테고리 + 태스크 컬럼 4개 (`categoryId`, `categoryName`, `taskId`, `taskContent`)**:
  원본 컬럼 4개 → `Activity` & `activityRef` (`'a1'`, `'a2'`) → `categories[]`, `tasks[]`, `task` (LLM 입력용 복원)

---

## 2. 전체 데이터 변환 계보도

```mermaid
flowchart LR
    subgraph S0 ["0. PostgreSQL (schema.ts)"]
        DB_TS["timer_sessions row"]
        DB_SS["session_segments row"]
        DB_ACT["category* / task* 컬럼 4개"]
    end

    subgraph S1 ["1. DB 조회 직후 (types.ts)"]
        RAW_S["RawSession"]
        RAW_SEG["RawSession.segments[i]"]
    end

    subgraph S2 ["2. 계산 엔진 내부 & 출력 (dataset/)"]
        INT["Interval (연산용 블록)"]
        EPI["episode (연속 state 병합)"]
        ACT["Activity ('a1' 사전)"]
        RS["ReportSession"]
        TL["ReportSession.timeline[i]"]
    end

    subgraph S3 ["3. LLM 최종 페이로드 (report-experiment.ts)"]
        FSS["FormattedSessionStoryline"]
        PFS["FormattedProcessFlowStep"]
        STR["categories[] / tasks[] / task"]
    end

    DB_TS --> RAW_S --> RS --> FSS
    DB_SS --> RAW_SEG --> INT
    INT -->|"경계 자르기 + 동일블록 압축"| TL --> PFS
    INT -->|"인접 동일 state 병합 (runs)"| EPI
    DB_ACT --> ACT -->|"activityRef 해제"| STR
```

---

## 3. 계보별 상세 비교

### 3.1 `timer_sessions` 1행의 변천사

| 단계 | 타입명 | 정의 위치 | 시간 단위 / 기준 | 이전 단계와의 핵심 차이 |
| :--- | :--- | :--- | :--- | :--- |
| **0. DB 원본** | `timerSessions` row | [`schema.ts`](../../postgresql/schema.ts#L299) | UTC ms | `pomo`와 `break` 세션 모두 저장된 DB 원천 행 |
| **1. 조회 직후** | `RawSession` | [`types.ts`](../dataset/types.ts#L100) | UTC ms | `timerSessions` + 조인된 `segments` 배열을 그대로 담는 입력 모델 |
| **2. 계산 완료** | `ReportSession` | [`types.ts`](../dataset/types.ts#L157) | UTC ISO / **초(sec)** | 주간 경계 클리핑 적용(`recordedFocusSeconds`), `timeline` 및 `qualityFlags` 포함 |
| **3. LLM 입력** | `FormattedSessionStoryline` | [`report-experiment.ts`](../report-experiment.ts#L193) | **KST 문자열** / **분(min)** | `pomo`만 필터링, `MM-DD HH:mm` 변환, `activityRef`를 실제 카테고리·태스크 이름으로 복원 |

> **참고 (`storyline` 네이밍 이유)**: 기계적 수치(UTC ISO, 초, `activityRef`)로 된 `ReportSession`을 LLM이 서사처럼 읽을 수 있게 가공했다는 의미에서 붙은 이름입니다. 실체는 `FormattedPomoSession`과 같습니다.

---

### 3.2 `session_segments` 1행의 변천사

| 단계 | 타입/변수명 | 정의 위치 | 시간 표현 방식 | 이전 단계와의 핵심 차이 |
| :--- | :--- | :--- | :--- | :--- |
| **0. DB 원본** | `sessionSegments` row | [`schema.ts`](../../postgresql/schema.ts#L437) | `startTime` + `duration` (ms) | `sequenceOrder`, `type('focus'\|'pause')`, 카테고리/태스크 4개 컬럼 직접 보유 |
| **1. 조회 직후** | `RawSession['segments'][number]` | [`types.ts`](../dataset/types.ts#L111) | `startTime` + `duration` (ms) | DB 조회 결과를 엔진 입력용으로 좁힌 원본 형태 |
| **2-A. 연산 중간재** | `Interval` | [`types.ts`](../dataset/types.ts#L143) | `[start, end)` (ms) | ① `duration`을 `[start, end)` 절대 구간으로 변환<br>② 카테고리/태스크 4컬럼을 `activityRef`로 압축<br>③ 자정/슬롯 분할(`splitInterval`)과 병합(`runs`)에 쓰는 작업 단위 |
| **2-B. 분포용 병합** | `episode` (`episodeSamples`) | [`tier2-period-engine.ts`](../dataset/tier2-period-engine.ts#L109) | `startedAt` + `durationSeconds` | `Interval`에서 작업·사유가 달라도 **같은 `state`가 끊기지 않고 이어지면 하나로 합친 것**(`runs()`). 분포/편중 계산 전용 |
| **2-C. 세션 타임라인** | `ReportSession['timeline'][number]` | [`types.ts`](../dataset/types.ts#L180) | `offsetSeconds` + `durationSeconds` | `Interval`을 주간 경계로 자르고 완전히 동일한 인접 블록을 압축(`compact`)한 뒤, 세션 시작 기준 상대 오프셋으로 변환 |
| **3. LLM 입력** | `FormattedProcessFlowStep` | [`report-experiment.ts`](../report-experiment.ts#L186) | `durationMinutes` (분) | `timeline`에서 `offsetSeconds`를 버리고 분 단위로 환산하며 `activityRef` → `task` 문자열로 푼 최종 스텝 (`processFlow` 배열 원소) |

---

### 3.3 `session_segments`의 카테고리/태스크 컬럼 4개 변천사

| 단계 | 표현 방식 | 정의 위치 | 존재 이유 |
| :--- | :--- | :--- | :--- |
| **0~1. DB & Raw** | `categoryId`, `categoryName`, `taskId`, `taskContent` | [`schema.ts`](../../postgresql/schema.ts#L452-L457), [`types.ts`](../dataset/types.ts#L116-L119) | 세그먼트 행마다 스냅샷 텍스트와 ID가 그대로 저장됨 |
| **2. 엔진 내부** | `Activity` 사전 + `activityRef` (`'a1'`, `'a2'`) | [`types.ts`](../dataset/types.ts#L130), [`tier3-domain-logic.ts`](../dataset/tier3-domain-logic.ts#L91) | 반복 문자열 중복을 줄이고, 태스크 전환(`a1 !== a2`)을 단순 값 비교로 판별하기 위해 `createActivityRegistry()`로 인터닝(Interning) |
| **3. LLM 입력** | `categories: string[]`, `tasks: string[]`, `task: string` | [`report-experiment.ts`](../report-experiment.ts#L197-L201) | LLM은 `'a1'` 참조표를 매번 찾아보는 걸 어려워하므로 최종 포매팅 단계에서 다시 사람/LLM이 읽는 이름으로 풀어줌 |

---

## 4. 자주 헷갈리는 개념 한눈에 구분하기

### 4.1 `segment` vs `Interval` vs `timeline` vs `episode` vs `processFlowStep`
- **`segment` (`session_segments`)**: DB에 저장된 **원본 1행**.
- **`Interval`**: `normalize()`가 검증을 통과한 세그먼트를 `[start, end)`와 `activityRef` 형태로 바꾼 **엔진 내부 연산 블록**.
- **`timeline`**: `Interval`을 주간 경계로 자르고 동일 블록을 압축해 `ReportSession`에 담은 **세션 내부 흐름**.
- **`episode`**: `timeline`과 달리 작업(`task`)/사유(`reason`)가 바뀌어도 **`focus`끼리 또는 `pause`끼리 끊기지 않고 붙어 있으면 1개로 합친 연속 사건**. (예: 작업 A 20분 + 작업 B 15분 연속 집중 = `focus` episode 1개(35분))
- **`processFlowStep`**: `timeline`을 LLM에 보내기 직전에 분 단위 + 한글 태스크명으로 예쁘게 다듬은 **최종 1스텝**.

### 4.2 집중 시간 관련 필드 구분 (`timer_sessions` vs `session_segments`)
- **`timer_sessions.timeCountedDown`** (`RawSession.timeCountedDown`): 프론트 타이머가 pause를 빼고 카운트다운한 시간(ms). *(백필 대조용 잔재였던 `ReportSession.recordedCountdownSeconds`는 제거됨)*
- **`ReportSession.recordedFocusSeconds`**: **`session_segments`의 `focus` 합산** 중 **이번 분석 기간(`[start, end)`) 안으로 잘린** 시간(초). `formatReportLlmPayload()`가 실제로 사용하는 값.
- **`ReportSession.fullRecordedFocusSeconds`**: **`session_segments`의 `focus` 합산** 중 **기간 경계로 자르지 않은 세션 전체** 시간(초). 세션당 평균 작업량(`startedSessionWork`) 및 분위수 계산용.

---

## 5. 변경 이력 (네이밍/구조 수정 시 여기에 누적 기록)

- **2026-11-13**: `dataset/` 단순화 (Step 1~3 + 추가 정리)
  - `Interval.state`에서 `'unrecorded'` 제거 (`'focus' | 'pause'`만 유지)
  - `ReportSession`에서 `fullUnrecordedSeconds`, `unaccountedSeconds`, `provenance`, `countdownMinusSegmentFocusSeconds`, `parentPauseMinusSegmentPauseSeconds`, `recordedCountdownSeconds` 제거
  - `PeriodCoverage`에서 `unknownWorkSeconds`, `provenance`, `trackingCompleteness` 제거
  - `WeeklyReportInput` / `EdaReportInput`에서 `definitions` (`REPORT_DEFINITIONS`, `EDA_DEFINITIONS`) 제거
- **2026-11-14**: 문서 최초 작성 (`schema.ts` ↔ `dataset/types.ts` ↔ `report-experiment.ts` 매핑 정리)

