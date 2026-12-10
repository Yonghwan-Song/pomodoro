import { axiosInstance } from '../axios-and-error-handling/axios-instances';
import { RESOURCE, SUB_SET } from '../constants';

/**
 * ============================================================================
 * 📊 Weekly AI Report v2 Contracts (Stage 3 Payload + Stage 4 Markdown Report)
 * ============================================================================
 * Mirrors `nest-server/src/ai-report/report-formatting/types.ts` and
 * `nest-server/src/ai-report/report-generation/types.ts`.
 */

export type TimePeriodBucket = 'morning' | 'afternoon' | 'evening';

export type DayOfWeekKst =
  | 'mon'
  | 'tue'
  | 'wed'
  | 'thu'
  | 'fri'
  | 'sat'
  | 'sun';

export type ReasonCategorizationStatus =
  | 'categorized'
  | 'skipped_empty'
  | 'fallback_raw';

export interface FormattedFocusEfficiency {
  sessionCount: number;
  totalSessionMinutes: number;
  totalFocusMinutes: number;
  totalPauseMinutes: number;
  focusRatePercent: number | null;
  pauseRatePercent: number | null;
}

export interface FormattedPauseMetrics {
  pauseCount: number;
  totalPauseMinutes: number;
  avgPauseMinutes: number | null;
  medianPauseMinutes: number | null;
  maxPauseMinutes: number | null;
}

export interface FormattedRawPauseReason {
  reason: string | null;
  count: number;
  totalMinutes: number;
  durationSharePercent: number;
}

export interface FormattedCategorizedPauseReason {
  category: string | null;
  count: number;
  totalMinutes: number;
  durationSharePercent: number;
  sourceReasons: FormattedRawPauseReason[];
}

export interface FormattedReasonCategorization<TCategory, TRaw> {
  status: ReasonCategorizationStatus;
  isFallback: boolean;
  errorMessage: string | null;
  categories: TCategory[];
  rawStats: TRaw[];
}

export type FormattedPauseReasonCategorization = FormattedReasonCategorization<
  FormattedCategorizedPauseReason,
  FormattedRawPauseReason
>;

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

export interface FormattedRawEarlyEndReason {
  reason: string | null;
  count: number;
  countSharePercent: number;
}

export interface FormattedCategorizedEarlyEndReason {
  category: string | null;
  count: number;
  countSharePercent: number;
  sourceReasons: FormattedRawEarlyEndReason[];
}

export type FormattedEarlyEndReasonCategorization =
  FormattedReasonCategorization<
    FormattedCategorizedEarlyEndReason,
    FormattedRawEarlyEndReason
  >;

export interface FormattedFocusDurationRecommendations {
  conservativeMinutes: number;
  recommendedMinutes: number;
  challengeMinutes: number;
}

export interface FormattedFocusRunDistributionBin {
  label: string;
  count: number;
  sharePercent: number;
}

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

export interface GroupedMetricSection<TMetrics> {
  total: TMetrics;
  byTimePeriod: Record<TimePeriodBucket, TMetrics>;
  byDayOfWeek: Record<DayOfWeekKst, TMetrics>;
}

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

export interface FormattedWorkBreakdown {
  categories: FormattedCategoryFocusStat[];
  tasks: FormattedTaskFocusStat[];
  totalTaskCount: number;
}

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

export type WeeklyAiReportStatus =
  | 'generated'
  | 'skipped_no_data'
  | 'failed_llm';

export interface WeeklyAiReportResult {
  status: WeeklyAiReportStatus;
  markdown: string;
  modelName: string | null;
  errorMessage: string | null;
}

export interface WeeklyReportCacheMetadata {
  hit: boolean;
  saved: boolean;
  cachedAt: string | null;
  promptVersion: string;
}

export interface WeeklyReportResponse {
  payload: WeeklyReportPayload;
  report: WeeklyAiReportResult;
  cache: WeeklyReportCacheMetadata;
}

export interface WeeklyReportSnapshotLookupResponse {
  snapshot: WeeklyReportResponse | null;
}

export interface FetchWeeklyAiReportSnapshotParams {
  startDate: string;
  endDate: string;
  signal?: AbortSignal;
}

export interface FetchWeeklyAiReportParams {
  startDate: string;
  endDate: string;
  refresh?: boolean;
  signal?: AbortSignal;
}

/**
 * ============================================================================
 * 📡 API Request Functions (Client <-> Backend)
 * ============================================================================
 */

/**
 * 주간 AI 리포트 스냅샷 단건 조회 (`GET /ai-report/weekly/snapshot`)
 * - LLM을 호출하지 않고 DB에 저장된 완료 주차 스냅샷만 가볍게 조회한다.
 * - 저장된 스냅샷이 없으면 `{ snapshot: null }`을 반환한다.
 */
export async function fetchWeeklyAiReportSnapshot({
  startDate,
  endDate,
  signal,
}: FetchWeeklyAiReportSnapshotParams): Promise<WeeklyReportSnapshotLookupResponse> {
  const response = await axiosInstance.get<WeeklyReportSnapshotLookupResponse>(
    `${RESOURCE.AI_REPORT}${SUB_SET.WEEKLY}/snapshot`,
    { params: { startDate, endDate }, signal },
  );
  return response.data;
}

/**
 * 주간 AI 리포트 조회/생성 (`GET /ai-report/weekly`)
 * - 3단계 정량 페이로드(`payload`), 4단계 최종 AI 마크다운 리포트(`report`), 캐시 메타(`cache`)를 함께 반환한다.
 * - `refresh: true` 전달 시 기존 스냅샷을 무시하고 새로 생성해 정상 완료 결과를 DB에 덮어쓴다.
 */
export async function fetchWeeklyAiReport({
  startDate,
  endDate,
  refresh = false,
  signal,
}: FetchWeeklyAiReportParams): Promise<WeeklyReportResponse> {
  const params: { startDate: string; endDate: string; refresh?: string } = {
    startDate,
    endDate,
  };
  if (refresh) {
    params.refresh = 'true';
  }

  const response = await axiosInstance.get<WeeklyReportResponse>(
    `${RESOURCE.AI_REPORT}${SUB_SET.WEEKLY}`,
    { params, signal },
  );
  return response.data;
}
