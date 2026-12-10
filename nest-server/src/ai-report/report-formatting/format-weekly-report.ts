/**
 * [Role / Layer]
 * - Stage 3 weekly AI report formatter & pipeline connector.
 * - Combines Stage 1 (`session-analysis/`) 4 metrics (total + byTimePeriod + byDayOfWeek) and Stage 2
 *   (`reason-categorization/`, total only), converting `ms` → minutes and `0–1` ratios → percentages (1 decimal place)
 *   into the shared `WeeklyReportPayload` contract (`./types`) consumed by Stage 4 LLM and the frontend.
 *
 * [Call Flow & Execution Hierarchy]
 * AiReportService.getWeeklyReport()  (ai-report.service.ts)
 *   └─▶ buildWeeklyReportPayload({ startDate, endDate, range, sessions, reasonClassifierExecutor })
 *         ├─ 1) Stage 1 extraction & analysis [session-analysis/]
 *         │      ├─ slices    → focusEfficiency (total / byTimePeriod / byDayOfWeek) + pause (total / byTimePeriod / byDayOfWeek)
 *         │      ├─ sessions  → completion (total / byTimePeriod / byDayOfWeek)
 *         │      └─ focusRuns → focusRun (total / byTimePeriod / byDayOfWeek)
 *         ├─ 2) Stage 2 reason categorization [reason-categorization/] (total only; 0 LLM calls when empty)
 *         │      └─▶ categorizeWeeklyReasons({ pauseAnalysis, completionAnalysis }, executor)
 *         └─ 3) Unit formatting (ms → min, 0–1 → %, 1 decimal) & assemble `WeeklyReportPayload`
 */
import { categorizeWeeklyReasons } from '../reason-categorization/categorize-reasons';
import type {
  CategorizedEarlyEndReasonStat,
  CategorizedPauseReasonStat,
  EarlyEndReasonCategorizationResult,
  PauseReasonCategorizationResult,
  WeeklyReasonCategorizationResult,
} from '../reason-categorization/types';
import type { DbTimerSession } from '../report-payload.types';
import * as sessionAnalysis from '../session-analysis';
import type {
  DayOfWeekKst,
  EarlyEndReasonStat,
  FocusRunDistributionBin,
  PauseReasonStat,
  PomoCategoryStat,
  PomoCompletionAnalysis,
  PomoFocusRun,
  PomoFocusRunAnalysis,
  PomoPauseAnalysis,
  PomoSessionAnalysis,
  PomoTaskStat,
  PomoTimeSlice,
  PomoWorkBreakdownAnalysis,
  TimePeriodBucket,
} from '../session-analysis';
import type {
  BuildWeeklyReportPayloadParams,
  FormattedCategorizedEarlyEndReason,
  FormattedCategorizedPauseReason,
  FormattedCategoryFocusStat,
  FormattedCompletionMetrics,
  FormattedEarlyEndReasonCategorization,
  FormattedFocusDurationRecommendations,
  FormattedFocusEfficiency,
  FormattedFocusRunDistributionBin,
  FormattedFocusRunMetrics,
  FormattedPauseMetrics,
  FormattedPauseReasonCategorization,
  FormattedRawEarlyEndReason,
  FormattedRawPauseReason,
  FormattedTaskFocusStat,
  FormattedWorkBreakdown,
  GroupedMetricSection,
  WeeklyReportPayload,
} from './types';

const MS_PER_MINUTE = 60_000;
const MAX_FORMATTED_TASKS = 15;

/**
 * 0단계 DB 세션 묶음을 받아 1단계 통계 분석 + 2단계 사유 카테고리화(`total` 전용) + 3단계 단위 포맷팅을 수행한다.
 * - 주간 pomo 세션이 0건이면 LLM 호출 없이 `hasData: false` 정상 응답을 반환한다.
 */
// [x]
export async function buildWeeklyReportPayload({
  startDate,
  endDate,
  range,
  sessions,
  reasonClassifierExecutor,
}: BuildWeeklyReportPayloadParams): Promise<WeeklyReportPayload> {
  const scopedInput: sessionAnalysis.ScopedSessionsInput = { sessions, range };

  //#region Step 1 - 시간 조각(지표 1·2A), 세션(지표 2B), 무중단 집중 구간(지표 4) 추출
  const slices: PomoTimeSlice[] =
    sessionAnalysis.extractPomoSlicesInRange(scopedInput);
  const slicesByTimePeriod =
    sessionAnalysis.groupPomoSlicesByTimePeriod(slices);
  const slicesByDayOfWeek = sessionAnalysis.groupPomoSlicesByDayOfWeek(slices);

  const pomoSessions: DbTimerSession[] =
    sessionAnalysis.extractPomoSessionsInRange(scopedInput);
  const sessionsByTimePeriod =
    sessionAnalysis.groupPomoSessionsByTimePeriod(pomoSessions);
  const sessionsByDayOfWeek =
    sessionAnalysis.groupPomoSessionsByDayOfWeek(pomoSessions);

  const focusRuns: PomoFocusRun[] =
    sessionAnalysis.extractPomoFocusRunsInRange(scopedInput);
  const runsByTimePeriod =
    sessionAnalysis.groupPomoFocusRunsByTimePeriod(focusRuns);
  const runsByDayOfWeek =
    sessionAnalysis.groupPomoFocusRunsByDayOfWeek(focusRuns);

  // 1단계 지표 계산 (total + 시간대별 + 요일별)
  const totalEfficiency: PomoSessionAnalysis =
    sessionAnalysis.analyzePomoSlices(slices);
  const efficiencyByTimePeriod =
    sessionAnalysis.analyzeGroupedPomoSlices(slicesByTimePeriod);
  const efficiencyByDayOfWeek =
    sessionAnalysis.analyzeGroupedPomoSlices(slicesByDayOfWeek);

  const totalPause: PomoPauseAnalysis =
    sessionAnalysis.analyzePomoPauses(slices);
  const pauseByTimePeriod =
    sessionAnalysis.analyzeGroupedPomoPauses(slicesByTimePeriod);
  const pauseByDayOfWeek =
    sessionAnalysis.analyzeGroupedPomoPauses(slicesByDayOfWeek);

  const totalCompletion: PomoCompletionAnalysis =
    sessionAnalysis.analyzePomoCompletions(pomoSessions);
  const completionByTimePeriod =
    sessionAnalysis.analyzeGroupedPomoCompletions(sessionsByTimePeriod);
  const completionByDayOfWeek =
    sessionAnalysis.analyzeGroupedPomoCompletions(sessionsByDayOfWeek);

  const totalFocusRun: PomoFocusRunAnalysis =
    sessionAnalysis.analyzePomoFocusRuns(focusRuns);
  const focusRunByTimePeriod =
    sessionAnalysis.analyzeGroupedPomoFocusRuns(runsByTimePeriod);
  const focusRunByDayOfWeek =
    sessionAnalysis.analyzeGroupedPomoFocusRuns(runsByDayOfWeek);

  const workBreakdown: PomoWorkBreakdownAnalysis =
    sessionAnalysis.analyzePomoWorkBreakdown(slices);

  const hasData: boolean =
    totalEfficiency.sessionCount > 0 ||
    totalCompletion.totalPomoSessionCount > 0;
  //#endregion

  //#region Step 2 - 사유 카테고리화 (`total` 전용; 고유 사유 0건이면 내부에서 LLM 호출 0회 스킵)
  const categorization: WeeklyReasonCategorizationResult =
    await categorizeWeeklyReasons(
      {
        pauseAnalysis: totalPause,
        completionAnalysis: totalCompletion,
      },
      reasonClassifierExecutor,
    );
  //#endregion

  //#region Step 3 - 단위 포맷팅(ms → min, 0~1 → %, 소수점 1자리) 및 최종 조립
  const focusEfficiencySection: GroupedMetricSection<FormattedFocusEfficiency> =
    formatGroupedSection({
      total: totalEfficiency,
      byTimePeriod: efficiencyByTimePeriod,
      byDayOfWeek: efficiencyByDayOfWeek,
      formatter: formatFocusEfficiency,
    });
  const pauseSection: GroupedMetricSection<FormattedPauseMetrics> =
    formatGroupedSection({
      total: totalPause,
      byTimePeriod: pauseByTimePeriod,
      byDayOfWeek: pauseByDayOfWeek,
      formatter: formatPauseMetrics,
    });
  const completionSection: GroupedMetricSection<FormattedCompletionMetrics> =
    formatGroupedSection({
      total: totalCompletion,
      byTimePeriod: completionByTimePeriod,
      byDayOfWeek: completionByDayOfWeek,
      formatter: formatCompletionMetrics,
    });
  const focusRunSection: GroupedMetricSection<FormattedFocusRunMetrics> =
    formatGroupedSection({
      total: totalFocusRun,
      byTimePeriod: focusRunByTimePeriod,
      byDayOfWeek: focusRunByDayOfWeek,
      formatter: formatFocusRunMetrics,
    });
  //#endregion

  return {
    period: {
      startDate,
      endDate,
      timezone: 'Asia/Seoul',
    },
    hasData,
    hasAnyReasonFallback: categorization.hasAnyFallback,
    focusEfficiency: focusEfficiencySection,
    pause: {
      ...pauseSection,
      reasons: formatPauseReasonCategorization(categorization.pause.total),
    },
    completion: {
      ...completionSection,
      earlyEndReasons: formatEarlyEndReasonCategorization(
        categorization.earlyEnd.total,
      ),
    },
    focusRun: {
      ...focusRunSection,
      distributionBins: totalFocusRun.distributionBins.map(
        formatFocusRunDistributionBin,
      ),
      sortedRunMinutes: totalFocusRun.sortedValidRunDurationsMs.map(msToMinutes),
    },
    workBreakdown: formatWorkBreakdown(workBreakdown),
  };
}

interface FormatGroupedSectionParams<TIn, TOut> {
  total: TIn;
  byTimePeriod: Record<TimePeriodBucket, TIn>;
  byDayOfWeek: Record<DayOfWeekKst, TIn>;
  formatter: (value: TIn) => TOut;
}

/** total · 시간대별 · 요일별 3종 스코프에 동일한 포맷 함수를 일괄 적용한다. */
// [x]
function formatGroupedSection<TIn, TOut>({
  total,
  byTimePeriod,
  byDayOfWeek,
  formatter,
}: FormatGroupedSectionParams<TIn, TOut>): GroupedMetricSection<TOut> {
  return {
    total: formatter(total),
    byTimePeriod: mapRecordValues(byTimePeriod, formatter),
    byDayOfWeek: mapRecordValues(byDayOfWeek, formatter),
  };
}

/** 지표 1(`PomoSessionAnalysis`)을 분·퍼센트 단위로 포맷한다. */
// [x]
function formatFocusEfficiency(
  analysis: PomoSessionAnalysis,
): FormattedFocusEfficiency {
  return {
    sessionCount: analysis.sessionCount,
    totalSessionMinutes: msToMinutes(analysis.totalSessionDurationMs),
    totalFocusMinutes: msToMinutes(analysis.totalFocusDurationMs),
    totalPauseMinutes: msToMinutes(analysis.totalPauseDurationMs),
    focusRatePercent: ratioToNullablePercent(analysis.focusRatio),
    pauseRatePercent: ratioToNullablePercent(analysis.pauseRatio),
  };
}

/** 지표 2A(`PomoPauseAnalysis`)에서 숫자 지표만 분 단위로 포맷한다(그룹별 사유 원문 제외). */
// [x]
function formatPauseMetrics(
  analysis: PomoPauseAnalysis,
): FormattedPauseMetrics {
  return {
    pauseCount: analysis.pauseCount,
    totalPauseMinutes: msToMinutes(analysis.totalPauseDurationMs),
    avgPauseMinutes: msToNullableMinutes(analysis.avgPauseDurationMs),
    medianPauseMinutes: msToNullableMinutes(analysis.medianPauseDurationMs),
    maxPauseMinutes: msToNullableMinutes(analysis.maxPauseDurationMs),
  };
}

/** 지표 2A 2단계 카테고리화 결과(`PauseReasonCategorizationResult`)를 분·퍼센트 단위로 포맷한다. */
function formatPauseReasonCategorization(
  result: PauseReasonCategorizationResult,
): FormattedPauseReasonCategorization {
  const categories: FormattedCategorizedPauseReason[] = result.stats.map(
    (item: CategorizedPauseReasonStat): FormattedCategorizedPauseReason => ({
      category: item.category,
      count: item.count,
      totalMinutes: msToMinutes(item.totalDurationMs),
      durationSharePercent: ratioToPercent(item.durationRatio),
      sourceReasons: item.rawReasons.map(formatRawPauseReason),
    }),
  );
  const rawStats: FormattedRawPauseReason[] =
    result.rawStats.map(formatRawPauseReason);

  return {
    status: result.status,
    isFallback: result.isFallback,
    errorMessage: result.errorMessage,
    categories,
    rawStats,
  };
}

/** 지표 2A 원문 일시정지 사유 항목(`PauseReasonStat`)을 분·퍼센트로 포맷한다. */
function formatRawPauseReason(stat: PauseReasonStat): FormattedRawPauseReason {
  return {
    reason: stat.reason,
    count: stat.count,
    totalMinutes: msToMinutes(stat.totalDurationMs),
    durationSharePercent: ratioToPercent(stat.durationRatio),
  };
}

/** 지표 2B(`PomoCompletionAnalysis`)에서 숫자 지표만 분·퍼센트로 포맷한다(그룹별 사유 원문 제외). */
// [x]
function formatCompletionMetrics(
  analysis: PomoCompletionAnalysis,
): FormattedCompletionMetrics {
  return {
    totalPomoSessionCount: analysis.totalPomoSessionCount,
    plannedSessionCount: analysis.plannedSessionCount,
    completedOrExceededCount: analysis.completedOrExceededCount,
    shortenedAndCompletedCount: analysis.shortenedAndCompletedCount,
    genuineEarlyEndedCount: analysis.genuineEarlyEndedCount,
    unknownPlanCount: analysis.unknownPlanCount,
    allEarlyEndedCount: analysis.allEarlyEndedCount,
    plannedCompletionRatePercent: ratioToNullablePercent(
      analysis.plannedCompletionRate,
    ),
    shortenedCompletionRatePercent: ratioToNullablePercent(
      analysis.shortenedCompletionRate,
    ),
    genuineEarlyEndRatePercent: ratioToNullablePercent(
      analysis.genuineEarlyEndRate,
    ),
    planMissRatePercent: ratioToNullablePercent(analysis.planMissRate),
    medianFocusMinutes: msToNullableMinutes(analysis.medianFocusDurationMs),
  };
}

/** 지표 2B 2단계 조기종료 카테고리화 결과(`EarlyEndReasonCategorizationResult`)를 퍼센트 단위로 포맷한다. */
function formatEarlyEndReasonCategorization(
  result: EarlyEndReasonCategorizationResult,
): FormattedEarlyEndReasonCategorization {
  const categories: FormattedCategorizedEarlyEndReason[] = result.stats.map(
    (
      item: CategorizedEarlyEndReasonStat,
    ): FormattedCategorizedEarlyEndReason => ({
      category: item.category,
      count: item.count,
      countSharePercent: ratioToPercent(item.countRatio),
      sourceReasons: item.rawReasons.map(formatRawEarlyEndReason),
    }),
  );
  const rawStats: FormattedRawEarlyEndReason[] = result.rawStats.map(
    formatRawEarlyEndReason,
  );

  return {
    status: result.status,
    isFallback: result.isFallback,
    errorMessage: result.errorMessage,
    categories,
    rawStats,
  };
}

/** 지표 2B 원문 조기종료 사유 항목(`EarlyEndReasonStat`)을 퍼센트로 포맷한다. */
function formatRawEarlyEndReason(
  stat: EarlyEndReasonStat,
): FormattedRawEarlyEndReason {
  return {
    reason: stat.reason,
    count: stat.count,
    countSharePercent: ratioToPercent(stat.countRatio),
  };
}

/** 지표 4(`PomoFocusRunAnalysis`)의 5수 요약·평균·IQR 및 3단계 추천 집중시간을 분 단위로 포맷한다. */
function formatFocusRunMetrics(
  analysis: PomoFocusRunAnalysis,
): FormattedFocusRunMetrics {
  const recommendations: FormattedFocusDurationRecommendations | null =
    analysis.recommendations !== null
      ? {
          conservativeMinutes: msToMinutes(
            analysis.recommendations.conservativeMs,
          ),
          recommendedMinutes: msToMinutes(
            analysis.recommendations.recommendedMs,
          ),
          challengeMinutes: msToMinutes(analysis.recommendations.challengeMs),
        }
      : null;

  return {
    validRunCount: analysis.validRunCount,
    excludedShortRunCount: analysis.excludedShortRunCount,
    minFocusRunMinutes: msToNullableMinutes(analysis.minFocusRunMs),
    q1FocusRunMinutes: msToNullableMinutes(analysis.q1FocusRunMs),
    medianFocusRunMinutes: msToNullableMinutes(analysis.medianFocusRunMs),
    meanFocusRunMinutes: msToNullableMinutes(analysis.meanFocusRunMs),
    q3FocusRunMinutes: msToNullableMinutes(analysis.q3FocusRunMs),
    maxFocusRunMinutes: msToNullableMinutes(analysis.maxFocusRunMs),
    iqrFocusRunMinutes: msToNullableMinutes(analysis.iqrFocusRunMs),
    recommendations,
  };
}

/** 지표 4 10분 단위 분포 버킷(`FocusRunDistributionBin`)을 퍼센트로 포맷한다. */
function formatFocusRunDistributionBin(
  bin: FocusRunDistributionBin,
): FormattedFocusRunDistributionBin {
  return {
    label: bin.label,
    count: bin.count,
    sharePercent: ratioToPercent(bin.ratio),
  };
}

/** 카테고리 및 주요 태스크 분포(`PomoWorkBreakdownAnalysis`)를 분·퍼센트로 포맷하고 태스크는 상위 15개로 제한한다. */
function formatWorkBreakdown(
  analysis: PomoWorkBreakdownAnalysis,
): FormattedWorkBreakdown {
  const categories: FormattedCategoryFocusStat[] = analysis.categories.map(
    (item: PomoCategoryStat): FormattedCategoryFocusStat => ({
      categoryName: item.categoryName,
      sessionCount: item.sessionCount,
      totalSessionMinutes: msToMinutes(item.totalSessionDurationMs),
      totalFocusMinutes: msToMinutes(item.totalFocusDurationMs),
      totalPauseMinutes: msToMinutes(item.totalPauseDurationMs),
      focusSharePercent: ratioToPercent(item.focusShareRatio),
      focusRatePercent: ratioToNullablePercent(item.focusRatio),
      pauseCount: item.pauseCount,
    }),
  );

  const tasks: FormattedTaskFocusStat[] = analysis.tasks
    .slice(0, MAX_FORMATTED_TASKS)
    .map(
      (item: PomoTaskStat): FormattedTaskFocusStat => ({
        taskId: item.taskId,
        taskContent: item.taskContent,
        categoryName: item.categoryName,
        sessionCount: item.sessionCount,
        totalSessionMinutes: msToMinutes(item.totalSessionDurationMs),
        totalFocusMinutes: msToMinutes(item.totalFocusDurationMs),
        totalPauseMinutes: msToMinutes(item.totalPauseDurationMs),
        focusSharePercent: ratioToPercent(item.focusShareRatio),
        focusRatePercent: ratioToNullablePercent(item.focusRatio),
        pauseCount: item.pauseCount,
      }),
    );

  return {
    categories,
    tasks,
    totalTaskCount: analysis.tasks.length,
  };
}

/** Record의 모든 키를 유지한 채 값만 변환 함수로 매핑한다. */
function mapRecordValues<TKey extends string, TIn, TOut>(
  record: Record<TKey, TIn>,
  mapper: (value: TIn) => TOut,
): Record<TKey, TOut> {
  const keys: TKey[] = Object.keys(record) as TKey[];
  const mapped: Partial<Record<TKey, TOut>> = {};

  for (const key of keys) {
    mapped[key] = mapper(record[key]);
  }

  return mapped as Record<TKey, TOut>;
}

/** ms를 소수점 1자리 분(min)으로 변환한다. */
function msToMinutes(ms: number): number {
  return roundToOneDecimal(ms / MS_PER_MINUTE);
}

/** nullable ms를 소수점 1자리 분(min) 또는 null로 변환한다. */
function msToNullableMinutes(ms: number | null): number | null {
  if (ms === null) {
    return null;
  }
  return msToMinutes(ms);
}

/** 0~1 비율을 소수점 1자리 퍼센트(%)로 변환한다. */
function ratioToPercent(ratio: number): number {
  return roundToOneDecimal(ratio * 100);
}

/** nullable 0~1 비율을 소수점 1자리 퍼센트(%) 또는 null로 변환한다. */
function ratioToNullablePercent(ratio: number | null): number | null {
  if (ratio === null) {
    return null;
  }
  return ratioToPercent(ratio);
}

/** 부동소수점 오차와 `-0`을 정리해 소수점 1자리로 반올림한다. */
function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10 || 0;
}
