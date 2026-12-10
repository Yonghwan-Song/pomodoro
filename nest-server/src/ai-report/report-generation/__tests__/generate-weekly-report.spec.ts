import { generateText, type LanguageModel } from 'ai';
import type {
  FormattedCompletionMetrics,
  FormattedFocusEfficiency,
  FormattedFocusRunMetrics,
  FormattedPauseMetrics,
  WeeklyReportPayload,
} from '../../report-formatting/types';
import type { DayOfWeekKst, TimePeriodBucket } from '../../session-analysis';
import {
  DISTRACTION_CHART_HEADER,
  DISTRACTION_CHART_PLACEHOLDER,
  buildDistractionChartMarkdown,
} from '../distraction-chart';
import {
  FOCUS_RUN_CHART_PLACEHOLDER,
  buildFocusRunDistributionChartMarkdown,
} from '../focus-run-chart';
import {
  DEFAULT_WEEKLY_REPORT_TEMPERATURE,
  NO_DATA_REPORT_MARKDOWN,
  generateWeeklyReport,
} from '../generate-weekly-report';
import {
  buildWeeklyReportSystemPrompt,
  buildWeeklyReportUserPrompt,
} from '../weekly-report-prompt';

jest.mock('ai', (): { generateText: jest.Mock } => ({
  generateText: jest.fn(),
}));

const mockedGenerateText = generateText as jest.MockedFunction<
  typeof generateText
>;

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

function createEmptyFocusEfficiency(): FormattedFocusEfficiency {
  return {
    sessionCount: 0,
    totalSessionMinutes: 0,
    totalFocusMinutes: 0,
    totalPauseMinutes: 0,
    focusRatePercent: null,
    pauseRatePercent: null,
  };
}

function createEmptyPauseMetrics(): FormattedPauseMetrics {
  return {
    pauseCount: 0,
    totalPauseMinutes: 0,
    avgPauseMinutes: null,
    medianPauseMinutes: null,
    maxPauseMinutes: null,
  };
}

function createEmptyCompletionMetrics(): FormattedCompletionMetrics {
  return {
    totalPomoSessionCount: 0,
    plannedSessionCount: 0,
    completedOrExceededCount: 0,
    shortenedAndCompletedCount: 0,
    genuineEarlyEndedCount: 0,
    unknownPlanCount: 0,
    allEarlyEndedCount: 0,
    plannedCompletionRatePercent: null,
    shortenedCompletionRatePercent: null,
    genuineEarlyEndRatePercent: null,
    planMissRatePercent: null,
    medianFocusMinutes: null,
  };
}

function createEmptyFocusRunMetrics(): FormattedFocusRunMetrics {
  return {
    validRunCount: 0,
    excludedShortRunCount: 0,
    minFocusRunMinutes: null,
    q1FocusRunMinutes: null,
    medianFocusRunMinutes: null,
    meanFocusRunMinutes: null,
    q3FocusRunMinutes: null,
    maxFocusRunMinutes: null,
    iqrFocusRunMinutes: null,
    recommendations: null,
  };
}

function createSamplePayload(
  overrides: Partial<WeeklyReportPayload> = {},
): WeeklyReportPayload {
  return {
    period: {
      startDate: '2026-11-02',
      endDate: '2026-11-08',
      timezone: 'Asia/Seoul',
    },
    hasData: true,
    hasAnyReasonFallback: false,
    focusEfficiency: {
      total: {
        sessionCount: 10,
        totalSessionMinutes: 400,
        totalFocusMinutes: 320,
        totalPauseMinutes: 80,
        focusRatePercent: 80,
        pauseRatePercent: 20,
      },
      byTimePeriod: createTimePeriodRecord(createEmptyFocusEfficiency),
      byDayOfWeek: createDayOfWeekRecord(createEmptyFocusEfficiency),
    },
    pause: {
      total: {
        pauseCount: 5,
        totalPauseMinutes: 80,
        avgPauseMinutes: 16,
        medianPauseMinutes: 12,
        maxPauseMinutes: 35,
      },
      byTimePeriod: createTimePeriodRecord(createEmptyPauseMetrics),
      byDayOfWeek: createDayOfWeekRecord(createEmptyPauseMetrics),
      reasons: {
        status: 'categorized',
        isFallback: false,
        errorMessage: null,
        categories: [
          {
            category: '좌석·환경',
            count: 3,
            totalMinutes: 50,
            durationSharePercent: 62.5,
            sourceReasons: [
              {
                reason: '의자 삐그덕거려서 자리 옮김',
                count: 3,
                totalMinutes: 50,
                durationSharePercent: 62.5,
              },
            ],
          },
        ],
        rawStats: [],
      },
    },
    completion: {
      total: {
        totalPomoSessionCount: 10,
        plannedSessionCount: 10,
        completedOrExceededCount: 7,
        shortenedAndCompletedCount: 1,
        genuineEarlyEndedCount: 2,
        unknownPlanCount: 0,
        allEarlyEndedCount: 3,
        plannedCompletionRatePercent: 70,
        shortenedCompletionRatePercent: 10,
        genuineEarlyEndRatePercent: 20,
        planMissRatePercent: 30,
        medianFocusMinutes: 35,
      },
      byTimePeriod: createTimePeriodRecord(createEmptyCompletionMetrics),
      byDayOfWeek: createDayOfWeekRecord(createEmptyCompletionMetrics),
      earlyEndReasons: {
        status: 'categorized',
        isFallback: false,
        errorMessage: null,
        categories: [],
        rawStats: [],
      },
    },
    focusRun: {
      total: {
        validRunCount: 12,
        excludedShortRunCount: 1,
        minFocusRunMinutes: 10,
        q1FocusRunMinutes: 20,
        medianFocusRunMinutes: 30,
        meanFocusRunMinutes: 32.5,
        q3FocusRunMinutes: 45,
        maxFocusRunMinutes: 55,
        iqrFocusRunMinutes: 25,
        recommendations: {
          conservativeMinutes: 30,
          recommendedMinutes: 35,
          challengeMinutes: 40,
        },
      },
      byTimePeriod: createTimePeriodRecord(createEmptyFocusRunMetrics),
      byDayOfWeek: createDayOfWeekRecord(createEmptyFocusRunMetrics),
      distributionBins: [
        { label: '1-10m', count: 0, sharePercent: 0 },
        { label: '10-20m', count: 3, sharePercent: 25 },
        { label: '20-30m', count: 3, sharePercent: 25 },
        { label: '30-40m', count: 2, sharePercent: 16.7 },
        { label: '40-50m', count: 3, sharePercent: 25 },
        { label: '50-60m', count: 1, sharePercent: 8.3 },
        { label: '60m+', count: 0, sharePercent: 0 },
      ],
      sortedRunMinutes: [10, 15, 18, 22, 25, 28, 32, 36, 42, 45, 48, 55],
    },
    workBreakdown: {
      categories: [],
      tasks: [],
      totalTaskCount: 0,
    },
    ...overrides,
  };
}

describe('generateWeeklyReport (Stage 4)', (): void => {
  const fakeModel = {} as LanguageModel;

  beforeEach((): void => {
    mockedGenerateText.mockReset();
  });

  it('skips LLM call and returns fixed markdown when payload.hasData is false', async (): Promise<void> => {
    const emptyPayload: WeeklyReportPayload = createSamplePayload({
      hasData: false,
    });

    const result = await generateWeeklyReport({
      model: fakeModel,
      modelName: 'gemini-3.5-flash-lite',
      payload: emptyPayload,
    });

    expect(mockedGenerateText).not.toHaveBeenCalled();
    expect(result).toEqual({
      status: 'skipped_no_data',
      markdown: NO_DATA_REPORT_MARKDOWN,
      modelName: null,
      errorMessage: null,
    });
  });

  it('calls generateText with system/user prompts and embeds both deterministic ASCII charts at placeholders', async (): Promise<void> => {
    const payload: WeeklyReportPayload = createSamplePayload();
    mockedGenerateText.mockResolvedValue({
      text: `\n### 2. 실질 방해 요인 진단\n${DISTRACTION_CHART_PLACEHOLDER}\n\n### 3. 집중 체력\n${FOCUS_RUN_CHART_PLACEHOLDER}\n`,
    } as Awaited<ReturnType<typeof generateText>>);

    const result = await generateWeeklyReport({
      model: fakeModel,
      modelName: 'gemini-3.5-flash-lite',
      payload,
    });

    const expectedDistractionChart: string | null =
      buildDistractionChartMarkdown({
        pause: payload.pause,
        completion: payload.completion,
      });
    const expectedFocusRunChart: string | null =
      buildFocusRunDistributionChartMarkdown(payload.focusRun);
    expect(expectedDistractionChart).not.toBeNull();
    expect(expectedFocusRunChart).not.toBeNull();
    expect(mockedGenerateText).toHaveBeenCalledTimes(1);
    expect(mockedGenerateText).toHaveBeenCalledWith({
      model: fakeModel,
      system: buildWeeklyReportSystemPrompt(),
      prompt: buildWeeklyReportUserPrompt(payload),
      temperature: DEFAULT_WEEKLY_REPORT_TEMPERATURE,
    });
    expect(result).toEqual({
      status: 'generated',
      markdown: `### 2. 실질 방해 요인 진단\n${expectedDistractionChart}\n\n### 3. 집중 체력\n${expectedFocusRunChart}`,
      modelName: 'gemini-3.5-flash-lite',
      errorMessage: null,
    });
  });

  it('includes fallback guidance in user prompt when hasAnyReasonFallback is true', (): void => {
    const fallbackPayload: WeeklyReportPayload = createSamplePayload({
      hasAnyReasonFallback: true,
    });

    const userPrompt: string = buildWeeklyReportUserPrompt(fallbackPayload);

    expect(userPrompt).toContain('hasAnyReasonFallback: true');
    expect(userPrompt).toContain('rawStats');
    expect(userPrompt).toContain('2026-11-02 ~ 2026-11-08');
  });

  it('includes DISTRACTION_CHART_PLACEHOLDER in system prompt and embeds distraction ASCII chart before Section 3 when omitted', async (): Promise<void> => {
    const systemPrompt: string = buildWeeklyReportSystemPrompt();
    expect(systemPrompt).toContain(DISTRACTION_CHART_PLACEHOLDER);

    const payload: WeeklyReportPayload = createSamplePayload();
    mockedGenerateText.mockResolvedValue({
      text: `### 2. 실질 방해 요인 진단\n좌석 이동이 잦았습니다.\n\n### 3. 집중 체력\n${FOCUS_RUN_CHART_PLACEHOLDER}`,
    } as Awaited<ReturnType<typeof generateText>>);

    const result = await generateWeeklyReport({
      model: fakeModel,
      modelName: 'gemini-3.5-flash-lite',
      payload,
    });

    expect(result.markdown).toContain(DISTRACTION_CHART_HEADER);
    expect(result.markdown).toContain('좌석·환경');
    expect(result.markdown).not.toContain(DISTRACTION_CHART_PLACEHOLDER);
    expect(result.markdown).not.toContain(FOCUS_RUN_CHART_PLACEHOLDER);
    expect(result.markdown.indexOf(DISTRACTION_CHART_HEADER)).toBeLessThan(
      result.markdown.indexOf('### 3. 집중 체력'),
    );
  });

  it('switches to fallbackModel automatically when primary model fails with 503 high demand', async (): Promise<void> => {
    const payload: WeeklyReportPayload = createSamplePayload();
    const fallbackModel = {
      modelId: 'gemini-3.1-flash-lite',
    } as unknown as LanguageModel;
    mockedGenerateText
      .mockRejectedValueOnce(
        new Error('This model is currently experiencing high demand.'),
      )
      .mockResolvedValueOnce({
        text: `### 2. 실질 방해 요인 진단\n${DISTRACTION_CHART_PLACEHOLDER}\n\n### 3. 집중 체력\n${FOCUS_RUN_CHART_PLACEHOLDER}`,
      } as Awaited<ReturnType<typeof generateText>>);

    const result = await generateWeeklyReport({
      model: fakeModel,
      modelName: 'gemini-3.5-flash-lite',
      fallbackModel,
      fallbackModelName: 'gemini-3.1-flash-lite',
      payload,
    });

    expect(mockedGenerateText).toHaveBeenCalledTimes(2);
    expect(mockedGenerateText).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ model: fallbackModel }),
    );
    expect(result.status).toBe('generated');
    expect(result.modelName).toBe('gemini-3.1-flash-lite');
    expect(result.errorMessage).toBeNull();
    expect(result.markdown).toContain(DISTRACTION_CHART_HEADER);
  });

  it('includes both primary and fallback errors when all candidates fail', async (): Promise<void> => {
    const payload: WeeklyReportPayload = createSamplePayload();
    const fallbackModel = {
      modelId: 'gemini-3.1-flash-lite',
    } as unknown as LanguageModel;
    mockedGenerateText
      .mockRejectedValueOnce(new Error('primary 429 quota exceeded'))
      .mockRejectedValueOnce(new Error('fallback 503 overloaded'));

    const result = await generateWeeklyReport({
      model: fakeModel,
      modelName: 'gemini-3.5-flash-lite',
      fallbackModel,
      fallbackModelName: 'gemini-3.1-flash-lite',
      payload,
    });

    expect(result.status).toBe('failed_llm');
    expect(result.modelName).toBeNull();
    expect(result.errorMessage).toContain(
      '[gemini-3.5-flash-lite] primary 429 quota exceeded',
    );
    expect(result.errorMessage).toContain(
      '[gemini-3.1-flash-lite] fallback 503 overloaded',
    );
  });

  it('returns failed_llm with quantitative charts instead of throwing when all models fail or return empty text', async (): Promise<void> => {
    const payload: WeeklyReportPayload = createSamplePayload();
    mockedGenerateText.mockResolvedValue({
      text: '   \n  ',
    } as Awaited<ReturnType<typeof generateText>>);

    const result = await generateWeeklyReport({
      model: fakeModel,
      modelName: 'gemini-3.5-flash-lite',
      payload,
    });

    expect(result.status).toBe('failed_llm');
    expect(result.modelName).toBeNull();
    expect(result.errorMessage).toContain('empty markdown text');
    expect(result.markdown).toContain(DISTRACTION_CHART_HEADER);
    expect(result.markdown).toContain('[무중단 집중 구간 박스플롯');
  });
});
