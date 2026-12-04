import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calculateTooltipRanges,
  getSessionKindAtIndex,
} from './tooltipRanges.ts';
import type {
  PomoSettingType,
  TimerStateType,
} from '../../../types/clientStatesType';

const MIN = 60 * 1000;
const BASE_TIME = 1_700_000_000_000;

function idleTimerState(): TimerStateType {
  return {
    running: false,
    startTime: 0,
    pause: { totalLength: 0, record: [] },
  };
}

describe('getSessionKindAtIndex', (): void => {
  it('classifies slots for numOfPomo=2 across multiple cycles (P SB P LB | P SB P)', (): void => {
    const kinds: string[] = [0, 1, 2, 3, 4, 5, 6].map((idx: number): string =>
      getSessionKindAtIndex(idx, 2),
    );
    assert.deepEqual(kinds, [
      'pomo',
      'shortBreak',
      'pomo',
      'longBreak',
      'pomo',
      'shortBreak',
      'pomo',
    ]);
  });

  it('classifies slots for numOfPomo=1 across multiple cycles (P LB | P LB | P)', (): void => {
    const kinds: string[] = [0, 1, 2, 3, 4].map((idx: number): string =>
      getSessionKindAtIndex(idx, 1),
    );
    assert.deepEqual(kinds, ['pomo', 'longBreak', 'pomo', 'longBreak', 'pomo']);
  });
});

describe('calculateTooltipRanges', (): void => {
  const twoByTwoSetting: PomoSettingType = {
    pomoDuration: 45,
    shortBreakDuration: 5,
    longBreakDuration: 20,
    numOfPomo: 2,
    numOfCycle: 2,
  };

  it('excludes trailing long break from Cycles range before start of a multi-cycle set', (): void => {
    // Schedule: P(45) SB(5) P(45) LB(20) | P(45) SB(5) P(45)
    // Cycle 1 total = 115 min; All cycles total = 115 + 95 = 210 min (NOT 230 min).
    const result = calculateTooltipRanges({
      pomoSetting: twoByTwoSetting,
      timerState: idleTimerState(),
      repetitionCount: 0,
      durationInSeconds: 45 * 60,
      cycleStartTimestamp: 0,
      veryFirstCycleStartTimestamp: 0,
      moment: BASE_TIME,
    });

    assert.deepEqual(result.session, {
      start: BASE_TIME,
      end: BASE_TIME + 45 * MIN,
    });
    assert.deepEqual(result.cycle, {
      start: BASE_TIME,
      end: BASE_TIME + 115 * MIN,
    });
    assert.deepEqual(result.setOfCycles, {
      start: BASE_TIME,
      end: BASE_TIME + 210 * MIN,
    });
    assert.equal(result.durationInfo, '45 = 45 + 0');
  });

  it('excludes long break entirely when numOfCycle is 1', (): void => {
    const singleCycleSetting: PomoSettingType = {
      pomoDuration: 25,
      shortBreakDuration: 5,
      longBreakDuration: 15,
      numOfPomo: 4,
      numOfCycle: 1,
    };
    // Schedule: P(25) SB(5) P(25) SB(5) P(25) SB(5) P(25) = 115 min (no 15m LB)
    const result = calculateTooltipRanges({
      pomoSetting: singleCycleSetting,
      timerState: idleTimerState(),
      repetitionCount: 0,
      durationInSeconds: 25 * 60,
      cycleStartTimestamp: 0,
      veryFirstCycleStartTimestamp: 0,
      moment: BASE_TIME,
    });

    assert.equal(result.cycle.end, BASE_TIME + 115 * MIN);
    assert.equal(result.setOfCycles.end, BASE_TIME + 115 * MIN);
  });

  it('handles numOfPomo=1, numOfCycle=2 (P LB | P)', (): void => {
    const oneByTwoSetting: PomoSettingType = {
      pomoDuration: 45,
      shortBreakDuration: 5,
      longBreakDuration: 17,
      numOfPomo: 1,
      numOfCycle: 2,
    };

    const atFirstPomo = calculateTooltipRanges({
      pomoSetting: oneByTwoSetting,
      timerState: idleTimerState(),
      repetitionCount: 0,
      durationInSeconds: 45 * 60,
      cycleStartTimestamp: 0,
      veryFirstCycleStartTimestamp: 0,
      moment: BASE_TIME,
    });
    assert.equal(atFirstPomo.cycle.end, BASE_TIME + 62 * MIN);
    assert.equal(atFirstPomo.setOfCycles.end, BASE_TIME + 107 * MIN);

    const atSecondCyclePomo = calculateTooltipRanges({
      pomoSetting: oneByTwoSetting,
      timerState: idleTimerState(),
      repetitionCount: 2,
      durationInSeconds: 45 * 60,
      cycleStartTimestamp: 0,
      veryFirstCycleStartTimestamp: BASE_TIME,
      moment: BASE_TIME + 80 * MIN,
    });
    assert.equal(atSecondCyclePomo.session.end, BASE_TIME + 125 * MIN);
    assert.equal(atSecondCyclePomo.cycle.start, BASE_TIME + 80 * MIN);
    assert.equal(atSecondCyclePomo.cycle.end, BASE_TIME + 125 * MIN);
    assert.equal(atSecondCyclePomo.setOfCycles.start, BASE_TIME);
    assert.equal(atSecondCyclePomo.setOfCycles.end, BASE_TIME + 125 * MIN);
  });

  it('counts multiple closed pauses once when running (no duplicate pause inflation)', (): void => {
    const startTime: number = BASE_TIME;
    const timerState: TimerStateType = {
      running: true,
      startTime,
      pause: {
        totalLength: 5 * MIN, // 3m + 2m closed pauses
        record: [
          { start: startTime + 10 * MIN, end: startTime + 13 * MIN, reason: null },
          { start: startTime + 20 * MIN, end: startTime + 22 * MIN, reason: null },
        ],
      },
    };

    const result = calculateTooltipRanges({
      pomoSetting: twoByTwoSetting,
      timerState,
      repetitionCount: 0,
      durationInSeconds: 45 * 60,
      cycleStartTimestamp: startTime,
      veryFirstCycleStartTimestamp: startTime,
      moment: startTime + 30 * MIN,
    });

    // Session ends at startTime + 45m + 5m = +50m
    assert.equal(result.session.end, startTime + 50 * MIN);
    // Remaining in Cycle 1: SB(5) + P(45) + LB(20) = 70m -> +120m
    assert.equal(result.cycle.end, startTime + 120 * MIN);
    // Remaining in all cycles: 70m + P(45) + SB(5) + P(45) = 165m -> +215m
    assert.equal(result.setOfCycles.end, startTime + 215 * MIN);
  });

  it('projects open pause elapsed time when hovering while paused', (): void => {
    const startTime: number = BASE_TIME;
    const openPauseStart: number = startTime + 20 * MIN;
    const hoverMoment: number = openPauseStart + 7 * MIN;
    const timerState: TimerStateType = {
      running: false,
      startTime,
      pause: {
        totalLength: 3 * MIN,
        record: [
          { start: startTime + 5 * MIN, end: startTime + 8 * MIN, reason: null },
          { start: openPauseStart, end: undefined, reason: 'break' },
        ],
      },
    };

    const result = calculateTooltipRanges({
      pomoSetting: twoByTwoSetting,
      timerState,
      repetitionCount: 0,
      durationInSeconds: 45 * 60,
      cycleStartTimestamp: startTime,
      veryFirstCycleStartTimestamp: startTime,
      moment: hoverMoment,
    });

    // Total pause if resumed at hoverMoment: 3m closed + 7m open = 10m -> session ends at +55m
    assert.equal(result.session.end, startTime + 55 * MIN);
    assert.equal(result.cycle.end, startTime + 125 * MIN);
    assert.equal(result.setOfCycles.end, startTime + 220 * MIN);
  });

  it('stays accurate after waiting between sessions (even after page reload with no endTimeRef)', (): void => {
    const cycleStart: number = BASE_TIME;
    const hoverMoment: number = BASE_TIME + 70 * MIN; // e.g. waited 25m after P1 ended

    // About to start Short Break (repetitionCount = 1)
    const result = calculateTooltipRanges({
      pomoSetting: twoByTwoSetting,
      timerState: idleTimerState(),
      repetitionCount: 1,
      durationInSeconds: 5 * 60,
      cycleStartTimestamp: cycleStart,
      veryFirstCycleStartTimestamp: cycleStart,
      moment: hoverMoment,
    });

    // SB(5) ends at +75m
    assert.deepEqual(result.session, {
      start: hoverMoment,
      end: hoverMoment + 5 * MIN,
    });
    // Remaining in Cycle 1: P2(45) + LB(20) = 65m -> +140m
    assert.deepEqual(result.cycle, {
      start: cycleStart,
      end: hoverMoment + 70 * MIN,
    });
    // Remaining in all cycles: 65m + Cycle2(95m) = 160m -> +235m
    assert.deepEqual(result.setOfCycles, {
      start: cycleStart,
      end: hoverMoment + 165 * MIN,
    });
    assert.equal(result.durationInfo, '5 = 5 + 0');
  });

  it('fixes Cycle 2+ break durationInfo and matches cycle.end with setOfCycles.end on the final cycle', (): void => {
    const firstCycleStart: number = BASE_TIME;
    const secondCycleStart: number = BASE_TIME + 130 * MIN;
    const sbStart: number = secondCycleStart + 48 * MIN;

    // Cycle 2 Short Break (repetitionCount = 5 in 2x2) with +5 min added (10m instead of 5m)
    const result = calculateTooltipRanges({
      pomoSetting: twoByTwoSetting,
      timerState: {
        running: true,
        startTime: sbStart,
        pause: { totalLength: 0, record: [] },
      },
      repetitionCount: 5,
      durationInSeconds: 10 * 60,
      cycleStartTimestamp: secondCycleStart,
      veryFirstCycleStartTimestamp: firstCycleStart,
      moment: sbStart + 2 * MIN,
    });

    assert.equal(result.sessionKind, 'shortBreak');
    assert.equal(result.originalDurationMinutes, 5);
    assert.equal(result.durationInfo, '10 = 5 + 5');
    // Session ends at sbStart + 10m; only VERY_LAST_POMO(45m) remains
    assert.equal(result.session.end, sbStart + 10 * MIN);
    assert.equal(result.cycle.end, sbStart + 55 * MIN);
    assert.equal(result.setOfCycles.end, sbStart + 55 * MIN);
  });

  it('aligns session.end, cycle.end, and setOfCycles.end on VERY_LAST_POMO with -5 min adjustment', (): void => {
    const firstCycleStart: number = BASE_TIME;
    const secondCycleStart: number = BASE_TIME + 130 * MIN;
    const lastPomoStart: number = secondCycleStart + 55 * MIN;

    const result = calculateTooltipRanges({
      pomoSetting: twoByTwoSetting,
      timerState: {
        running: true,
        startTime: lastPomoStart,
        pause: { totalLength: 0, record: [] },
      },
      repetitionCount: 6,
      durationInSeconds: 40 * 60,
      cycleStartTimestamp: secondCycleStart,
      veryFirstCycleStartTimestamp: firstCycleStart,
      moment: lastPomoStart + 10 * MIN,
    });

    assert.equal(result.durationInfo, '40 = 45 - 5');
    assert.equal(result.session.end, lastPomoStart + 40 * MIN);
    assert.equal(result.cycle.end, lastPomoStart + 40 * MIN);
    assert.equal(result.setOfCycles.end, lastPomoStart + 40 * MIN);
  });

  it('falls back safely instead of producing epoch 1970 when persisted cycle timestamps are 0 while running', (): void => {
    const startTime: number = BASE_TIME;
    const result = calculateTooltipRanges({
      pomoSetting: twoByTwoSetting,
      timerState: {
        running: true,
        startTime,
        pause: { totalLength: 0, record: [] },
      },
      repetitionCount: 0,
      durationInSeconds: 45 * 60,
      cycleStartTimestamp: 0,
      veryFirstCycleStartTimestamp: 0,
      moment: startTime + 5 * MIN,
    });

    assert.equal(result.cycle.start, startTime);
    assert.equal(result.setOfCycles.start, startTime);
  });
});
