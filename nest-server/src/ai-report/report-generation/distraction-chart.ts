/**
 * [Role / Layer]
 * - Pure deterministic ASCII visualization builder for Stage 4 (`report-generation/`).
 * - Renders horizontal bar distributions for Stage 3 categorized pause reasons (by duration)
 *   and genuine early-end reasons (by count) from `WeeklyReportPayload` so Markdown exports
 *   and API consumers always include exact distraction charts without LLM hallucination.
 *
 * [Call Flow]
 * generateWeeklyReport()
 *   ├─▶ buildDistractionChartMarkdown({ pause, completion })
 *   │     ├─▶ normalizePauseBars(pause.reasons)
 *   │     ├─▶ normalizeEarlyEndBars(completion.earlyEndReasons)
 *   │     └─▶ renderBarLines(...)            → display-width aligned ASCII bars
 *   └─▶ embedDistractionChart({ markdown, chartMarkdown })
 *         ├─ placeholder present → replace `{{DISTRACTION_CHART}}` in place
 *         ├─ placeholder missing + `### 3.` present → insert right before Section 3
 *         └─ otherwise → append visual block cleanly at the end
 */
import type {
  FormattedCategorizedEarlyEndReason,
  FormattedCategorizedPauseReason,
  FormattedEarlyEndReasonCategorization,
  FormattedPauseReasonCategorization,
  FormattedRawEarlyEndReason,
  FormattedRawPauseReason,
  WeeklyReportPayload,
} from '../report-formatting/types';

/** LLM 출력 본문 2번 섹션에 결정론적 방해 요인 분포 차트를 삽입할 위치 플레이스홀더 */
export const DISTRACTION_CHART_PLACEHOLDER = '{{DISTRACTION_CHART}}';

/** FE 인라인 교체 정규식과 공유되는 ASCII 차트 헤더 접두사 */
export const DISTRACTION_CHART_HEADER =
  '[방해 요인 카테고리 분포 (일시정지 · 계획 미달 조기종료)]';

const DISTRACTION_MAX_BAR_WIDTH = 20;
const MAX_LABEL_DISPLAY_WIDTH = 16;

interface DistractionAsciiBar {
  label: string;
  weightValue: number;
  metricsText: string;
}

/** `buildDistractionChartMarkdown()` 입력 계약 */
export interface BuildDistractionChartParams {
  pause: WeeklyReportPayload['pause'];
  completion: WeeklyReportPayload['completion'];
}

/** `embedDistractionChart()` 입력 계약 */
export interface EmbedDistractionChartParams {
  markdown: string;
  chartMarkdown: string | null;
}

/**
 * `WeeklyReportPayload`의 일시정지·조기종료 사유 통계에서 결정론적 ASCII 가로 막대 차트 마크다운 블록을 생성한다.
 * - 두 사건 모두 표시할 항목이 0건이면 `null`을 반환한다.
 */
export function buildDistractionChartMarkdown({
  pause,
  completion,
}: BuildDistractionChartParams): string | null {
  const pauseBars: DistractionAsciiBar[] = normalizePauseBars(pause.reasons);
  const earlyEndBars: DistractionAsciiBar[] = normalizeEarlyEndBars(
    completion.earlyEndReasons,
  );

  if (pauseBars.length === 0 && earlyEndBars.length === 0) {
    return null;
  }

  const lines: string[] = ['```text', DISTRACTION_CHART_HEADER];

  if (pauseBars.length > 0) {
    lines.push('');
    lines.push(
      `[일시정지 요인 (중단 시간 기준, 총 ${pause.total.pauseCount}건 · ${pause.total.totalPauseMinutes}분)]`,
    );
    lines.push(...renderBarLines(pauseBars));
  }

  if (earlyEndBars.length > 0) {
    lines.push('');
    lines.push(
      `[계획 미달 조기종료 요인 (건수 기준, ${completion.total.genuineEarlyEndedCount}건 / 계획 ${completion.total.plannedSessionCount}건)]`,
    );
    lines.push(...renderBarLines(earlyEndBars));
  }

  lines.push('```');
  return lines.join('\n');
}

/**
 * LLM이 생성한 마크다운 본문에 결정론적 방해 요인 분포 차트 블록을 삽입한다.
 * - 플레이스홀더(`{{DISTRACTION_CHART}}`)가 있으면 해당 위치에 치환한다.
 * - 누락된 경우 `### 3.` 헤딩 직전(2번 섹션 끝)에 삽입하고, 그마저 없으면 하단에 덧붙인다.
 */
export function embedDistractionChart({
  markdown,
  chartMarkdown,
}: EmbedDistractionChartParams): string {
  if (chartMarkdown === null) {
    return markdown
      .split(DISTRACTION_CHART_PLACEHOLDER)
      .join('')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  if (markdown.includes(DISTRACTION_CHART_PLACEHOLDER)) {
    const firstIndex: number = markdown.indexOf(DISTRACTION_CHART_PLACEHOLDER);
    const before: string = markdown.slice(0, firstIndex);
    const after: string = markdown
      .slice(firstIndex + DISTRACTION_CHART_PLACEHOLDER.length)
      .split(DISTRACTION_CHART_PLACEHOLDER)
      .join('');
    return `${before}${chartMarkdown}${after}`.trim();
  }

  const sectionThreeMatch: RegExpExecArray | null = /^###\s*3\./m.exec(
    markdown,
  );
  if (sectionThreeMatch !== null && sectionThreeMatch.index > 0) {
    const before: string = markdown.slice(0, sectionThreeMatch.index).trimEnd();
    const after: string = markdown.slice(sectionThreeMatch.index).trimStart();
    return [before, '', chartMarkdown, '', after].join('\n').trim();
  }

  return [markdown.trim(), '', chartMarkdown].join('\n').trim();
}

/** 일시정지 사유 통계(카테고리 우선, fallback 시 원문)를 ASCII 막대 입력으로 정규화한다. */
function normalizePauseBars(
  reasons: FormattedPauseReasonCategorization,
): DistractionAsciiBar[] {
  const useRawFallback: boolean =
    reasons.isFallback || reasons.categories.length === 0;

  if (useRawFallback) {
    return reasons.rawStats.map(
      (raw: FormattedRawPauseReason): DistractionAsciiBar => ({
        label: raw.reason ?? '사유 미기입',
        weightValue: raw.totalMinutes,
        metricsText: `${raw.totalMinutes}분, ${raw.durationSharePercent.toFixed(1)}%, ${raw.count}건`,
      }),
    );
  }

  return reasons.categories.map(
    (cat: FormattedCategorizedPauseReason): DistractionAsciiBar => ({
      label: cat.category ?? '사유 미기입',
      weightValue: cat.totalMinutes,
      metricsText: `${cat.totalMinutes}분, ${cat.durationSharePercent.toFixed(1)}%, ${cat.count}건`,
    }),
  );
}

/** 계획 미달 조기종료 사유 통계(카테고리 우선, fallback 시 원문)를 ASCII 막대 입력으로 정규화한다. */
function normalizeEarlyEndBars(
  reasons: FormattedEarlyEndReasonCategorization,
): DistractionAsciiBar[] {
  const useRawFallback: boolean =
    reasons.isFallback || reasons.categories.length === 0;

  if (useRawFallback) {
    return reasons.rawStats.map(
      (raw: FormattedRawEarlyEndReason): DistractionAsciiBar => ({
        label: raw.reason ?? '사유 미기입',
        weightValue: raw.count,
        metricsText: `${raw.count}건, ${raw.countSharePercent.toFixed(1)}%`,
      }),
    );
  }

  return reasons.categories.map(
    (cat: FormattedCategorizedEarlyEndReason): DistractionAsciiBar => ({
      label: cat.category ?? '사유 미기입',
      weightValue: cat.count,
      metricsText: `${cat.count}건, ${cat.countSharePercent.toFixed(1)}%`,
    }),
  );
}

/** 막대 항목 목록을 한글 전각 폭을 고려해 정렬된 ASCII 막대 줄 배열로 변환한다. */
function renderBarLines(bars: readonly DistractionAsciiBar[]): string[] {
  const maxWeight: number = bars.reduce(
    (highest: number, bar: DistractionAsciiBar): number =>
      Math.max(highest, bar.weightValue),
    0,
  );
  const labelWidth: number = Math.min(
    MAX_LABEL_DISPLAY_WIDTH,
    bars.reduce(
      (widest: number, bar: DistractionAsciiBar): number =>
        Math.max(widest, measureDisplayWidth(bar.label)),
      4,
    ),
  );

  return bars.map((bar: DistractionAsciiBar): string => {
    const paddedLabel: string = padRightByDisplayWidth(bar.label, labelWidth);
    const barLength: number =
      maxWeight > 0 && bar.weightValue > 0
        ? Math.max(
            1,
            Math.round(
              (bar.weightValue / maxWeight) * DISTRACTION_MAX_BAR_WIDTH,
            ),
          )
        : 0;
    const barVisual: string = '█'
      .repeat(barLength)
      .padEnd(DISTRACTION_MAX_BAR_WIDTH, ' ');
    return `${paddedLabel} │ ${barVisual} (${bar.metricsText})`;
  });
}

/** 터미널/고정폭 폰트 기준 문자열 표시 폭을 계산한다 (한글·CJK 전각 = 2, 그 외 = 1). */
function measureDisplayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    width += isFullWidthChar(char) ? 2 : 1;
  }
  return width;
}

/** 표시 폭을 초과하면 `…`로 자르고, 부족하면 우측에 공백을 채워 열을 맞춘다. */
function padRightByDisplayWidth(text: string, targetWidth: number): string {
  const currentWidth: number = measureDisplayWidth(text);
  if (currentWidth <= targetWidth) {
    return `${text}${' '.repeat(targetWidth - currentWidth)}`;
  }

  let result = '';
  let usedWidth = 0;
  const maxContentWidth: number = Math.max(1, targetWidth - 1);

  for (const char of text) {
    const charWidth: number = isFullWidthChar(char) ? 2 : 1;
    if (usedWidth + charWidth > maxContentWidth) {
      break;
    }
    result += char;
    usedWidth += charWidth;
  }

  return `${result}…${' '.repeat(Math.max(0, targetWidth - usedWidth - 1))}`;
}

/** 한글 음절·자모 및 CJK 전각 문자 여부를 판별한다. */
function isFullWidthChar(char: string): boolean {
  const codePoint: number = char.codePointAt(0) ?? 0;
  return (
    (codePoint >= 0x1100 && codePoint <= 0x11ff) ||
    (codePoint >= 0x3000 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60)
  );
}
