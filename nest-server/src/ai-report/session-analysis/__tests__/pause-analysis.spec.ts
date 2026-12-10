import type {
  DbSessionSegment,
  DbTimerSession,
} from '../../report-payload.types';
import { analyzePomoSlices } from '../analyzers/focus-efficiency';
import {
  analyzeGroupedPomoPauses,
  analyzePomoPauses,
} from '../analyzers/pause-analysis';
import {
  extractPomoSlicesInRange,
  groupPomoSlicesByDayOfWeek,
  groupPomoSlicesByTimePeriod,
} from '../extractors/slice-extractors';
import type {
  DayOfWeekKst,
  EpochTimeRange,
  GroupedPomoPauseAnalysis,
  PauseReasonStat,
  PomoPauseAnalysis,
  PomoSessionAnalysis,
  PomoSessionSlice,
  TimePeriodBucket,
} from '../types';

const MINUTE_MS = 60 * 1000;

// 2026-11-09(월) 00:00:00 KST ~ 2026-11-16(월) 00:00:00 KST
const WEEK_RANGE: EpochTimeRange = {
  startMs: kstMs('2026-11-09T00:00:00'),
  endMs: kstMs('2026-11-16T00:00:00'),
};

describe('pause-analysis (지표 2A)', (): void => {
  describe('기본 통계량 & 중위수 이상치 방어', (): void => {
    it('1. 홀수 건에서 밤새 방치 이상치(480분)가 있어도 medianPauseDurationMs는 2분으로 유지된다', (): void => {
      const slices: PomoSessionSlice[] = [
        makePauseSlice('seg-1', 1 * MINUTE_MS, '물 마심'),
        makePauseSlice('seg-2', 2 * MINUTE_MS, '화장실'),
        makePauseSlice('seg-3', 2 * MINUTE_MS, '화장실'),
        makePauseSlice('seg-4', 3 * MINUTE_MS, '기지개'),
        makePauseSlice('seg-5', 480 * MINUTE_MS, null),
      ];

      const result: PomoPauseAnalysis = analyzePomoPauses(slices);

      expect(result.pauseCount).toBe(5);
      expect(result.totalPauseDurationMs).toBe(488 * MINUTE_MS);
      expect(result.avgPauseDurationMs).toBe((488 * MINUTE_MS) / 5);
      expect(result.medianPauseDurationMs).toBe(2 * MINUTE_MS);
      expect(result.maxPauseDurationMs).toBe(480 * MINUTE_MS);
    });

    it('2. 짝수 건 pause에서는 중앙 두 값의 평균으로 medianPauseDurationMs를 계산한다', (): void => {
      const slices: PomoSessionSlice[] = [
        makePauseSlice('seg-1', 9 * MINUTE_MS, '전화'),
        makePauseSlice('seg-2', 1 * MINUTE_MS, '물'),
        makePauseSlice('seg-3', 5 * MINUTE_MS, '택배'),
        makePauseSlice('seg-4', 3 * MINUTE_MS, '화장실'),
      ];

      const result: PomoPauseAnalysis = analyzePomoPauses(slices);

      expect(result.pauseCount).toBe(4);
      expect(result.totalPauseDurationMs).toBe(18 * MINUTE_MS);
      expect(result.avgPauseDurationMs).toBe(4.5 * MINUTE_MS);
      expect(result.medianPauseDurationMs).toBe(4 * MINUTE_MS);
      expect(result.maxPauseDurationMs).toBe(9 * MINUTE_MS);
    });
  });

  describe('경계 분할된 동일 segmentId 재합산 (QQQ6 / QQQ7)', (): void => {
    it('3. 정오(12:00)에 걸쳐 10분+10분으로 분할된 20분 pause는 주간에서 1건·20분으로 복원되고 오전/오후에서는 각각 1건·10분으로 집계된다', (): void => {
      const noonCrossingPauseSession: DbTimerSession = makeSession({
        id: 'pomo-noon-pause',
        startTime: kstMs('2026-11-09T11:30:00'),
        endTime: kstMs('2026-11-09T12:30:00'),
        timeCountedDown: 40 * MINUTE_MS,
        totalPauseLength: 20 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'seg-focus-1',
            timerSessionId: 'pomo-noon-pause',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-09T11:30:00'),
            duration: 20 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-noon-pause',
            timerSessionId: 'pomo-noon-pause',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-09T11:50:00'),
            duration: 20 * MINUTE_MS,
            reason: '전화',
          }),
          makeSegment({
            id: 'seg-focus-2',
            timerSessionId: 'pomo-noon-pause',
            sequenceOrder: 2,
            type: 'focus',
            startTime: kstMs('2026-11-09T12:10:00'),
            duration: 20 * MINUTE_MS,
          }),
        ],
      });

      const weeklySlices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [noonCrossingPauseSession],
        range: WEEK_RANGE,
      });

      const weeklyPause: PomoPauseAnalysis = analyzePomoPauses(weeklySlices);
      const byPeriod: GroupedPomoPauseAnalysis<TimePeriodBucket> =
        analyzeGroupedPomoPauses(groupPomoSlicesByTimePeriod(weeklySlices));

      expect(weeklyPause).toEqual({
        pauseCount: 1,
        totalPauseDurationMs: 20 * MINUTE_MS,
        avgPauseDurationMs: 20 * MINUTE_MS,
        medianPauseDurationMs: 20 * MINUTE_MS,
        maxPauseDurationMs: 20 * MINUTE_MS,
        pauseReasonStats: [
          {
            reason: '전화',
            count: 1,
            totalDurationMs: 20 * MINUTE_MS,
            durationRatio: 1,
          },
        ],
      });

      expect(byPeriod.morning).toEqual({
        pauseCount: 1,
        totalPauseDurationMs: 10 * MINUTE_MS,
        avgPauseDurationMs: 10 * MINUTE_MS,
        medianPauseDurationMs: 10 * MINUTE_MS,
        maxPauseDurationMs: 10 * MINUTE_MS,
        pauseReasonStats: [
          {
            reason: '전화',
            count: 1,
            totalDurationMs: 10 * MINUTE_MS,
            durationRatio: 1,
          },
        ],
      });

      expect(byPeriod.afternoon).toEqual({
        pauseCount: 1,
        totalPauseDurationMs: 10 * MINUTE_MS,
        avgPauseDurationMs: 10 * MINUTE_MS,
        medianPauseDurationMs: 10 * MINUTE_MS,
        maxPauseDurationMs: 10 * MINUTE_MS,
        pauseReasonStats: [
          {
            reason: '전화',
            count: 1,
            totalDurationMs: 10 * MINUTE_MS,
            durationRatio: 1,
          },
        ],
      });

      expect(byPeriod.evening).toEqual({
        pauseCount: 0,
        totalPauseDurationMs: 0,
        avgPauseDurationMs: null,
        medianPauseDurationMs: null,
        maxPauseDurationMs: null,
        pauseReasonStats: [],
      });
    });
  });

  describe('사유 정규화 및 결정적 정렬', (): void => {
    it('4. reason 공백 trim 및 빈 문자열 null 통합 후 총 시간 내림차순 → 건수 내림차순 → 문자열 오름차순(null 마지막)으로 정렬한다', (): void => {
      const slices: PomoSessionSlice[] = [
        makePauseSlice('s1', 3 * MINUTE_MS, '  화장실  '),
        makePauseSlice('s2', 2 * MINUTE_MS, '화장실'),
        makePauseSlice('s3', 10 * MINUTE_MS, '전화'),
        makePauseSlice('s4', 5 * MINUTE_MS, '가나다'),
        makePauseSlice('s5', 5 * MINUTE_MS, '   '),
        makePauseSlice('s6', 5 * MINUTE_MS, ''),
        makePauseSlice('s7', 5 * MINUTE_MS, '나'),
      ];

      const result: PomoPauseAnalysis = analyzePomoPauses(slices);
      const totalShare: number = result.pauseReasonStats.reduce(
        (sum: number, item: PauseReasonStat): number =>
          sum + item.durationRatio,
        0,
      );
      const totalCount: number = result.pauseReasonStats.reduce(
        (sum: number, item: PauseReasonStat): number =>
          sum + item.count,
        0,
      );
      const totalMs: number = result.pauseReasonStats.reduce(
        (sum: number, item: PauseReasonStat): number =>
          sum + item.totalDurationMs,
        0,
      );

      expect(result.pauseCount).toBe(7);
      expect(result.totalPauseDurationMs).toBe(35 * MINUTE_MS);
      expect(totalCount).toBe(result.pauseCount);
      expect(totalMs).toBe(result.totalPauseDurationMs);
      expect(totalShare).toBeCloseTo(1, 12);

      // 전화(10m,1건) & null(10m,2건): 총 시간 10m 동률이므로 count 많은 null이 먼저
      // 화장실(5m,2건), 가나다(5m,1건), 나(5m,1건): 5m 동률 중 2건인 화장실 먼저, 다음 가나다 < 나
      expect(
        result.pauseReasonStats.map(
          (item: PauseReasonStat): string | null => item.reason,
        ),
      ).toEqual([null, '전화', '화장실', '가나다', '나']);

      expect(result.pauseReasonStats[0]).toEqual({
        reason: null,
        count: 2,
        totalDurationMs: 10 * MINUTE_MS,
        durationRatio: 10 / 35,
      });
      expect(result.pauseReasonStats[2]).toEqual({
        reason: '화장실',
        count: 2,
        totalDurationMs: 5 * MINUTE_MS,
        durationRatio: 5 / 35,
      });
    });

    it('5. 동률 총 시간·건수일 때 null 사유는 일반 문자열 사유보다 뒤에 배치된다', (): void => {
      const slices: PomoSessionSlice[] = [
        makePauseSlice('s1', 5 * MINUTE_MS, null),
        makePauseSlice('s2', 5 * MINUTE_MS, '물 마심'),
      ];

      const result: PomoPauseAnalysis = analyzePomoPauses(slices);

      expect(
        result.pauseReasonStats.map(
          (item: PauseReasonStat): string | null => item.reason,
        ),
      ).toEqual(['물 마심', null]);
    });
  });

  describe('레거시 fallback & 방어 케이스', (): void => {
    it('6. segments가 빈 레거시 pomo 세션(segmentId: null)의 pause는 각각 별도 건으로 합산한다', (): void => {
      const legacy1: DbTimerSession = makeSession({
        id: 'legacy-1',
        startTime: kstMs('2026-11-10T09:00:00'),
        endTime: kstMs('2026-11-10T09:25:00'),
        timeCountedDown: 20 * MINUTE_MS,
        totalPauseLength: 5 * MINUTE_MS,
        segments: [],
      });
      const legacy2: DbTimerSession = makeSession({
        id: 'legacy-2',
        startTime: kstMs('2026-11-10T10:00:00'),
        endTime: kstMs('2026-11-10T10:35:00'),
        timeCountedDown: 25 * MINUTE_MS,
        totalPauseLength: 10 * MINUTE_MS,
        segments: [],
      });

      const slices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [legacy1, legacy2],
        range: WEEK_RANGE,
      });
      const result: PomoPauseAnalysis = analyzePomoPauses(slices);

      expect(result).toEqual({
        pauseCount: 2,
        totalPauseDurationMs: 15 * MINUTE_MS,
        avgPauseDurationMs: 7.5 * MINUTE_MS,
        medianPauseDurationMs: 7.5 * MINUTE_MS,
        maxPauseDurationMs: 10 * MINUTE_MS,
        pauseReasonStats: [
          {
            reason: null,
            count: 2,
            totalDurationMs: 15 * MINUTE_MS,
            durationRatio: 1,
          },
        ],
      });
    });

    it('7. 빈 배열, focus/break 전용 입력, 0ms/음수/NaN 조각 입력은 모두 null 통계와 빈 배열을 반환한다', (): void => {
      const expectedZero: PomoPauseAnalysis = {
        pauseCount: 0,
        totalPauseDurationMs: 0,
        avgPauseDurationMs: null,
        medianPauseDurationMs: null,
        maxPauseDurationMs: null,
        pauseReasonStats: [],
      };

      const focusOnly: PomoSessionSlice[] = [
        {
          sessionId: 's1',
          segmentId: 'seg-focus',
          type: 'focus',
          startTime: kstMs('2026-11-10T09:00:00'),
          endTime: kstMs('2026-11-10T09:25:00'),
          durationMs: 25 * MINUTE_MS,
          reason: null,
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Test',
        },
      ];

      const invalidPauses: PomoSessionSlice[] = [
        makePauseSlice('s-zero', 0, '무시'),
        makePauseSlice('s-neg', -MINUTE_MS, '무시'),
        makePauseSlice('s-nan', Number.NaN, '무시'),
      ];

      const breakOnlySlices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [
          makeSession({
            id: 'break-1',
            kind: 'break',
            startTime: kstMs('2026-11-10T10:00:00'),
            endTime: kstMs('2026-11-10T10:05:00'),
            timeCountedDown: 5 * MINUTE_MS,
            totalPauseLength: 0,
            segments: [],
          }),
        ],
        range: WEEK_RANGE,
      });

      expect(analyzePomoPauses([])).toEqual(expectedZero);
      expect(analyzePomoPauses(focusOnly)).toEqual(expectedZero);
      expect(analyzePomoPauses(invalidPauses)).toEqual(expectedZero);
      expect(analyzePomoPauses(breakOnlySlices)).toEqual(expectedZero);
    });
  });

  describe('지표 1 일관성 & 그룹 합계 Invariant', (): void => {
    it('8. 주간·시간대별·요일별 totalPauseDurationMs 합계는 지표 1과 1ms 오차 없이 일치한다', (): void => {
      const complexSessions: DbTimerSession[] = [
        // 월요일 정오 걸침 pause
        makeSession({
          id: 'w-1',
          startTime: kstMs('2026-11-09T11:30:00'),
          endTime: kstMs('2026-11-09T12:30:00'),
          timeCountedDown: 40 * MINUTE_MS,
          totalPauseLength: 20 * MINUTE_MS,
          segments: [
            makeSegment({
              id: 'w-seg-1a',
              timerSessionId: 'w-1',
              sequenceOrder: 0,
              type: 'focus',
              startTime: kstMs('2026-11-09T11:30:00'),
              duration: 20 * MINUTE_MS,
            }),
            makeSegment({
              id: 'w-seg-1b',
              timerSessionId: 'w-1',
              sequenceOrder: 1,
              type: 'pause',
              startTime: kstMs('2026-11-09T11:50:00'),
              duration: 20 * MINUTE_MS,
              reason: '점심',
            }),
            makeSegment({
              id: 'w-seg-1c',
              timerSessionId: 'w-1',
              sequenceOrder: 2,
              type: 'focus',
              startTime: kstMs('2026-11-09T12:10:00'),
              duration: 20 * MINUTE_MS,
            }),
          ],
        }),
        // 수요일 23:50 ~ 목요일 00:10 자정 걸침 pause
        makeSession({
          id: 'w-2',
          startTime: kstMs('2026-11-11T23:30:00'),
          endTime: kstMs('2026-11-12T00:30:00'),
          timeCountedDown: 40 * MINUTE_MS,
          totalPauseLength: 20 * MINUTE_MS,
          segments: [
            makeSegment({
              id: 'w-seg-2a',
              timerSessionId: 'w-2',
              sequenceOrder: 0,
              type: 'focus',
              startTime: kstMs('2026-11-11T23:30:00'),
              duration: 20 * MINUTE_MS,
            }),
            makeSegment({
              id: 'w-seg-2b',
              timerSessionId: 'w-2',
              sequenceOrder: 1,
              type: 'pause',
              startTime: kstMs('2026-11-11T23:50:00'),
              duration: 20 * MINUTE_MS,
              reason: '전화',
            }),
            makeSegment({
              id: 'w-seg-2c',
              timerSessionId: 'w-2',
              sequenceOrder: 2,
              type: 'focus',
              startTime: kstMs('2026-11-12T00:10:00'),
              duration: 20 * MINUTE_MS,
            }),
          ],
        }),
        // 화요일 18:00 걸침 pause + 레거시 세션
        makeSession({
          id: 'w-3',
          startTime: kstMs('2026-11-10T17:45:00'),
          endTime: kstMs('2026-11-10T18:15:00'),
          timeCountedDown: 20 * MINUTE_MS,
          totalPauseLength: 10 * MINUTE_MS,
          segments: [
            makeSegment({
              id: 'w-seg-3a',
              timerSessionId: 'w-3',
              sequenceOrder: 0,
              type: 'focus',
              startTime: kstMs('2026-11-10T17:45:00'),
              duration: 10 * MINUTE_MS,
            }),
            makeSegment({
              id: 'w-seg-3b',
              timerSessionId: 'w-3',
              sequenceOrder: 1,
              type: 'pause',
              startTime: kstMs('2026-11-10T17:55:00'),
              duration: 10 * MINUTE_MS,
              reason: '물',
            }),
            makeSegment({
              id: 'w-seg-3c',
              timerSessionId: 'w-3',
              sequenceOrder: 2,
              type: 'focus',
              startTime: kstMs('2026-11-10T18:05:00'),
              duration: 10 * MINUTE_MS,
            }),
          ],
        }),
        makeSession({
          id: 'w-4-legacy',
          startTime: kstMs('2026-11-13T15:00:00'),
          endTime: kstMs('2026-11-13T15:25:00'),
          timeCountedDown: 20 * MINUTE_MS,
          totalPauseLength: 5 * MINUTE_MS,
          segments: [],
        }),
      ];

      const weeklySlices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: complexSessions,
        range: WEEK_RANGE,
      });

      const metric1Weekly: PomoSessionAnalysis =
        analyzePomoSlices(weeklySlices);
      const pauseWeekly: PomoPauseAnalysis = analyzePomoPauses(weeklySlices);
      const byPeriod: GroupedPomoPauseAnalysis<TimePeriodBucket> =
        analyzeGroupedPomoPauses(groupPomoSlicesByTimePeriod(weeklySlices));
      const byDay: GroupedPomoPauseAnalysis<DayOfWeekKst> =
        analyzeGroupedPomoPauses(groupPomoSlicesByDayOfWeek(weeklySlices));

      const periodSumMs: number = Object.values(byPeriod).reduce(
        (sum: number, item: PomoPauseAnalysis): number =>
          sum + item.totalPauseDurationMs,
        0,
      );
      const daySumMs: number = Object.values(byDay).reduce(
        (sum: number, item: PomoPauseAnalysis): number =>
          sum + item.totalPauseDurationMs,
        0,
      );

      expect(pauseWeekly.totalPauseDurationMs).toBe(
        metric1Weekly.totalPauseDurationMs,
      );
      expect(pauseWeekly.totalPauseDurationMs).toBe(55 * MINUTE_MS);
      expect(pauseWeekly.pauseCount).toBe(4);
      expect(periodSumMs).toBe(pauseWeekly.totalPauseDurationMs);
      expect(daySumMs).toBe(pauseWeekly.totalPauseDurationMs);
    });
  });
});

function kstMs(isoWithoutOffset: string): number {
  return Date.parse(`${isoWithoutOffset}+09:00`);
}

function makePauseSlice(
  segmentId: string | null,
  durationMs: number,
  reason: string | null,
): PomoSessionSlice {
  const startTime: number = kstMs('2026-11-10T10:00:00');
  return {
    sessionId: 'session-1',
    segmentId,
    type: 'pause',
    startTime,
    endTime: startTime + durationMs,
    durationMs,
    reason,
    categoryName: null,
    taskId: null,
    taskContent: null,
  };
}

function makeSegment(
  overrides: Partial<DbSessionSegment> = {},
): DbSessionSegment {
  const startTime: number = overrides.startTime ?? kstMs('2026-11-09T09:00:00');
  const duration: number = overrides.duration ?? 25 * MINUTE_MS;

  return {
    id: 'segment-1',
    userId: 'user-1',
    timerSessionId: 'session-1',
    sequenceOrder: 0,
    type: 'focus',
    startTime,
    endTime: startTime + duration,
    duration,
    categoryName: 'Coding',
    categoryId: null,
    taskId: 'task-1',
    taskContent: 'Build pause analysis',
    todoistTaskId: null,
    reason: null,
    ...overrides,
  };
}

function makeSession(overrides: Partial<DbTimerSession> = {}): DbTimerSession {
  return {
    id: 'session-1',
    userId: 'user-1',
    kind: 'pomo',
    startTime: kstMs('2026-11-09T09:00:00'),
    endTime: kstMs('2026-11-09T09:25:00'),
    plannedDuration: 25 * MINUTE_MS,
    editedDuration: 0,
    timeCountedDown: 25 * MINUTE_MS,
    totalPauseLength: 0,
    isEarlyEnded: false,
    earlyEndReason: null,
    segments: [makeSegment()],
    ...overrides,
  };
}
