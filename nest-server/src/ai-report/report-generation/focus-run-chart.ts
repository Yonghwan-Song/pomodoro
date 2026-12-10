/**
 * [Role / Layer]
 * - Pure deterministic ASCII visualization builder for Stage 4 (`report-generation/`).
 * - Renders a scaled Box Plot (5-number summary + Mean marker) and 10-minute Histogram
 *   from `WeeklyReportPayload['focusRun']` in pure TypeScript so the LLM never draws or
 *   miscalculates chart bars.
 *
 * [Call Flow]
 * generateWeeklyReport()
 *   ├─▶ buildFocusRunDistributionChartMarkdown(payload.focusRun)
 *   │     ├─▶ renderBoxPlotLine(...)          → scaled whisker/box/median/mean track
 *   │     └─▶ renderHistogramLines(...)       → 10-minute interval bars (1-10m .. 60m+)
 *   └─▶ embedFocusRunDistributionChart({ markdown, chartMarkdown })
 *         ├─ placeholder present → replace `{{FOCUS_RUN_DISTRIBUTION_CHART}}` in place
 *         └─ placeholder missing → append visual block cleanly at the end
 */
import type {
  FormattedFocusRunDistributionBin,
  FormattedFocusRunMetrics,
  WeeklyReportPayload,
} from '../report-formatting/types';

/** LLM 출력 본문 안에 결정론적 Box Plot + 히스토그램을 삽입할 위치 플레이스홀더 */
export const FOCUS_RUN_CHART_PLACEHOLDER = '{{FOCUS_RUN_DISTRIBUTION_CHART}}';

const BOX_PLOT_WIDTH = 44;
const HISTOGRAM_MAX_BAR_WIDTH = 20;

interface BoxPlotTrackParams {
  min: number;
  q1: number;
  median: number;
  mean: number;
  q3: number;
  max: number;
}

/** `embedFocusRunDistributionChart()` 입력 계약 */
export interface EmbedFocusRunChartParams {
  markdown: string;
  chartMarkdown: string | null;
}

/**
 * `WeeklyReportPayload['focusRun']`에서 결정론적 ASCII Box Plot + 10분 히스토그램 마크다운 블록을 생성한다.
 * - 유효 Focus Run이 0건이거나 사분위수가 `null`이면 `null`을 반환한다.
 */
export function buildFocusRunDistributionChartMarkdown(
  focusRun: WeeklyReportPayload['focusRun'],
): string | null {
  const total: FormattedFocusRunMetrics = focusRun.total;
  if (
    total.validRunCount === 0 ||
    total.minFocusRunMinutes === null ||
    total.q1FocusRunMinutes === null ||
    total.medianFocusRunMinutes === null ||
    total.meanFocusRunMinutes === null ||
    total.q3FocusRunMinutes === null ||
    total.maxFocusRunMinutes === null ||
    total.iqrFocusRunMinutes === null
  ) {
    return null;
  }

  const boxTrack: string = renderBoxPlotTrack({
    min: total.minFocusRunMinutes,
    q1: total.q1FocusRunMinutes,
    median: total.medianFocusRunMinutes,
    mean: total.meanFocusRunMinutes,
    q3: total.q3FocusRunMinutes,
    max: total.maxFocusRunMinutes,
  });

  const summaryLine: string = [
    `Min ${formatMinutes(total.minFocusRunMinutes)}`,
    `Q1(25%) ${formatMinutes(total.q1FocusRunMinutes)}`,
    `중앙값 ${formatMinutes(total.medianFocusRunMinutes)}`,
    `평균 ${formatMinutes(total.meanFocusRunMinutes)}`,
    `Q3(75%) ${formatMinutes(total.q3FocusRunMinutes)}`,
    `Max ${formatMinutes(total.maxFocusRunMinutes)}`,
  ].join(' | ');

  const lines: string[] = [
    '```text',
    `[무중단 집중 구간 박스플롯 (Box Plot, n=${total.validRunCount}, IQR=${formatMinutes(total.iqrFocusRunMinutes)})]`,
    `${formatMinutes(total.minFocusRunMinutes)} ${boxTrack} ${formatMinutes(total.maxFocusRunMinutes)}`,
    '범례: [═══] Q1~Q3(가운데 50%)  │ 중앙값(50%)  ◇ 평균(Mean)  ◈ 중앙값=평균',
    summaryLine,
  ];

  if (focusRun.distributionBins.length > 0) {
    lines.push('');
    lines.push('[10분 구간별 무중단 집중 분포]');
    lines.push(...renderHistogramLines(focusRun.distributionBins));
  }

  lines.push('```');
  return lines.join('\n');
}

/**
 * LLM이 생성한 마크다운 본문에 결정론적 Box Plot + 히스토그램 블록을 삽입한다.
 * - 플레이스홀더(`{{FOCUS_RUN_DISTRIBUTION_CHART}}`)가 있으면 해당 위치에 치환하고,
 *   누락된 경우에도 차트가 빠지지 않도록 본문 하단에 깔끔하게 덧붙인다.
 */
export function embedFocusRunDistributionChart({
  markdown,
  chartMarkdown,
}: EmbedFocusRunChartParams): string {
  if (chartMarkdown === null) {
    return markdown.split(FOCUS_RUN_CHART_PLACEHOLDER).join('').trim();
  }

  if (markdown.includes(FOCUS_RUN_CHART_PLACEHOLDER)) {
    return markdown.replace(FOCUS_RUN_CHART_PLACEHOLDER, chartMarkdown).trim();
  }

  return [
    markdown.trim(),
    '',
    '#### 무중단 집중 구간 분포 시각화 (Box Plot & 10분 히스토그램)',
    '',
    chartMarkdown,
  ].join('\n');
}

/** 5수 요약 + 평균을 고정 폭(`BOX_PLOT_WIDTH`) 스케일 위의 ASCII 박스플롯 트랙으로 변환한다. */
function renderBoxPlotTrack({
  min,
  q1,
  median,
  mean,
  q3,
  max,
}: BoxPlotTrackParams): string {
  const span: number = max - min;
  if (span <= 0) {
    const mid: number = Math.floor(BOX_PLOT_WIDTH / 2);
    const chars: string[] = Array.from(
      { length: BOX_PLOT_WIDTH },
      (): string => ' ',
    );
    chars[mid] = '◈';
    return chars.join('');
  }

  const toIndex = (value: number): number => {
    const normalized: number = (value - min) / span;
    const clamped: number = Math.max(0, Math.min(1, normalized));
    return Math.round(clamped * (BOX_PLOT_WIDTH - 1));
  };

  const minIdx = 0;
  const maxIdx: number = BOX_PLOT_WIDTH - 1;
  const q1Idx: number = toIndex(q1);
  const q3Idx: number = toIndex(q3);
  const medianIdx: number = toIndex(median);
  const meanIdx: number = toIndex(mean);

  const chars: string[] = Array.from(
    { length: BOX_PLOT_WIDTH },
    (): string => '─',
  );
  chars[minIdx] = '├';
  chars[maxIdx] = '┤';

  for (let i = q1Idx; i <= q3Idx; i += 1) {
    chars[i] = '═';
  }
  chars[q1Idx] = '[';
  chars[q3Idx] = ']';

  if (medianIdx === meanIdx) {
    chars[medianIdx] = '◈';
  } else {
    chars[medianIdx] = '│';
    chars[meanIdx] = '◇';
  }

  return chars.join('');
}

/** 10분 단위 분포 버킷을 최대 막대 폭(`HISTOGRAM_MAX_BAR_WIDTH`) 기준 ASCII 히스토그램 줄 배열로 변환한다. */
function renderHistogramLines(
  bins: readonly FormattedFocusRunDistributionBin[],
): string[] {
  const maxCount: number = bins.reduce(
    (highest: number, bin: FormattedFocusRunDistributionBin): number =>
      Math.max(highest, bin.count),
    0,
  );

  return bins.map((bin: FormattedFocusRunDistributionBin): string => {
    const label: string = bin.label.padStart(6, ' ');
    const barLength: number =
      maxCount > 0 && bin.count > 0
        ? Math.max(1, Math.round((bin.count / maxCount) * HISTOGRAM_MAX_BAR_WIDTH))
        : 0;
    const bar: string = '█'
      .repeat(barLength)
      .padEnd(HISTOGRAM_MAX_BAR_WIDTH, ' ');
    const countLabel: string = `${bin.count}건`.padStart(4, ' ');
    const shareLabel: string = `${bin.sharePercent.toFixed(1)}%`.padStart(
      5,
      ' ',
    );
    return `${label} │ ${bar} (${countLabel}, ${shareLabel})`;
  });
}

/** 분 수치를 간결한 문자열(예: `26.2분`)로 포맷한다. */
function formatMinutes(minutes: number): string {
  return `${minutes}분`;
}
