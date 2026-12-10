import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DrizzleDb } from 'src/postgresql/pg-provider';
import { AiReportService } from '../ai-report.service';
import {
  buildWeeklyReportPayload,
  type FormattedCompletionMetrics,
  type FormattedFocusEfficiency,
  type FormattedFocusRunMetrics,
  type FormattedPauseMetrics,
  type WeeklyReportPayload,
} from '../report-formatting';
import {
  generateWeeklyReport,
  type WeeklyAiReportResult,
} from '../report-generation';
import { WEEKLY_REPORT_PROMPT_VERSION } from '../report-snapshot';
import type { DayOfWeekKst, TimePeriodBucket } from '../session-analysis';

jest.mock(
  '@ai-sdk/google',
  (): { createGoogle: jest.Mock } => ({
    createGoogle: jest.fn(
      (): jest.Mock =>
        jest.fn((modelName: string): { modelId: string } => ({
          modelId: modelName,
        })),
    ),
  }),
);

jest.mock(
  'ai',
  (): {
    defaultSettingsMiddleware: jest.Mock;
    wrapLanguageModel: jest.Mock;
  } => ({
    defaultSettingsMiddleware: jest.fn(
      (options: unknown): unknown => options,
    ),
    wrapLanguageModel: jest.fn(
      ({ model }: { model: unknown }): unknown => model,
    ),
  }),
);

jest.mock(
  '../reason-categorization',
  (): { createGeminiReasonClassifier: jest.Mock } => ({
    createGeminiReasonClassifier: jest.fn((): jest.Mock => jest.fn()),
  }),
);

jest.mock(
  '../report-formatting',
  (): { buildWeeklyReportPayload: jest.Mock } => ({
    buildWeeklyReportPayload: jest.fn(),
  }),
);

jest.mock('../report-generation', (): { generateWeeklyReport: jest.Mock } => ({
  generateWeeklyReport: jest.fn(),
}));

const mockedBuildWeeklyReportPayload =
  buildWeeklyReportPayload as jest.MockedFunction<
    typeof buildWeeklyReportPayload
  >;
const mockedGenerateWeeklyReport = generateWeeklyReport as jest.MockedFunction<
  typeof generateWeeklyReport
>;

interface MockDbHarness {
  db: DrizzleDb;
  usersFindFirst: jest.Mock;
  snapshotsFindFirst: jest.Mock;
  timerSessionsFindMany: jest.Mock;
  insert: jest.Mock;
  values: jest.Mock;
  onConflictDoUpdate: jest.Mock;
}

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
  const efficiency = (): FormattedFocusEfficiency => ({
    sessionCount: 4,
    totalSessionMinutes: 120,
    totalFocusMinutes: 110,
    totalPauseMinutes: 10,
    focusRatePercent: 91.7,
    pauseRatePercent: 8.3,
  });
  const pause = (): FormattedPauseMetrics => ({
    pauseCount: 2,
    totalPauseMinutes: 10,
    avgPauseMinutes: 5,
    medianPauseMinutes: 5,
    maxPauseMinutes: 6,
  });
  const completion = (): FormattedCompletionMetrics => ({
    totalPomoSessionCount: 4,
    plannedSessionCount: 4,
    completedOrExceededCount: 3,
    shortenedAndCompletedCount: 0,
    genuineEarlyEndedCount: 1,
    unknownPlanCount: 0,
    allEarlyEndedCount: 1,
    plannedCompletionRatePercent: 75,
    shortenedCompletionRatePercent: 0,
    genuineEarlyEndRatePercent: 25,
    planMissRatePercent: 25,
    medianFocusMinutes: 27.5,
  });
  const focusRun = (): FormattedFocusRunMetrics => ({
    validRunCount: 4,
    excludedShortRunCount: 0,
    minFocusRunMinutes: 15,
    q1FocusRunMinutes: 20,
    medianFocusRunMinutes: 27.5,
    meanFocusRunMinutes: 27.5,
    q3FocusRunMinutes: 35,
    maxFocusRunMinutes: 40,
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
      total: efficiency(),
      byTimePeriod: createTimePeriodRecord(efficiency),
      byDayOfWeek: createDayOfWeekRecord(efficiency),
    },
    pause: {
      total: pause(),
      byTimePeriod: createTimePeriodRecord(pause),
      byDayOfWeek: createDayOfWeekRecord(pause),
      reasons: {
        status: 'categorized',
        isFallback: false,
        errorMessage: null,
        categories: [],
        rawStats: [],
      },
    },
    completion: {
      total: completion(),
      byTimePeriod: createTimePeriodRecord(completion),
      byDayOfWeek: createDayOfWeekRecord(completion),
      earlyEndReasons: {
        status: 'skipped_empty',
        isFallback: false,
        errorMessage: null,
        categories: [],
        rawStats: [],
      },
    },
    focusRun: {
      total: focusRun(),
      byTimePeriod: createTimePeriodRecord(focusRun),
      byDayOfWeek: createDayOfWeekRecord(focusRun),
      distributionBins: [],
      sortedRunMinutes: [15, 20, 35, 40],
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
    markdown: '# [주간 브리핑] 2026-11-23 ~ 2026-11-29 뽀모도로 리포트',
    modelName: 'gemini-3.5-flash-lite',
    errorMessage: null,
    ...overrides,
  };
}

function createMockDbHarness(): MockDbHarness {
  const usersFindFirst = jest.fn().mockResolvedValue({ id: 'user-uuid-1' });
  const snapshotsFindFirst = jest.fn().mockResolvedValue(null);
  const timerSessionsFindMany = jest.fn().mockResolvedValue([]);
  const onConflictDoUpdate = jest.fn().mockResolvedValue(undefined);
  const values = jest.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = jest.fn().mockReturnValue({ values });

  const db = {
    query: {
      users: { findFirst: usersFindFirst },
      weeklyReportSnapshots: { findFirst: snapshotsFindFirst },
      timerSessions: { findMany: timerSessionsFindMany },
    },
    insert,
  } as unknown as DrizzleDb;

  return {
    db,
    usersFindFirst,
    snapshotsFindFirst,
    timerSessionsFindMany,
    insert,
    values,
    onConflictDoUpdate,
  };
}

function createMockConfigService(): ConfigService {
  const values: Record<string, string> = {
    GOOGLE_GENERATIVE_AI_API_KEY: 'test-api-key',
    GEMINI_MODEL: 'gemini-3.5-flash-lite',
    GEMINI_FALLBACK_MODEL: 'gemini-3.1-flash-lite',
  };

  return {
    get: jest.fn((key: string): string | undefined => values[key]),
  } as unknown as ConfigService;
}

describe('AiReportService (Phase 2 DB snapshot caching)', (): void => {
  beforeEach((): void => {
    jest.clearAllMocks();
  });

  describe('getWeeklyReportSnapshot (cache-only lookup)', (): void => {
    it('returns stored snapshot on cache hit without querying timerSessions or invoking LLM', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      const storedCreatedAt = new Date('2026-12-01T05:00:00.000Z');
      harness.snapshotsFindFirst.mockResolvedValueOnce({
        metrics: createSamplePayload(),
        report: createSampleReport(),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
        model: 'gemini-3.5-flash-lite',
        createdAt: storedCreatedAt,
      });

      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const lookup = await service.getWeeklyReportSnapshot({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
      });

      expect(lookup.snapshot).not.toBeNull();
      expect(lookup.snapshot?.cache).toEqual({
        hit: true,
        saved: true,
        cachedAt: storedCreatedAt.toISOString(),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
      });
      expect(harness.timerSessionsFindMany).not.toHaveBeenCalled();
      expect(mockedBuildWeeklyReportPayload).not.toHaveBeenCalled();
      expect(mockedGenerateWeeklyReport).not.toHaveBeenCalled();
      expect(harness.insert).not.toHaveBeenCalled();
    });

    it('returns { snapshot: null } on cache miss with zero LLM calls', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const lookup = await service.getWeeklyReportSnapshot({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
      });

      expect(lookup).toEqual({ snapshot: null });
      expect(harness.timerSessionsFindMany).not.toHaveBeenCalled();
      expect(mockedGenerateWeeklyReport).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when user does not exist', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      harness.usersFindFirst.mockResolvedValueOnce(undefined);
      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      await expect(
        service.getWeeklyReportSnapshot({
          userEmail: 'missing@example.com',
          startDate: '2026-11-23',
          endDate: '2026-11-29',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException for an in-progress or future week', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      await expect(
        service.getWeeklyReportSnapshot({
          userEmail: 'tester@example.com',
          startDate: '2099-01-05',
          endDate: '2099-01-11',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('getWeeklyReport (cache hit / miss / refresh / 3-way guard)', (): void => {
    it('returns cached snapshot immediately on cache hit when refresh is false', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      const cachedAt = new Date('2026-12-02T01:00:00.000Z');
      harness.snapshotsFindFirst.mockResolvedValueOnce({
        metrics: createSamplePayload(),
        report: createSampleReport(),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
        model: 'gemini-3.5-flash-lite',
        createdAt: cachedAt,
      });

      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const response = await service.getWeeklyReport({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
      });

      expect(response.cache).toEqual({
        hit: true,
        saved: true,
        cachedAt: cachedAt.toISOString(),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
      });
      expect(harness.timerSessionsFindMany).not.toHaveBeenCalled();
      expect(mockedBuildWeeklyReportPayload).not.toHaveBeenCalled();
      expect(mockedGenerateWeeklyReport).not.toHaveBeenCalled();
      expect(harness.insert).not.toHaveBeenCalled();
    });

    it('runs the full pipeline and upserts snapshot on cache miss when 3-way guard passes', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      const payload: WeeklyReportPayload = createSamplePayload();
      const report: WeeklyAiReportResult = createSampleReport();
      mockedBuildWeeklyReportPayload.mockResolvedValueOnce(payload);
      mockedGenerateWeeklyReport.mockResolvedValueOnce(report);

      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const response = await service.getWeeklyReport({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
      });

      expect(response.payload).toEqual(payload);
      expect(response.report).toEqual(report);
      expect(response.cache.hit).toBe(false);
      expect(response.cache.saved).toBe(true);
      expect(response.cache.cachedAt).not.toBeNull();
      expect(response.cache.promptVersion).toBe(WEEKLY_REPORT_PROMPT_VERSION);

      expect(harness.insert).toHaveBeenCalledTimes(1);
      expect(harness.values).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-uuid-1',
          weekStart: `weekly:2026-11-23:2026-11-29:${WEEKLY_REPORT_PROMPT_VERSION}`,
          promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
          model: 'gemini-3.5-flash-lite',
          metrics: payload,
          report,
          signals: [],
        }),
      );
      expect(harness.onConflictDoUpdate).toHaveBeenCalledTimes(1);
    });

    it('bypasses cache read and overwrites snapshot via onConflictDoUpdate when refresh is true', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      const payload: WeeklyReportPayload = createSamplePayload();
      const report: WeeklyAiReportResult = createSampleReport({
        markdown: '# [주간 브리핑] 새로 생성된 리포트',
      });
      mockedBuildWeeklyReportPayload.mockResolvedValueOnce(payload);
      mockedGenerateWeeklyReport.mockResolvedValueOnce(report);

      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const response = await service.getWeeklyReport({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
        refresh: true,
      });

      expect(harness.snapshotsFindFirst).not.toHaveBeenCalled();
      expect(harness.onConflictDoUpdate).toHaveBeenCalledTimes(1);
      expect(response.cache.hit).toBe(false);
      expect(response.cache.saved).toBe(true);
    });

    it('never persists skipped_no_data results to DB', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      mockedBuildWeeklyReportPayload.mockResolvedValueOnce(
        createSamplePayload({ hasData: false }),
      );
      mockedGenerateWeeklyReport.mockResolvedValueOnce(
        createSampleReport({
          status: 'skipped_no_data',
          modelName: null,
        }),
      );

      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const response = await service.getWeeklyReport({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
      });

      expect(harness.insert).not.toHaveBeenCalled();
      expect(response.cache).toEqual({
        hit: false,
        saved: false,
        cachedAt: null,
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
      });
    });

    it('never persists Stage 2 fallback_raw results and preserves existing snapshot on refresh', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      mockedBuildWeeklyReportPayload.mockResolvedValueOnce(
        createSamplePayload({ hasAnyReasonFallback: true }),
      );
      mockedGenerateWeeklyReport.mockResolvedValueOnce(createSampleReport());

      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const response = await service.getWeeklyReport({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
        refresh: true,
      });

      expect(harness.insert).not.toHaveBeenCalled();
      expect(response.cache.saved).toBe(false);
      expect(response.cache.cachedAt).toBeNull();
    });

    it('never persists Stage 4 failed_llm results and preserves existing snapshot on refresh', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      mockedBuildWeeklyReportPayload.mockResolvedValueOnce(
        createSamplePayload(),
      );
      mockedGenerateWeeklyReport.mockResolvedValueOnce(
        createSampleReport({
          status: 'failed_llm',
          modelName: null,
          errorMessage: '503 Service Unavailable',
        }),
      );

      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const response = await service.getWeeklyReport({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
        refresh: true,
      });

      expect(harness.insert).not.toHaveBeenCalled();
      expect(response.report.status).toBe('failed_llm');
      expect(response.cache.saved).toBe(false);
    });

    it('still returns the generated report when DB snapshot upsert throws', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      harness.onConflictDoUpdate.mockRejectedValueOnce(
        new Error('connection timeout'),
      );
      mockedBuildWeeklyReportPayload.mockResolvedValueOnce(
        createSamplePayload(),
      );
      mockedGenerateWeeklyReport.mockResolvedValueOnce(createSampleReport());

      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      const response = await service.getWeeklyReport({
        userEmail: 'tester@example.com',
        startDate: '2026-11-23',
        endDate: '2026-11-29',
      });

      expect(response.report.status).toBe('generated');
      expect(response.cache).toEqual({
        hit: false,
        saved: false,
        cachedAt: null,
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
      });
    });

    it('rejects in-progress or future weeks with BadRequestException', async (): Promise<void> => {
      const harness: MockDbHarness = createMockDbHarness();
      const service = new AiReportService(
        harness.db,
        createMockConfigService(),
      );

      await expect(
        service.getWeeklyReport({
          userEmail: 'tester@example.com',
          startDate: '2099-01-05',
          endDate: '2099-01-11',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(harness.snapshotsFindFirst).not.toHaveBeenCalled();
      expect(harness.timerSessionsFindMany).not.toHaveBeenCalled();
    });
  });
});
