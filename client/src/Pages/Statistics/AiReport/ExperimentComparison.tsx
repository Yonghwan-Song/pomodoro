import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  createWeeklyExperiment,
  loadWeeklyExperiment,
  WeeklyExperiment,
  ExperimentVariant,
} from '../../../api/aiReportApi';
import styles from './AiReport.module.css';

/**
 * LLM이 출력할 수 있는 LaTeX 표기(예: $\rightarrow$, $\Delta$)를
 * 깔끔한 마크다운 렌더링을 위해 일반 유니코드 기호로 치환하는 텍스트 정제 함수
 */
function cleanMarkdown(text: string): string {
  if (!text) return '';
  return text
    .replace(/\$\\rightarrow\$/g, '→')
    .replace(/\\rightarrow/g, '→')
    .replace(/\$\\Rightarrow\$/g, '⇒')
    .replace(/\\Rightarrow/g, '⇒')
    .replace(/\$\\Delta\$/g, 'Δ')
    .replace(/\\Delta/g, 'Δ');
}

/**
 * [1번 영역] 실험 타이틀, 설명 및 비교 실행 액션 버튼을 포함하는 헤더 툴바
 */
interface ExperimentHeaderBarProps {
  startDate: string;
  endDate: string;
  loading: boolean;
  onExecute: () => void;
}

function ExperimentHeaderBar({
  startDate,
  endDate,
  loading,
  onExecute,
}: ExperimentHeaderBarProps) {
  return (
    <div className={styles.experimentHeaderBar}>
      <div className={styles.experimentHeaderLeft}>
        <span className={styles.badgeExperiment}>A/B Research Lab</span>
        <h3 className={styles.experimentMainTitle}>
          주간 과정 기반 리포트 비교
        </h3>
        <p className={styles.experimentMainSubtitle}>
          동일한 주간 세션 데이터를 바탕으로 <strong>기본 서술형(A)</strong>과{' '}
          <strong>EDA 통계 렌즈 및 인과 프롬프트(B)</strong>의 분석 깊이를
          비교합니다.
        </p>
      </div>
      <button
        type="button"
        className={`${styles.primaryActionButton} ${loading ? styles.loadingBtn : ''}`}
        disabled={loading}
        onClick={onExecute}
      >
        {loading ? (
          <>
            <span className={styles.spinner} />
            AI 비교 리포트 생성 중…
          </>
        ) : (
          // The two variables below are obtained as props from ExperimentComparison's parent component.
          `✨ ${startDate} ~ ${endDate} 비교 실행`
        )}
      </button>
    </div>
  );
}

/**
 * [2번 영역] 이번 세션에서 실행하여 저장된 이전 결과들을 선택할 수 있는 드롭다운 바
 */
interface SavedRunsSelectorProps {
  runs: { id: string; label: string }[];
  loading: boolean;
  onSelect: (id: string) => void;
}

function SavedRunsSelector({
  runs,
  loading,
  onSelect,
}: SavedRunsSelectorProps) {
  return (
    <div className={styles.savedRunsBar}>
      <span className={styles.savedRunsLabel}>🕒 이번 세션 저장된 실행:</span>
      <select
        className={styles.savedRunsSelect}
        disabled={loading}
        value=""
        onChange={(e) => {
          if (e.target.value) onSelect(e.target.value);
        }}
      >
        <option value="">이전 실행 결과 선택...</option>
        {runs.map((r) => (
          <option key={r.id} value={r.id}>
            {r.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * [3번 영역] 결과 생성 후 표시되는 기간/모델 정보 태그 및 유틸리티 버튼(상세 보기 토글, JSON 다운로드) 툴바
 */
interface ComparisonMetaToolbarProps {
  startDateKst: string;
  endDateInclusiveKst: string;
  model: string;
  revealed: boolean;
  onToggleRevealed: () => void;
  onDownload: () => void;
}

function ComparisonMetaToolbar({
  startDateKst,
  endDateInclusiveKst,
  model,
  revealed,
  onToggleRevealed,
  onDownload,
}: ComparisonMetaToolbarProps) {
  return (
    <div className={styles.comparisonMetaToolbar}>
      <div className={styles.periodBadgeGroup}>
        <span className={styles.metaTag}>
          📅 기간:{' '}
          <strong>
            {startDateKst} ~ {endDateInclusiveKst}
          </strong>
        </span>
        <span className={styles.metaTag}>
          🤖 모델: <strong>{model}</strong>
        </span>
      </div>

      <div className={styles.utilityButtonGroup}>
        <button
          type="button"
          className={`${styles.utilityButton} ${revealed ? styles.utilityButtonActive : ''}`}
          onClick={onToggleRevealed}
        >
          {revealed ? '👁️ 분석 방식 닫기' : '🔍 분석 방식 상세 보기'}
        </button>
        <button
          type="button"
          className={styles.utilityButton}
          onClick={onDownload}
        >
          💾 JSON 데이터 받기
        </button>
      </div>
    </div>
  );
}

/**
 * [4번 영역 세부] A/B 각 리포트 변형(Variant)의 헤더, 설명 카드 및 마크다운 본문을 렌더링하는 개별 컬럼 컴포넌트
 */
interface ExperimentVariantColumnProps {
  index: number;
  variantKey: 'A' | 'B';
  variant: ExperimentVariant;
  revealed: boolean;
}

function ExperimentVariantColumn({
  index,
  variantKey,
  variant,
  revealed,
}: ExperimentVariantColumnProps) {
  const isEda = variantKey === 'B';

  return (
    <article
      className={`${styles.experimentColumn} ${isEda ? styles.columnAdvanced : styles.columnBaseline}`}
      aria-label={`리포트 ${index + 1}`}
    >
      {/* Column Header Card */}
      <div className={styles.columnHeaderCard}>
        <div className={styles.columnTitleRow}>
          <span
            className={`${styles.columnBadge} ${isEda ? styles.badgeB : styles.badgeA}`}
          >
            리포트 {index + 1}
          </span>
          <h4 className={styles.columnName}>
            {isEda ? 'EDA 통계 렌즈 + CoT 분석' : '기본 과정 서술형 분석'}
          </h4>
        </div>

        {/* Method & Data Explanation Card (Always or when revealed) */}
        {revealed && (
          <div className={styles.methodExplainerBox}>
            <div className={styles.explainerItem}>
              <span className={styles.explainerLabel}>📊 투입 데이터:</span>
              <span className={styles.explainerText}>
                {isEda
                  ? '세션 타임라인 + 분위수(P25/Median/P75/P90), 집중 유지율, 일시정지 분포, 2요인 변화 분해'
                  : '주간 개별 세션 타임라인 + 일별/시간대별/카테고리별 단순 합계'}
              </span>
            </div>
            <div className={styles.explainerItem}>
              <span className={styles.explainerLabel}>🎯 프롬프트 전략:</span>
              <span className={styles.explainerText}>
                {isEda
                  ? 'Top-Down CoT: 거시적 통계 이상치를 먼저 포착하고, 구체적 세션 사실과 인과 연결 후 실천 제안'
                  : '자유 서술형(Free Markdown): 주간 집중 시간과 주요 활동 흐름을 자연스럽게 요약'}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Report Markdown Content */}
      {variant.status === 'success' ? (
        <div className={styles.markdownBody}>
          <ReactMarkdown remarkPlugins={[remarkGfm]}>
            {cleanMarkdown(variant.report)}
          </ReactMarkdown>
        </div>
      ) : (
        <div className={styles.columnErrorBox}>
          <p>⚠️ {variant.error ?? '분석 생성에 실패했습니다.'}</p>
        </div>
      )}
    </article>
  );
}

/**
 * [5번 영역] 실험의 기술 스펙(생성 시각, 모델, 버전, 해시 등)을 접이식으로 보여주는 세부정보 컴포넌트
 */
interface ExperimentTechnicalDetailsProps {
  result: WeeklyExperiment['result'];
}

function ExperimentTechnicalDetails({
  result,
}: ExperimentTechnicalDetailsProps) {
  return (
    <details className={styles.experimentDetails}>
      <summary>🔬 실험 기술 스펙 및 스냅샷 세부 정보</summary>
      <div className={styles.techDetailsContent}>
        <p>• 생성 시각: {new Date(result.createdAt).toLocaleString('ko-KR')}</p>
        <p>
          • 모델 / Temperature: {result.model} (T={result.temperature})
        </p>
        <p>
          • 계산 버전: {result.calculationVersion} | EDA 버전:{' '}
          {result.edaVersion}
        </p>
        <p>
          • 스냅샷 해시: <code>{result.sourceSnapshotHash}</code>
        </p>
      </div>
    </details>
  );
}

/**
 * 주간 세션 데이터를 바탕으로 기본 서술형(A)과 EDA 통계 렌즈 및 CoT 프롬프트(B) 리포트를
 * 병렬 생성하여 분석 깊이를 비교할 수 있는 A/B 실험 컴포넌트
 */
export function ExperimentComparison({
  startDate,
  endDate,
}: {
  startDate: string;
  endDate: string;
}) {
  const [record, setRecord] = useState<WeeklyExperiment | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(true); // Default to true in testing mode
  const [runs, setRuns] = useState<{ id: string; label: string }[]>([]);
  const request = useRef<AbortController | null>(null);

  /**
   * 서버로부터 반환받은 실험 결과(WeeklyExperiment)를 컴포넌트 상태(record)에 반영하고,
   * 결과가 DB에 저장된 상태라면 세션 내 실행 이력 목록(runs)에 중복 없이 최신순으로 추가하는 함수
   */
  const acceptExperimentResult = (next: WeeklyExperiment) => {
    setRecord(next);
    if (next.result.saved)
      setRuns((old) =>
        old.some((r) => r.id === next.result.id)
          ? old
          : [
              {
                id: next.result.id,
                label: `${next.result.period.startDateKst} · ${new Date(next.result.createdAt).toLocaleTimeString('ko-KR')}`,
              },
              ...old,
            ],
      );
  };

  // 컴포넌트 언마운트 시 진행 중인 비동기 요청이 있다면 안전하게 중단
  useEffect(() => {
    return () => {
      request.current?.abort();
    };
  }, []);

  /**
   * 주간 A/B 리포트 비교를 실행하거나 이전에 저장된 실험 결과를 조회하는 비동기 함수
   *
   * @param id - (선택) 불러올 이전 실험 결과의 고유 ID.
   *             전달될 경우 저장된 실험 결과를 조회(loadWeeklyExperiment)하고,
   *             생략될 경우 선택된 기간(startDate ~ endDate)에 대한 새로운 비교 리포트를 생성·실행(createWeeklyExperiment)합니다.
   */
  const executeExperimentComparison = async (id?: string) => {
    if (loading) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    setRecord(null);
    try {
      acceptExperimentResult(
        id
          ? await loadWeeklyExperiment(id, controller.signal)
          : await createWeeklyExperiment(startDate, endDate, controller.signal),
      );
    } catch {
      // 컴포넌트 이탈 등으로 인한 의도적 취소가 아닐 때만 사용자에게 실패 에러 표시
      if (!controller.signal.aborted)
        setError('비교를 완료하지 못했습니다. 잠시 후 다시 실행해 주세요.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  /**
   * 현재 화면에 표시된 실험 비교 결과(record) 전체를 JSON 파일로 직렬화하여
   * 브라우저에서 다운로드할 수 있도록 링크를 생성 및 클릭 트리거하는 함수
   */
  const download = () => {
    if (!record) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `report-experiment-${record.result.id}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section
      className={styles.experimentPanel}
      aria-label="과정 리포트 A/B 실험"
    >
      {/* 1. Header Toolbar */}
      <ExperimentHeaderBar
        startDate={startDate}
        endDate={endDate}
        loading={loading}
        onExecute={() => executeExperimentComparison()}
      />

      {/* 2. Saved Runs Selector */}
      {runs.length > 0 && (
        <SavedRunsSelector
          runs={runs}
          loading={loading}
          onSelect={executeExperimentComparison}
        />
      )}

      {error && <div className={styles.errorBanner}>{error}</div>}

      {loading && (
        <div className={styles.loadingCard}>
          <div className={styles.spinnerLarge} />
          <h4>Gemini AI가 두 가지 관점으로 심층 분석 중입니다</h4>
          <p>
            세션 타임라인과 통계 지표를 계산하여 두 버전의 마크다운 보고서를
            동시에 작성하고 있습니다.
          </p>
        </div>
      )}

      {record && (
        <>
          {/* 3. Status & Action Toolbar */}
          <ComparisonMetaToolbar
            startDateKst={record.result.period.startDateKst}
            endDateInclusiveKst={record.result.period.endDateInclusiveKst}
            model={record.result.model}
            revealed={revealed}
            onToggleRevealed={() => setRevealed((v) => !v)}
            onDownload={download}
          />

          {/* 4. Comparison Columns Grid */}
          <div className={styles.experimentGrid}>
            {record.result.displayOrder.map((key, index) => (
              <ExperimentVariantColumn
                key={key}
                index={index}
                variantKey={key}
                variant={record.result.variants[key]}
                revealed={revealed}
              />
            ))}
          </div>

          {/* 5. Experiment Technical Metadata Details */}
          <ExperimentTechnicalDetails result={record.result} />
        </>
      )}
    </section>
  );
}
