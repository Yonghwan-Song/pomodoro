/**
 * [Role / Layer]
 * - Primary weekly AI report viewer component (`GET /ai-report/weekly/snapshot` & `GET /ai-report/weekly`).
 * - On week mount, performs a lightweight DB-only snapshot lookup (0 LLM calls) to display cached
 *   completed-week reports immediately with saved timestamp & cache badge; when no snapshot exists,
 *   prompts for explicit "리포트 생성", and when a snapshot exists, supports "다시 생성" (`refresh=true`).
 * - Renders Stage 3 summary metrics and Stage 4 Markdown with inline React charts for Section 2
 *   (distraction category bars + raw-reason drill-down) and Section 3 (SVG Box Plot + Dot Plot + 10m histogram).
 *
 * [Component / Call Flow]
 *   AiReport
 *     └─▶ WeeklyAiReportViewer({ startDate, endDate })
 *           ├─ useEffect (mount)      ──▶ fetchWeeklyAiReportSnapshot({ startDate, endDate, signal }) [0 LLM calls]
 *           ├─ handleGenerateReport() ──▶ fetchWeeklyAiReport({ startDate, endDate, refresh, signal })
 *           ├─ Checking panel (<progress> without noisy live region) & Generating panel
 *           ├─ Error banner (role="alert") & Fallback notices (when failed_llm or hasAnyReasonFallback)
 *           ├─ Cache badge (<time dateTime=...>) + SummaryMetricCards({ payload })
 *           ├─ CopyActionButton × 2 (Markdown / JSON) + JSON download button
 *           └─ WeeklyReportMarkdownBody ──▶ tokenizeReportMarkdown()
 *                 ├─ ReactMarkdown (remarkGfm + accessible scroll wrappers for <table> and <pre>)
 *                 ├─ DistractionCategoryChart        [replaces `{{DISTRACTION_CHART}}` inline]
 *                 └─ FocusRunDistributionChart       [replaces ASCII Box Plot block / placeholder inline]
 */
import {
  type ComponentPropsWithoutRef,
  type JSX,
  useEffect,
  useRef,
  useState,
} from 'react';
import ReactMarkdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  fetchWeeklyAiReport,
  fetchWeeklyAiReportSnapshot,
  type FormattedCategoryFocusStat,
  type FormattedCompletionMetrics,
  type FormattedFocusDurationRecommendations,
  type FormattedFocusEfficiency,
  type FormattedFocusRunMetrics,
  type FormattedTaskFocusStat,
  type FormattedWorkBreakdown,
  type WeeklyReportCacheMetadata,
  type WeeklyReportPayload,
  type WeeklyReportResponse,
  type WeeklyReportSnapshotLookupResponse,
} from '../../../api/aiReportApi';
import { DistractionCategoryChart } from './DistractionCategoryChart';
import { FocusRunDistributionChart } from './FocusRunDistributionChart';
import styles from './AiReport.module.css';

const IS_DEV_MODE: boolean = import.meta.env.DEV;
const COPY_FEEDBACK_DURATION_MS = 2000;
const DISTRACTION_CHART_PLACEHOLDER = '{{DISTRACTION_CHART}}';
const FOCUS_RUN_CHART_PLACEHOLDER = '{{FOCUS_RUN_DISTRIBUTION_CHART}}';
const ASCII_DISTRACTION_BLOCK_PATTERN =
  /```text\r?\n\[방해 요인 카테고리 분포[\s\S]*?```/;
const ASCII_FOCUS_RUN_BLOCK_PATTERN =
  /```text\r?\n\[무중단 집중 구간 박스플롯[\s\S]*?```/;

type ReportMarkdownBlock =
  | { kind: 'markdown'; content: string }
  | { kind: 'distractionChart' }
  | { kind: 'focusRunChart' };

interface ChartSlotMatch {
  kind: 'distractionChart' | 'focusRunChart';
  startIndex: number;
  endIndex: number;
}

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}

const SKIP_BOLD_FIX_NODE_TYPES: ReadonlySet<string> = new Set([
  'code',
  'inlineCode',
  'html',
  'strong',
]);

/**
 * 한국어 GFM 렌더링용 remark 플러그인 설정:
 * 1) `singleTilde: false` — 한국어 범위 표기(`10~20분`, `40~50분`)의 단일 `~` 두 개 사이가
 *    취소선(`<del>`)으로 오파싱되는 GFM 기본 동작을 비활성화한다 (`~~취소선~~`만 허용).
 * 2) `remarkFixKoreanBold` — CommonMark 우측 경계 규칙 때문에 `**...)**를`, `**"..."**는`처럼
 *    문장부호 + `**` + 한글 조사 조합이 볼드로 파싱되지 않고 `**`가 생문자로 남는 문제를 보정한다.
 */
const REMARK_PLUGINS: NonNullable<Options['remarkPlugins']> = [
  [remarkGfm, { singleTilde: false }],
  remarkFixKoreanBold,
];

/** VoiceOver skips identical consecutive status messages; track page-wide last message to vary with NBSP. */
let lastCopyStatusMessage = '';

export interface WeeklyAiReportViewerProps {
  startDate: string;
  endDate: string;
}

interface CopyActionButtonProps {
  label: string;
  copiedMessage: string;
  failedMessage: string;
  getText: () => string;
}

interface SummaryMetricCardsProps {
  payload: WeeklyReportPayload;
}

const MARKDOWN_COMPONENTS: Components = {
  table: ({
    children,
    ...props
  }: ComponentPropsWithoutRef<'table'>): JSX.Element => (
    <div
      tabIndex={0}
      role="region"
      aria-label="주간 리포트 데이터 표"
      className={styles.tableWrapper}
    >
      <table {...props}>{children}</table>
    </div>
  ),
  pre: ({
    children,
    ...props
  }: ComponentPropsWithoutRef<'pre'>): JSX.Element => (
    <pre tabIndex={0} {...props}>
      {children}
    </pre>
  ),
};

export function WeeklyAiReportViewer({
  startDate,
  endDate,
}: WeeklyAiReportViewerProps): JSX.Element {
  const [response, setResponse] = useState<WeeklyReportResponse | null>(null);
  const [isCheckingSnapshot, setIsCheckingSnapshot] = useState<boolean>(true);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect((): (() => void) => {
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsCheckingSnapshot(true);
    setErrorMessage(null);

    const loadSnapshot = async (): Promise<void> => {
      try {
        const lookup: WeeklyReportSnapshotLookupResponse =
          await fetchWeeklyAiReportSnapshot({
            startDate,
            endDate,
            signal: controller.signal,
          });
        if (!controller.signal.aborted) {
          setResponse(lookup.snapshot);
        }
      } catch {
        if (!controller.signal.aborted) {
          setErrorMessage(
            '저장된 리포트를 확인하지 못했습니다. 잠시 후 다시 시도하거나 리포트 생성 버튼을 눌러 주세요.',
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsCheckingSnapshot(false);
        }
      }
    };

    void loadSnapshot();

    return (): void => {
      controller.abort();
    };
  }, [startDate, endDate]);

  const handleGenerateReport = async (): Promise<void> => {
    if (isGenerating || isCheckingSnapshot) {
      return;
    }

    const shouldRefresh: boolean = response !== null;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsGenerating(true);
    setErrorMessage(null);

    try {
      const nextResponse: WeeklyReportResponse = await fetchWeeklyAiReport({
        startDate,
        endDate,
        refresh: shouldRefresh,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setResponse(nextResponse);
      }
    } catch {
      if (!controller.signal.aborted) {
        setErrorMessage(
          '주간 AI 리포트를 생성하지 못했습니다. 잠시 후 다시 시도해 주세요.',
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsGenerating(false);
      }
    }
  };

  const handleDownloadJson = (): void => {
    if (response === null) {
      return;
    }

    const jsonText: string = JSON.stringify(response, null, 2);
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url: string = URL.createObjectURL(blob);
    const link: HTMLAnchorElement = document.createElement('a');
    link.href = url;
    link.download = `weekly-ai-report-${response.payload.period.startDate}.json`;
    link.click();
    window.setTimeout((): void => {
      URL.revokeObjectURL(url);
    }, 1000);
  };

  const isBusy: boolean = isCheckingSnapshot || isGenerating;
  const actionButtonLabel: string =
    response === null
      ? `${startDate} ~ ${endDate} 리포트 생성`
      : `${startDate} ~ ${endDate} 다시 생성`;

  const reportStatusBadgeText: string = getReportStatusBadgeText(response);

  return (
    <section className={styles.experimentPanel} aria-label="주간 AI 집중 리포트">
      <div className={styles.experimentHeaderBar}>
        <div className={styles.experimentHeaderLeft}>
          <span className={styles.badgeExperiment}>Weekly AI Coaching</span>
          <h3 className={styles.experimentMainTitle}>
            주간 집중 분석 &amp; 코칭 리포트
          </h3>
          <p className={styles.experimentMainSubtitle}>
            코드로 계산한 정량 통계(5수 요약·IQR·10분 분포·분위수 추천)와 AI
            사유 카테고리화를 결합해 주간 코칭 브리핑을 생성합니다.
          </p>
        </div>
        <button
          type="button"
          className={styles.primaryActionButton}
          disabled={isBusy}
          onClick={handleGenerateReport}
        >
          {isGenerating ? (
            <>
              <progress
                aria-label="리포트 생성 중"
                className={styles.inlineSpinner}
              />
              리포트 생성 중…
            </>
          ) : isCheckingSnapshot ? (
            <>
              <progress
                aria-label="저장된 리포트 확인 중"
                className={styles.inlineSpinner}
              />
              스냅샷 확인 중…
            </>
          ) : (
            actionButtonLabel
          )}
        </button>
      </div>

      {errorMessage !== null && (
        <div role="alert" className={styles.errorBanner}>
          {errorMessage}
        </div>
      )}

      {isCheckingSnapshot && !isGenerating && response === null && (
        <div className={styles.checkingCard}>
          <progress
            aria-label="저장된 주간 AI 리포트 확인 중"
            className={styles.loadingSpinner}
          />
          <p className={styles.checkingText}>
            선택한 기간의 저장된 리포트를 확인하고 있습니다…
          </p>
        </div>
      )}

      {isGenerating && (
        <div className={styles.loadingCard}>
          <progress
            aria-label="주간 AI 리포트 생성 중"
            className={styles.loadingSpinner}
          />
          <h4>
            {response === null
              ? '주간 데이터를 분석하고 리포트를 작성하고 있습니다'
              : '최신 데이터로 주간 리포트를 다시 작성하고 있습니다'}
          </h4>
          <p>
            세션 통계 계산, 사유 카테고리화, AI 코칭 브리핑 생성까지 보통
            15~20초 정도 걸립니다.
          </p>
        </div>
      )}

      {!isBusy && response === null && errorMessage === null && (
        <div className={styles.emptyPromptCard}>
          <p className={styles.emptyPromptTitle}>
            선택한 기간: <strong>{startDate} ~ {endDate}</strong>
          </p>
          <p className={styles.emptyPromptText}>
            아직 저장된 리포트가 없습니다. 오른쪽 상단의{' '}
            <strong>리포트 생성</strong> 버튼을 누르면 해당 주차의 집중 분석
            리포트를 생성하고 저장합니다.
          </p>
        </div>
      )}

      {!isGenerating && response !== null && (
        <div className={styles.reportResultContainer}>
          {response.report.status === 'failed_llm' && (
            <div role="status" className={styles.warningBanner}>
              AI 서버 일시 과부하 등으로 코칭 문장을 생성하지 못해 정량 지표와
              분포 차트만 먼저 표시했습니다. 잠시 후 오른쪽 상단의{' '}
              <strong>다시 생성</strong> 버튼을 눌러 주세요.
            </div>
          )}

          {response.payload.hasAnyReasonFallback && (
            <div role="status" className={styles.warningBanner}>
              일부 사유 자동 분류가 일시 실패하여, 1단계 원문 사유를 그대로
              바탕으로 리포트를 작성했습니다.
            </div>
          )}

          <div className={styles.comparisonMetaToolbar}>
            <div className={styles.periodBadgeGroup}>
              <span className={styles.metaTag}>{reportStatusBadgeText}</span>
              <CacheMetadataBadge cache={response.cache} />
              <span className={styles.metaTag}>
                기간:{' '}
                <strong>
                  {response.payload.period.startDate} ~{' '}
                  {response.payload.period.endDate}
                </strong>
              </span>
              <span className={styles.metaTag}>
                세션:{' '}
                <strong>
                  {response.payload.focusEfficiency.total.sessionCount}개
                </strong>
              </span>
              {response.report.modelName !== null && (
                <span className={styles.metaTag}>
                  모델: <strong>{response.report.modelName}</strong>
                </span>
              )}
            </div>

            <div className={styles.utilityButtonGroup}>
              <CopyActionButton
                label="마크다운 복사"
                copiedMessage="마크다운 복사됨"
                failedMessage="복사 실패"
                getText={(): string =>
                  stripInlineChartPlaceholders(response.report.markdown)
                }
              />
              {IS_DEV_MODE && (
                <>
                  <CopyActionButton
                    label="JSON 복사"
                    copiedMessage="JSON 복사됨"
                    failedMessage="복사 실패"
                    getText={(): string => JSON.stringify(response, null, 2)}
                  />
                  <button
                    type="button"
                    className={styles.utilityButton}
                    onClick={handleDownloadJson}
                  >
                    JSON 다운로드
                  </button>
                </>
              )}
            </div>
          </div>

          {response.payload.hasData && (
            <>
              <SummaryMetricCards payload={response.payload} />
              <WorkBreakdownPanel
                workBreakdown={response.payload.workBreakdown}
              />
            </>
          )}

          <article className={styles.reportDocumentCard}>
            <WeeklyReportMarkdownBody
              markdown={response.report.markdown}
              payload={response.payload}
            />
          </article>

          {IS_DEV_MODE && (
            <details className={styles.experimentDetails}>
              <summary>정량 페이로드 원문(JSON) 및 진단 정보 보기</summary>
              <div className={styles.techDetailsContent}>
                <p>
                  리포트 상태: <code>{response.report.status}</code> · 일시정지
                  사유 분류: <code>{response.payload.pause.reasons.status}</code>{' '}
                  · 조기종료 사유 분류:{' '}
                  <code>
                    {response.payload.completion.earlyEndReasons.status}
                  </code>
                </p>
                <p>
                  스냅샷 캐시:{' '}
                  <code>{response.cache.hit ? 'hit' : 'miss'}</code> · DB 저장:{' '}
                  <code>{response.cache.saved ? 'saved' : 'not_saved'}</code> ·
                  프롬프트 버전: <code>{response.cache.promptVersion}</code>
                  {response.cache.cachedAt !== null && (
                    <>
                      {' '}
                      · 저장 시각:{' '}
                      <code>{formatCachedAtKst(response.cache.cachedAt)}</code>
                    </>
                  )}
                </p>
                {response.report.errorMessage !== null && (
                  <p>
                    리포트 생성 오류: <code>{response.report.errorMessage}</code>
                  </p>
                )}
                <pre tabIndex={0} className={styles.rawJsonPreview}>
                  {JSON.stringify(response.payload, null, 2)}
                </pre>
              </div>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * 스냅샷 캐시 메타데이터(`WeeklyReportCacheMetadata`)를 배지 형태로 표시한다.
 * - 캐시 히트 / 신규 저장 / 미저장(임시 결과) 상태를 시각적으로 구분하고 저장 시각은 `<time>`으로 표기한다.
 */
function CacheMetadataBadge({
  cache,
}: {
  cache: WeeklyReportCacheMetadata;
}): JSX.Element {
  if (cache.hit && cache.cachedAt !== null) {
    return (
      <span className={`${styles.metaTag} ${styles.metaTagCached}`}>
        캐시됨 ·{' '}
        <time dateTime={cache.cachedAt}>
          {formatCachedAtKst(cache.cachedAt)}
        </time>{' '}
        저장
      </span>
    );
  }

  if (cache.saved && cache.cachedAt !== null) {
    return (
      <span className={`${styles.metaTag} ${styles.metaTagCached}`}>
        새로 저장됨 ·{' '}
        <time dateTime={cache.cachedAt}>
          {formatCachedAtKst(cache.cachedAt)}
        </time>
      </span>
    );
  }

  return (
    <span className={`${styles.metaTag} ${styles.metaTagUncached}`}>
      임시 결과 (DB 미저장)
    </span>
  );
}

/**
 * 3단계 정량 페이로드(`WeeklyReportPayload`)의 주간 전체 핵심 지표를 4개 카드 그리드로 요약한다.
 */
function SummaryMetricCards({ payload }: SummaryMetricCardsProps): JSX.Element {
  const efficiency: FormattedFocusEfficiency = payload.focusEfficiency.total;
  const completion: FormattedCompletionMetrics = payload.completion.total;
  const focusRun: FormattedFocusRunMetrics = payload.focusRun.total;
  const recommendations: FormattedFocusDurationRecommendations | null =
    focusRun.recommendations;

  return (
    <div className={styles.summaryGrid} aria-label="주간 핵심 지표 요약">
      <div className={styles.summaryCard}>
        <span className={styles.summaryCardLabel}>총 집중 시간</span>
        <strong className={styles.summaryCardValue}>
          {formatDurationMinutes(efficiency.totalFocusMinutes)}
        </strong>
        <span className={styles.summaryCardSub}>
          집중 효율 {formatPercent(efficiency.focusRatePercent)} ·{' '}
          {efficiency.sessionCount}세션
        </span>
      </div>

      <div className={styles.summaryCard}>
        <span className={styles.summaryCardLabel}>계획 완주율</span>
        <strong className={styles.summaryCardValue}>
          {formatPercent(completion.plannedCompletionRatePercent)}
        </strong>
        <span className={styles.summaryCardSub}>
          완주 {completion.completedOrExceededCount} · 계획 미달{' '}
          {completion.genuineEarlyEndedCount} / 계획{' '}
          {completion.plannedSessionCount}
        </span>
      </div>

      <div className={styles.summaryCard}>
        <span className={styles.summaryCardLabel}>무중단 집중 중앙값</span>
        <strong className={styles.summaryCardValue}>
          {formatNullableMinutes(focusRun.medianFocusRunMinutes)}
        </strong>
        <span className={styles.summaryCardSub}>
          최장 {formatNullableMinutes(focusRun.maxFocusRunMinutes)} · IQR{' '}
          {formatNullableMinutes(focusRun.iqrFocusRunMinutes)}
        </span>
      </div>

      <div className={styles.summaryCard}>
        <span className={styles.summaryCardLabel}>다음 주 추천 집중시간</span>
        <strong className={styles.summaryCardValue}>
          {recommendations !== null
            ? `${recommendations.conservativeMinutes} / ${recommendations.recommendedMinutes} / ${recommendations.challengeMinutes}분`
            : '표본 부족'}
        </strong>
        <span className={styles.summaryCardSub}>
          안정(p50) · 권장(p65) · 도전(p75)
        </span>
      </div>
    </div>
  );
}

/**
 * 3단계 정량 페이로드의 카테고리 및 주요 태스크별 집중 시간·비중·집중 효율을 2열 카드로 요약한다.
 */
function WorkBreakdownPanel({
  workBreakdown,
}: {
  workBreakdown: FormattedWorkBreakdown;
}): JSX.Element | null {
  if (
    workBreakdown.categories.length === 0 &&
    workBreakdown.tasks.length === 0
  ) {
    return null;
  }

  return (
    <div
      className={styles.workBreakdownGrid}
      aria-label="카테고리 및 태스크별 집중 분포"
    >
      <div className={styles.workBreakdownCard}>
        <div className={styles.workBreakdownHeader}>
          <h4 className={styles.workBreakdownTitle}>카테고리별 집중 분포</h4>
          <span className={styles.workBreakdownMeta}>
            총 {workBreakdown.categories.length}개
          </span>
        </div>
        <ul role="list" className={styles.workBreakdownList}>
          {workBreakdown.categories.map(
            (item: FormattedCategoryFocusStat, index: number): JSX.Element => {
              const label: string = item.categoryName ?? '미분류';
              const barWidthPercent: number = Math.min(
                100,
                Math.max(0, item.focusSharePercent),
              );

              return (
                <li
                  key={`cat-${item.categoryName ?? 'unclassified'}-${index}`}
                  className={styles.workBreakdownRow}
                >
                  <div className={styles.workBreakdownRowTop}>
                    <span className={styles.workBreakdownLabel}>{label}</span>
                    <span className={styles.workBreakdownStats}>
                      <strong>
                        {formatDurationMinutes(item.totalFocusMinutes)}
                      </strong>{' '}
                      ({item.focusSharePercent}%) · 효율{' '}
                      {formatPercent(item.focusRatePercent)}
                    </span>
                  </div>
                  <div className={styles.workBreakdownBarTrack} aria-hidden="true">
                    <span
                      className={styles.workBreakdownBarFillCategory}
                      style={{ width: `${barWidthPercent}%` }}
                    />
                  </div>
                </li>
              );
            },
          )}
        </ul>
      </div>

      <div className={styles.workBreakdownCard}>
        <div className={styles.workBreakdownHeader}>
          <h4 className={styles.workBreakdownTitle}>주요 태스크별 집중 분포</h4>
          <span className={styles.workBreakdownMeta}>
            {workBreakdown.totalTaskCount > workBreakdown.tasks.length
              ? `상위 ${workBreakdown.tasks.length}개 / 총 ${workBreakdown.totalTaskCount}개`
              : `총 ${workBreakdown.totalTaskCount}개`}
          </span>
        </div>
        <ul role="list" className={styles.workBreakdownList}>
          {workBreakdown.tasks.map(
            (item: FormattedTaskFocusStat, index: number): JSX.Element => {
              const label: string =
                item.taskContent ??
                (item.taskId !== null ? `태스크 (${item.taskId})` : '태스크 미지정');
              const barWidthPercent: number = Math.min(
                100,
                Math.max(0, item.focusSharePercent),
              );

              return (
                <li
                  key={`task-${item.taskId ?? item.taskContent ?? 'unassigned'}-${index}`}
                  className={styles.workBreakdownRow}
                >
                  <div className={styles.workBreakdownRowTop}>
                    <span className={styles.workBreakdownLabelGroup}>
                      <span className={styles.workBreakdownLabel}>{label}</span>
                      {item.categoryName !== null && (
                        <span className={styles.workBreakdownCategoryPill}>
                          {item.categoryName}
                        </span>
                      )}
                    </span>
                    <span className={styles.workBreakdownStats}>
                      <strong>
                        {formatDurationMinutes(item.totalFocusMinutes)}
                      </strong>{' '}
                      ({item.focusSharePercent}%) · 효율{' '}
                      {formatPercent(item.focusRatePercent)}
                    </span>
                  </div>
                  <div className={styles.workBreakdownBarTrack} aria-hidden="true">
                    <span
                      className={styles.workBreakdownBarFillTask}
                      style={{ width: `${barWidthPercent}%` }}
                    />
                  </div>
                </li>
              );
            },
          )}
        </ul>
      </div>
    </div>
  );
}

/**
 * 접근성(버튼 외부 role="status" 라이브 리전, 실패 피드백, 비활성화 금지, VoiceOver 반복 공지 보정)을 준수한 복사 버튼.
 */
function CopyActionButton({
  label,
  copiedMessage,
  failedMessage,
  getText,
}: CopyActionButtonProps): JSX.Element {
  const [feedbackState, setFeedbackState] = useState<
    'idle' | 'copied' | 'failed'
  >('idle');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const resetTimerRef = useRef<number | null>(null);

  useEffect((): (() => void) => {
    return (): void => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const announceFeedback = (ok: boolean): void => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
    }

    const baseMessage: string = ok ? copiedMessage : failedMessage;
    const nextMessage: string =
      baseMessage === lastCopyStatusMessage ? `${baseMessage}\u00A0` : baseMessage;
    lastCopyStatusMessage = nextMessage;

    setFeedbackState(ok ? 'copied' : 'failed');
    setStatusMessage(nextMessage);

    resetTimerRef.current = window.setTimeout((): void => {
      setFeedbackState('idle');
      setStatusMessage('');
      resetTimerRef.current = null;
    }, COPY_FEEDBACK_DURATION_MS);
  };

  const handleCopy = async (): Promise<void> => {
    const text: string = getText();
    if (text.length === 0) {
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      announceFeedback(true);
    } catch {
      announceFeedback(false);
    }
  };

  return (
    <span className={styles.copyActionWrapper}>
      <button
        type="button"
        className={styles.utilityButton}
        data-copied={feedbackState === 'copied' ? '' : undefined}
        data-failed={feedbackState === 'failed' ? '' : undefined}
        onClick={handleCopy}
      >
        {label}
      </button>
      <span
        role="status"
        className={styles.copyStatusTip}
        data-visible={feedbackState !== 'idle' ? '' : undefined}
        data-failed={feedbackState === 'failed' ? '' : undefined}
      >
        {statusMessage}
      </span>
    </span>
  );
}

/**
 * 마크다운 본문 안의 인라인 차트 슬롯(`{{DISTRACTION_CHART}}`, 백엔드 ASCII Focus Run 블록)을
 * 각각 인터랙티브 React 차트 컴포넌트로 치환해 렌더링한다.
 */
function WeeklyReportMarkdownBody({
  markdown,
  payload,
}: {
  markdown: string;
  payload: WeeklyReportPayload;
}): JSX.Element {
  if (!payload.hasData) {
    return (
      <div className={styles.markdownBody}>
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          components={MARKDOWN_COMPONENTS}
        >
          {stripInlineChartPlaceholders(markdown)}
        </ReactMarkdown>
      </div>
    );
  }

  const blocks: ReportMarkdownBlock[] = tokenizeReportMarkdown(markdown);

  return (
    <>
      {blocks.map((block: ReportMarkdownBlock, index: number): JSX.Element => {
        if (block.kind === 'distractionChart') {
          return (
            <DistractionCategoryChart
              key={`slot-distraction-${index}`}
              pause={payload.pause}
              completion={payload.completion}
            />
          );
        }

        if (block.kind === 'focusRunChart') {
          return (
            <FocusRunDistributionChart
              key={`slot-focus-run-${index}`}
              focusRun={payload.focusRun}
            />
          );
        }

        return (
          <div key={`slot-md-${index}`} className={styles.markdownBody}>
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              components={MARKDOWN_COMPONENTS}
            >
              {block.content}
            </ReactMarkdown>
          </div>
        );
      })}
    </>
  );
}

/**
 * 마크다운 본문에서 방해 요인 차트 슬롯과 Focus Run 차트 슬롯 위치를 찾아
 * 순서대로 `ReportMarkdownBlock[]`으로 분할한다.
 */
function tokenizeReportMarkdown(markdown: string): ReportMarkdownBlock[] {
  const slots: ChartSlotMatch[] = [];

  const distractionSlot: ChartSlotMatch | null =
    findDistractionChartSlot(markdown);
  if (distractionSlot !== null) {
    slots.push(distractionSlot);
  }

  const focusRunSlot: ChartSlotMatch | null = findFocusRunChartSlot(markdown);
  if (focusRunSlot !== null) {
    slots.push(focusRunSlot);
  }

  slots.sort(
    (a: ChartSlotMatch, b: ChartSlotMatch): number =>
      a.startIndex - b.startIndex,
  );

  const blocks: ReportMarkdownBlock[] = [];
  let cursor = 0;

  for (const slot of slots) {
    if (slot.startIndex < cursor) {
      continue;
    }

    const precedingText: string = stripInlineChartPlaceholders(
      markdown.slice(cursor, slot.startIndex),
    );
    if (precedingText.length > 0) {
      blocks.push({ kind: 'markdown', content: precedingText });
    }

    blocks.push({ kind: slot.kind });
    cursor = slot.endIndex;
  }

  const trailingText: string = stripInlineChartPlaceholders(
    markdown.slice(cursor),
  );
  if (trailingText.length > 0) {
    blocks.push({ kind: 'markdown', content: trailingText });
  }

  if (distractionSlot === null) {
    blocks.push({ kind: 'distractionChart' });
  }

  return blocks;
}

/** 2번 섹션 방해 요인 차트 슬롯(백엔드 ASCII 블록, `{{DISTRACTION_CHART}}`, 또는 `### 3.` 직전) 위치를 찾는다. */
function findDistractionChartSlot(markdown: string): ChartSlotMatch | null {
  const asciiMatch: RegExpExecArray | null =
    ASCII_DISTRACTION_BLOCK_PATTERN.exec(markdown);
  if (asciiMatch !== null) {
    return {
      kind: 'distractionChart',
      startIndex: asciiMatch.index,
      endIndex: asciiMatch.index + asciiMatch[0].length,
    };
  }

  const placeholderIndex: number = markdown.indexOf(
    DISTRACTION_CHART_PLACEHOLDER,
  );
  if (placeholderIndex >= 0) {
    return {
      kind: 'distractionChart',
      startIndex: placeholderIndex,
      endIndex: placeholderIndex + DISTRACTION_CHART_PLACEHOLDER.length,
    };
  }

  const sectionThreeMatch: RegExpExecArray | null = /^###\s*3\./m.exec(
    markdown,
  );
  if (sectionThreeMatch !== null && sectionThreeMatch.index > 0) {
    return {
      kind: 'distractionChart',
      startIndex: sectionThreeMatch.index,
      endIndex: sectionThreeMatch.index,
    };
  }

  return null;
}

/** 3번 섹션 Focus Run 차트 슬롯(백엔드 ASCII 블록 또는 `{{FOCUS_RUN_DISTRIBUTION_CHART}}`) 위치를 찾는다. */
function findFocusRunChartSlot(markdown: string): ChartSlotMatch | null {
  const asciiMatch: RegExpExecArray | null =
    ASCII_FOCUS_RUN_BLOCK_PATTERN.exec(markdown);
  if (asciiMatch !== null) {
    return {
      kind: 'focusRunChart',
      startIndex: asciiMatch.index,
      endIndex: asciiMatch.index + asciiMatch[0].length,
    };
  }

  const placeholderIndex: number = markdown.indexOf(
    FOCUS_RUN_CHART_PLACEHOLDER,
  );
  if (placeholderIndex >= 0) {
    return {
      kind: 'focusRunChart',
      startIndex: placeholderIndex,
      endIndex: placeholderIndex + FOCUS_RUN_CHART_PLACEHOLDER.length,
    };
  }

  return null;
}

/** 클립보드 복사용 마크다운에서 클라이언트 전용 차트 플레이스홀더 줄을 제거한다. */
function stripInlineChartPlaceholders(markdown: string): string {
  return markdown
    .split(DISTRACTION_CHART_PLACEHOLDER)
    .join('')
    .split(FOCUS_RUN_CHART_PLACEHOLDER)
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * CommonMark 파싱 후 `text` 노드로 남은 `**텍스트**` 패턴(예: `**형태(Right-skewed)**를`,
 * `**"문장"**는`)을 `strong` AST 노드로 변환하는 커스텀 remark 플러그인.
 * - 코드 블록(`code`)·인라인 코드(`inlineCode`)·HTML 노드는 건드리지 않는다.
 */
function remarkFixKoreanBold(): (tree: MdastNode) => void {
  return (tree: MdastNode): void => {
    transformKoreanBoldInNode(tree);
  };
}

/** AST 트리를 순회하며 `text` 노드 내 미파싱 `**...**` 구간을 `strong` 노드로 치환한다. */
function transformKoreanBoldInNode(node: MdastNode): void {
  if (
    !Array.isArray(node.children) ||
    SKIP_BOLD_FIX_NODE_TYPES.has(node.type)
  ) {
    return;
  }

  const boldPattern = /\*\*([^*\n]+?)\*\*/g;
  const nextChildren: MdastNode[] = [];

  for (const child of node.children) {
    if (
      child.type === 'text' &&
      typeof child.value === 'string' &&
      child.value.includes('**')
    ) {
      let lastIndex = 0;
      let hasReplacement = false;
      boldPattern.lastIndex = 0;

      let match: RegExpExecArray | null = boldPattern.exec(child.value);
      while (match !== null) {
        const innerText: string = match[1];
        const isFlankedByWhitespace: boolean = /^\s|\s$/.test(innerText);

        if (!isFlankedByWhitespace && innerText.length > 0) {
          hasReplacement = true;
          if (match.index > lastIndex) {
            nextChildren.push({
              type: 'text',
              value: child.value.slice(lastIndex, match.index),
            });
          }
          nextChildren.push({
            type: 'strong',
            children: [{ type: 'text', value: innerText }],
          });
          lastIndex = match.index + match[0].length;
        }

        match = boldPattern.exec(child.value);
      }

      if (!hasReplacement) {
        nextChildren.push(child);
      } else if (lastIndex < child.value.length) {
        nextChildren.push({
          type: 'text',
          value: child.value.slice(lastIndex),
        });
      }
    } else {
      transformKoreanBoldInNode(child);
      nextChildren.push(child);
    }
  }

  node.children = nextChildren;
}

/** 리포트 응답 상태에 따른 메타 배지 텍스트를 반환한다. */
function getReportStatusBadgeText(
  response: WeeklyReportResponse | null,
): string {
  if (response === null) {
    return '';
  }
  if (response.report.status === 'skipped_no_data') {
    return '데이터 없음 (LLM 호출 생략)';
  }
  if (response.report.status === 'failed_llm') {
    return 'AI 서술 생성 실패 (정량 리포트 표시)';
  }
  if (response.report.status === 'generated') {
    return 'AI 리포트 생성 완료';
  }
  return '리포트 수신 완료';
}

/** 분 단위 수치를 읽기 쉬운 시간+분 문자열(예: 125.4 → "2시간 5.4분")로 변환한다. */
function formatDurationMinutes(totalMinutes: number): string {
  const hours: number = Math.floor(totalMinutes / 60);
  const remainingMinutes: number = Number((totalMinutes % 60).toFixed(1));
  if (hours <= 0) {
    return `${remainingMinutes}분`;
  }
  if (remainingMinutes === 0) {
    return `${hours}시간`;
  }
  return `${hours}시간 ${remainingMinutes}분`;
}

/** nullable 분 수치를 표시 문자열로 변환한다. */
function formatNullableMinutes(value: number | null): string {
  if (value === null) {
    return '-';
  }
  return `${value}분`;
}

/** ISO-8601 스냅샷 저장 시각을 KST(`YYYY-MM-DD HH:mm`) 표시 문자열로 변환한다. */
function formatCachedAtKst(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp;
  }

  const parts: Intl.DateTimeFormatPart[] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const partTypeToValueMap = new Map<string, string>();
  for (const part of parts) {
    partTypeToValueMap.set(part.type, part.value);
  }

  const year: string = partTypeToValueMap.get('year') ?? '';
  const month: string = partTypeToValueMap.get('month') ?? '';
  const day: string = partTypeToValueMap.get('day') ?? '';
  const hour: string = partTypeToValueMap.get('hour') ?? '';
  const minute: string = partTypeToValueMap.get('minute') ?? '';

  return `${year}-${month}-${day} ${hour}:${minute}`;
}

/** nullable 퍼센트 수치를 표시 문자열로 변환한다. */
function formatPercent(value: number | null): string {
  if (value === null) {
    return '-';
  }
  return `${value}%`;
}
