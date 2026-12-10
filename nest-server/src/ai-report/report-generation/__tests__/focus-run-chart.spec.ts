import type {
  FormattedFocusRunMetrics,
  WeeklyReportPayload,
} from '../../report-formatting/types';
import type { DayOfWeekKst, TimePeriodBucket } from '../../session-analysis';
import {
  FOCUS_RUN_CHART_PLACEHOLDER,
  buildFocusRunDistributionChartMarkdown,
  embedFocusRunDistributionChart,
} from '../focus-run-chart';

function createEmptyMetrics(): FormattedFocusRunMetrics {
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

function createFocusRunSection(
  total: FormattedFocusRunMetrics,
  distributionBins: WeeklyReportPayload['focusRun']['distributionBins'] = [],
): WeeklyReportPayload['focusRun'] {
  const byTimePeriod: Record<TimePeriodBucket, FormattedFocusRunMetrics> = {
    morning: createEmptyMetrics(),
    afternoon: createEmptyMetrics(),
    evening: createEmptyMetrics(),
  };
  const byDayOfWeek: Record<DayOfWeekKst, FormattedFocusRunMetrics> = {
    mon: createEmptyMetrics(),
    tue: createEmptyMetrics(),
    wed: createEmptyMetrics(),
    thu: createEmptyMetrics(),
    fri: createEmptyMetrics(),
    sat: createEmptyMetrics(),
    sun: createEmptyMetrics(),
  };

  return {
    total,
    byTimePeriod,
    byDayOfWeek,
    distributionBins,
    sortedRunMinutes: [],
  };
}

describe('focus-run-chart (Box Plot & Histogram)', (): void => {
  it('returns null when validRunCount is 0', (): void => {
    const emptyFocusRun = createFocusRunSection(createEmptyMetrics());
    expect(buildFocusRunDistributionChartMarkdown(emptyFocusRun)).toBeNull();
  });

  it('renders a scaled ASCII Box Plot and 10-minute histogram with exact labels', (): void => {
    const focusRun = createFocusRunSection(
      {
        validRunCount: 61,
        excludedShortRunCount: 5,
        minFocusRunMinutes: 1.3,
        q1FocusRunMinutes: 17.1,
        medianFocusRunMinutes: 26.2,
        meanFocusRunMinutes: 29.7,
        q3FocusRunMinutes: 42.9,
        maxFocusRunMinutes: 77.3,
        iqrFocusRunMinutes: 25.8,
        recommendations: {
          conservativeMinutes: 25,
          recommendedMinutes: 30,
          challengeMinutes: 35,
        },
      },
      [
        { label: '1-10m', count: 5, sharePercent: 8.2 },
        { label: '10-20m', count: 17, sharePercent: 27.9 },
        { label: '40-50m', count: 8, sharePercent: 13.1 },
      ],
    );

    const chart: string | null =
      buildFocusRunDistributionChartMarkdown(focusRun);

    expect(chart).not.toBeNull();
    expect(chart).toContain('박스플롯 (Box Plot, n=61, IQR=25.8분)');
    expect(chart).toContain(
      'Min 1.3분 | Q1(25%) 17.1분 | 중앙값 26.2분 | 평균 29.7분 | Q3(75%) 42.9분 | Max 77.3분',
    );
    expect(chart).toContain('10-20m │ ████████████████████ ( 17건, 27.9%)');
    expect(chart).toContain('40-50m │ █████████            (  8건, 13.1%)');
  });

  it('handles single-point distribution (min === max) without NaN or division by zero', (): void => {
    const focusRun = createFocusRunSection({
      validRunCount: 1,
      excludedShortRunCount: 0,
      minFocusRunMinutes: 30,
      q1FocusRunMinutes: 30,
      medianFocusRunMinutes: 30,
      meanFocusRunMinutes: 30,
      q3FocusRunMinutes: 30,
      maxFocusRunMinutes: 30,
      iqrFocusRunMinutes: 0,
      recommendations: {
        conservativeMinutes: 30,
        recommendedMinutes: 35,
        challengeMinutes: 40,
      },
    });

    const chart: string | null =
      buildFocusRunDistributionChartMarkdown(focusRun);

    expect(chart).not.toBeNull();
    expect(chart).toContain('◈');
    expect(chart).not.toContain('NaN');
  });

  it('replaces placeholder in place or appends chart cleanly when placeholder is omitted', (): void => {
    const chart = '```text\nBOX_PLOT\n```';

    const replaced: string = embedFocusRunDistributionChart({
      markdown: `앞 문단\n\n${FOCUS_RUN_CHART_PLACEHOLDER}\n\n뒤 문단`,
      chartMarkdown: chart,
    });
    expect(replaced).toBe(`앞 문단\n\n${chart}\n\n뒤 문단`);

    const appended: string = embedFocusRunDistributionChart({
      markdown: '본문만 있음',
      chartMarkdown: chart,
    });
    expect(appended).toContain('본문만 있음');
    expect(appended).toContain('무중단 집중 구간 분포 시각화');
    expect(appended).toContain(chart);
  });
});
