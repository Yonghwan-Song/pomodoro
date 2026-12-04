/**
 * File: tooltipRanges.ts
 *
 * Role / Layer:
 *   Pure domain calculation module for the timer hover tooltip
 *   ("Session range", "Cycle range", "Cycles range", and duration diff line).
 *   Computes end timestamps from the current session's projected end time plus
 *   remaining scheduled sessions in `pomoSetting`, avoiding cumulative drift
 *   from persisted `currentCycleInfo` durations.
 *   Deliberately does NOT touch IndexedDB, server persistence, or ratio stats.
 *
 * Call Flow / Function Hierarchy:
 *   TimerController.calculateTooltipText()
 *     → calculateTooltipRanges(input)
 *       → resolveSessionLifecycle(timerState)
 *       → resolveSessionRange(lifecycle, timerState, durationInSeconds, moment)
 *       → sumRemainingFutureDurationMs(pomoSetting, startIndex, endIndex)
 *         → getSessionKindAtIndex(sessionIndex, numOfPomo)
 *         → getSessionDurationMinutes(pomoSetting, kind)
 *       → formatDurationDiffText(durationInSeconds, originalDurationMinutes)
 *
 * Type Hierarchy:
 *   TooltipRangesInput
 *     ├─ pomoSetting: PomoSettingType
 *     ├─ timerState: TimerStateType
 *     └─ timing context (repetitionCount, durationInSeconds, cycleStartTimestamp,
 *                        veryFirstCycleStartTimestamp, moment)
 *   TooltipRangesResult
 *     ├─ session / cycle / setOfCycles: TimeRangeTimestamps { start, end }
 *     ├─ sessionKind: ScheduledSessionKind ('pomo' | 'shortBreak' | 'longBreak')
 *     ├─ originalDurationMinutes: number
 *     └─ durationInfo: string
 */

import type {
  PomoSettingType,
  TimerStateType,
} from '../../../types/clientStatesType';

export type ScheduledSessionKind = 'pomo' | 'shortBreak' | 'longBreak';

export type TimeRangeTimestamps = {
  start: number;
  end: number;
};

export type TooltipRangesInput = {
  pomoSetting: PomoSettingType;
  timerState: TimerStateType;
  repetitionCount: number;
  durationInSeconds: number;
  cycleStartTimestamp: number;
  veryFirstCycleStartTimestamp: number;
  moment: number;
};

export type TooltipRangesResult = {
  session: TimeRangeTimestamps;
  cycle: TimeRangeTimestamps;
  setOfCycles: TimeRangeTimestamps;
  sessionKind: ScheduledSessionKind;
  originalDurationMinutes: number;
  durationInfo: string;
};

type SessionLifecycle = 'notStarted' | 'running' | 'paused';

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;

/**
 * Calculates exact hover tooltip start/end timestamps for the current session,
 * current cycle, and full set of cycles, plus the session duration diff label.
 */
export function calculateTooltipRanges(
  input: TooltipRangesInput,
): TooltipRangesResult {
  const {
    pomoSetting,
    timerState,
    repetitionCount,
    durationInSeconds,
    cycleStartTimestamp,
    veryFirstCycleStartTimestamp,
    moment,
  } = input;

  const lifecycle: SessionLifecycle = resolveSessionLifecycle(timerState);
  const session: TimeRangeTimestamps = resolveSessionRange(
    lifecycle,
    timerState,
    durationInSeconds,
    moment,
  );

  const { numOfPomo, numOfCycle } = pomoSetting;
  const totalSessions: number =
    numOfPomo >= 1 && numOfCycle >= 1 ? 2 * numOfPomo * numOfCycle - 1 : 0;

  if (totalSessions === 0) {
    const fallbackKind: ScheduledSessionKind = 'pomo';
    const originalDurationMinutes: number = getSessionDurationMinutes(
      pomoSetting,
      fallbackKind,
    );
    const cycleStart: number = resolveCycleStart(
      cycleStartTimestamp,
      session.start,
    );
    const setOfCyclesStart: number = resolveSetOfCyclesStart(
      veryFirstCycleStartTimestamp,
      cycleStart,
    );

    return {
      session,
      cycle: { start: cycleStart, end: session.end },
      setOfCycles: { start: setOfCyclesStart, end: session.end },
      sessionKind: fallbackKind,
      originalDurationMinutes,
      durationInfo: formatDurationDiffText(
        durationInSeconds,
        originalDurationMinutes,
      ),
    };
  }

  const clampedRepetitionCount: number = Math.max(
    0,
    Math.min(repetitionCount, totalSessions - 1),
  );
  const slotsPerCycle: number = 2 * numOfPomo;
  const currentCycleZeroBased: number = Math.floor(
    clampedRepetitionCount / slotsPerCycle,
  );
  // The final cycle ends on VERY_LAST_POMO with no trailing long break.
  const lastIndexOfCurrentCycle: number = Math.min(
    (currentCycleZeroBased + 1) * slotsPerCycle - 1,
    totalSessions - 1,
  );
  const lastIndexOfAllCycles: number = totalSessions - 1;

  const remainingInCurrentCycleMs: number = sumRemainingFutureDurationMs(
    pomoSetting,
    clampedRepetitionCount + 1,
    lastIndexOfCurrentCycle,
  );
  const remainingInAllCyclesMs: number = sumRemainingFutureDurationMs(
    pomoSetting,
    clampedRepetitionCount + 1,
    lastIndexOfAllCycles,
  );

  const cycleStart: number = resolveCycleStart(
    cycleStartTimestamp,
    session.start,
  );
  const setOfCyclesStart: number = resolveSetOfCyclesStart(
    veryFirstCycleStartTimestamp,
    cycleStart,
  );

  const sessionKind: ScheduledSessionKind = getSessionKindAtIndex(
    clampedRepetitionCount,
    numOfPomo,
  );
  const originalDurationMinutes: number = getSessionDurationMinutes(
    pomoSetting,
    sessionKind,
  );

  return {
    session,
    cycle: {
      start: cycleStart,
      end: session.end + remainingInCurrentCycleMs,
    },
    setOfCycles: {
      start: setOfCyclesStart,
      end: session.end + remainingInAllCyclesMs,
    },
    sessionKind,
    originalDurationMinutes,
    durationInfo: formatDurationDiffText(
      durationInSeconds,
      originalDurationMinutes,
    ),
  };
}

/**
 * Classifies a 0-based session slot across a multi-cycle pomodoro schedule.
 * Even slots are focus sessions; odd slots are long breaks at cycle boundaries
 * and short breaks otherwise.
 */
export function getSessionKindAtIndex(
  sessionIndex: number,
  numOfPomo: number,
): ScheduledSessionKind {
  if (sessionIndex % 2 === 0) {
    return 'pomo';
  }
  if ((sessionIndex + 1) % (2 * numOfPomo) === 0) {
    return 'longBreak';
  }
  return 'shortBreak';
}

/**
 * Determines whether the current session has not started, is actively running,
 * or is currently paused.
 */
function resolveSessionLifecycle(
  timerState: TimerStateType,
): SessionLifecycle {
  if (timerState.startTime === 0) {
    return 'notStarted';
  }
  if (timerState.running) {
    return 'running';
  }
  return 'paused';
}

/**
 * Computes the current session's start and projected end timestamps, including
 * any closed pauses and the elapsed time of an open pause if currently paused.
 */
function resolveSessionRange(
  lifecycle: SessionLifecycle,
  timerState: TimerStateType,
  durationInSeconds: number,
  moment: number,
): TimeRangeTimestamps {
  const durationMs: number = durationInSeconds * MS_PER_SECOND;

  if (lifecycle === 'notStarted') {
    return {
      start: moment,
      end: moment + durationMs,
    };
  }

  const closedPauseLengthMs: number = timerState.pause?.totalLength ?? 0;

  if (lifecycle === 'running') {
    return {
      start: timerState.startTime,
      end: timerState.startTime + closedPauseLengthMs + durationMs,
    };
  }

  // lifecycle === 'paused': extend by the elapsed duration of the open pause
  // so hovering while paused projects the end time if resumed at `moment`.
  const pauseRecords: TimerStateType['pause']['record'] =
    timerState.pause?.record ?? [];
  const lastPause: TimerStateType['pause']['record'][number] | undefined =
    pauseRecords.length > 0 ? pauseRecords[pauseRecords.length - 1] : undefined;
  const openPauseElapsedMs: number =
    lastPause !== undefined && lastPause.end === undefined
      ? Math.max(0, moment - lastPause.start)
      : 0;

  return {
    start: timerState.startTime,
    end:
      timerState.startTime +
      closedPauseLengthMs +
      openPauseElapsedMs +
      durationMs,
  };
}

/**
 * Sums the scheduled durations (in ms) of all future sessions in the inclusive
 * index range [startIndex, endIndex].
 */
function sumRemainingFutureDurationMs(
  pomoSetting: PomoSettingType,
  startIndex: number,
  endIndex: number,
): number {
  let totalMinutes: number = 0;
  for (let idx: number = startIndex; idx <= endIndex; idx += 1) {
    const kind: ScheduledSessionKind = getSessionKindAtIndex(
      idx,
      pomoSetting.numOfPomo,
    );
    totalMinutes += getSessionDurationMinutes(pomoSetting, kind);
  }
  return totalMinutes * MS_PER_MINUTE;
}

/**
 * Maps a scheduled session kind to its configured duration in minutes.
 */
function getSessionDurationMinutes(
  pomoSetting: PomoSettingType,
  kind: ScheduledSessionKind,
): number {
  if (kind === 'pomo') {
    return pomoSetting.pomoDuration;
  }
  if (kind === 'shortBreak') {
    return pomoSetting.shortBreakDuration;
  }
  return pomoSetting.longBreakDuration;
}

/**
 * Uses the persisted cycle start timestamp once a cycle has started, falling
 * back to the current session's start timestamp before cycle start.
 */
function resolveCycleStart(
  cycleStartTimestamp: number,
  sessionStart: number,
): number {
  if (cycleStartTimestamp !== 0) {
    return cycleStartTimestamp;
  }
  return sessionStart;
}

/**
 * Uses the persisted first-cycle start timestamp once a set of cycles has
 * started, falling back to the resolved cycle start timestamp before start.
 */
function resolveSetOfCyclesStart(
  veryFirstCycleStartTimestamp: number,
  cycleStart: number,
): number {
  if (veryFirstCycleStartTimestamp !== 0) {
    return veryFirstCycleStartTimestamp;
  }
  return cycleStart;
}

/**
 * Formats the 4th tooltip line showing the current session length relative to
 * its configured base duration (e.g., "50 = 45 + 5" or "40 = 45 - 5").
 */
function formatDurationDiffText(
  durationInSeconds: number,
  originalDurationMinutes: number,
): string {
  const currentMinutes: number = durationInSeconds / 60;
  const diffMinutes: number = currentMinutes - originalDurationMinutes;
  const diffLabel: string =
    diffMinutes >= 0 ? `+ ${diffMinutes}` : `- ${Math.abs(diffMinutes)}`;
  return `${currentMinutes} = ${originalDurationMinutes} ${diffLabel}`;
}
