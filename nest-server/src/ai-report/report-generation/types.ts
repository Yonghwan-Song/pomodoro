/**
 * [Role / Layer]
 * - Stage 4 (`report-generation/`) shared type contracts.
 * - Defines the input parameters (`GenerateWeeklyReportParams`), the generated Markdown report
 *   output (`WeeklyAiReportResult`), and the combined API response (`WeeklyReportResponse`).
 *
 * [Type Hierarchy]
 * Input:
 *   GenerateWeeklyReportParams { model, modelName, payload: WeeklyReportPayload, temperature? }
 *
 * Output:
 *   WeeklyReportResponse
 *     ├─ payload: WeeklyReportPayload          (Stage 3 deterministic metrics & categorized reasons)
 *     ├─ report:  WeeklyAiReportResult         (Stage 4 LLM Markdown coaching report)
 *     │             ├─ status:       WeeklyAiReportStatus ('generated' | 'skipped_no_data' | 'failed_llm')
 *     │             ├─ markdown:     string
 *     │             ├─ modelName:    string | null
 *     │             └─ errorMessage: string | null
 *     └─ cache:   WeeklyReportCacheMetadata    (DB snapshot cache status & timestamp)
 *
 *   WeeklyReportSnapshotLookupResponse
 *     └─ snapshot: WeeklyReportResponse | null (cache-only lookup result without LLM calls)
 */
import type { LanguageModel } from 'ai';
import type { WeeklyReportPayload } from '../report-formatting/types';

/**
 * 4단계 최종 AI 리포트 생성 상태
 * - `'generated'`: `payload.hasData === true`이며 주 모델 또는 보조 모델이 마크다운 리포트를 정상 생성함
 * - `'skipped_no_data'`: `payload.hasData === false`이므로 LLM 호출 없이 고정 안내 문구를 반환함
 * - `'failed_llm'`: 주 모델과 보조 모델이 모두 실패해 정량 차트·안내 문구만 담은 폴백 리포트를 반환함 (캐싱 방지 신호)
 */
export type WeeklyAiReportStatus =
  | 'generated'
  | 'skipped_no_data'
  | 'failed_llm';

/** 4단계 `generateWeeklyReport()` 입력 계약 */
export interface GenerateWeeklyReportParams {
  model: LanguageModel;
  modelName: string;
  /** 주 모델이 일시 과부하(503) 등으로 실패할 때 자동 전환할 보조 모델 (선택) */
  fallbackModel?: LanguageModel;
  fallbackModelName?: string;
  payload: WeeklyReportPayload;
  temperature?: number;
}

/** 4단계 최종 AI 리포트 생성 결과 (Markdown 출력) */
export interface WeeklyAiReportResult {
  status: WeeklyAiReportStatus;
  markdown: string;
  modelName: string | null;
  errorMessage: string | null;
}

/**
 * 주간 리포트 DB 스냅샷 캐시 메타데이터
 * - `hit === true`: `weekly_report_snapshots` 테이블에서 LLM 호출 없이 즉시 반환함
 * - `saved === true`: 정상 완료 결과(`hasData && !hasAnyReasonFallback && status === 'generated'`)가 DB에 저장되어 있음
 * - `saved === false`: 데이터 없음(`skipped_no_data`), 사유 분류 폴백(`hasAnyReasonFallback`), LLM 실패(`failed_llm`), 또는 DB 저장 오류로 영구 저장되지 않은 임시 응답임
 */
export interface WeeklyReportCacheMetadata {
  hit: boolean;
  saved: boolean;
  cachedAt: string | null;
  promptVersion: string;
}

/** `GET /ai-report/weekly` 최종 API 응답 계약 (3단계 정량 페이로드 + 4단계 AI 마크다운 리포트 + 캐시 메타데이터) */
export interface WeeklyReportResponse {
  payload: WeeklyReportPayload;
  report: WeeklyAiReportResult;
  cache: WeeklyReportCacheMetadata;
}

/** `GET /ai-report/weekly/snapshot` 캐시 전용 조회 응답 계약 (미스 시 `snapshot: null`) */
export interface WeeklyReportSnapshotLookupResponse {
  snapshot: WeeklyReportResponse | null;
}
