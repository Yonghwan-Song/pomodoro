/**
 * [Role / Layer]
 * - Stage 3 (`report-formatting/`) shared type contracts.
 * - Defines the pipeline input (`BuildWeeklyReportPayloadParams`) and the unit-formatted
 *   output payload (`WeeklyReportPayload`, minutes & %) consumed by Stage 4 LLM and the frontend.
 *
 * [Type Hierarchy]
 * Input:
 *   BuildWeeklyReportPayloadParams
 *
 * Output (`WeeklyReportPayload`):
 *   ├─ period: { startDate, endDate, timezone: 'Asia/Seoul' }
 *   ├─ hasData, hasAnyReasonFallback
 *   ├─ focusEfficiency: GroupedMetricSection<FormattedFocusEfficiency>
 *   ├─ pause:           GroupedMetricSection<FormattedPauseMetrics>
 *   │                     & { reasons: FormattedPauseReasonCategorization }
 *   │                         └─ FormattedReasonCategorization<FormattedCategorizedPauseReason, FormattedRawPauseReason>
 *   ├─ completion:      GroupedMetricSection<FormattedCompletionMetrics>
 *   │                     & { earlyEndReasons: FormattedEarlyEndReasonCategorization }
 *   │                         └─ FormattedReasonCategorization<FormattedCategorizedEarlyEndReason, FormattedRawEarlyEndReason>
 *   ├─ focusRun:        GroupedMetricSection<FormattedFocusRunMetrics>
 *   │                     ├─ total / byTimePeriod / byDayOfWeek (5-number summary + mean + IQR + recommendations)
 *   │                     ├─ distributionBins: FormattedFocusRunDistributionBin[]
 *   │                     └─ sortedRunMinutes: number[]
 *   └─ workBreakdown:   FormattedWorkBreakdown (categories + top tasks focus/pause/share/efficiency)
 */
import type {
  CategoryLabel,
  ReasonCategorizationStatus,
  ReasonClassificationExecutor,
} from '../reason-categorization/types';
import type { DbTimerSession } from '../report-payload.types';
import type {
  DayOfWeekKst,
  EpochTimeRange,
  TimePeriodBucket,
} from '../session-analysis';

/** 3단계 파이프라인 입력 계약 */
export interface BuildWeeklyReportPayloadParams {
  startDate: string; // KST YYYY-MM-DD (inclusive)
  endDate: string; // KST YYYY-MM-DD (inclusive)
  range: EpochTimeRange; // 반열린 범위 [startMs, endMs)
  sessions: DbTimerSession[];
  reasonClassifierExecutor: ReasonClassificationExecutor;
}

/** 지표 1 포맷 결과 (단위: 분 / %) */
export interface FormattedFocusEfficiency {
  sessionCount: number;
  totalSessionMinutes: number;
  totalFocusMinutes: number;
  totalPauseMinutes: number;
  focusRatePercent: number | null;
  pauseRatePercent: number | null;
}

/** 지표 2A 숫자 지표 포맷 결과 (그룹별 공용, 사유 원문 제외) */
export interface FormattedPauseMetrics {
  pauseCount: number;
  totalPauseMinutes: number;
  avgPauseMinutes: number | null;
  medianPauseMinutes: number | null;
  maxPauseMinutes: number | null;
}

/** 지표 2A 원문 사유 항목 포맷 결과 */
export interface FormattedRawPauseReason {
  reason: string | null;
  count: number;
  totalMinutes: number;
  durationSharePercent: number;
}

/** 지표 2A 카테고리별 재합산 사유 항목 포맷 결과 */
export interface FormattedCategorizedPauseReason {
  category: CategoryLabel | null;
  count: number;
  totalMinutes: number;
  durationSharePercent: number;
  sourceReasons: FormattedRawPauseReason[];
}

/** 지표 2A/2B 공용 주간 전체(`total`) 사유 카테고리화 포맷 결과 */
export interface FormattedReasonCategorization<TCategory, TRaw> {
  status: ReasonCategorizationStatus;
  isFallback: boolean;
  errorMessage: string | null;
  categories: TCategory[];
  rawStats: TRaw[];
}

/** 지표 2A 주간 전체(`total`) 사유 카테고리화 포맷 결과 */
export type FormattedPauseReasonCategorization = FormattedReasonCategorization<
  FormattedCategorizedPauseReason,
  FormattedRawPauseReason
>;

/** 지표 2B 숫자 지표 포맷 결과 (그룹별 공용, 사유 원문 제외) */
export interface FormattedCompletionMetrics {
  totalPomoSessionCount: number;
  plannedSessionCount: number;
  completedOrExceededCount: number;
  shortenedAndCompletedCount: number;
  genuineEarlyEndedCount: number;
  unknownPlanCount: number;
  allEarlyEndedCount: number;
  plannedCompletionRatePercent: number | null;
  shortenedCompletionRatePercent: number | null;
  genuineEarlyEndRatePercent: number | null;
  planMissRatePercent: number | null;
  medianFocusMinutes: number | null;
}

/** 지표 2B 원문 조기종료 사유 항목 포맷 결과 */
export interface FormattedRawEarlyEndReason {
  reason: string | null;
  count: number;
  countSharePercent: number;
}

/** 지표 2B 카테고리별 재합산 조기종료 사유 항목 포맷 결과 */
export interface FormattedCategorizedEarlyEndReason {
  category: CategoryLabel | null;
  count: number;
  countSharePercent: number;
  sourceReasons: FormattedRawEarlyEndReason[];
}

/** 지표 2B 주간 전체(`total`) 조기종료 사유 카테고리화 포맷 결과 */
export type FormattedEarlyEndReasonCategorization =
  FormattedReasonCategorization<
    FormattedCategorizedEarlyEndReason,
    FormattedRawEarlyEndReason
  >;

/** 지표 4 다음 주 목표 집중시간 3단계 추천 (단위: 분) */
export interface FormattedFocusDurationRecommendations {
  conservativeMinutes: number;
  recommendedMinutes: number;
  challengeMinutes: number;
}

/** 지표 4 무중단 집중 구간 10분 단위 분포 버킷 (단위: 건 / %) */
export interface FormattedFocusRunDistributionBin {
  label: string;
  count: number;
  sharePercent: number;
}

/** 지표 4 무중단 집중 구간(5수 요약·평균·IQR) & 추천 시간 포맷 결과 */
export interface FormattedFocusRunMetrics {
  validRunCount: number;
  excludedShortRunCount: number;
  minFocusRunMinutes: number | null;
  q1FocusRunMinutes: number | null;
  medianFocusRunMinutes: number | null;
  meanFocusRunMinutes: number | null;
  q3FocusRunMinutes: number | null;
  maxFocusRunMinutes: number | null;
  iqrFocusRunMinutes: number | null;
  recommendations: FormattedFocusDurationRecommendations | null;
}

/** 주간 전체(`total`) + 시간대별 + 요일별 공용 섹션 구조 */
export interface GroupedMetricSection<TMetrics> {
  total: TMetrics;
  byTimePeriod: Record<TimePeriodBucket, TMetrics>;
  byDayOfWeek: Record<DayOfWeekKst, TMetrics>;
}

/** 카테고리별 집중 시간·비중·효율 포맷 결과 (단위: 분 / %) */
export interface FormattedCategoryFocusStat {
  categoryName: string | null;
  sessionCount: number;
  totalSessionMinutes: number;
  totalFocusMinutes: number;
  totalPauseMinutes: number;
  focusSharePercent: number;
  focusRatePercent: number | null;
  pauseCount: number;
}

/** 태스크별 집중 시간·비중·효율 포맷 결과 (단위: 분 / %) */
export interface FormattedTaskFocusStat {
  taskId: string | null;
  taskContent: string | null;
  categoryName: string | null;
  sessionCount: number;
  totalSessionMinutes: number;
  totalFocusMinutes: number;
  totalPauseMinutes: number;
  focusSharePercent: number;
  focusRatePercent: number | null;
  pauseCount: number;
}

/** 주간 카테고리 및 주요 태스크별 집중 분포 포맷 결과 */
export interface FormattedWorkBreakdown {
  categories: FormattedCategoryFocusStat[];
  tasks: FormattedTaskFocusStat[];
  totalTaskCount: number;
}

/**
 * 3단계 최종 주간 리포트 페이로드 (4단계 최종 리포트 LLM + FE 공용 계약)
 * - `hasData`: 주간 pomo 세션이 1건 이상 있으면 `true`, 0건이면 `false` (LLM 호출 0회)
 * - `hasAnyReasonFallback`: 2단계 사유 분류 중 하나라도 `fallback_raw`이면 `true` (4단계 스냅샷 영구 캐싱 방지 신호)
 */
export interface WeeklyReportPayload {
  period: {
    startDate: string;
    endDate: string;
    timezone: 'Asia/Seoul';
  };
  hasData: boolean;
  hasAnyReasonFallback: boolean;
  focusEfficiency: GroupedMetricSection<FormattedFocusEfficiency>;
  pause: GroupedMetricSection<FormattedPauseMetrics> & {
    reasons: FormattedPauseReasonCategorization;
  };
  completion: GroupedMetricSection<FormattedCompletionMetrics> & {
    earlyEndReasons: FormattedEarlyEndReasonCategorization;
  };
  focusRun: GroupedMetricSection<FormattedFocusRunMetrics> & {
    distributionBins: FormattedFocusRunDistributionBin[];
    sortedRunMinutes: number[];
  };
  workBreakdown: FormattedWorkBreakdown;
}
