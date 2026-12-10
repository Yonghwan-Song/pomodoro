/**
 * [Level 2 — 지표 4 분석기(Analyzer)] 복원·추출된 Focus Run(PomoFocusRun[]) → 핵심 통계 및 3단계 집중시간 추천
 *
 * 모듈 전체에서의 위치:
 *   DbTimerSession[]
 *     ──▶ focus-run-normalizer.ts             (Level 1: 내부 병합 + < 1분 이어붙이기 → PomoFocusRun[])
 *     ──▶ focus-run-extractors.ts             (Level 2: run.startTime 기준 범위·요일·시간대 추출/그룹핑)
 *     ──▶ [이 파일] focus-run-analysis.ts     (Level 2: < 1분 제외 · 중앙값/최댓값 · 3단계 추천 산출)
 *
 * 이 파일 내부의 호출 순서 및 위계:
 *   호출 체인: `analyzeGroupedPomoFocusRuns(grouped)` [그룹 일괄 래퍼]
 *               ──▶ `analyzePomoFocusRuns(runs)` [단일 스코프 핵심 분석기]
 *                     ├── `isPositiveFocusRun` (하단 방어 필터: 0ms/NaN 제거)
 *                     ├── `>= 1분` 필터 → 5수 요약(min/Q1/median/Q3/max), mean, IQR, 10분 분포 버킷
 *                     └── `buildFocusDurationRecommendations({ conservativeRawMs, recommendedRawMs, challengeRawMs })`
 *                           [p50 / p65 / p75 분위수 기반 · 5분 스냅 · 최소 10분 하한 · 단계 간 최소 5분 간격 보장 · 상한 없음]
 *
 * 파일 배치 순서:
 *   1. 정책 상수 (`MIN_VALID_FOCUS_RUN_MS`, 분위수 기준 p50/p65/p75, 5분 스냅, 최소 10분 하한, 최소 5분 단계 간격)
 *   2. `buildFocusDurationRecommendations` — p50/p65/p75 분위수로 3단계 선택지(`conservative`/`recommended`/`challenge`) 계산
 *   3. `analyzePomoFocusRuns` — 단일 스코프(주간 전체 등) 메인 분석 함수
 *   4. `analyzeGroupedPomoFocusRuns` — 시간대/요일별 그룹 맵 일괄 분석 래퍼
 *   5. 하단 방어 헬퍼: `isPositiveFocusRun`
 */
import type {
  FocusDurationRecommendations,
  FocusRunDistributionBin,
  GroupedPomoFocusRunAnalysis,
  GroupedPomoFocusRuns,
  PomoFocusRun,
  PomoFocusRunAnalysis,
} from '../types';
import * as statsUtils from '../utils/stats-utils';

/** 오클릭/즉시종료 노이즈를 제외한 유효 Focus Run 최소 길이 (1분) */
export const MIN_VALID_FOCUS_RUN_MS = 60_000;

/** 목표 집중시간 스냅 단위 (5분) */
export const FOCUS_DURATION_SNAP_STEP_MS = 5 * 60_000;

/** Study Timer 최소 목표 집중시간 하한 (10분, 최대 상한은 두지 않음) */
export const MIN_RECOMMENDED_FOCUS_DURATION_MS = 10 * 60_000;

/** 3단계 목표 집중시간 산출 분위수 기준 (경험적 생존함수 S(t) = P(T ≥ t) 대응) */
export const FOCUS_RECOMMENDATION_CONSERVATIVE_QUANTILE = 0.5; // p50 (중앙값, 50% 이상 달성)
export const FOCUS_RECOMMENDATION_RECOMMENDED_QUANTILE = 0.65; // p65 (상위 35% 몰입선)
export const FOCUS_RECOMMENDATION_CHALLENGE_QUANTILE = 0.75; // p75 (Q3, 상위 25% 도전선)

/** 분포가 좁거나 소표본일 때 세 추천 단계가 겹치지 않도록 보장하는 최소 간격 (5분) */
export const MIN_RECOMMENDATION_TIER_GAP_MS = 5 * 60_000;

/** `buildFocusDurationRecommendations()` 입력 계약 (5분 스냅 전 분위수 원시 ms 값) */
export interface BuildFocusDurationRecommendationsParams {
  /** 안정 목표 원시값 — p50(`FOCUS_RECOMMENDATION_CONSERVATIVE_QUANTILE`, 절반 이상 달성한 중앙값 수준) */
  conservativeRawMs: number | null;
  /** 권장 목표 원시값 — p65(`FOCUS_RECOMMENDATION_RECOMMENDED_QUANTILE`, 안정 p50과 도전 p75 사이의 상위 35% 몰입선) */
  recommendedRawMs: number | null;
  /** 도전 목표 원시값 — p75(`FOCUS_RECOMMENDATION_CHALLENGE_QUANTILE`, 상위 25% 몰입선 / Q3 수준) */
  challengeRawMs: number | null;
}

interface FocusRunBinSpec {
  label: string;
  minInclusiveMs: number;
  maxExclusiveMs: number | null;
}

/** 10분 단위 무중단 집중 구간 분포 버킷 정의 (`1-10m` ~ `60m+`) */
export const FOCUS_RUN_DISTRIBUTION_BIN_SPECS: readonly FocusRunBinSpec[] = [
  { label: '1-10m', minInclusiveMs: 1 * 60_000, maxExclusiveMs: 10 * 60_000 },
  { label: '10-20m', minInclusiveMs: 10 * 60_000, maxExclusiveMs: 20 * 60_000 },
  { label: '20-30m', minInclusiveMs: 20 * 60_000, maxExclusiveMs: 30 * 60_000 },
  { label: '30-40m', minInclusiveMs: 30 * 60_000, maxExclusiveMs: 40 * 60_000 },
  { label: '40-50m', minInclusiveMs: 40 * 60_000, maxExclusiveMs: 50 * 60_000 },
  { label: '50-60m', minInclusiveMs: 50 * 60_000, maxExclusiveMs: 60 * 60_000 },
  { label: '60m+', minInclusiveMs: 60 * 60_000, maxExclusiveMs: null },
];

/**
 * DESIGN:
 * 유효 Focus Run의 분위수 원시값(`p50`, `p65`, `p75` ms)으로부터 3단계 목표 집중시간 선택지(안정 / 추천 / 도전)를 산출한다.
 * - 각 분위수에 5분 단위 반올림 스냅 + 최소 10분 하한을 적용해 실제 분포 폭(IQR)을 정직하게 반영한다.
 *   (IQR 숫자를 수식에 직접 넣는 게 아니라, 실제 p50/p65/p75를 그대로 쓰므로 집중 시간의 퍼짐 정도가 단계 간격에 자연스럽게 드러난다.
 *    예: 같은 p50=25분이라도 몰입 폭이 넓은 경우(p65=34분, p75=43분), 이전 고정 덧셈(+5/+10분) 방식은 43분까지 몰입하는 사람에게도
 *    도전 목표를 25/30/35분으로 과소 산출했지만, 현재 방식은 실제 몰입 폭을 살려 25/35/45분으로 현실적인 목표를 제시한다.
 *    반대로 분포가 좁은 경우(p65=26분, p75=27분)는 아래 최소 간격 보장으로 25/30/35분이 된다.)
 *
 * - 분포가 좁거나 소표본(1~2건)이라 스냅 결과가 겹칠 때만 단계 간 최소 5분 간격(`MIN_RECOMMENDATION_TIER_GAP_MS`)을 보장해 하한·단계 충돌을 방지한다.
 * - Study Timer 특성상 최대 상한(maxDurationMs)은 두지 않는다.
 *
 *   QQQ: 하한 충돌이 10분과 추천값이 충돌하는 것을 말하는 것인지?
 *   ANSWER: 10분 하한 때문에 안정(conservative)과 추천(recommended) 선택지가 둘 다 10분으로 겹치는 현상을 말한다.
 *   예: median=3분일 때 각각에 max(10분, ...)을 걸면 안정=10분, 추천=max(10분, round5(8분))=10분으로 충돌한다.
 *   반면 conservativeMs에 먼저 10분 하한을 적용한 뒤 +5분/+10분을 더하면 항상 10/15/20분처럼 5분 간격이 보장된다.
 */
export function buildFocusDurationRecommendations({
  conservativeRawMs,
  recommendedRawMs,
  challengeRawMs,
}: BuildFocusDurationRecommendationsParams): FocusDurationRecommendations | null {
  if (!isValidPositiveDurationMs(conservativeRawMs)) {
    return null;
  }

  const conservativeMs: number = Math.max(
    MIN_RECOMMENDED_FOCUS_DURATION_MS,
    snapToFiveMinutes(conservativeRawMs),
  );

  const snappedRecommendedMs: number = isValidPositiveDurationMs(
    recommendedRawMs,
  )
    ? snapToFiveMinutes(recommendedRawMs)
    : conservativeMs;
  const recommendedMs: number = Math.max(
    snappedRecommendedMs,
    conservativeMs + MIN_RECOMMENDATION_TIER_GAP_MS,
  );

  const snappedChallengeMs: number = isValidPositiveDurationMs(challengeRawMs)
    ? snapToFiveMinutes(challengeRawMs)
    : recommendedMs;
  const challengeMs: number = Math.max(
    snappedChallengeMs,
    recommendedMs + MIN_RECOMMENDATION_TIER_GAP_MS,
  );

  return {
    conservativeMs,
    recommendedMs,
    challengeMs,
  };
}

/**
 * 무중단 집중 구간 배열(PomoFocusRun[])에서 1분 미만 노이즈를 분리한 뒤,
 * 유효 Run 표본 수·중앙값·최장 기록 및 3단계 집중시간 추천값을 계산한다.
 * QQQ: 1분 미만 노이즈 포착의 실효성에 대한 의문. data가 저장되는 과정(FE -> BE -> DB)에서 이미 처리되지 않는지?
 * 이전 채팅에서 session segment가 pause로 시작하는 경우를 포착해서 특수하게 예외 처리한 코드가 있었는데,
 * 그것이 가능하다고 너와의 대화에서 판단한 근거는 session을 시작하자마자 1분 이내에 pause한 경우, 1분 미만의 focus segment는
 * 사실상 기록되지 않기 때문이라고 했던 것으로 나는 기억하고 있음. 이 대화 기록에서 찾아봐.
 * ANSWER:
 * - 현재 session_segments 저장 경로(today-records/session-segment-rows.ts)는 1분 미만 필터 없이 ms 단위로 그대로 저장한다.
 *   (1분 미만 버림은 과거 pomodoros 테이블의 분 단위 floor 로직 이야기이며, startsWithFocus 예외 근거는 '1분 미만'이 아니라 '0ms'였다.)
 * - 실제 Neon DB EDA에서도 전체 1,190 pomo 중 75건(4.4%), 네이티브 저장 구간인 클린 11월(70 pomo)에서도 5건(4.6%,
 *   시작 직후 1~2초 취소 / pause 해제 직후 즉시 종료 / 30초 초반 자리 이동)이 실제로 존재해 < 1분 필터 실효성이 확인되었다.
 */
export function analyzePomoFocusRuns(
  runs: PomoFocusRun[],
): PomoFocusRunAnalysis {
  const positiveRuns: PomoFocusRun[] = runs.filter(isPositiveFocusRun);
  const validRuns: PomoFocusRun[] = positiveRuns.filter(
    (run: PomoFocusRun): boolean => run.durationMs >= MIN_VALID_FOCUS_RUN_MS,
  );
  const validRunCount: number = validRuns.length;
  const excludedShortRunCount: number = positiveRuns.length - validRunCount;

  if (validRunCount === 0) {
    return {
      validRunCount: 0,
      excludedShortRunCount,
      minFocusRunMs: null,
      q1FocusRunMs: null,
      medianFocusRunMs: null,
      meanFocusRunMs: null,
      q3FocusRunMs: null,
      maxFocusRunMs: null,
      iqrFocusRunMs: null,
      distributionBins: [],
      sortedValidRunDurationsMs: [],
      recommendations: null,
    };
  }

  const sortedValidRunDurationsMs: number[] = validRuns
    .map((run: PomoFocusRun): number => run.durationMs)
    .sort((a: number, b: number): number => a - b);

  // 1) 분포 현황 파악용: 5수 요약(Min / Q1 / Median / Q3 / Max) · 평균 · IQR · 10분 히스토그램
  //    - 5수 요약은 "이번 주 집중 분포가 어떻게 퍼져 있는가"를 Box Plot 등으로 보여주는 표준 통계(0 / 25 / 50 / 75 / 100%)다.
  //    - 추천 정책 상수와 분리해 항상 고정 분위수(0.25 / 0.5 / 0.75)로 계산하므로, 추천 정책이 바뀌어도 Q3·IQR이 깨지지 않는다.
  const minFocusRunMs: number = sortedValidRunDurationsMs[0];
  const q1FocusRunMs: number | null = statsUtils.computeQuantile(
    sortedValidRunDurationsMs,
    0.25,
  );
  const medianFocusRunMs: number | null = statsUtils.computeMedian(
    sortedValidRunDurationsMs,
  );
  const q3FocusRunMs: number | null = statsUtils.computeQuantile(
    sortedValidRunDurationsMs,
    0.75,
  );
  const maxFocusRunMs: number =
    sortedValidRunDurationsMs[sortedValidRunDurationsMs.length - 1];
  const meanFocusRunMs: number | null = statsUtils.computeMean(
    sortedValidRunDurationsMs,
  );
  // IQR(Interquartile Range, 사분위 범위) = Q3(75%) - Q1(25%)
  // - 양 끝 25% 극단값을 제외한 가운데 50% 집중 구간의 폭(= Box Plot 상자 길이)으로, 집중 길이의 일관성/편차를 나타낸다.
  // - IQR이 작으면 매번 비슷한 길이로 꾸준히 집중한 것이고, 크면 짧은 끊김과 긴 몰입의 편차가 큰 것이다.
  const iqrFocusRunMs: number | null =
    q1FocusRunMs !== null && q3FocusRunMs !== null
      ? q3FocusRunMs - q1FocusRunMs
      : null;
  const distributionBins: FocusRunDistributionBin[] =
    buildFocusRunDistributionBins(sortedValidRunDurationsMs);

  // 2) 다음 주 목표 추천용: 3단계 분위수 원시값(RawMs) 산출 → 5분 스냅 등 후처리
  //    5수 요약과의 위치 대응:
  //      백분위:  0%        25%         50%       65%    75%        100%
  //              ├──────────┼───────────┼─────────┼──────┼──────────┤
  //      5수요약: Min        Q1        Median             Q3        Max
  //                                      ▲         ▲      ▲
  //      3단계추천:                     안정      권장   도전
  //                                   (p50)     (p65)  (p75)
  //    - conservative(안정, p50): 절반(50%) 이상 달성한 시간 → 우연히 5수 요약의 Median과 같은 위치
  //    - challenge(도전, p75): 상위 25% 몰입선 → 우연히 5수 요약의 Q3와 같은 위치
  //    - recommended(권장, p65): 안정(50%)과 도전(75%) 사이의 중간 단계가 필요해 5수 요약에 없는 65%(상위 35% 몰입선)를 사용
  //    - RawMs는 분위수에서 바로 뽑은 소수점 원시값이며, buildFocusDurationRecommendations()에서
  //      5분 단위 반올림 + 최소 10분 하한 + 단계 간 최소 5분 간격으로 다듬어 최종 선택지를 만든다.
  const conservativeRawMs: number | null = statsUtils.computeQuantile(
    sortedValidRunDurationsMs,
    FOCUS_RECOMMENDATION_CONSERVATIVE_QUANTILE,
  );
  const recommendedRawMs: number | null = statsUtils.computeQuantile(
    sortedValidRunDurationsMs,
    FOCUS_RECOMMENDATION_RECOMMENDED_QUANTILE,
  );
  const challengeRawMs: number | null = statsUtils.computeQuantile(
    sortedValidRunDurationsMs,
    FOCUS_RECOMMENDATION_CHALLENGE_QUANTILE,
  );
  const recommendations: FocusDurationRecommendations | null =
    buildFocusDurationRecommendations({
      conservativeRawMs,
      recommendedRawMs,
      challengeRawMs,
    });

  return {
    validRunCount,
    excludedShortRunCount,
    minFocusRunMs,
    q1FocusRunMs,
    meanFocusRunMs,
    q3FocusRunMs,
    maxFocusRunMs,
    medianFocusRunMs,
    iqrFocusRunMs,
    distributionBins,
    sortedValidRunDurationsMs,
    recommendations,
  };
}

/**
 * 키별로 그룹핑된 Focus Run 맵의 모든 키에 analyzePomoFocusRuns를 일괄 적용한다.
 */
export function analyzeGroupedPomoFocusRuns<TKey extends string>(
  grouped: GroupedPomoFocusRuns<TKey>,
): GroupedPomoFocusRunAnalysis<TKey> {
  const keys: TKey[] = Object.keys(grouped) as TKey[];

  return keys.reduce(
    (
      acc: GroupedPomoFocusRunAnalysis<TKey>,
      key: TKey,
    ): GroupedPomoFocusRunAnalysis<TKey> => {
      acc[key] = analyzePomoFocusRuns(grouped[key]);
      return acc;
    },
    {} as GroupedPomoFocusRunAnalysis<TKey>,
  );
}

/**
 * 유효 Focus Run 길이(ms) 배열을 10분 단위 고정 히스토그램 버킷(`FocusRunDistributionBin[]`)으로 집계한다.
 * - 시간을 10분씩 쪼개거나 누적하는 것이 아니라, 각 집중 기록 1건이 속하는 구간 바구니(1-10m, 10-20m, ..., 60m+)에
 *   배타적으로(이상 ~ 미만) 분류해 건수(`count`)와 전체 대비 비중(`ratio`)을 센다.
 * - 예: 14.8분 집중 → `10-20m` +1, 26.2분 집중 → `20-30m` +1, 77.3분 집중 → `60m+` +1 (모든 버킷 count 합 = totalCount).
 */
function buildFocusRunDistributionBins(
  sortedDurationsMs: readonly number[],
): FocusRunDistributionBin[] {
  const totalCount: number = sortedDurationsMs.length;
  if (totalCount === 0) {
    return [];
  }

  return FOCUS_RUN_DISTRIBUTION_BIN_SPECS.map(
    (spec: FocusRunBinSpec): FocusRunDistributionBin => {
      let count = 0;
      for (const durationMs of sortedDurationsMs) {
        const meetsLower: boolean = durationMs >= spec.minInclusiveMs;
        const meetsUpper: boolean =
          spec.maxExclusiveMs === null || durationMs < spec.maxExclusiveMs;
        if (meetsLower && meetsUpper) {
          count += 1;
        }
      }

      return {
        label: spec.label,
        minInclusiveMs: spec.minInclusiveMs,
        maxExclusiveMs: spec.maxExclusiveMs,
        count,
        ratio: count / totalCount,
      };
    },
  );
}

/** 원시 시간(ms)을 5분 단위(`FOCUS_DURATION_SNAP_STEP_MS`)로 반올림 스냅한다. */
function snapToFiveMinutes(durationMs: number): number {
  return (
    Math.round(durationMs / FOCUS_DURATION_SNAP_STEP_MS) *
    FOCUS_DURATION_SNAP_STEP_MS
  );
}

/** nullable durationMs가 유한한 양수(> 0)인지 판별하는 타입 가드 */
function isValidPositiveDurationMs(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0;
}

/**
 * durationMs가 유한한 양수(> 0)인 Focus Run만 남기는 방어 필터
 * (0ms/NaN 입력이 excludedShortRunCount나 중앙값 계산에 섞이는 것을 방지한다.)
 */
function isPositiveFocusRun(run: PomoFocusRun): boolean {
  return Number.isFinite(run.durationMs) && run.durationMs > 0;
}
