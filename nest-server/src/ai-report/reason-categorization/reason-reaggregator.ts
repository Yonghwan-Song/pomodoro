/**
 * [역할 / 계층]
 * - 2단계 사유 카테고리화의 "결정론적 재합산 레이어" (100% 순수 TS, 1ms 오차 없는 산수 전담).
 * - LLM이 `total`에서 만든 단일 `Map<ReasonText, CategoryLabel>`를 전체 및 선택적 그룹 스코프에 적용해
 *   `count`·`totalDurationMs`·`ratio`를 재계산하고 원문(`rawReasons`)을 보존한다.
 *
 * [호출 구도 & 분기 흐름]
 * categorizeWeeklyReasons()  (categorize-reasons.ts)
 *   ├─ [Pause 경로]
 *   │   buildGroupedPauseCategorization() → buildPauseCategorizationResult(source, outcome)
 *   │     ├─ outcome.status === 'fallback_raw'            → { isFallback: true, stats: [], rawStats } (억지 '기타 100%' 방지)
 *   │     └─ outcome.status === 'categorized' | 'skipped_empty'
 *   │          └─▶ reaggregatePauseReasonStats(rawStats, totalPauseDurationMs, reasonToCategoryMap)
 *   │                ├─ resolveCategoryKey()            // null → null(미기입), 누락 → '기타'
 *   │                └─ compareCategorizedPauseStat()   // totalDurationMs↓ → count↓ → label↑(null 마지막)
 *   └─ [EarlyEnd 경로 (genuineEarlyEnded 전용)]
 *       buildGroupedEarlyEndCategorization() → buildEarlyEndCategorizationResult(source, outcome)
 *         ├─ outcome.status === 'fallback_raw'        → { isFallback: true, stats: [], rawStats }
 *         └─ outcome.status === 'categorized' | 'skipped_empty'
 *              └─▶ reaggregateEarlyEndReasonStats(rawStats, genuineEarlyEndedCount, reasonToCategoryMap)
 *                    ├─ resolveCategoryKey()          // null → null(미기입), 누락 → '기타'
 *                    └─ compareCategorizedEarlyEndStat() // count↓ → label↑(null 마지막)
 */
import type { EarlyEndReasonStat, PauseReasonStat } from '../session-analysis';
import {
  FALLBACK_OTHER_CATEGORY_LABEL,
  type CategorizedEarlyEndReasonStat,
  type CategorizedPauseReasonStat,
  type CategoryLabel,
  type EarlyEndReasonCategorizationResult,
  type EarlyEndReasonSource,
  type GroupedEarlyEndReasonCategorization,
  type GroupedEarlyEndReasonSource,
  type GroupedPauseReasonCategorization,
  type GroupedPauseReasonSource,
  type PauseReasonCategorizationResult,
  type PauseReasonSource,
  type ReasonClassificationOutcome,
  type ReasonText,
} from './types';

/**
 * 지표 2A 원문 사유 집계(`PauseReasonStat[]`)를 매핑표(`reasonToCategoryMap`)에 따라
 * 카테고리별로 1ms 오차 없이 재합산한다.
 * - `reason === null` (미기입)은 LLM 매핑표를 조회하지 않고 `category: null` 버킷으로 분리한다.
 * - 매핑표에 누락된 비어있지 않은 사유는 `FALLBACK_OTHER_CATEGORY_LABEL`('기타')로 보정해 100% 합계 불변식을 지킨다.
 */
export function reaggregatePauseReasonStats(
  rawStats: readonly PauseReasonStat[],
  totalPauseDurationMs: number,
  reasonToCategoryMap: ReadonlyMap<ReasonText, CategoryLabel>,
): CategorizedPauseReasonStat[] {
  if (rawStats.length === 0) {
    return [];
  }

  const categoryToBucket: Map<CategoryLabel | null, PauseCategoryAccumulator> =
    new Map<CategoryLabel | null, PauseCategoryAccumulator>();

  rawStats.forEach((rawStat: PauseReasonStat): void => {
    const categoryKey: CategoryLabel | null = resolveCategoryKey(
      rawStat.reason,
      reasonToCategoryMap,
    );
    const existing: PauseCategoryAccumulator | undefined =
      categoryToBucket.get(categoryKey);

    if (existing !== undefined) {
      existing.count += rawStat.count;
      existing.totalDurationMs += rawStat.totalDurationMs;
      existing.rawReasons.push(rawStat);
      return;
    }

    categoryToBucket.set(categoryKey, {
      category: categoryKey,
      count: rawStat.count,
      totalDurationMs: rawStat.totalDurationMs,
      rawReasons: [rawStat],
    });
  });

  return Array.from(categoryToBucket.values())
    .map((acc: PauseCategoryAccumulator): CategorizedPauseReasonStat => ({
      category: acc.category,
      count: acc.count,
      totalDurationMs: acc.totalDurationMs,
      durationRatio:
        totalPauseDurationMs > 0
          ? acc.totalDurationMs / totalPauseDurationMs
          : 0,
      rawReasons: [...acc.rawReasons].sort(comparePauseReasonStat),
    }))
    .sort(compareCategorizedPauseStat);
}

/**
 * 지표 2B 원문 사유 집계(`EarlyEndReasonStat[]`)를 매핑표(`reasonToCategoryMap`)에 따라
 * 카테고리별로 정확히 재합산한다.
 * - `reason === null` (미기입)은 LLM 매핑표를 조회하지 않고 `category: null` 버킷으로 분리한다.
 * - 매핑표 누락 사유는 '기타'로 보정해 `count`·`countRatio` 합계 불변식을 지킨다.
 */
export function reaggregateEarlyEndReasonStats(
  rawStats: readonly EarlyEndReasonStat[],
  totalEarlyEndedCount: number,
  reasonToCategoryMap: ReadonlyMap<ReasonText, CategoryLabel>,
): CategorizedEarlyEndReasonStat[] {
  if (rawStats.length === 0) {
    return [];
  }

  const categoryToBucket: Map<
    CategoryLabel | null,
    EarlyEndCategoryAccumulator
  > = new Map<CategoryLabel | null, EarlyEndCategoryAccumulator>();

  rawStats.forEach((rawStat: EarlyEndReasonStat): void => {
    const categoryKey: CategoryLabel | null = resolveCategoryKey(
      rawStat.reason,
      reasonToCategoryMap,
    );
    const existing: EarlyEndCategoryAccumulator | undefined =
      categoryToBucket.get(categoryKey);

    if (existing !== undefined) {
      existing.count += rawStat.count;
      existing.rawReasons.push(rawStat);
      return;
    }

    categoryToBucket.set(categoryKey, {
      category: categoryKey,
      count: rawStat.count,
      rawReasons: [rawStat],
    });
  });

  return Array.from(categoryToBucket.values())
    .map((acc: EarlyEndCategoryAccumulator): CategorizedEarlyEndReasonStat => ({
      category: acc.category,
      count: acc.count,
      countRatio:
        totalEarlyEndedCount > 0 ? acc.count / totalEarlyEndedCount : 0,
      rawReasons: [...acc.rawReasons].sort(compareEarlyEndReasonStat),
    }))
    .sort(compareCategorizedEarlyEndStat);
}

/**
 * 단일 스코프 일시정지 분석 결과와 LLM 분류 결과를 결합해 최종 2A 카테고리화 결과를 생성한다.
 * - `fallback_raw` 상태일 때는 억지 '기타 100%'를 만들지 않고 `stats: []`와 함께 `rawStats`를 정직하게 반환한다.
 */
export function buildPauseCategorizationResult(
  source: PauseReasonSource,
  outcome: ReasonClassificationOutcome,
): PauseReasonCategorizationResult {
  const rawStats: PauseReasonStat[] = [...source.pauseReasonStats];

  if (outcome.status === 'fallback_raw') {
    return {
      status: outcome.status,
      isFallback: true,
      errorMessage: outcome.errorMessage,
      stats: [],
      rawStats,
    };
  }

  if (outcome.status === 'categorized' || outcome.status === 'skipped_empty') {
    return {
      status: outcome.status,
      isFallback: false,
      errorMessage: outcome.errorMessage,
      stats: reaggregatePauseReasonStats(
        rawStats,
        source.totalPauseDurationMs,
        outcome.reasonToCategoryMap,
      ),
      rawStats,
    };
  }

  return assertUnreachableStatus(outcome.status);
}

/**
 * 단일 스코프 진짜(계획 미달) 조기종료 사유 소스와 LLM 분류 결과를 결합해 최종 2B 카테고리화 결과를 생성한다.
 * - `fallback_raw` 상태일 때는 억지 '기타 100%'를 만들지 않고 `stats: []`와 함께 `rawStats`를 정직하게 반환한다.
 */
export function buildEarlyEndCategorizationResult(
  source: EarlyEndReasonSource,
  outcome: ReasonClassificationOutcome,
): EarlyEndReasonCategorizationResult {
  const rawStats: EarlyEndReasonStat[] = [...source.genuineEarlyEndReasonStats];

  if (outcome.status === 'fallback_raw') {
    return {
      status: outcome.status,
      isFallback: true,
      errorMessage: outcome.errorMessage,
      stats: [],
      rawStats,
    };
  }

  if (outcome.status === 'categorized' || outcome.status === 'skipped_empty') {
    return {
      status: outcome.status,
      isFallback: false,
      errorMessage: outcome.errorMessage,
      stats: reaggregateEarlyEndReasonStats(
        rawStats,
        source.genuineEarlyEndedCount,
        outcome.reasonToCategoryMap,
      ),
      rawStats,
    };
  }

  return assertUnreachableStatus(outcome.status);
}

/**
 * 그룹별 일시정지 사유 소스 맵의 모든 키에 `total`에서 생성한 단일 매핑표를 일괄 적용한다.
 * - 전제: `grouped`는 `total`의 분할(부분집합)이며, 혹시 불일치 사유가 있어도 `'기타'`로 안전 보정된다.
 */
export function buildGroupedPauseCategorization<TKey extends string>(
  grouped: GroupedPauseReasonSource<TKey>,
  outcome: ReasonClassificationOutcome,
): GroupedPauseReasonCategorization<TKey> {
  const keys: TKey[] = Object.keys(grouped) as TKey[];

  return keys.reduce(
    (
      acc: GroupedPauseReasonCategorization<TKey>,
      key: TKey,
    ): GroupedPauseReasonCategorization<TKey> => {
      acc[key] = buildPauseCategorizationResult(grouped[key], outcome);
      return acc;
    },
    {} as GroupedPauseReasonCategorization<TKey>,
  );
}

/**
 * 그룹별 진짜(계획 미달) 조기종료 사유 소스 맵의 모든 키에 `total`에서 생성한 단일 매핑표를 일괄 적용한다.
 * - 전제: `grouped`는 `total`의 분할(부분집합)이며, 혹시 불일치 사유가 있어도 `'기타'`로 안전 보정된다.
 */
export function buildGroupedEarlyEndCategorization<TKey extends string>(
  grouped: GroupedEarlyEndReasonSource<TKey>,
  outcome: ReasonClassificationOutcome,
): GroupedEarlyEndReasonCategorization<TKey> {
  const keys: TKey[] = Object.keys(grouped) as TKey[];

  return keys.reduce(
    (
      acc: GroupedEarlyEndReasonCategorization<TKey>,
      key: TKey,
    ): GroupedEarlyEndReasonCategorization<TKey> => {
      acc[key] = buildEarlyEndCategorizationResult(grouped[key], outcome);
      return acc;
    },
    {} as GroupedEarlyEndReasonCategorization<TKey>,
  );
}

interface PauseCategoryAccumulator {
  category: CategoryLabel | null;
  count: number;
  totalDurationMs: number;
  rawReasons: PauseReasonStat[];
}

interface EarlyEndCategoryAccumulator {
  category: CategoryLabel | null;
  count: number;
  rawReasons: EarlyEndReasonStat[];
}

/**
 * 원문 사유를 카테고리 키로 변환한다 (`null`/공백 → `null`, 매핑 누락 → '기타').
 */
function resolveCategoryKey(
  reason: ReasonText | null,
  reasonToCategoryMap: ReadonlyMap<ReasonText, CategoryLabel>,
): CategoryLabel | null {
  if (reason === null) {
    return null;
  }
  const normalized: ReasonText = reason.trim();
  if (normalized.length === 0) {
    return null;
  }
  const mapped: CategoryLabel | undefined = reasonToCategoryMap.get(normalized);
  if (mapped === undefined) {
    return FALLBACK_OTHER_CATEGORY_LABEL;
  }
  const trimmedLabel: CategoryLabel = mapped.trim();
  return trimmedLabel.length > 0 ? trimmedLabel : FALLBACK_OTHER_CATEGORY_LABEL;
}

/** 카테고리별 일시정지 집계 정렬자 (총 시간 내림차순 → 건수 내림차순 → 라벨 오름차순, null 마지막) */
function compareCategorizedPauseStat(
  a: CategorizedPauseReasonStat,
  b: CategorizedPauseReasonStat,
): number {
  if (b.totalDurationMs !== a.totalDurationMs) {
    return b.totalDurationMs - a.totalDurationMs;
  }
  if (b.count !== a.count) {
    return b.count - a.count;
  }
  return compareNullableLabel(a.category, b.category);
}

/** 카테고리 내부 원문 일시정지 항목 정렬자 (1단계와 동일 순서 유지) */
function comparePauseReasonStat(
  a: PauseReasonStat,
  b: PauseReasonStat,
): number {
  if (b.totalDurationMs !== a.totalDurationMs) {
    return b.totalDurationMs - a.totalDurationMs;
  }
  if (b.count !== a.count) {
    return b.count - a.count;
  }
  return compareNullableLabel(a.reason, b.reason);
}

/** 카테고리별 조기종료 집계 정렬자 (건수 내림차순 → 라벨 오름차순, null 마지막) */
function compareCategorizedEarlyEndStat(
  a: CategorizedEarlyEndReasonStat,
  b: CategorizedEarlyEndReasonStat,
): number {
  if (b.count !== a.count) {
    return b.count - a.count;
  }
  return compareNullableLabel(a.category, b.category);
}

/** 카테고리 내부 원문 조기종료 항목 정렬자 (1단계와 동일 순서 유지) */
function compareEarlyEndReasonStat(
  a: EarlyEndReasonStat,
  b: EarlyEndReasonStat,
): number {
  if (b.count !== a.count) {
    return b.count - a.count;
  }
  return compareNullableLabel(a.reason, b.reason);
}

/** 일반 문자열 오름차순, `null`(미기입)은 마지막으로 배치하는 결정적 비교자 */
function compareNullableLabel(a: string | null, b: string | null): number {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  return a.localeCompare(b);
}

/** 유니온 분기 누락을 컴파일 타임에 감지하기 위한 exhaustive 체크 헬퍼 */
function assertUnreachableStatus(status: never): never {
  throw new Error(`Unhandled categorization status: ${String(status)}`);
}
