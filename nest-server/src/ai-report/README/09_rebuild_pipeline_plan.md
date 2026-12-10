# DB → LLM 페이로드 파이프라인 재설계 계획 (Step-by-Step)

> **목표**: 6개 파일 2,130줄(`dataset/*`) + 2차 재매핑 210줄(`formatReportLlmPayload`)로 파편화되고 같은 개념을 4번씩 개명하던 데이터 준비 과정을 폐기하고, **`postgresql/schema.ts` 컬럼명 그대로 DB에서 읽어 LLM용 JSON(`WeeklyReportLlmPayload`)을 단 한 번에 만드는 단일 파이프라인(~200줄 내외)**으로 처음부터 다시 작성한다.

---

## 0. 핵심 설계 원칙 (절대 규칙)

1. **중간 추상화/개명 금지 (`schema.ts` 용어 직결)**
   - ❌ 금지 용어: `Interval`, `episode`, `Activity ('a1')`, `ActivityRegistry`, `ReportSession`, `Storyline`, `ProcessFlowStep`
   - ⭕ 사용할 용어 (`postgresql/schema.ts`와 1:1 매칭):
     - `Session` (`timer_sessions` 대응)
     - `Segment` (`session_segments` 대응, `type: 'focus' | 'pause' | 'break'`)
     - `categoryName`, `taskContent`, `plannedDurationSeconds`, `earlyEndReason`
2. **단위 통일 (초 → 분 1회 변환)**
   - DB의 `startTime`/`endTime`(epoch ms)에서 구간 길이(초)를 구한 뒤, 중간 객체에 초 단위로 수십 개 필드를 쌓아두지 않고 **최종 출력 구조에서 바로 `minutes`(소수점 1자리)와 KST 문자열로 변환**한다.
3. **비교 범위 단순화 (5주 → 2주)**
   - DB 조회 범위를 35일(5주)에서 **14일(선택한 주 7일 `currentWeek` + 직전 주 7일 `previousWeek`)**로 축소한다.
4. **EDA는 가성비 높은 핵심 5개만 깔끔한 순수 함수로 계산**
   - S티어 3종:
     1. `weekOverWeekDecomposition`: 전주 대비 총 집중시간 증감의 **세션 횟수 기여분 vs 회당 평균 시간 기여분** (덧셈 2요인 분해)
     2. `focusDurationQuantiles` & `focusRunThresholds`: 집중 구간 분위수(P25, Median, P75, P90, IQR) + **10분/25분/50분 이상 유지 비율(%)**
     3. `pauseDurationBands`: 일시정지 길이 구간별 분포 (`under10s`, `10sTo1m`, `1mTo5m`, `5mTo15m`, `15mTo1h`, `over1h`)
   - A티어 2종:
     4. `topFocusSessions`: 이번 주 최장 집중 Top 3 세션 요약
     5. `earlyEndByPlannedDuration`: 목표 시간대별(`under25m`, `25mTo50m`, `over50m`) 조기 종료율 비교

---

## 단계별 구현 계획 (Step 1 ~ Step 5)

각 단계가 끝날 때마다 코드를 확인하고, 마음에 안 드는 필드명·구조·계산식이 있으면 즉시 수정한 뒤 다음 단계로 넘어간다.

---

### Step 1. 최종 LLM 전달 타입(`WeeklyReportLlmPayload`) 및 DB 입력 타입 정의
- **작업 내용**:
  - 새 파일 `nest-server/src/ai-report/report-payload.types.ts` (약 70~90줄) 생성
  - **DB 입력 타입**: `DbTimerSession` (`schema.timerSessions.$inferSelect & { segments: schema.sessionSegments.$inferSelect[] }`와 1:1 호환)
  - **LLM 출력 타입 (`WeeklyReportLlmPayload`)**: 중간 타입 없이 LLM 프롬프트에 그대로 `JSON.stringify` 될 최종 구조 하나만 정의
    ```ts
    export interface WeeklyReportLlmPayload {
      period: {
        startDateKst: string; // 'YYYY-MM-DD'
        endDateKst: string;   // 'YYYY-MM-DD'
        timezone: 'Asia/Seoul';
      };
      currentWeek: {
        overview: {
          totalFocusMinutes: number;
          totalPauseMinutes: number;
          sessionCount: number;
          activeDays: number;
          earlyEndRatePct: number;
          dailyFocusMinutes: Record<string, number>; // 'YYYY-MM-DD (요일)': 분
          timeSlotFocusMinutes: {
            dawn_00_06: number;
            morning_06_12: number;
            afternoon_12_18: number;
            evening_18_24: number;
          };
          categories: {
            categoryName: string;
            focusMinutes: number;
            sessionCount: number;
          }[];
        };
        sessions: {
          startedAtKst: string; // 'YYYY-MM-DD (요일) HH:mm'
          plannedMinutes: number;
          focusMinutes: number;
          pauseMinutes: number;
          categoryName: string;
          taskContent: string | null;
          isEarlyEnded: boolean;
          earlyEndReason: string | null;
          segments: string[]; // 예: ['집중 25분 (알고리즘: 그래프)', '일시정지 3.2분', '집중 15분']
        }[];
      };
      previousWeek: {
        startDateKst: string;
        endDateKst: string;
        totalFocusMinutes: number;
        sessionCount: number;
        activeDays: number;
      };
      eda: {
        weekOverWeekDecomposition: {
          totalFocusDeltaMinutes: number;
          sessionCountContributionMinutes: number;
          avgDurationContributionMinutes: number;
          summary: string;
        };
        focusDurationQuantilesMinutes: {
          p25: number;
          median: number;
          p75: number;
          p90: number;
          iqr: number;
        } | null;
        focusSegmentThresholds: {
          over10mPct: number;
          over25mPct: number;
          over50mPct: number;
        };
        pauseDurationBands: {
          band: 'under10s' | '10sTo1m' | '1mTo5m' | '5mTo15m' | '15mTo1h' | 'over1h';
          count: number;
          sharePct: number;
        }[];
        earlyEndByPlannedDuration: {
          band: 'under25m' | '25mTo50m' | 'over50m';
          sessionCount: number;
          earlyEndCount: number;
          earlyEndRatePct: number;
        }[];
        topFocusSessions: {
          startedAtKst: string;
          focusMinutes: number;
          pauseMinutes: number;
          categoryName: string;
          taskContent: string | null;
        }[];
      };
    }
    ```
- **체크포인트**:
  - 타입 이름과 필드명이 직관적인지 확인
  - 더 빼거나 바꾸고 싶은 필드명이 있는지 점검

---

### Step 2. 세션 정규화 & 주간 기본 집계 구현 (`buildWeekSummary`)
- **작업 내용**:
  - 새 파일 `nest-server/src/ai-report/report-payload.builder.ts` 생성 (1파트: 약 100줄)
  - 자정 경계 클리핑 & 세그먼트 정리:
    - `timer_sessions`의 `segments`(`focus` / `pause`)를 순회하며 선택한 주 구간에 맞게 클리핑
    - `segments`가 비어 있는 구형 세션의 경우 세션 전체 구간을 단일 `focus`로 폴백
    - `mode === 'STOPWATCH'`가 아닌 세션(`POMODORO` 등)만 집계 대상으로 필터링
  - `currentWeek.overview`, `currentWeek.sessions`, `previousWeek` 요약을 한 번의 순회로 생성
- **체크포인트**:
  - 세그먼트 처리 방식과 `segments: string[]` 포맷이 읽기 쉬운지 확인

---

### Step 3. 핵심 EDA 5종 계산 함수 구현 (`buildEdaMetrics`)
- **작업 내용**:
  - `nest-server/src/ai-report/report-payload.builder.ts`에 순수 함수 5개 추가 (2파트: 약 80~100줄)
  - 각 EDA 지표가 **15~20줄 이내의 단순 배열 연산**으로만 동작하도록 작성:
    1. `computeWeekOverWeekDecomposition(currentWeek, previousWeek)`
    2. `computeFocusQuantilesAndThresholds(focusSegmentSeconds)`
    3. `computePauseBands(pauseSegmentSeconds)`
    4. `computeEarlyEndByPlannedDuration(sessions)`
    5. `computeTopFocusSessions(sessions)`
- **체크포인트**:
  - EDA 계산 코드가 한눈에 읽히는지(복잡한 중첩 루프나 레지스트리 없는지) 확인

---

### Step 4. `ai-report.service.ts` 및 `report-experiment.ts` 연결 (기존 2중 변환 제거)
- **작업 내용**:
  - `ai-report.service.ts`:
    - `loadReportSessions()`의 DB 조회 기간을 `startTimestamp - 35 * DAY`(5주) → **`startTimestamp - 7 * DAY`(직전 1주, 총 14일)**로 변경
    - `createWeeklyExperiment()`에서 `buildReportInput` + `attachEda` + `formatReportLlmPayload` 3단계를 **`buildWeeklyReportPayload(rawSessions, startTimestamp, endTimestamp)` 단 1회 호출**로 교체
  - `report-experiment.ts`:
    - 210줄짜리 `formatReportLlmPayload()` 및 `FormattedReportLlmPayload` 관련 중복 변환 코드 전면 삭제
    - 프롬프트(`HYBRID_REPORT_SYSTEM_PROMPT`, `EDA_REPORT_SYSTEM_PROMPT`) 내 필드명 설명이 새 `WeeklyReportLlmPayload` 구조(`currentWeek`, `previousWeek`, `eda`)와 일치하도록 다듬기
- **체크포인트**:
  - 실제 LLM에 들어가는 JSON 프롬프트 샘플 출력 확인

---

### Step 5. 레거시(`dataset/*`, `legacy/*`) 정리 및 테스트 재작성
- **작업 내용**:
  - 미사용 레거시 정리 여부 결정:
    - 현재 프론트엔드(`AiReport.tsx`)는 `POST /ai-report/weekly/experiments`만 사용 중
    - 구버전 `GET /ai-report/weekly` (`getWeeklyReport`) 및 `dataset/*` (2,130줄), `legacy/*`를 아예 삭제할지, 혹은 `getWeeklyReport`도 새 빌더를 쓰게 할지 선택 후 정리
  - 새 파이프라인(`report-payload.builder.ts`)에 대한 간결하고 명확한 단위 테스트 작성 및 `tsc --noEmit` / `jest` 통과 확인
  - `README/08_how_ai_renamed_similar_concepts.md` 문서 업데이트 (재설계 후 1단계 직결 구조 반영)

---

## 새 채팅에서 바로 시작하는 방법

새 채팅을 열었을 때 아래 한 줄만 복사해서 붙여넣으면 맥락 손실 없이 바로 Step 1부터 시작할 수 있습니다:

```text
@[nest-server/src/ai-report/README/09_rebuild_pipeline_plan.md] @[nest-server/src/ai-report/README/08_how_ai_renamed_similar_concepts.md]
이 계획대로 DB → LLM 페이로드 파이프라인을 처음부터 다시 만들자. Step 1부터 진행해줘.
```
