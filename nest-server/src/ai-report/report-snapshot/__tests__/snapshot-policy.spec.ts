import type {
  FormattedCompletionMetrics,
  FormattedFocusEfficiency,
  FormattedFocusRunMetrics,
  FormattedPauseMetrics,
  WeeklyReportPayload,
} from '../../report-formatting/types';
import type { WeeklyAiReportResult } from '../../report-generation/types';
import type { DayOfWeekKst, TimePeriodBucket } from '../../session-analysis';
import {
  WEEKLY_REPORT_PROMPT_VERSION,
  buildWeeklySnapshotKey,
  isWeeklyReportCacheable,
  parseStoredWeeklyReportSnapshot,
  type StoredWeeklyReportSnapshotRow,
} from '../snapshot-policy';

function createTimePeriodRecord<T>(
  factory: () => T,
): Record<TimePeriodBucket, T> {
  return {
    morning: factory(),
    afternoon: factory(),
    evening: factory(),
  };
}

function createDayOfWeekRecord<T>(factory: () => T): Record<DayOfWeekKst, T> {
  return {
    mon: factory(),
    tue: factory(),
    wed: factory(),
    thu: factory(),
    fri: factory(),
    sat: factory(),
    sun: factory(),
  };
}

function createSamplePayload(
  overrides: Partial<WeeklyReportPayload> = {},
): WeeklyReportPayload {
  const emptyEfficiency = (): FormattedFocusEfficiency => ({
    sessionCount: 5,
    totalSessionMinutes: 150,
    totalFocusMinutes: 135,
    totalPauseMinutes: 15,
    focusRatePercent: 90,
    pauseRatePercent: 10,
  });
  const emptyPause = (): FormattedPauseMetrics => ({
    pauseCount: 2,
    totalPauseMinutes: 15,
    avgPauseMinutes: 7.5,
    medianPauseMinutes: 7.5,
    maxPauseMinutes: 10,
  });
  const emptyCompletion = (): FormattedCompletionMetrics => ({
    totalPomoSessionCount: 5,
    plannedSessionCount: 5,
    completedOrExceededCount: 4,
    shortenedAndCompletedCount: 0,
    genuineEarlyEndedCount: 1,
    unknownPlanCount: 0,
    allEarlyEndedCount: 1,
    plannedCompletionRatePercent: 80,
    shortenedCompletionRatePercent: 0,
    genuineEarlyEndRatePercent: 20,
    planMissRatePercent: 20,
    medianFocusMinutes: 25,
  });
  const emptyFocusRun = (): FormattedFocusRunMetrics => ({
    validRunCount: 5,
    excludedShortRunCount: 0,
    minFocusRunMinutes: 15,
    q1FocusRunMinutes: 20,
    medianFocusRunMinutes: 25,
    meanFocusRunMinutes: 27,
    q3FocusRunMinutes: 35,
    maxFocusRunMinutes: 45,
    iqrFocusRunMinutes: 15,
    recommendations: {
      conservativeMinutes: 25,
      recommendedMinutes: 30,
      challengeMinutes: 35,
    },
  });

  return {
    period: {
      startDate: '2026-11-23',
      endDate: '2026-11-29',
      timezone: 'Asia/Seoul',
    },
    hasData: true,
    hasAnyReasonFallback: false,
    focusEfficiency: {
      total: emptyEfficiency(),
      byTimePeriod: createTimePeriodRecord(emptyEfficiency),
      byDayOfWeek: createDayOfWeekRecord(emptyEfficiency),
    },
    pause: {
      total: emptyPause(),
      byTimePeriod: createTimePeriodRecord(emptyPause),
      byDayOfWeek: createDayOfWeekRecord(emptyPause),
      reasons: {
        status: 'categorized',
        isFallback: false,
        errorMessage: null,
        categories: [],
        rawStats: [],
      },
    },
    completion: {
      total: emptyCompletion(),
      byTimePeriod: createTimePeriodRecord(emptyCompletion),
      byDayOfWeek: createDayOfWeekRecord(emptyCompletion),
      earlyEndReasons: {
        status: 'skipped_empty',
        isFallback: false,
        errorMessage: null,
        categories: [],
        rawStats: [],
      },
    },
    focusRun: {
      total: emptyFocusRun(),
      byTimePeriod: createTimePeriodRecord(emptyFocusRun),
      byDayOfWeek: createDayOfWeekRecord(emptyFocusRun),
      distributionBins: [],
      sortedRunMinutes: [15, 20, 25, 35, 45],
    },
    workBreakdown: {
      categories: [],
      tasks: [],
      totalTaskCount: 0,
    },
    ...overrides,
  };
}

function createSampleReport(
  overrides: Partial<WeeklyAiReportResult> = {},
): WeeklyAiReportResult {
  return {
    status: 'generated',
    markdown: '# [주간 브리핑] 2026-11-23 ~ 2026-11-29 리포트',
    modelName: 'gemini-3.5-flash-lite',
    errorMessage: null,
    ...overrides,
  };
}

describe('snapshot-policy', (): void => {
  describe('buildWeeklySnapshotKey', (): void => {
    it('builds a deterministic key prefixed with weekly and current prompt version', (): void => {
      const key: string = buildWeeklySnapshotKey({
        startDate: '2026-11-23',
        endDate: '2026-11-29',
      });

      expect(key).toBe(
        `weekly:2026-11-23:2026-11-29:${WEEKLY_REPORT_PROMPT_VERSION}`,
      );
    });

    it('supports an explicit promptVersion override', (): void => {
      const key: string = buildWeeklySnapshotKey({
        startDate: '2026-11-23',
        endDate: '2026-11-29',
        promptVersion: 'v5.1.0',
      });

      expect(key).toBe('weekly:2026-11-23:2026-11-29:v5.1.0');
    });
  });

  describe('isWeeklyReportCacheable', (): void => {
    it('returns true only when hasData is true, no reason fallback occurred, and status is generated', (): void => {
      expect(
        isWeeklyReportCacheable({
          payload: createSamplePayload(),
          report: createSampleReport(),
        }),
      ).toBe(true);
    });

    it('returns false when payload.hasData is false (skipped_no_data)', (): void => {
      expect(
        isWeeklyReportCacheable({
          payload: createSamplePayload({ hasData: false }),
          report: createSampleReport({
            status: 'skipped_no_data',
            modelName: null,
          }),
        }),
      ).toBe(false);
    });

    it('returns false when Stage 2 reason categorization fell back to raw reasons', (): void => {
      expect(
        isWeeklyReportCacheable({
          payload: createSamplePayload({ hasAnyReasonFallback: true }),
          report: createSampleReport(),
        }),
      ).toBe(false);
    });

    it('returns false when Stage 4 LLM generation failed (failed_llm)', (): void => {
      expect(
        isWeeklyReportCacheable({
          payload: createSamplePayload(),
          report: createSampleReport({
            status: 'failed_llm',
            modelName: null,
            errorMessage: '503 Service Unavailable',
          }),
        }),
      ).toBe(false);
    });
  });

  describe('parseStoredWeeklyReportSnapshot', (): void => {
    it('restores a valid snapshot row with cache hit metadata', (): void => {
      const createdAt = new Date('2026-12-01T02:30:00.000Z');
      const row: StoredWeeklyReportSnapshotRow = {
        metrics: createSamplePayload(),
        report: createSampleReport(),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
        model: 'gemini-3.5-flash-lite',
        createdAt,
      };

      const parsed = parseStoredWeeklyReportSnapshot(row);

      expect(parsed).not.toBeNull();
      expect(parsed?.report.status).toBe('generated');
      expect(parsed?.cache).toEqual({
        hit: true,
        saved: true,
        cachedAt: '2026-12-01T02:30:00.000Z',
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
      });
    });

    it('returns null when promptVersion does not match current version', (): void => {
      const row: StoredWeeklyReportSnapshotRow = {
        metrics: createSamplePayload(),
        report: createSampleReport(),
        promptVersion: 'v4.0.0',
        model: 'gemini-3.5-flash-lite',
        createdAt: new Date('2026-12-01T02:30:00.000Z'),
      };

      expect(parseStoredWeeklyReportSnapshot(row)).toBeNull();
    });

    it('returns null when stored payload has fallback flag or report is failed_llm', (): void => {
      const fallbackRow: StoredWeeklyReportSnapshotRow = {
        metrics: createSamplePayload({ hasAnyReasonFallback: true }),
        report: createSampleReport(),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
        model: 'gemini-3.5-flash-lite',
        createdAt: new Date('2026-12-01T02:30:00.000Z'),
      };
      const failedRow: StoredWeeklyReportSnapshotRow = {
        metrics: createSamplePayload(),
        report: createSampleReport({ status: 'failed_llm' }),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
        model: 'gemini-3.5-flash-lite',
        createdAt: new Date('2026-12-01T02:30:00.000Z'),
      };

      expect(parseStoredWeeklyReportSnapshot(fallbackRow)).toBeNull();
      expect(parseStoredWeeklyReportSnapshot(failedRow)).toBeNull();
    });

    it('falls back to row.model when stored report.modelName is null', (): void => {
      const row: StoredWeeklyReportSnapshotRow = {
        metrics: createSamplePayload(),
        report: createSampleReport({ modelName: null }),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
        model: 'gemini-2.5-flash',
        createdAt: '2026-12-01T02:30:00.000Z',
      };

      const parsed = parseStoredWeeklyReportSnapshot(row);

      expect(parsed?.report.modelName).toBe('gemini-2.5-flash');
    });
  });
});
