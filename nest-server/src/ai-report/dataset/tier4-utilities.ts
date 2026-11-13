/**
 * ============================================================================
 * [Tier 4: Primitive Math & Time Utilities]
 * 시간 변환, 기초 통계(분위수/비율/분포), 버킷 집계 등 부작용 없는 순수 유틸리티
 * ============================================================================
 */

import {
  KST,
  TIME_SLOTS,
  TimeSlotName,
  Bucket,
  DescribedBucket,
  RatioResult,
  ShareResult,
  ReportPeriodMetadata,
  DistributionStats,
  ConcentrationStats,
} from './types';

/**
 * 타임스탬프(ms)를 KST 기준 YYYY-MM-DD 문자열로 변환합니다.
 */
export function localDate(ms: number): string {
  return new Date(ms + KST).toISOString().slice(0, 10);
}

/**
 * 타임스탬프(ms)를 KST 기준 ISO 문자열(+09:00)로 변환합니다.
 */
export function localTimestamp(ms: number): string {
  return new Date(ms + KST).toISOString().replace('Z', '+09:00');
}

/**
 * 기간(start, end)의 메타데이터(UTC 및 KST 시작/종료 시점)를 생성합니다.
 */
export function reportPeriod(start: number, end: number): ReportPeriodMetadata {
  return {
    start: new Date(start).toISOString(),
    endExclusive: new Date(end).toISOString(),
    timezone: 'Asia/Seoul',
    startLocal: localTimestamp(start),
    endExclusiveLocal: localTimestamp(end),
    startDateKst: localDate(start),
    endDateInclusiveKst: localDate(end - 1),
  };
}

/**
 * 타임스탬프(ms)가 속한 하루 5개 시간대 슬롯(earlyMorning ~ night) 중 하나를 판정합니다.
 */
export function slotOf(ms: number): TimeSlotName {
  const h = new Date(ms + KST).getUTCHours();
  return TIME_SLOTS.find((s) =>
    s.startHour < s.endHour
      ? h >= s.startHour && h < s.endHour
      : h >= s.startHour || h < s.endHour,
  )!.slot;
}

/**
 * 밀리초(ms)를 초(second) 단위로 변환합니다.
 */
export function seconds(ms: number): number {
  return ms / 1000;
}

/**
 * 선형 보간 기반 분위수(Quantile) 계산 함수 (endpoints 포함 rank (n - 1) * p)
 */
export function quantile(values: readonly number[], p: number): number | null {
  if (p < 0 || p > 1 || !Number.isFinite(p))
    throw new Error('Invalid quantile probability');
  if (values.some((v) => !Number.isFinite(v)))
    throw new Error('Non-finite observation');
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (sorted.length - 1) * p,
    lower = Math.floor(rank);
  return (
    sorted[lower] + (sorted[Math.ceil(rank)] - sorted[lower]) * (rank - lower)
  );
}

/**
 * 중간값(Median) 계산 함수
 */
export function median(values: number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return n
    ? (sorted[Math.floor(n / 2)] + sorted[Math.floor((n - 1) / 2)]) / 2
    : null;
}

/**
 * 분자/분모 비율 계산 및 value 산출
 */
export function ratio(numerator: number, denominator: number): RatioResult {
  return {
    numerator,
    denominator,
    value: denominator ? numerator / denominator : null,
  };
}

/**
 * 점유율(Share) 지표 계산 (소수점 4자리 반올림)
 */
export function share(
  numerator: number,
  denominator: number | null,
): ShareResult {
  return {
    numeratorSeconds: numerator,
    denominatorSeconds: denominator,
    value:
      denominator !== null && denominator > 0
        ? Number((numerator / denominator).toFixed(4))
        : null,
  };
}

/**
 * 수치 관측치 배열에 대한 요약 통계량(평균, 중위수, P25, P75, P90, IQR, Min, Max)을 산출합니다.
 */
export function distribution(
  values: number[],
  unavailable = 0,
): DistributionStats {
  const usable = values.length > 0 && unavailable === 0;
  const q25 = usable ? quantile(values, 0.25) : null,
    q75 = usable ? quantile(values, 0.75) : null;
  return {
    sampleCount: values.length,
    unavailableCount: unavailable,
    populationCount: values.length + unavailable,
    meanSeconds: usable
      ? Math.round(values.reduce((a, b) => a + b, 0) / values.length)
      : null,
    medianSeconds: usable ? Math.round(quantile(values, 0.5)!) : null,
    p25Seconds: q25 !== null ? Math.round(q25) : null,
    p75Seconds: q75 !== null ? Math.round(q75) : null,
    p90Seconds: usable ? Math.round(quantile(values, 0.9)!) : null,
    iqrSeconds: usable ? Math.round(q75! - q25!) : null,
    minSeconds: usable ? Math.min(...values) : null,
    maxSeconds: usable ? Math.max(...values) : null,
  };
}

/**
 * 특정 항목들의 집중도(Top-1, Top-3 점유율)를 산출합니다.
 */
export function concentration<T extends { ref: string; seconds: number }>(
  items: T[],
  unavailable = 0,
): ConcentrationStats<T> {
  const sorted = [...items].sort(
    (a, b) => b.seconds - a.seconds || a.ref.localeCompare(b.ref),
  );
  const total = unavailable
    ? null
    : sorted.reduce((sum, x) => sum + x.seconds, 0);
  const top = (k: number): ConcentrationStats<T>['top1'] => {
    const selected = sorted.slice(0, k);
    return {
      requestedCount: k,
      selectedCount: selected.length,
      items: selected,
      ...share(
        selected.reduce((sum, x) => sum + x.seconds, 0),
        total,
      ),
    };
  };
  return {
    rankingComplete: unavailable === 0,
    populationCount: items.length + unavailable,
    observedCount: items.length,
    unavailableCount: unavailable,
    top1: top(1),
    top3: top(3),
  };
}

/**
 * 빈 Bucket 객체 생성 팩토리
 */
export function bucket(): Bucket {
  return {
    focusSeconds: 0,
    pauseSeconds: 0,
    startedSessions: 0,
    earlyEndedSessions: 0,
    sessionRefs: [],
    dates: [],
    pauseEpisodes: 0,
    taskSwitches: 0,
    focusRunsSeconds: [],
    activitySeconds: Object.create(null),
    firstRecordedAt: null,
    lastRecordedAt: null,
  };
}

/**
 * Bucket 통계 요약 (관측 세션 수, 관측 일수, 시간당 일시정지 빈도, 몰입 런 중위수/최대값)
 */
export function describe<T extends Bucket>(b: T): DescribedBucket<T> {
  return {
    ...b,
    observedSessions: b.sessionRefs.length,
    observedDays: b.dates.length,
    pauseEpisodesPerFocusHour: ratio(b.pauseEpisodes, b.focusSeconds / 3600),
    medianFocusRunSeconds: median(b.focusRunsSeconds),
    longestFocusRunSeconds: b.focusRunsSeconds.length
      ? Math.max(...b.focusRunsSeconds)
      : null,
  };
}

/**
 * 배열 내 중복 없는 요소 push 헬퍼
 */
export function uniquePush(xs: string[], x: string): void {
  if (!xs.includes(x)) xs.push(x);
}
