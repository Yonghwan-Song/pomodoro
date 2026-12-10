/**
 * [Role / Layer]
 * - Level 0/1 pure policy & deserialization guards for `weekly_report_snapshots` DB caching.
 * - Owns cache key formatting, prompt version constant, the 3-way cacheability guard, and
 *   safe runtime validation when restoring JSONB columns (`metrics`, `report`) from PostgreSQL.
 * - Deliberately performs zero database or network I/O (delegated to `snapshot-repository.ts`).
 *
 * [Call Flow]
 * snapshot-repository.ts / ai-report.service.ts
 *   ├─▶ buildWeeklySnapshotKey({ startDate, endDate, promptVersion? }) → "weekly:YYYY-MM-DD:YYYY-MM-DD:v5.0.0"
 *   ├─▶ isWeeklyReportCacheable({ payload, report })                   → boolean (3-way guard)
 *   └─▶ parseStoredWeeklyReportSnapshot(row)
 *         ├─ promptVersion mismatch → null
 *         ├─ isValidCachedPayload(row.metrics) === false → null
 *         ├─ isValidCachedReport(row.report)   === false → null
 *         └─ valid → WeeklyReportResponse ({ payload, report, cache: { hit: true, saved: true, ... } })
 */
import type { WeeklyReportPayload } from '../report-formatting/types';
import type {
  WeeklyAiReportResult,
  WeeklyReportCacheMetadata,
  WeeklyReportResponse,
} from '../report-generation/types';

/** 현재 주간 리포트 스냅샷 스키마/프롬프트 버전 (구조나 프롬프트 변경 시 올려 자연 분리) */
export const WEEKLY_REPORT_PROMPT_VERSION = 'v5.1.0';

/** 주간 집계 및 스냅샷 저장 기준 타임존 */
export const WEEKLY_REPORT_TIMEZONE = 'Asia/Seoul';

/** `weekly_report_snapshots` 테이블에서 단건 조회한 최소 행 구조 */
export interface StoredWeeklyReportSnapshotRow {
  metrics: unknown;
  report: unknown;
  promptVersion: string;
  model: string;
  createdAt: Date | string;
}

export interface BuildWeeklySnapshotKeyParams {
  startDate: string;
  endDate: string;
  promptVersion?: string;
}

export interface CheckWeeklyReportCacheableParams {
  payload: WeeklyReportPayload;
  report: WeeklyAiReportResult;
}

/**
 * `(userId, weekStart)` 유니크 제약에 저장할 결정론적 스냅샷 키를 생성한다.
 * - 레거시 키(`'2026-09-28'`, v4 키, `'ab:<uuid>'`)와 충돌하지 않도록 `weekly:` 접두사를 사용한다.
 */
export function buildWeeklySnapshotKey({
  startDate,
  endDate,
  promptVersion = WEEKLY_REPORT_PROMPT_VERSION,
}: BuildWeeklySnapshotKeyParams): string {
  return `weekly:${startDate}:${endDate}:${promptVersion}`;
}

/**
 * 불완전 결과 영구 캐싱 금지 3중 가드.
 * - 오직 `payload.hasData === true`, `!payload.hasAnyReasonFallback`, `report.status === 'generated'`
 *   세 조건을 모두 충족할 때만 DB 스냅샷 저장을 허용한다.
 * - `skipped_no_data`, 2단계 `fallback_raw`, 4단계 `failed_llm`은 절대 저장하지 않는다.
 */
export function isWeeklyReportCacheable({
  payload,
  report,
}: CheckWeeklyReportCacheableParams): boolean {
  if (!payload.hasData) {
    return false;
  }

  if (payload.hasAnyReasonFallback) {
    return false;
  }

  if (report.status !== 'generated') {
    return false;
  }

  return true;
}

/**
 * `weekly_report_snapshots` 행(`StoredWeeklyReportSnapshotRow`)을 검증해 `WeeklyReportResponse`로 복원한다.
 * - `promptVersion` 불일치, JSONB 구조 손상, 또는 비정상(폴백/실패) 행이 발견되면 `null`(캐시 미스)을 반환한다.
 */
export function parseStoredWeeklyReportSnapshot(
  row: StoredWeeklyReportSnapshotRow,
): WeeklyReportResponse | null {
  if (row.promptVersion !== WEEKLY_REPORT_PROMPT_VERSION) {
    return null;
  }

  if (!isValidCachedPayload(row.metrics)) {
    return null;
  }

  if (!isValidCachedReport(row.report)) {
    return null;
  }

  const cachedAt: string | null = toIsoTimestamp(row.createdAt);
  if (cachedAt === null) {
    return null;
  }

  const resolvedModelName: string | null =
    row.report.modelName ?? (row.model.trim().length > 0 ? row.model : null);

  const report: WeeklyAiReportResult = {
    status: 'generated',
    markdown: row.report.markdown,
    modelName: resolvedModelName,
    errorMessage: null,
  };

  const cache: WeeklyReportCacheMetadata = {
    hit: true,
    saved: true,
    cachedAt,
    promptVersion: row.promptVersion,
  };

  const response: WeeklyReportResponse = {
    payload: row.metrics,
    report,
    cache,
  };
  return response;
}

/** JSONB `metrics` 컬럼이 정상 캐시 가능한 `WeeklyReportPayload` 형태인지 런타임 검증한다. */
function isValidCachedPayload(value: unknown): value is WeeklyReportPayload {
  if (!isRecord(value)) {
    return false;
  }

  if (value.hasData !== true || value.hasAnyReasonFallback !== false) {
    return false;
  }

  if (!isRecord(value.period)) {
    return false;
  }

  if (
    typeof value.period.startDate !== 'string' ||
    typeof value.period.endDate !== 'string' ||
    value.period.timezone !== WEEKLY_REPORT_TIMEZONE
  ) {
    return false;
  }

  return (
    isRecord(value.focusEfficiency) &&
    isRecord(value.pause) &&
    isRecord(value.completion) &&
    isRecord(value.focusRun) &&
    isRecord(value.workBreakdown)
  );
}

/** JSONB `report` 컬럼이 정상 생성된 `WeeklyAiReportResult`(`status: 'generated'`)인지 검증한다. */
function isValidCachedReport(value: unknown): value is WeeklyAiReportResult {
  if (!isRecord(value)) {
    return false;
  }

  if (value.status !== 'generated') {
    return false;
  }

  if (typeof value.markdown !== 'string' || value.markdown.trim().length === 0) {
    return false;
  }

  if (value.modelName !== null && typeof value.modelName !== 'string') {
    return false;
  }

  return true;
}

/** `Date` 또는 ISO 문자열을 안전한 ISO-8601 문자열로 정규화한다. */
function toIsoTimestamp(value: Date | string): string | null {
  const date: Date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

/** `unknown` 값이 null/배열이 아닌 일반 객체 레코드인지 판별한다. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
