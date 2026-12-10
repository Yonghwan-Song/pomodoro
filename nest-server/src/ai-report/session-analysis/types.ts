import type { DbTimerSession } from '../report-payload.types';

/**
 * KST(Asia/Seoul) 기준 3구간 시간대 버킷
 * - morning   : 00:00 <= hour < 12:00 (오전)
 * - afternoon : 12:00 <= hour < 18:00 (오후)
 * - evening   : 18:00 <= hour < 24:00 (저녁 이후)
 */
export type TimePeriodBucket = 'morning' | 'afternoon' | 'evening';

/** KST 기준 요일 키 */
export type DayOfWeekKst =
  'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** 반열린 시간 범위 [startMs, endMs) (epoch ms) */
export interface EpochTimeRange {
  startMs: number;
  endMs: number;
}

/**
 * 특정 조회 범위(range)와 겹치는 DB 원천 세션 묶음
 * - sessions와 그 조회에 사용한 range가 항상 한 쌍으로 전달됨을 타입으로 명시한다.
 */
export interface ScopedSessionsInput {
  sessions: DbTimerSession[];
  range: EpochTimeRange;
}

/**
 * 경계 clamping/splitting의 원자 단위 시간 조각
 * - 각 조각은 하나의 pomo 세션 내 focus 또는 pause 구간을 나타낸다.
 */
export interface PomoSessionSlice {
  sessionId: string; // 원천 timer_sessions.id (고유 세션 수 sessionCount 계산용)
  segmentId: string | null; // 원천 session_segments.id (경계 분할 시 동일 pause 중복 카운트 방지 및 재합산용; 레거시 fallback은 null)
  type: 'focus' | 'pause';
  startTime: number; // epoch ms (inclusive)
  endTime: number; // epoch ms (exclusive)
  durationMs: number; // endTime - startTime (> 0)
  reason: string | null; // pause 사유 (focus 세그먼트 또는 미기입/레거시는 null)
  categoryName: string | null; // 세그먼트 카테고리명 (향후 카테고리별 집계용; 미기입/레거시는 null)
  taskId: string | null; // 세그먼트 태스크 ID (향후 태스크별 집계용; 미기입/레거시는 null)
  taskContent: string | null; // 세그먼트 태스크 표시명 (미기입/레거시는 null)
}

/** 키별로 분할 추출된 시간 조각 맵 (TKey: 제네릭 문자열 키 타입) */
export type GroupedPomoSlices<TKey extends string> = Record<
  TKey,
  PomoSessionSlice[]
>;

/** 지표 1: 집중 세션 시간 구조 및 효율 분석 결과 (단위: ms / 0~1 비율) */
export interface PomoSessionAnalysis {
  sessionCount: number; // 해당 구간에 1ms 이상 걸친 고유 pomo 세션 수 (Set<sessionId>.size)
  totalSessionDurationMs: number; // totalFocusDurationMs + totalPauseDurationMs
  totalFocusDurationMs: number; // sum(type === 'focus' 조각의 durationMs)
  totalPauseDurationMs: number; // sum(type === 'pause' 조각의 durationMs)
  focusRatio: number | null; // totalFocusDurationMs / totalSessionDurationMs (분모 0이면 null)
  pauseRatio: number | null; // totalPauseDurationMs / totalSessionDurationMs (분모 0이면 null)
}

/** 그룹별 분석 결과 맵 */
// NOTE: Group can be grouped by either timePeriod or ... anything you as a developer wants... (기획)
export type GroupedPomoAnalysis<TKey extends string> = Record<
  TKey,
  PomoSessionAnalysis
>;

/** 지표 2A: 사유별 일시정지 집계 항목 (원문 문자열 기준, 반올림 없음) */
export interface PauseReasonStat {
  reason: string | null; // 정규화된 pause 사유 (미기입/빈 문자열은 null)
  count: number; // 해당 사유의 고유 pause 건수
  totalDurationMs: number; // 해당 사유 pause 총 시간 (ms)
  /**
   * 1단계 원문 사유 1개의 일시정지 시간 비중 (0 ~ 1 소수).
   * - 분자: 이 원문 사유(`reason`) 1개의 `totalDurationMs`
   * - 분모: 같은 스코프의 전체 일시정지 시간 (`PomoPauseAnalysis.totalPauseDurationMs`)
   */
  durationRatio: number;
}

/** 지표 2A: 일시정지 빈도·길이·사유 분석 결과 */
//#region  NOTE: Original
// export interface PomoPauseAnalysis {
//   pauseCount: number; // 구간 내 고유 pause 건수 (segmentId 중복 제거 + 레거시 null 조각 합산)
//   totalPauseDurationMs: number; // 일시정지 총 시간 (ms)
//   avgPauseDurationMs: number | null; // totalPauseDurationMs / pauseCount (0건이면 null)
//   // QQQ: 가끔씩 pause해놓고 까먹고 다음날 아침까지 종료 안한 경우 가끔 있는데, 중위수를 추가하는게 이런 특수한 경우에는 유용할 것 같은데,
//   // 이 외에도 유용한 경우가 있다면 추가하는 것도 괜찮을 것 같은데 혹시 You are not gonna use it인가 하는 over-engineering인지 너의 생각을 말해줘.
//   // ANSWER:
//   // 1) 중위수(medianPauseDurationMs)는 over-engineering이 아니라 꼭 넣어야 하는 좋은 선택이다.
//   //    pause 데이터는 평소 1~3분짜리 짧은 끊김이 대부분인 반면, 밤새 방치(예: 8시간 = 480분) 같은 극단적 우측 꼬리(right-skewed) 이상치가 단 1건만 섞여도
//   //    평균(avgPauseDurationMs)이 크게 왜곡되기 때문이다(예: 1,2,2,3,480분 → 평균 97.6분 vs 중위수 2분).
//   // 2) avg · median · max 3종 세트가 나란히 있으면 사람과 LLM 모두 이상치 존재 여부를 즉시 감지할 수 있고,
//   //    지표 2B의 medianFocusDurationMs와 computeMedian 헬퍼를 공유하므로 구현 비용도 거의 없다.
//   // 3) 반면 사분위수(p25/p75/p90/IQR)나 표준편차는 주간 pause 표본이 보통 5~20건 내외로 적어 통계적 안정성이 떨어지고
//   //    리포트/프롬프트 노이즈만 늘리므로 현 단계에서는 YAGNI로 보고 제외한다.
//   medianPauseDurationMs: number | null; // 구간 내 재합산된 pause 길이의 중위수 (0건이면 null)
//   maxPauseDurationMs: number | null; // 단일 최장 일시정지 시간 (0건이면 null)
//   pauseReasonStats: PauseReasonStat[]; // totalDurationMs 내림차순 정렬
// }
//#endregion

//#region NOTE: New
export type PomoPauseAnalysis = PauseStat & StatOfPauseReasons;

// DESIGN: Stat of pause data. Data can be obtained (ideally) by any scopes defined by developers or... users want...(?)
/**
 * Numeric pause statistics for a given scope.
 * - `pauseCount` and `totalPauseDurationMs` are non-nullable (`0` when no pauses exist).
 * - `avgPauseDurationMs`, `medianPauseDurationMs`, and `maxPauseDurationMs` are `number | null`
 *   because average (`0 / 0`), median, and max are undefined for an empty set; all three are `null`
 *   iff `pauseCount === 0` (and `totalPauseDurationMs === 0`).
 */
export interface PauseStat {
  pauseCount: number; // 구간 내 고유 pause 건수 (segmentId 중복 제거 + 레거시 null 조각 합산)
  totalPauseDurationMs: number; // 일시정지 총 시간 (ms)
  avgPauseDurationMs: number | null; // totalPauseDurationMs / pauseCount (0건이면 null)
  // QQQ: 가끔씩 pause해놓고 까먹고 다음날 아침까지 종료 안한 경우 가끔 있는데, 중위수를 추가하는게 이런 특수한 경우에는 유용할 것 같은데,
  // 이 외에도 유용한 경우가 있다면 추가하는 것도 괜찮을 것 같은데 혹시 You are not gonna use it인가 하는 over-engineering인지 너의 생각을 말해줘.
  // ANSWER:
  // 1) 중위수(medianPauseDurationMs)는 over-engineering이 아니라 꼭 넣어야 하는 좋은 선택이다.
  //    pause 데이터는 평소 1~3분짜리 짧은 끊김이 대부분인 반면, 밤새 방치(예: 8시간 = 480분) 같은 극단적 우측 꼬리(right-skewed) 이상치가 단 1건만 섞여도
  //    평균(avgPauseDurationMs)이 크게 왜곡되기 때문이다(예: 1,2,2,3,480분 → 평균 97.6분 vs 중위수 2분).
  // 2) avg · median · max 3종 세트가 나란히 있으면 사람과 LLM 모두 이상치 존재 여부를 즉시 감지할 수 있고,
  //    지표 2B의 medianFocusDurationMs와 computeMedian 헬퍼를 공유하므로 구현 비용도 거의 없다.
  // 3) 반면 사분위수(p25/p75/p90/IQR)나 표준편차는 주간 pause 표본이 보통 5~20건 내외로 적어 통계적 안정성이 떨어지고
  //    리포트/프롬프트 노이즈만 늘리므로 현 단계에서는 YAGNI로 보고 제외한다.
  medianPauseDurationMs: number | null; // 구간 내 재합산된 pause 길이의 중위수 (0건이면 null)
  maxPauseDurationMs: number | null; // 단일 최장 일시정지 시간 (0건이면 null)
}

export interface StatOfPauseReasons {
  pauseReasonStats: Array<PauseReasonStat>;
}
//#endregion

/** 그룹별 일시정지 분석 결과 맵 */
export type GroupedPomoPauseAnalysis<TKey extends string> = Record<
  TKey,
  PomoPauseAnalysis
>;

/** 키별로 분할 추출된 DB 타이머 세션 맵 (지표 2B 세션 단위 레인용) */
export type GroupedPomoSessions<TKey extends string> = Record<
  TKey,
  DbTimerSession[]
>;

/** 지표 2B: 계획 대비 실제 완주/조기종료 4-상태 분류 */
export type PomoCompletionOutcome =
  | 'completedOrExceeded'
  | 'shortenedAndCompleted'
  | 'genuineEarlyEnded'
  | 'unknownPlan';

// 지표 2B: 조기종료 사유별 집계 항목
// QQQ: 이게 LLM에게 reason string을 제공한 후 한번 추상화해서 얻어낸 값인가?
// NOTE: 아니요. LLM 호출 전 단계 — 순수 TypeScript 코드가 DB 원문 earlyEndReason을 .trim() + "" → null만 거쳐 집계한 "1차(원문기준) 결과"입니다.
// IMPT: 나는 reason을 딱딱 겹쳐지게 예를 들면, 화장실을 가도, 화장실 아 배아픔, 아니면 그냥 화장실 이런식으로 내 꼴리는대로 적는데, .. 아마도 다 고유할텐데.. 맞는건가.. 아무튼 그냥 한다.. 너만 쓸거 아니길 바라는 마음에
// ANSWER (IMPT): 맞습니다 — 각 문자열이 매번 달라 대부분 count: 1로 쪼개져 나와도 괜찮습니다.
//   이 1차 배열이 각 항목의 정확한 totalDurationMs / share를 1ms 오차 없이 들고 있으므로,
//   이후 gemini 3.5 flash-lite가 ["화장실", "화장실 아 배아픔"]을 "생리/휴식" 라벨로 묶기만 하면 코드가 오차 없이 재합산해 줍니다.
export interface EarlyEndReasonStat {
  reason: string | null; // 정규화된 earlyEndReason (미기입/빈 문자열은 null)
  count: number; // 해당 사유 세션 수
  /**
   * 1단계 원문 사유 1개의 조기종료 건수 비중 (0 ~ 1 소수).
   * - 분자: 이 원문 사유(`reason`) 1개의 `count`
   * - 분모: 이 항목이 속한 배열의 전체 조기종료 건수
   *   (`genuineEarlyEndReasonStats` 안이면 `PomoCompletionAnalysis.genuineEarlyEndedCount`,
   *    `allEarlyEndReasonStats` 안이면 `PomoCompletionAnalysis.allEarlyEndedCount`)
   */
  countRatio: number;
}

/** 지표 2B: 계획 대비 완주율·진짜 조기종료율·사유 2중 분석·중앙 집중시간 결과 */
export interface PomoCompletionAnalysis {
  totalPomoSessionCount: number; // 스코프 내 전체 pomo 세션 수
  plannedSessionCount: number; // plannedDuration > 0인 세션 수 (비율 계산 분모)
  completedOrExceededCount: number; // 원래 plannedDuration 이상 집중(1초 쿠션 포함)
  shortenedAndCompletedCount: number; // - 버튼으로 목표 축소 후 완주 (숨은 계획 미달)
  genuineEarlyEndedCount: number; // 계획 미달 + isEarlyEnded === true (진짜 조기종료)
  unknownPlanCount: number; // plannedDuration === null || plannedDuration <= 0
  plannedCompletionRate: number | null; // completedOrExceededCount / plannedSessionCount
  shortenedCompletionRate: number | null; // shortenedAndCompletedCount / plannedSessionCount
  genuineEarlyEndRate: number | null; // genuineEarlyEndedCount / plannedSessionCount
  planMissRate: number | null; // (shortenedAndCompletedCount + genuineEarlyEndedCount) / plannedSessionCount
  allEarlyEndedCount: number; // isEarlyEnded === true인 전체 세션 수 (연장 후 중단 포함)
  allEarlyEndReasonStats: EarlyEndReasonStat[]; // 전체 조기종료 세션의 사유 분포
  genuineEarlyEndReasonStats: EarlyEndReasonStat[]; // genuineEarlyEnded 세션만 분리한 사유 분포
  medianFocusDurationMs: number | null; // 전체 pomo 세션 timeCountedDown 중앙값 (0건이면 null)
}

/** 그룹별 계획 대비 완주/조기종료 분석 결과 맵 */
export type GroupedPomoCompletionAnalysis<TKey extends string> = Record<
  TKey,
  PomoCompletionAnalysis
>;

/** 지표 4: 세션 내부 병합 (카테고리 + 작업 조합에 의해 segment가 분할 되었던 것을 합친다) + < 1분 break 스킵 이어붙이기로(stitched) 복원된 단일 무중단 집중 구간 */
export interface PomoFocusRun {
  sessionIds: string[]; // 이 Run을 구성한 원천 pomo 세션 ID 목록 (시간순)
  startTime: number; // 첫 focus 구간 시작 epoch ms (inclusive)
  endTime: number; // 마지막 focus 구간 종료 epoch ms (exclusive)
  durationMs: number; // 포함된 focus 세그먼트 duration 합산(ms)
}

/** 키별로 그룹핑된 무중단 집중 구간 맵 (지표 4용) */
export type GroupedPomoFocusRuns<TKey extends string> = Record<
  TKey,
  PomoFocusRun[]
>;

/** 지표 4: 다음 주 목표 집중시간 3단계 선택지 (분위수 p50/p65/p75 기반, 5분 스냅, 최소 10분 하한, 단계 간 최소 5분 간격, 상한 없음) */
export interface FocusDurationRecommendations {
  conservativeMs: number; // p50(중앙값) 기반 안정 목표 (최소 10분)
  recommendedMs: number; // p65(상위 35% 몰입선) 기반 기본 추천 목표 (최소 conservativeMs + 5분)
  challengeMs: number; // p75(Q3, 상위 25% 몰입선) 기반 도전 목표 (최소 recommendedMs + 5분)
}

/** 지표 4: 10분 구간별 무중단 집중 구간(Focus Run) 분포 버킷 */
export interface FocusRunDistributionBin {
  label: string; // 예: '1-10m', '10-20m', ..., '60m+'
  minInclusiveMs: number; // 구간 하한(ms, inclusive)
  maxExclusiveMs: number | null; // 구간 상한(ms, exclusive; 상한이 열린 마지막 구간 '60m+'는 null)
  count: number; // 해당 구간에 속한 유효 Focus Run 수
  ratio: number; // count / validRunCount (0 ~ 1 소수)
}

/** 지표 4: 무중단 집중 구간 핵심 통계(5수 요약·평균·분포) 및 추천 시간 분석 결과 */
export interface PomoFocusRunAnalysis {
  validRunCount: number; // >= 1분(60,000ms) 유효 Focus Run 수 (1~2건 소표본 여부 확인용)
  excludedShortRunCount: number; // < 1분 오클릭/즉시종료 노이즈로 제외된 Run 수
  minFocusRunMs: number | null; // 유효 Focus Run(>= 1분) 최솟값 (0건이면 null)
  q1FocusRunMs: number | null; // 1사분위수 (25th percentile, 0건이면 null)
  medianFocusRunMs: number | null; // 유효 Focus Run(>= 1분) 중앙값 (추천값 산출 입력, 0건이면 null)
  meanFocusRunMs: number | null; // 유효 Focus Run(>= 1분) 산술 평균 (0건이면 null)
  q3FocusRunMs: number | null; // 3사분위수 (75th percentile, 0건이면 null)
  maxFocusRunMs: number | null; // 유효 Focus Run(>= 1분) 최장 무중단 집중 기록 (0건이면 null)
  iqrFocusRunMs: number | null; // 사분위 범위 (Q3 - Q1, 0건이면 null)
  distributionBins: FocusRunDistributionBin[]; // 10분 단위 분포 히스토그램 버킷 (0건이면 [])
  sortedValidRunDurationsMs: number[]; // 오름차순 정렬된 유효 Focus Run 길이(ms) 목록 (Box+Dot/Violin 시각화용)
  recommendations: FocusDurationRecommendations | null;
}

/** 그룹별 무중단 집중 구간 분석 결과 맵 */
export type GroupedPomoFocusRunAnalysis<TKey extends string> = Record<
  TKey,
  PomoFocusRunAnalysis
>;

/** 카테고리별 집중 시간·비중·효율·일시정지 집계 항목 (단위: ms / 0~1 비율) */
export interface PomoCategoryStat {
  categoryName: string | null; // 정규화된 카테고리명 (미분류는 null)
  sessionCount: number; // 해당 카테고리가 1ms 이상 포함된 고유 pomo 세션 수
  totalSessionDurationMs: number; // totalFocusDurationMs + totalPauseDurationMs
  totalFocusDurationMs: number; // 해당 카테고리 순수 집중 시간 (ms)
  totalPauseDurationMs: number; // 해당 카테고리 일시정지 시간 (ms)
  focusShareRatio: number; // 전체 주간 순수 집중 시간 대비 비중 (0~1 소수, 전체 0이면 0)
  focusRatio: number | null; // 카테고리 자체 집중 효율 (focus / totalSession, 분모 0이면 null)
  pauseCount: number; // 고유 pause 건수 (segmentId 중복 제거)
}

/** 태스크별 집중 시간·비중·효율·일시정지 집계 항목 (단위: ms / 0~1 비율) */
export interface PomoTaskStat {
  taskId: string | null; // Todoist/원천 taskId (미지정은 null)
  taskContent: string | null; // 태스크 표시명 (미지정 또는 미동기화는 null)
  categoryName: string | null; // 이 태스크에서 집중 시간이 가장 큰 대표 카테고리명 (없으면 null)
  sessionCount: number; // 해당 태스크가 1ms 이상 포함된 고유 pomo 세션 수
  totalSessionDurationMs: number; // totalFocusDurationMs + totalPauseDurationMs
  totalFocusDurationMs: number; // 해당 태스크 순수 집중 시간 (ms)
  totalPauseDurationMs: number; // 해당 태스크 일시정지 시간 (ms)
  focusShareRatio: number; // 전체 주간 순수 집중 시간 대비 비중 (0~1 소수, 전체 0이면 0)
  focusRatio: number | null; // 태스크 자체 집중 효율 (focus / totalSession, 분모 0이면 null)
  pauseCount: number; // 고유 pause 건수 (segmentId 중복 제거)
}

/** 카테고리 및 태스크별 주간 작업 분포 분석 결과 */
export interface PomoWorkBreakdownAnalysis {
  categories: PomoCategoryStat[]; // totalFocusDurationMs 내림차순 정렬
  tasks: PomoTaskStat[]; // totalFocusDurationMs 내림차순 정렬
}
