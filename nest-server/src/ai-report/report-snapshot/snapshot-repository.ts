/**
 * [Role / Layer]
 * - Level 2 PostgreSQL persistence adapter for `weekly_report_snapshots`.
 * - Encapsulates Drizzle single-row lookup (`findWeeklyReportSnapshot`) and atomic
 *   `onConflictDoUpdate` upsert (`upsertWeeklyReportSnapshot`) without schema migrations.
 *
 * [Call Flow]
 * AiReportService (ai-report.service.ts)
 *   ├─▶ findWeeklyReportSnapshot({ db, userId, startDate, endDate })
 *   │     ├─▶ snapshotPolicy.buildWeeklySnapshotKey(...)
 *   │     ├─▶ db.query.weeklyReportSnapshots.findFirst(...)
 *   │     └─▶ snapshotPolicy.parseStoredWeeklyReportSnapshot(row) → WeeklyReportResponse | null
 *   └─▶ upsertWeeklyReportSnapshot({ db, userId, startDate, endDate, payload, report, defaultModelName })
 *         ├─▶ snapshotPolicy.buildWeeklySnapshotKey(...)
 *         └─▶ db.insert(weeklyReportSnapshots).values(...).onConflictDoUpdate(...) → Date (savedAt)
 */
import { and, eq } from 'drizzle-orm';
import type { DrizzleDb } from 'src/postgresql/pg-provider';
import * as schema from 'src/postgresql/schema';
import type { WeeklyReportPayload } from '../report-formatting/types';
import type {
  WeeklyAiReportResult,
  WeeklyReportResponse,
} from '../report-generation/types';
import * as snapshotPolicy from './snapshot-policy';

export interface FindWeeklyReportSnapshotParams {
  db: DrizzleDb;
  userId: string;
  startDate: string;
  endDate: string;
}

export interface UpsertWeeklyReportSnapshotParams {
  db: DrizzleDb;
  userId: string;
  startDate: string;
  endDate: string;
  payload: WeeklyReportPayload;
  report: WeeklyAiReportResult;
  defaultModelName: string;
}

/**
 * `(userId, weekStart)` 유니크 인덱스로 저장된 주간 AI 리포트 스냅샷을 단건 조회한다.
 * - LLM이나 `timer_sessions` 테이블을 전혀 조회하지 않으며, 없거나 스키마가 맞지 않으면 `null`을 반환한다.
 */
export async function findWeeklyReportSnapshot({
  db,
  userId,
  startDate,
  endDate,
}: FindWeeklyReportSnapshotParams): Promise<WeeklyReportResponse | null> {
  const weekStart: string = snapshotPolicy.buildWeeklySnapshotKey({
    startDate,
    endDate,
  });

  const row = await db.query.weeklyReportSnapshots.findFirst({
    where: and(
      eq(schema.weeklyReportSnapshots.userId, userId),
      eq(schema.weeklyReportSnapshots.weekStart, weekStart),
    ),
    columns: {
      metrics: true,
      report: true,
      promptVersion: true,
      model: true,
      createdAt: true,
    },
  });

  if (!row) {
    return null;
  }

  return snapshotPolicy.parseStoredWeeklyReportSnapshot(row);
}

/**
 * 정상 생성된 주간 리포트(`payload` + `report`)를 `weekly_report_snapshots`에 원자적으로 저장/갱신한다.
 * - `(userId, weekStart)` 충돌 시 `onConflictDoUpdate`로 기존 스냅샷을 새 결과와 갱신 시각으로 덮어쓴다.
 */
export async function upsertWeeklyReportSnapshot({
  db,
  userId,
  startDate,
  endDate,
  payload,
  report,
  defaultModelName,
}: UpsertWeeklyReportSnapshotParams): Promise<Date> {
  const weekStart: string = snapshotPolicy.buildWeeklySnapshotKey({
    startDate,
    endDate,
  });
  const savedAt = new Date();
  const resolvedModel: string = report.modelName ?? defaultModelName;

  await db
    .insert(schema.weeklyReportSnapshots)
    .values({
      userId,
      weekStart,
      timezone: snapshotPolicy.WEEKLY_REPORT_TIMEZONE,
      metrics: payload,
      signals: [],
      report,
      promptVersion: snapshotPolicy.WEEKLY_REPORT_PROMPT_VERSION,
      model: resolvedModel,
      createdAt: savedAt,
    })
    .onConflictDoUpdate({
      target: [
        schema.weeklyReportSnapshots.userId,
        schema.weeklyReportSnapshots.weekStart,
      ],
      set: {
        timezone: snapshotPolicy.WEEKLY_REPORT_TIMEZONE,
        metrics: payload,
        signals: [],
        report,
        promptVersion: snapshotPolicy.WEEKLY_REPORT_PROMPT_VERSION,
        model: resolvedModel,
        createdAt: savedAt,
      },
    });

  return savedAt;
}
