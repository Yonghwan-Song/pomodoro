/**
 * [Role / Layer]
 * - Interactive visual replacement for the Stage 4 ASCII Focus Run chart in Section 3.
 * - Renders an accessible responsive SVG Box Plot + Strip/Dot Plot (individual focus runs,
 *   5-number summary, mean marker, and nice minute axis) alongside a 10-minute interval
 *   histogram built from `WeeklyReportPayload['focusRun']`.
 *
 * [Component / Call Flow]
 *   WeeklyAiReportViewer (replaces backend ASCII Box Plot block / placeholder inline)
 *     └─▶ FocusRunDistributionChart({ focusRun })
 *           ├─ computeAxisScale({ min, max })              → nice minute ticks & [domainMin, domainMax]
 *           ├─ buildDotPoints({ sortedRunMinutes, ... })   → deterministic jittered strip/dot coordinates
 *           ├─ FocusRunSvgBoxPlot                          → `<figure>` + `<svg role="img">` + `<figcaption>`
 *           └─ FocusRunHistogram                           → 10-minute horizontal distribution bars
 */
import { type JSX, useId } from 'react';
import type {
  FormattedFocusRunDistributionBin,
  FormattedFocusRunMetrics,
  WeeklyReportPayload,
} from '../../../api/aiReportApi';
import styles from './AiReport.module.css';

const SVG_WIDTH = 640;
const SVG_HEIGHT = 176;
const PAD_LEFT = 28;
const PAD_RIGHT = 28;
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;

const DOT_LANE_CENTER_Y = 38;
const DOT_JITTER_OFFSETS: readonly number[] = [-12, 0, 12, -6, 6];
const BOX_TOP_Y = 74;
const BOX_HEIGHT = 36;
const BOX_CENTER_Y = BOX_TOP_Y + BOX_HEIGHT / 2;
const AXIS_Y = 136;

export interface FocusRunDistributionChartProps {
  focusRun: WeeklyReportPayload['focusRun'];
}

interface AxisScale {
  domainMin: number;
  domainMax: number;
  ticks: number[];
}

interface DotPoint {
  key: string;
  minutes: number;
  cx: number;
  cy: number;
}

interface FocusRunSvgBoxPlotProps {
  total: FormattedFocusRunMetrics;
  sortedRunMinutes: readonly number[];
  minMinutes: number;
  q1Minutes: number;
  medianMinutes: number;
  meanMinutes: number;
  q3Minutes: number;
  maxMinutes: number;
  iqrMinutes: number;
}

interface FocusRunHistogramProps {
  bins: readonly FormattedFocusRunDistributionBin[];
}

export function FocusRunDistributionChart({
  focusRun,
}: FocusRunDistributionChartProps): JSX.Element | null {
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

  return (
    <div className={styles.focusRunChartCard}>
      <div className={styles.focusRunChartHeader}>
        <span className={styles.focusRunChartTitle}>
          무중단 집중 구간(Focus Run) 분포 분석
        </span>
        <span className={styles.focusRunChartMeta}>
          유효 {total.validRunCount}건 · IQR {total.iqrFocusRunMinutes}분
          {total.excludedShortRunCount > 0
            ? ` · 1분 미만 ${total.excludedShortRunCount}건 제외`
            : ''}
        </span>
      </div>

      <FocusRunSvgBoxPlot
        total={total}
        sortedRunMinutes={focusRun.sortedRunMinutes}
        minMinutes={total.minFocusRunMinutes}
        q1Minutes={total.q1FocusRunMinutes}
        medianMinutes={total.medianFocusRunMinutes}
        meanMinutes={total.meanFocusRunMinutes}
        q3Minutes={total.q3FocusRunMinutes}
        maxMinutes={total.maxFocusRunMinutes}
        iqrMinutes={total.iqrFocusRunMinutes}
      />

      {focusRun.distributionBins.length > 0 && (
        <FocusRunHistogram bins={focusRun.distributionBins} />
      )}
    </div>
  );
}

/**
 * 5수 요약 + 평균 다이아몬드 + 개별 집중 구간 점도표(Strip/Dot Plot)를 반응형 SVG로 렌더링한다.
 */
function FocusRunSvgBoxPlot({
  total,
  sortedRunMinutes,
  minMinutes,
  q1Minutes,
  medianMinutes,
  meanMinutes,
  q3Minutes,
  maxMinutes,
  iqrMinutes,
}: FocusRunSvgBoxPlotProps): JSX.Element {
  const titleId: string = useId();
  const descId: string = useId();

  const scale: AxisScale = computeAxisScale({
    min: minMinutes,
    max: maxMinutes,
  });

  const toX = (minutes: number): number =>
    mapMinutesToX({ minutes, scale });

  const minX: number = toX(minMinutes);
  const q1X: number = toX(q1Minutes);
  const medianX: number = toX(medianMinutes);
  const meanX: number = toX(meanMinutes);
  const q3X: number = toX(q3Minutes);
  const maxX: number = toX(maxMinutes);
  const boxWidth: number = Math.max(2, q3X - q1X);

  const dots: DotPoint[] = buildDotPoints({
    sortedRunMinutes,
    scale,
  });

  const summaryCaption: string =
    `유효 ${total.validRunCount}건 기준 최솟값 ${minMinutes}분, Q1(25%) ${q1Minutes}분, ` +
    `중앙값(50%) ${medianMinutes}분, 평균 ${meanMinutes}분, Q3(75%) ${q3Minutes}분, ` +
    `최댓값 ${maxMinutes}분, 사분위 범위(IQR) ${iqrMinutes}분입니다.`;

  return (
    <figure className={styles.focusRunFigure}>
      <div className={styles.focusRunLegend} aria-hidden="true">
        <span className={styles.legendItem}>
          <span className={styles.legendDot} />
          개별 구간 ({sortedRunMinutes.length}건)
        </span>
        <span className={styles.legendItem}>
          <span className={styles.legendBox} />
          Q1~Q3 (가운데 50%)
        </span>
        <span className={styles.legendItem}>
          <span className={styles.legendMedianLine} />
          중앙값 (50%)
        </span>
        <span className={styles.legendItem}>
          <span className={styles.legendMeanDiamond} />
          평균 (Mean)
        </span>
      </div>

      <svg
        role="img"
        aria-labelledby={`${titleId} ${descId}`}
        viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
        className={styles.focusRunSvg}
      >
        <title id={titleId}>
          무중단 집중 구간 박스플롯 및 개별 구간 점도표
        </title>
        <desc id={descId}>{summaryCaption}</desc>

        {/* 수직 눈금 보조선 + 하단 X축 눈금 */}
        {scale.ticks.map((tick: number): JSX.Element => {
          const tickX: number = toX(tick);
          return (
            <g key={`tick-${tick}`}>
              <line
                x1={tickX}
                y1={16}
                x2={tickX}
                y2={AXIS_Y}
                stroke="#e2e8f0"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              <line
                x1={tickX}
                y1={AXIS_Y}
                x2={tickX}
                y2={AXIS_Y + 5}
                stroke="#94a3b8"
                strokeWidth={1}
              />
              <text
                x={tickX}
                y={AXIS_Y + 20}
                textAnchor="middle"
                className={styles.svgAxisTickText}
              >
                {tick}분
              </text>
            </g>
          );
        })}

        {/* 하단 기준 축선 */}
        <line
          x1={PAD_LEFT}
          y1={AXIS_Y}
          x2={SVG_WIDTH - PAD_RIGHT}
          y2={AXIS_Y}
          stroke="#cbd5e1"
          strokeWidth={1.5}
        />

        {/* 상단 레인: 개별 Focus Run 점도표 (Strip / Dot Plot) */}
        <g>
          {dots.map((dot: DotPoint): JSX.Element => (
            <circle
              key={dot.key}
              cx={dot.cx}
              cy={dot.cy}
              r={4}
              fill="#6366f1"
              fillOpacity={0.45}
              stroke="#4f46e5"
              strokeWidth={1}
            >
              <title>{dot.minutes}분</title>
            </circle>
          ))}
        </g>

        {/* 중앙 레인: Box Plot 수염(Whisker) */}
        <line
          x1={minX}
          y1={BOX_CENTER_Y}
          x2={maxX}
          y2={BOX_CENTER_Y}
          stroke="#64748b"
          strokeWidth={2}
        />
        <line
          x1={minX}
          y1={BOX_CENTER_Y - 11}
          x2={minX}
          y2={BOX_CENTER_Y + 11}
          stroke="#64748b"
          strokeWidth={2}
          strokeLinecap="round"
        />
        <line
          x1={maxX}
          y1={BOX_CENTER_Y - 11}
          x2={maxX}
          y2={BOX_CENTER_Y + 11}
          stroke="#64748b"
          strokeWidth={2}
          strokeLinecap="round"
        />

        {/* Q1 ~ Q3 박스 (IQR) */}
        <rect
          x={q1X}
          y={BOX_TOP_Y}
          width={boxWidth}
          height={BOX_HEIGHT}
          rx={5}
          fill="#dbeafe"
          stroke="#2563eb"
          strokeWidth={2}
        >
          <title>
            Q1~Q3: {q1Minutes}분 ~ {q3Minutes}분 (IQR {iqrMinutes}분)
          </title>
        </rect>

        {/* 중앙값(Median) 세로선 */}
        <line
          x1={medianX}
          y1={BOX_TOP_Y - 2}
          x2={medianX}
          y2={BOX_TOP_Y + BOX_HEIGHT + 2}
          stroke="#1e3a8a"
          strokeWidth={3}
          strokeLinecap="round"
        >
          <title>중앙값(50%): {medianMinutes}분</title>
        </line>

        {/* 평균(Mean) 다이아몬드 마커 */}
        <polygon
          points={`${meanX},${BOX_CENTER_Y - 7} ${meanX + 7},${BOX_CENTER_Y} ${meanX},${BOX_CENTER_Y + 7} ${meanX - 7},${BOX_CENTER_Y}`}
          fill="#ea580c"
          stroke="#ffffff"
          strokeWidth={1.8}
        >
          <title>평균(Mean): {meanMinutes}분</title>
        </polygon>
      </svg>

      <figcaption className={styles.fiveNumberGrid}>
        <span className={styles.statChip}>
          <span className={styles.statChipLabel}>Min</span>
          <strong className={styles.statChipValue}>{minMinutes}분</strong>
        </span>
        <span className={styles.statChip}>
          <span className={styles.statChipLabel}>Q1 (25%)</span>
          <strong className={styles.statChipValue}>{q1Minutes}분</strong>
        </span>
        <span className={`${styles.statChip} ${styles.statChipMedian}`}>
          <span className={styles.statChipLabel}>중앙값 (50%)</span>
          <strong className={styles.statChipValue}>{medianMinutes}분</strong>
        </span>
        <span className={`${styles.statChip} ${styles.statChipMean}`}>
          <span className={styles.statChipLabel}>평균</span>
          <strong className={styles.statChipValue}>{meanMinutes}분</strong>
        </span>
        <span className={styles.statChip}>
          <span className={styles.statChipLabel}>Q3 (75%)</span>
          <strong className={styles.statChipValue}>{q3Minutes}분</strong>
        </span>
        <span className={styles.statChip}>
          <span className={styles.statChipLabel}>Max</span>
          <strong className={styles.statChipValue}>{maxMinutes}분</strong>
        </span>
      </figcaption>
    </figure>
  );
}

/**
 * 10분 단위 무중단 집중 구간 분포 버킷을 반응형 HTML+CSS 가로 막대 히스토그램으로 렌더링한다.
 */
function FocusRunHistogram({ bins }: FocusRunHistogramProps): JSX.Element {
  const maxCount: number = bins.reduce(
    (highest: number, bin: FormattedFocusRunDistributionBin): number =>
      Math.max(highest, bin.count),
    0,
  );

  return (
    <div className={styles.histogramSection}>
      <div className={styles.histogramHeader}>
        <span className={styles.histogramTitle}>10분 구간별 무중단 집중 분포</span>
      </div>
      <div className={styles.histogramList}>
        {bins.map((bin: FormattedFocusRunDistributionBin): JSX.Element => {
          const relativePercent: number =
            maxCount > 0 && bin.count > 0
              ? Math.max(3, (bin.count / maxCount) * 100)
              : 0;
          const isPeak: boolean = maxCount > 0 && bin.count === maxCount;

          return (
            <div key={bin.label} className={styles.histogramRow}>
              <span className={styles.histogramBinLabel}>{bin.label}</span>
              <span className={styles.histogramBarTrack} aria-hidden="true">
                {relativePercent > 0 && (
                  <span
                    className={
                      isPeak
                        ? `${styles.histogramBarFill} ${styles.histogramBarFillPeak}`
                        : styles.histogramBarFill
                    }
                    style={{ width: `${relativePercent}%` }}
                  />
                )}
              </span>
              <span
                className={
                  isPeak
                    ? `${styles.histogramBinValue} ${styles.histogramBinValuePeak}`
                    : styles.histogramBinValue
                }
              >
                {bin.count}건 ({bin.sharePercent.toFixed(1)}%)
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 분(minutes) 범위에 맞춰 10분/20분 단위의 깔끔한 X축 눈금과 도메인을 계산한다. */
function computeAxisScale({
  min,
  max,
}: {
  min: number;
  max: number;
}): AxisScale {
  if (min === max) {
    const domainMin: number = Math.max(0, Math.floor((min - 10) / 10) * 10);
    const domainMax: number = Math.max(domainMin + 20, Math.ceil((max + 10) / 10) * 10);
    return {
      domainMin,
      domainMax,
      ticks: buildTicks({ domainMin, domainMax, step: 10 }),
    };
  }

  const step: number = max > 100 ? 20 : 10;
  const domainMin = 0;
  const domainMax: number = Math.max(step, Math.ceil(max / step) * step);
  const ticks: number[] = buildTicks({ domainMin, domainMax, step });

  return { domainMin, domainMax, ticks };
}

/** `[domainMin, domainMax]` 구간을 `step` 간격의 눈금 배열로 생성한다. */
function buildTicks({
  domainMin,
  domainMax,
  step,
}: {
  domainMin: number;
  domainMax: number;
  step: number;
}): number[] {
  const ticks: number[] = [];
  for (let value: number = domainMin; value <= domainMax; value += step) {
    ticks.push(value);
  }
  return ticks;
}

/** 분(minutes) 값을 SVG X좌표로 비례 매핑한다. */
function mapMinutesToX({
  minutes,
  scale,
}: {
  minutes: number;
  scale: AxisScale;
}): number {
  const span: number = scale.domainMax - scale.domainMin;
  if (span <= 0) {
    return PAD_LEFT + PLOT_WIDTH / 2;
  }
  const ratio: number = (minutes - scale.domainMin) / span;
  const clampedRatio: number = Math.max(0, Math.min(1, ratio));
  return PAD_LEFT + clampedRatio * PLOT_WIDTH;
}

/**
 * 정렬된 개별 Focus Run 길이 배열에 결정론적 수직 오프셋을 적용해 점 겹침을 완화한다.
 */
function buildDotPoints({
  sortedRunMinutes,
  scale,
}: {
  sortedRunMinutes: readonly number[];
  scale: AxisScale;
}): DotPoint[] {
  return sortedRunMinutes.map(
    (minutes: number, index: number): DotPoint => {
      const jitterOffset: number =
        DOT_JITTER_OFFSETS[index % DOT_JITTER_OFFSETS.length];
      return {
        key: `run-dot-${index}-${minutes}`,
        minutes,
        cx: mapMinutesToX({ minutes, scale }),
        cy: DOT_LANE_CENTER_Y + jitterOffset,
      };
    },
  );
}
