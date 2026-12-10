/**
 * [Role / Layer]
 * - Interactive inline chart component for Section 2 ("실질 방해 요인 진단") of the weekly AI report.
 * - Visualizes Stage 3 categorized pause durations (`payload.pause.reasons`) and genuine early-end
 *   counts (`payload.completion.earlyEndReasons`) as horizontal bar charts with native `<details>`
 *   drill-down panels revealing preserved `sourceReasons` raw user notes.
 *
 * [Component / Call Flow]
 *   WeeklyAiReportViewer (inline slot at `{{DISTRACTION_CHART}}`)
 *     └─▶ DistractionCategoryChart({ pause, completion })
 *           ├─ buildPauseBarItems(pause.reasons)           → normalized horizontal bar items (categorized or fallback raw)
 *           ├─ buildEarlyEndBarItems(completion.earlyEndReasons)
 *           └─ DistractionBarPanel × 2 (Pause panel + Genuine Early-End panel)
 *                 └─ DistractionBarRow (expandable `<details>` when sourceReasons exist, static row otherwise)
 */
import type { JSX } from 'react';
import type {
  FormattedCategorizedEarlyEndReason,
  FormattedCategorizedPauseReason,
  FormattedEarlyEndReasonCategorization,
  FormattedPauseReasonCategorization,
  FormattedRawEarlyEndReason,
  FormattedRawPauseReason,
  WeeklyReportPayload,
} from '../../../api/aiReportApi';
import styles from './AiReport.module.css';

export interface DistractionCategoryChartProps {
  pause: WeeklyReportPayload['pause'];
  completion: WeeklyReportPayload['completion'];
}

interface SourceReasonRow {
  text: string;
  metricLabel: string;
}

interface DistractionBarItem {
  key: string;
  label: string;
  isUnspecified: boolean;
  sharePercent: number;
  metricLabel: string;
  sourceReasons: SourceReasonRow[];
}

interface DistractionBarPanelProps {
  title: string;
  summaryText: string;
  emptyMessage: string;
  isFallback: boolean;
  tone: 'pause' | 'earlyEnd';
  items: DistractionBarItem[];
}

interface DistractionBarRowProps {
  item: DistractionBarItem;
  tone: 'pause' | 'earlyEnd';
}

export function DistractionCategoryChart({
  pause,
  completion,
}: DistractionCategoryChartProps): JSX.Element | null {
  const pauseItems: DistractionBarItem[] = buildPauseBarItems(pause.reasons);
  const earlyEndItems: DistractionBarItem[] = buildEarlyEndBarItems(
    completion.earlyEndReasons,
  );

  if (pauseItems.length === 0 && earlyEndItems.length === 0) {
    return null;
  }

  const pauseSummary: string = `총 ${pause.total.pauseCount}건 · ${formatMinutes(pause.total.totalPauseMinutes)}`;
  const earlyEndSummary: string = `계획 미달 ${completion.total.genuineEarlyEndedCount}건 / 계획 ${completion.total.plannedSessionCount}건`;

  const hasAnyDrilldown: boolean =
    pauseItems.some(
      (item: DistractionBarItem): boolean => item.sourceReasons.length > 0,
    ) ||
    earlyEndItems.some(
      (item: DistractionBarItem): boolean => item.sourceReasons.length > 0,
    );

  return (
    <section
      className={styles.distractionChartCard}
      aria-label="일시정지 및 조기종료 방해 요인 분포 차트"
    >
      <div className={styles.distractionChartHeader}>
        <span className={styles.distractionChartTitle}>
          방해 요인 카테고리 분포 (일시정지 · 계획 미달 조기종료)
        </span>
        {hasAnyDrilldown && (
          <span className={styles.distractionChartHint}>
            항목을 클릭하면 실제 원문 사유를 확인할 수 있습니다
          </span>
        )}
      </div>

      <div className={styles.distractionChartGrid}>
        <DistractionBarPanel
          title="일시정지 요인 (중단 시간 기준)"
          summaryText={pauseSummary}
          emptyMessage="이번 주 일시정지 기록이 없습니다."
          isFallback={pause.reasons.isFallback}
          tone="pause"
          items={pauseItems}
        />
        <DistractionBarPanel
          title="계획 미달 조기종료 요인 (건수 기준)"
          summaryText={earlyEndSummary}
          emptyMessage="이번 주 계획 미달 조기종료가 없습니다."
          isFallback={completion.earlyEndReasons.isFallback}
          tone="earlyEnd"
          items={earlyEndItems}
        />
      </div>
    </section>
  );
}

/**
 * 단일 사건(일시정지 또는 조기종료)의 카테고리 가로 막대 목록 패널을 렌더링한다.
 */
function DistractionBarPanel({
  title,
  summaryText,
  emptyMessage,
  isFallback,
  tone,
  items,
}: DistractionBarPanelProps): JSX.Element {
  return (
    <div className={styles.distractionPanel}>
      <div className={styles.distractionPanelHeader}>
        <span className={styles.distractionPanelTitle}>{title}</span>
        <span className={styles.distractionPanelSummary}>{summaryText}</span>
      </div>

      {isFallback && items.length > 0 && (
        <p className={styles.distractionFallbackNote}>
          자동 분류 일시 실패로 원문 사유 기준으로 표시합니다.
        </p>
      )}

      {items.length === 0 ? (
        <p className={styles.distractionEmptyText}>{emptyMessage}</p>
      ) : (
        <div className={styles.distractionBarList}>
          {items.map(
            (item: DistractionBarItem): JSX.Element => (
              <DistractionBarRow key={item.key} item={item} tone={tone} />
            ),
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 개별 카테고리 가로 막대 행을 렌더링한다.
 * - `sourceReasons`가 있으면 네이티브 `<details>` 아코디언으로 원문 사유 드릴다운을 제공한다.
 * - `<summary>` 안에 헤딩 태그를 넣지 않고 일반 텍스트/레이아웃만 배치해 스크린리더 호환성을 지킨다.
 */
function DistractionBarRow({
  item,
  tone,
}: DistractionBarRowProps): JSX.Element {
  const fillClassName: string = getBarFillClassName({
    tone,
    isUnspecified: item.isUnspecified,
  });
  const clampedWidthPercent: number = clampBarWidthPercent(item.sharePercent);

  const barHeaderContent: JSX.Element = (
    <span className={styles.distractionRowContent}>
      <span className={styles.distractionRowTop}>
        <span
          className={
            item.isUnspecified
              ? styles.distractionLabelMuted
              : styles.distractionLabel
          }
        >
          {item.label}
        </span>
        <span className={styles.distractionMetric}>{item.metricLabel}</span>
      </span>
      <span className={styles.distractionBarTrack} aria-hidden="true">
        <span
          className={`${styles.distractionBarFill} ${fillClassName}`}
          style={{ width: `${clampedWidthPercent}%` }}
        />
      </span>
    </span>
  );

  if (item.sourceReasons.length === 0) {
    return <div className={styles.distractionStaticRow}>{barHeaderContent}</div>;
  }

  return (
    <details className={styles.distractionAccordionItem}>
      <summary className={styles.distractionAccordionSummary}>
        {barHeaderContent}
      </summary>
      <ul className={styles.sourceReasonList}>
        {item.sourceReasons.map(
          (source: SourceReasonRow, index: number): JSX.Element => (
            <li
              key={`${item.key}-src-${index}`}
              className={styles.sourceReasonItem}
            >
              <span className={styles.sourceReasonText}>{source.text}</span>
              <span className={styles.sourceReasonMetric}>
                {source.metricLabel}
              </span>
            </li>
          ),
        )}
      </ul>
    </details>
  );
}

/** 일시정지 사유 카테고리화 결과를 가로 막대 표시 모델(`DistractionBarItem[]`)로 변환한다. */
function buildPauseBarItems(
  reasons: FormattedPauseReasonCategorization,
): DistractionBarItem[] {
  const useRawFallback: boolean =
    reasons.isFallback || reasons.categories.length === 0;

  if (useRawFallback) {
    return reasons.rawStats.map(
      (raw: FormattedRawPauseReason, index: number): DistractionBarItem => {
        const isUnspecified: boolean = raw.reason === null;
        return {
          key: `pause-raw-${index}-${raw.reason ?? 'unspecified'}`,
          label: raw.reason ?? '사유 미기입',
          isUnspecified,
          sharePercent: raw.durationSharePercent,
          metricLabel: `${formatMinutes(raw.totalMinutes)} (${formatPercent(raw.durationSharePercent)} · ${raw.count}건)`,
          sourceReasons: [],
        };
      },
    );
  }

  return reasons.categories.map(
    (
      cat: FormattedCategorizedPauseReason,
      index: number,
    ): DistractionBarItem => {
      const isUnspecified: boolean = cat.category === null;
      const sourceReasons: SourceReasonRow[] = isUnspecified
        ? []
        : cat.sourceReasons.map(
            (src: FormattedRawPauseReason): SourceReasonRow => ({
              text: src.reason ?? '사유 미기입',
              metricLabel: `${formatMinutes(src.totalMinutes)} · ${src.count}건 (${formatPercent(src.durationSharePercent)})`,
            }),
          );

      return {
        key: `pause-cat-${index}-${cat.category ?? 'unspecified'}`,
        label: cat.category ?? '사유 미기입',
        isUnspecified,
        sharePercent: cat.durationSharePercent,
        metricLabel: `${formatMinutes(cat.totalMinutes)} (${formatPercent(cat.durationSharePercent)} · ${cat.count}건)`,
        sourceReasons,
      };
    },
  );
}

/** 계획 미달 조기종료 사유 카테고리화 결과를 가로 막대 표시 모델(`DistractionBarItem[]`)로 변환한다. */
function buildEarlyEndBarItems(
  reasons: FormattedEarlyEndReasonCategorization,
): DistractionBarItem[] {
  const useRawFallback: boolean =
    reasons.isFallback || reasons.categories.length === 0;

  if (useRawFallback) {
    return reasons.rawStats.map(
      (raw: FormattedRawEarlyEndReason, index: number): DistractionBarItem => {
        const isUnspecified: boolean = raw.reason === null;
        return {
          key: `early-raw-${index}-${raw.reason ?? 'unspecified'}`,
          label: raw.reason ?? '사유 미기입',
          isUnspecified,
          sharePercent: raw.countSharePercent,
          metricLabel: `${raw.count}건 (${formatPercent(raw.countSharePercent)})`,
          sourceReasons: [],
        };
      },
    );
  }

  return reasons.categories.map(
    (
      cat: FormattedCategorizedEarlyEndReason,
      index: number,
    ): DistractionBarItem => {
      const isUnspecified: boolean = cat.category === null;
      const sourceReasons: SourceReasonRow[] = isUnspecified
        ? []
        : cat.sourceReasons.map(
            (src: FormattedRawEarlyEndReason): SourceReasonRow => ({
              text: src.reason ?? '사유 미기입',
              metricLabel: `${src.count}건 (${formatPercent(src.countSharePercent)})`,
            }),
          );

      return {
        key: `early-cat-${index}-${cat.category ?? 'unspecified'}`,
        label: cat.category ?? '사유 미기입',
        isUnspecified,
        sharePercent: cat.countSharePercent,
        metricLabel: `${cat.count}건 (${formatPercent(cat.countSharePercent)})`,
        sourceReasons,
      };
    },
  );
}

/** 막대 색상 CSS 클래스를 사건 유형과 미기입 여부에 따라 선택한다. */
function getBarFillClassName({
  tone,
  isUnspecified,
}: {
  tone: 'pause' | 'earlyEnd';
  isUnspecified: boolean;
}): string {
  if (isUnspecified) {
    return styles.barFillMuted;
  }
  if (tone === 'pause') {
    return styles.barFillPause;
  }
  return styles.barFillEarlyEnd;
}

/** 비중(%)을 시각적 막대 폭(0~100%)으로 변환하되, 0보다 큰 값은 최소 2% 폭이 보이도록 보정한다. */
function clampBarWidthPercent(sharePercent: number): number {
  if (!Number.isFinite(sharePercent) || sharePercent <= 0) {
    return 0;
  }
  if (sharePercent >= 100) {
    return 100;
  }
  return Math.max(2, sharePercent);
}

/** 분 수치를 깔끔한 문자열(예: `145.4분`)로 포맷한다. */
function formatMinutes(minutes: number): string {
  return `${minutes}분`;
}

/** 퍼센트 수치를 소수점 1자리 이내 문자열로 포맷한다. */
function formatPercent(percent: number): string {
  return `${percent}%`;
}
