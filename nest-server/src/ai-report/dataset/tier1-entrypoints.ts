/**
 * ============================================================================
 * [Tier 1: Top-Level Entrypoints]
 * 외부 서비스(AiReportService) 및 컨트롤러에서 직접 호출하는 최상위 데이터셋 조립 함수들
 * ============================================================================
 */

import { createHash } from 'node:crypto';

import {
  RawSession,
  WeeklyReportInput,
  EdaReportInput,
  HistoryWeekDataset,
  REPORT_CALCULATION_VERSION,
  DAY,
  KST,
} from './types';

import { reportPeriod } from './tier4-utilities';
import { buildPeriodDataset, deriveEda } from './tier2-period-engine';

/** 표준 주간 리포트(Variant A) 메트릭 사전 (LLM 환각 및 결측치 자의적 해석 방지 가드레일) */
export const REPORT_DEFINITIONS: Record<string, string> = {
  categoryIdentity:
    'Activity references are local to each period; compare category/task IDs and snapshot labels, not activityRef across weeks.',
  units: 'seconds; ratios 0..1; timestamps UTC, calendar buckets Asia/Seoul',
  recordedFocus:
    'Only observed focus segments in pomo sessions; not a measurement of attention or task completion.',
  allocation:
    'Durations clipped to [start,end), split at local day/slot boundaries. Session counts/outcomes use starts in period.',
  startedSessionWork:
    'Only pomo sessions starting in [start,end). Sum whole-session observed focus, including after end, and divide by exactly those sessions, including early-ended ones. Exclude carry-in sessions and breaks. If any member has missing/invalid segments or unrecorded time anywhere in the full session, totalFocusSeconds and meanFocusSeconds are null; unavailable counts/refs are provided. Never divide period-clipped totals by startedSessions.',
  bucketSessionCounts:
    'startedSessions counts pomo starts in that day/slot. observedSessions counts distinct pomo sessions with observed focus or pause in that day/slot, including carry-in. Slot counts must not be added to infer unique weekly sessions.',
  episodes:
    'Adjacent same-state rows form episodes regardless of activity/reason. Only full episodes in period contribute episode/run statistics; assigned to start bucket.',
  missing:
    'null means unavailable; zero means no observed amount, not proof of inactivity. Invalid timelines excluded. Gaps retained.',
  history:
    'Up to four preceding complete calendar weeks. Empty history is not proof of no work; tracking completeness is unknown.',
  status:
    'earlyEnded=false is the stored flag, not verified task completion. Historical flags may be defaults. Net adjustment does not show when edits occurred.',
  taskSwitches:
    'Changes between known task IDs on successive focus intervals; pauses preserve prior task, unrecorded intervals reset it.',
  sources:
    'No recording provenance is stored in these tables; original versus reconstructed is unknown.',
};

/**
 * [Variant A: Baseline Data Context]
 * 기본 정규화 입력 데이터셋: 주간 총합 지표, 일별/시간대별 통계 및 세션 타임라인을 구성합니다.
 */
// QQQ: 애초에 이 함수가 rawSessions에서 무엇을 바꾸는지 존나 이해가 안됨. 그냥 존나게 복잡해보임 혹은 읽기 싫어. '대충 startTime이나 endTime같은 것을 결국 KST같은 timezone의 시간으로 해석해야 하는데, 그런것들 까지 llm에게 시키는 것은 비효율 적이기 때문에 미리 계산해준다' 정도로 이해하고 있음.
// 그런데 그 외에 이해 안되는 field들이 많아, 예를 들면, schemaVersion, history, calculationVersion.
export function buildReportInput(
  raw: RawSession[],
  start: number,
  end: number,
): WeeklyReportInput {
  const current = buildPeriodDataset(raw, start, end);
  // Complete Monday-to-Monday KST weeks preceding the current report's start.
  const weekday = new Date(start + KST).getUTCDay();
  const monday =
    Math.floor((start + KST) / DAY) * DAY - KST - ((weekday + 6) % 7) * DAY;
  const weeks: HistoryWeekDataset[] = Array.from({ length: 4 }, (_, i) => {
    const w = buildPeriodDataset(
      raw,
      monday - (i + 1) * 7 * DAY,
      monday - i * 7 * DAY,
    );
    return {
      ...w,
      sessions: w.sessions.map(
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        ({ timeline, ...s }) => s,
      ),
    };
  });
  // Stable provenance for future A/B branches: no second fetch is needed.
  // Project only calculation inputs; sort without mutating the DB result.
  const snapshotRecords = raw
    .filter((s) => s.startTime < end && s.endTime > monday - 28 * DAY)
    .sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id))
    .map((s) => [
      s.id,
      s.kind,
      s.startTime,
      s.endTime,
      s.plannedDuration,
      s.editedDuration,
      s.timeCountedDown,
      s.totalPauseLength,
      s.isEarlyEnded,
      s.earlyEndReason,
      [...s.segments]
        .sort(
          (a, b) =>
            a.startTime - b.startTime || a.sequenceOrder - b.sequenceOrder,
        )
        .map((seg) => [
          seg.sequenceOrder,
          seg.type,
          seg.startTime,
          seg.duration,
          seg.categoryId ?? null,
          seg.categoryName,
          seg.taskId,
          seg.taskContent,
          seg.reason,
        ]),
    ]);
  return {
    schemaVersion: '4.2',
    calculationVersion: REPORT_CALCULATION_VERSION,
    sourceSnapshot: {
      hash: createHash('sha256')
        .update(JSON.stringify(snapshotRecords))
        .digest('hex'),
      sessionCount: snapshotRecords.length,
      historyWeeks: 4,
      historyPeriod: reportPeriod(monday - 28 * DAY, monday),
    },
    period: current.period,
    definitions: REPORT_DEFINITIONS,
    current,
    history: {
      weeks,
      comparisons: weeks.map((w) => ({
        period: w.period,
        durationComparable: end - start === 7 * DAY,
        focusSecondsDelta:
          current.overview.recordedFocusSeconds -
          w.overview.recordedFocusSeconds,
        currentSamples: current.coverage,
        previousSamples: w.coverage,
        currentEarlyEndRate: current.overview.earlyEndRate,
        previousEarlyEndRate: w.overview.earlyEndRate,
      })),
    },
  };
}

/**
 * [Variant B Direct Entrypoint]
 * 표준 주간 데이터셋을 계산한 뒤 동일한 인메모리 세션으로부터 EDA 증강 데이터를 산출합니다.
 */
export function buildEdaReportInput(
  raw: RawSession[],
  start: number,
  end: number,
): EdaReportInput {
  const common = buildReportInput(raw, start, end);
  return deriveEda(common, raw);
}

/**
 * [Variant B Pipeline/Cache Entrypoint]
 * 이미 계산된 표준 주간 데이터셋(WeeklyReportInput)에 EDA 증강 분석 결과를 부착합니다.
 */
export function attachEda(
  common: WeeklyReportInput,
  raw: RawSession[],
): EdaReportInput {
  const start = Date.parse(common.period.start),
    end = Date.parse(common.period.endExclusive);
  const candidate = buildReportInput(raw, start, end);
  if (
    candidate.sourceSnapshot.hash !== common.sourceSnapshot.hash ||
    candidate.calculationVersion !== common.calculationVersion
  )
    throw new Error('EDA source snapshot/calculation version mismatch');
  return deriveEda(common, raw);
}
