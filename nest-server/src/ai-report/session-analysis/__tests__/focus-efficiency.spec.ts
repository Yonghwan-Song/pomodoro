import type {
  DbSessionSegment,
  DbTimerSession,
} from '../../report-payload.types';
import {
  analyzeGroupedPomoSlices,
  analyzePomoSlices,
} from '../analyzers/focus-efficiency';
import {
  extractPomoSlicesByDayOfWeek,
  extractPomoSlicesByTimePeriod,
  extractPomoSlicesInRange,
  groupPomoSlicesByDayOfWeek,
  groupPomoSlicesByTimePeriod,
} from '../extractors/slice-extractors';
import {
  clampPomoSlicesToRange,
  splitPomoSlicesByDayAndTimePeriod,
  toPomoTimeSlices,
} from '../extractors/slice-normalizer';
import type {
  DayOfWeekKst,
  EpochTimeRange,
  GroupedPomoAnalysis,
  GroupedPomoSlices,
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

describe('session-analysis', (): void => {
  describe('정규화 & Clamping / Splitting', (): void => {
    it('1. toPomoTimeSlices는 pomo 세그먼트만 변환하고, segments가 빈 레거시 pomo 세션도 fallback으로 복원한다', (): void => {
      const normalPomo: DbTimerSession = makeSession({
        id: 'pomo-normal',
        kind: 'pomo',
        startTime: kstMs('2026-11-09T09:00:00'),
        endTime: kstMs('2026-11-09T09:30:00'),
        timeCountedDown: 25 * MINUTE_MS,
        totalPauseLength: 5 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'seg-1',
            timerSessionId: 'pomo-normal',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-09T09:00:00'),
            duration: 25 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-zero',
            timerSessionId: 'pomo-normal',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-09T09:25:00'),
            duration: 0,
          }),
          makeSegment({
            id: 'seg-2',
            timerSessionId: 'pomo-normal',
            sequenceOrder: 2,
            type: 'pause',
            startTime: kstMs('2026-11-09T09:25:00'),
            duration: 5 * MINUTE_MS,
            reason: '  물 마심  ',
          }),
        ],
      });

      const breakSession: DbTimerSession = makeSession({
        id: 'break-1',
        kind: 'break',
        startTime: kstMs('2026-11-09T09:30:00'),
        endTime: kstMs('2026-11-09T09:35:00'),
        timeCountedDown: 5 * MINUTE_MS,
        totalPauseLength: 0,
        segments: [
          makeSegment({
            id: 'seg-break',
            timerSessionId: 'break-1',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-09T09:30:00'),
            duration: 5 * MINUTE_MS,
          }),
        ],
      });

      const legacyPomo: DbTimerSession = makeSession({
        id: 'pomo-legacy',
        kind: 'pomo',
        startTime: kstMs('2026-11-09T10:00:00'),
        endTime: kstMs('2026-11-09T10:25:00'),
        timeCountedDown: 20 * MINUTE_MS,
        totalPauseLength: 5 * MINUTE_MS,
        segments: [],
      });

      const slices: PomoSessionSlice[] = toPomoTimeSlices([
        normalPomo,
        breakSession,
        legacyPomo,
      ]);

      expect(slices).toEqual([
        {
          sessionId: 'pomo-normal',
          segmentId: 'seg-1',
          type: 'focus',
          startTime: kstMs('2026-11-09T09:00:00'),
          endTime: kstMs('2026-11-09T09:25:00'),
          durationMs: 25 * MINUTE_MS,
          reason: null,
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
        {
          sessionId: 'pomo-normal',
          segmentId: 'seg-2',
          type: 'pause',
          startTime: kstMs('2026-11-09T09:25:00'),
          endTime: kstMs('2026-11-09T09:30:00'),
          durationMs: 5 * MINUTE_MS,
          reason: '물 마심',
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
        {
          sessionId: 'pomo-legacy',
          segmentId: null,
          type: 'focus',
          startTime: kstMs('2026-11-09T10:00:00'),
          endTime: kstMs('2026-11-09T10:20:00'),
          durationMs: 20 * MINUTE_MS,
          reason: null,
          categoryName: null,
          taskId: null,
          taskContent: null,
        },
        {
          sessionId: 'pomo-legacy',
          segmentId: null,
          type: 'pause',
          startTime: kstMs('2026-11-09T10:20:00'),
          endTime: kstMs('2026-11-09T10:25:00'),
          durationMs: 5 * MINUTE_MS,
          reason: null,
          categoryName: null,
          taskId: null,
          taskContent: null,
        },
      ]);
    });

    it('2. clampPomoSlicesToRange는 주간 경계 밖 부분을 잘라내고 범위 밖 조각과 역전 range를 제거한다', (): void => {
      const crossingStart: PomoSessionSlice = makeSlice({
        sessionId: 'pomo-crossing-start',
        segmentId: 'seg-crossing-start',
        type: 'focus',
        startTime: kstMs('2026-11-08T23:30:00'),
        endTime: kstMs('2026-11-09T00:30:00'),
        durationMs: 60 * MINUTE_MS,
        categoryName: 'Coding',
        taskId: 'task-1',
        taskContent: 'Build session analysis',
      });
      const beforeWeek: PomoSessionSlice = makeSlice({
        sessionId: 'pomo-before',
        segmentId: 'seg-before',
        type: 'focus',
        startTime: kstMs('2026-11-08T22:00:00'),
        endTime: kstMs('2026-11-08T23:00:00'),
        durationMs: 60 * MINUTE_MS,
      });
      const afterWeek: PomoSessionSlice = makeSlice({
        sessionId: 'pomo-after',
        segmentId: 'seg-after',
        type: 'pause',
        startTime: kstMs('2026-11-16T00:00:00'),
        endTime: kstMs('2026-11-16T00:15:00'),
        durationMs: 15 * MINUTE_MS,
        reason: '휴식',
      });

      const clamped: PomoSessionSlice[] = clampPomoSlicesToRange(
        [beforeWeek, crossingStart, afterWeek],
        WEEK_RANGE,
      );

      expect(clamped).toEqual([
        {
          sessionId: 'pomo-crossing-start',
          segmentId: 'seg-crossing-start',
          type: 'focus',
          startTime: kstMs('2026-11-09T00:00:00'),
          endTime: kstMs('2026-11-09T00:30:00'),
          durationMs: 30 * MINUTE_MS,
          reason: null,
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
      ]);
      expect(
        clampPomoSlicesToRange([crossingStart], {
          startMs: WEEK_RANGE.endMs,
          endMs: WEEK_RANGE.startMs,
        }),
      ).toEqual([]);
    });

    it('3. splitPomoSlicesByDayAndTimePeriod는 11:00~13:00 세션을 정오 12:00에서 오전/오후로 정확히 분할한다', (): void => {
      const noonSession: DbTimerSession = makeSession({
        id: 'pomo-noon',
        kind: 'pomo',
        startTime: kstMs('2026-11-09T11:00:00'),
        endTime: kstMs('2026-11-09T13:00:00'),
        timeCountedDown: 100 * MINUTE_MS,
        totalPauseLength: 20 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'seg-1',
            timerSessionId: 'pomo-noon',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-09T11:00:00'),
            duration: 50 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-2',
            timerSessionId: 'pomo-noon',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-09T11:50:00'),
            duration: 20 * MINUTE_MS,
            reason: '점심 준비',
          }),
          makeSegment({
            id: 'seg-3',
            timerSessionId: 'pomo-noon',
            sequenceOrder: 2,
            type: 'focus',
            startTime: kstMs('2026-11-09T12:10:00'),
            duration: 50 * MINUTE_MS,
          }),
        ],
      });

      const slices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [noonSession],
        range: WEEK_RANGE,
      });
      const grouped: GroupedPomoSlices<TimePeriodBucket> =
        groupPomoSlicesByTimePeriod(slices);

      expect(grouped.morning).toEqual([
        {
          sessionId: 'pomo-noon',
          segmentId: 'seg-1',
          type: 'focus',
          startTime: kstMs('2026-11-09T11:00:00'),
          endTime: kstMs('2026-11-09T11:50:00'),
          durationMs: 50 * MINUTE_MS,
          reason: null,
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
        {
          sessionId: 'pomo-noon',
          segmentId: 'seg-2',
          type: 'pause',
          startTime: kstMs('2026-11-09T11:50:00'),
          endTime: kstMs('2026-11-09T12:00:00'),
          durationMs: 10 * MINUTE_MS,
          reason: '점심 준비',
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
      ]);
      expect(grouped.afternoon).toEqual([
        {
          sessionId: 'pomo-noon',
          segmentId: 'seg-2',
          type: 'pause',
          startTime: kstMs('2026-11-09T12:00:00'),
          endTime: kstMs('2026-11-09T12:10:00'),
          durationMs: 10 * MINUTE_MS,
          reason: '점심 준비',
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
        {
          sessionId: 'pomo-noon',
          segmentId: 'seg-3',
          type: 'focus',
          startTime: kstMs('2026-11-09T12:10:00'),
          endTime: kstMs('2026-11-09T13:00:00'),
          durationMs: 50 * MINUTE_MS,
          reason: null,
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
      ]);
      expect(grouped.evening).toEqual([]);
    });

    it('4. splitPomoSlicesByDayAndTimePeriod는 수요일 23:30 ~ 목요일 00:30 세션을 수요일 evening 30분 + 목요일 morning 30분으로 분리한다', (): void => {
      const midnightSession: DbTimerSession = makeSession({
        id: 'pomo-midnight',
        kind: 'pomo',
        startTime: kstMs('2026-11-11T23:30:00'),
        endTime: kstMs('2026-11-12T00:30:00'),
        timeCountedDown: 60 * MINUTE_MS,
        totalPauseLength: 0,
        segments: [
          makeSegment({
            id: 'seg-midnight',
            timerSessionId: 'pomo-midnight',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-11T23:30:00'),
            duration: 60 * MINUTE_MS,
          }),
        ],
      });

      const slices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [midnightSession],
        range: WEEK_RANGE,
      });
      const byDay: GroupedPomoSlices<DayOfWeekKst> =
        groupPomoSlicesByDayOfWeek(slices);
      const byPeriod: GroupedPomoSlices<TimePeriodBucket> =
        groupPomoSlicesByTimePeriod(slices);

      expect(byDay.wed).toEqual([
        {
          sessionId: 'pomo-midnight',
          segmentId: 'seg-midnight',
          type: 'focus',
          startTime: kstMs('2026-11-11T23:30:00'),
          endTime: kstMs('2026-11-12T00:00:00'),
          durationMs: 30 * MINUTE_MS,
          reason: null,
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
      ]);
      expect(byDay.thu).toEqual([
        {
          sessionId: 'pomo-midnight',
          segmentId: 'seg-midnight',
          type: 'focus',
          startTime: kstMs('2026-11-12T00:00:00'),
          endTime: kstMs('2026-11-12T00:30:00'),
          durationMs: 30 * MINUTE_MS,
          reason: null,
          categoryName: 'Coding',
          taskId: 'task-1',
          taskContent: 'Build session analysis',
        },
      ]);
      expect(byPeriod.evening).toEqual(byDay.wed);
      expect(byPeriod.morning).toEqual(byDay.thu);
    });

    it('5. 11:00 ~ 12:00처럼 경계 정각에 끝나는 세션은 다음 시간대(afternoon)에 0ms로 포함되지 않는다', (): void => {
      const exactNoonEnd: DbTimerSession = makeSession({
        id: 'pomo-exact-noon',
        kind: 'pomo',
        startTime: kstMs('2026-11-09T11:00:00'),
        endTime: kstMs('2026-11-09T12:00:00'),
        timeCountedDown: 60 * MINUTE_MS,
        totalPauseLength: 0,
        segments: [
          makeSegment({
            id: 'seg-exact-noon',
            timerSessionId: 'pomo-exact-noon',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-09T11:00:00'),
            duration: 60 * MINUTE_MS,
          }),
        ],
      });

      const slices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [exactNoonEnd],
        range: WEEK_RANGE,
      });
      const byPeriod: GroupedPomoAnalysis<TimePeriodBucket> =
        analyzeGroupedPomoSlices(groupPomoSlicesByTimePeriod(slices));

      expect(byPeriod.morning).toEqual({
        sessionCount: 1,
        totalSessionDurationMs: 60 * MINUTE_MS,
        totalFocusDurationMs: 60 * MINUTE_MS,
        totalPauseDurationMs: 0,
        focusRatio: 1,
        pauseRatio: 0,
      });
      expect(byPeriod.afternoon).toEqual({
        sessionCount: 0,
        totalSessionDurationMs: 0,
        totalFocusDurationMs: 0,
        totalPauseDurationMs: 0,
        focusRatio: null,
        pauseRatio: null,
      });
    });

    it('6. UTC 수요일 15:30 시작(= KST 목요일 00:30) 세션은 KST 기준 thu / morning으로 분류된다', (): void => {
      const utcWedStartMs: number = Date.parse('2026-11-11T15:30:00Z');
      const utcConversionSession: DbTimerSession = makeSession({
        id: 'pomo-utc-kst',
        kind: 'pomo',
        startTime: utcWedStartMs,
        endTime: utcWedStartMs + 30 * MINUTE_MS,
        timeCountedDown: 30 * MINUTE_MS,
        totalPauseLength: 0,
        segments: [
          makeSegment({
            id: 'seg-utc-kst',
            timerSessionId: 'pomo-utc-kst',
            sequenceOrder: 0,
            type: 'focus',
            startTime: utcWedStartMs,
            duration: 30 * MINUTE_MS,
          }),
        ],
      });

      const slices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [utcConversionSession],
        range: WEEK_RANGE,
      });

      expect(extractPomoSlicesByDayOfWeek(slices, 'thu')).toHaveLength(1);
      expect(extractPomoSlicesByDayOfWeek(slices, 'wed')).toEqual([]);
      expect(extractPomoSlicesByTimePeriod(slices, 'morning')).toHaveLength(1);
      expect(extractPomoSlicesByTimePeriod(slices, 'evening')).toEqual([]);
    });
  });

  describe('분석기 & 고유 sessionCount', (): void => {
    it('7. 다중 pomo 조각의 focus/pause/total ms와 0~1 비율(합 = 1)을 정확히 계산한다', (): void => {
      const sessionA: DbTimerSession = makeSession({
        id: 'pomo-a',
        kind: 'pomo',
        startTime: kstMs('2026-11-10T09:00:00'),
        endTime: kstMs('2026-11-10T09:40:00'),
        timeCountedDown: 30 * MINUTE_MS,
        totalPauseLength: 10 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'seg-a1',
            timerSessionId: 'pomo-a',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-10T09:00:00'),
            duration: 30 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-a2',
            timerSessionId: 'pomo-a',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-10T09:30:00'),
            duration: 10 * MINUTE_MS,
          }),
        ],
      });

      const sessionB: DbTimerSession = makeSession({
        id: 'pomo-b',
        kind: 'pomo',
        startTime: kstMs('2026-11-10T10:00:00'),
        endTime: kstMs('2026-11-10T11:00:00'),
        timeCountedDown: 45 * MINUTE_MS,
        totalPauseLength: 15 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'seg-b1',
            timerSessionId: 'pomo-b',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-10T10:00:00'),
            duration: 45 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-b2',
            timerSessionId: 'pomo-b',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-10T10:45:00'),
            duration: 15 * MINUTE_MS,
          }),
        ],
      });

      const slices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [sessionA, sessionB],
        range: WEEK_RANGE,
      });
      const analysis: PomoSessionAnalysis = analyzePomoSlices(slices);

      expect(analysis.sessionCount).toBe(2);
      expect(analysis.totalFocusDurationMs).toBe(75 * MINUTE_MS);
      expect(analysis.totalPauseDurationMs).toBe(25 * MINUTE_MS);
      expect(analysis.totalSessionDurationMs).toBe(100 * MINUTE_MS);
      expect(analysis.focusRatio).toBeCloseTo(0.75, 12);
      expect(analysis.pauseRatio).toBeCloseTo(0.25, 12);
      expect(
        (analysis.focusRatio ?? 0) + (analysis.pauseRatio ?? 0),
      ).toBeCloseTo(1, 12);
    });

    it('8. 한 세션이 여러 세그먼트·경계 분할로 나뉘어도 구간 내 고유 sessionCount는 1이고, 양쪽 구간에 걸치면 각 구간 1 / 전체 1로 집계된다', (): void => {
      const multiSplitSession: DbTimerSession = makeSession({
        id: 'pomo-multi-split',
        kind: 'pomo',
        startTime: kstMs('2026-11-10T11:00:00'),
        endTime: kstMs('2026-11-10T13:00:00'),
        timeCountedDown: 100 * MINUTE_MS,
        totalPauseLength: 20 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'seg-m1',
            timerSessionId: 'pomo-multi-split',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-10T11:00:00'),
            duration: 40 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-m2',
            timerSessionId: 'pomo-multi-split',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-10T11:40:00'),
            duration: 10 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-m3',
            timerSessionId: 'pomo-multi-split',
            sequenceOrder: 2,
            type: 'focus',
            startTime: kstMs('2026-11-10T11:50:00'),
            duration: 20 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-m4',
            timerSessionId: 'pomo-multi-split',
            sequenceOrder: 3,
            type: 'pause',
            startTime: kstMs('2026-11-10T12:10:00'),
            duration: 10 * MINUTE_MS,
          }),
          makeSegment({
            id: 'seg-m5',
            timerSessionId: 'pomo-multi-split',
            sequenceOrder: 4,
            type: 'focus',
            startTime: kstMs('2026-11-10T12:20:00'),
            duration: 40 * MINUTE_MS,
          }),
        ],
      });

      const slices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: [multiSplitSession],
        range: WEEK_RANGE,
      });
      const weekly: PomoSessionAnalysis = analyzePomoSlices(slices);
      const byPeriod: GroupedPomoAnalysis<TimePeriodBucket> =
        analyzeGroupedPomoSlices(groupPomoSlicesByTimePeriod(slices));

      expect(byPeriod.morning.sessionCount).toBe(1);
      expect(byPeriod.afternoon.sessionCount).toBe(1);
      expect(byPeriod.evening.sessionCount).toBe(0);
      expect(weekly.sessionCount).toBe(1);
    });

    it('9. 빈 배열 또는 break 세션만 있는 입력이면 sessionCount 0, 시간 0, 비율은 null을 반환한다', (): void => {
      const breakOnly: DbTimerSession = makeSession({
        id: 'break-only',
        kind: 'break',
        startTime: kstMs('2026-11-10T14:00:00'),
        endTime: kstMs('2026-11-10T14:10:00'),
        timeCountedDown: 10 * MINUTE_MS,
        totalPauseLength: 0,
        segments: [],
      });

      const emptyResult: PomoSessionAnalysis = analyzePomoSlices([]);
      const breakOnlyResult: PomoSessionAnalysis = analyzePomoSlices(
        extractPomoSlicesInRange({
          sessions: [breakOnly],
          range: WEEK_RANGE,
        }),
      );

      const expectedZero: PomoSessionAnalysis = {
        sessionCount: 0,
        totalSessionDurationMs: 0,
        totalFocusDurationMs: 0,
        totalPauseDurationMs: 0,
        focusRatio: null,
        pauseRatio: null,
      };

      expect(emptyResult).toEqual(expectedZero);
      expect(breakOnlyResult).toEqual(expectedZero);
    });

    it('10. duration 0 이하 또는 NaN 조각만 있는 경우 NaN 없이 sessionCount 0과 null 비율을 반환한다', (): void => {
      const zeroDurationPomo: DbTimerSession = makeSession({
        id: 'pomo-zero-seg',
        kind: 'pomo',
        startTime: kstMs('2026-11-10T15:00:00'),
        endTime: kstMs('2026-11-10T15:00:00'),
        timeCountedDown: 0,
        totalPauseLength: 0,
        segments: [
          makeSegment({
            id: 'seg-zero-only',
            timerSessionId: 'pomo-zero-seg',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-10T15:00:00'),
            duration: 0,
          }),
        ],
      });

      const invalidDirectSlices: PomoSessionSlice[] = [
        makeSlice({
          sessionId: 'invalid-zero',
          segmentId: 'seg-invalid-zero',
          type: 'focus',
          startTime: kstMs('2026-11-10T15:00:00'),
          endTime: kstMs('2026-11-10T15:00:00'),
          durationMs: 0,
        }),
        makeSlice({
          sessionId: 'invalid-negative',
          segmentId: 'seg-invalid-negative',
          type: 'pause',
          startTime: kstMs('2026-11-10T15:05:00'),
          endTime: kstMs('2026-11-10T15:04:00'),
          durationMs: -MINUTE_MS,
        }),
        makeSlice({
          sessionId: 'invalid-nan',
          segmentId: 'seg-invalid-nan',
          type: 'focus',
          startTime: kstMs('2026-11-10T15:10:00'),
          endTime: kstMs('2026-11-10T15:20:00'),
          durationMs: Number.NaN,
        }),
      ];

      const fromSession: PomoSessionAnalysis = analyzePomoSlices(
        splitPomoSlicesByDayAndTimePeriod(toPomoTimeSlices([zeroDurationPomo])),
      );
      const fromInvalidSlices: PomoSessionAnalysis =
        analyzePomoSlices(invalidDirectSlices);

      const expectedZero: PomoSessionAnalysis = {
        sessionCount: 0,
        totalSessionDurationMs: 0,
        totalFocusDurationMs: 0,
        totalPauseDurationMs: 0,
        focusRatio: null,
        pauseRatio: null,
      };

      expect(fromSession).toEqual(expectedZero);
      expect(fromInvalidSlices).toEqual(expectedZero);
      expect(Number.isNaN(fromInvalidSlices.totalSessionDurationMs)).toBe(
        false,
      );
    });
  });

  describe('합계 일관성(Invariant)', (): void => {
    const complexWeekSessions: DbTimerSession[] = [
      // 주간 시작 경계 걸침 (일 23:30 ~ 월 00:30 → 월 00:00~00:30 30분만 포함)
      makeSession({
        id: 'w-sun-mon',
        kind: 'pomo',
        startTime: kstMs('2026-11-08T23:30:00'),
        endTime: kstMs('2026-11-09T00:30:00'),
        timeCountedDown: 60 * MINUTE_MS,
        totalPauseLength: 0,
        segments: [
          makeSegment({
            id: 'w-seg-1',
            timerSessionId: 'w-sun-mon',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-08T23:30:00'),
            duration: 60 * MINUTE_MS,
          }),
        ],
      }),
      // 월요일 정오(12:00) 경계 걸침 (focus + pause + focus)
      makeSession({
        id: 'w-mon-noon',
        kind: 'pomo',
        startTime: kstMs('2026-11-09T11:00:00'),
        endTime: kstMs('2026-11-09T13:00:00'),
        timeCountedDown: 100 * MINUTE_MS,
        totalPauseLength: 20 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'w-seg-2a',
            timerSessionId: 'w-mon-noon',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-09T11:00:00'),
            duration: 50 * MINUTE_MS,
          }),
          makeSegment({
            id: 'w-seg-2b',
            timerSessionId: 'w-mon-noon',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-09T11:50:00'),
            duration: 20 * MINUTE_MS,
          }),
          makeSegment({
            id: 'w-seg-2c',
            timerSessionId: 'w-mon-noon',
            sequenceOrder: 2,
            type: 'focus',
            startTime: kstMs('2026-11-09T12:10:00'),
            duration: 50 * MINUTE_MS,
          }),
        ],
      }),
      // 화요일 18:00 경계 걸침 (afternoon → evening)
      makeSession({
        id: 'w-tue-eve',
        kind: 'pomo',
        startTime: kstMs('2026-11-10T17:40:00'),
        endTime: kstMs('2026-11-10T18:20:00'),
        timeCountedDown: 30 * MINUTE_MS,
        totalPauseLength: 10 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'w-seg-3a',
            timerSessionId: 'w-tue-eve',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-10T17:40:00'),
            duration: 30 * MINUTE_MS,
          }),
          makeSegment({
            id: 'w-seg-3b',
            timerSessionId: 'w-tue-eve',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-10T18:10:00'),
            duration: 10 * MINUTE_MS,
          }),
        ],
      }),
      // 수요일 → 목요일 자정(00:00) 경계 걸침
      makeSession({
        id: 'w-wed-thu',
        kind: 'pomo',
        startTime: kstMs('2026-11-11T23:30:00'),
        endTime: kstMs('2026-11-12T00:30:00'),
        timeCountedDown: 45 * MINUTE_MS,
        totalPauseLength: 15 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'w-seg-4a',
            timerSessionId: 'w-wed-thu',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-11T23:30:00'),
            duration: 45 * MINUTE_MS,
          }),
          makeSegment({
            id: 'w-seg-4b',
            timerSessionId: 'w-wed-thu',
            sequenceOrder: 1,
            type: 'pause',
            startTime: kstMs('2026-11-12T00:15:00'),
            duration: 15 * MINUTE_MS,
          }),
        ],
      }),
      // 금요일 레거시(segments: []) pomo 세션
      makeSession({
        id: 'w-fri-legacy',
        kind: 'pomo',
        startTime: kstMs('2026-11-13T14:00:00'),
        endTime: kstMs('2026-11-13T14:35:00'),
        timeCountedDown: 30 * MINUTE_MS,
        totalPauseLength: 5 * MINUTE_MS,
        segments: [],
      }),
      // 주간 종료 경계 걸침 (일 23:40 ~ 다음 월 00:20 → 일 23:40~24:00 20분만 포함)
      makeSession({
        id: 'w-sun-end',
        kind: 'pomo',
        startTime: kstMs('2026-11-15T23:40:00'),
        endTime: kstMs('2026-11-16T00:20:00'),
        timeCountedDown: 40 * MINUTE_MS,
        totalPauseLength: 0,
        segments: [
          makeSegment({
            id: 'w-seg-5',
            timerSessionId: 'w-sun-end',
            sequenceOrder: 0,
            type: 'focus',
            startTime: kstMs('2026-11-15T23:40:00'),
            duration: 40 * MINUTE_MS,
          }),
        ],
      }),
      // break 세션 (집계 제외)
      makeSession({
        id: 'w-break',
        kind: 'break',
        startTime: kstMs('2026-11-14T15:00:00'),
        endTime: kstMs('2026-11-14T15:10:00'),
        timeCountedDown: 10 * MINUTE_MS,
        totalPauseLength: 0,
        segments: [],
      }),
    ];

    it('11. 시간대별(morning + afternoon + evening) 합계는 주간 전체(weekly)와 1ms 오차 없이 일치한다', (): void => {
      const weeklySlices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: complexWeekSessions,
        range: WEEK_RANGE,
      });
      const weekly: PomoSessionAnalysis = analyzePomoSlices(weeklySlices);
      const byPeriod: GroupedPomoAnalysis<TimePeriodBucket> =
        analyzeGroupedPomoSlices(groupPomoSlicesByTimePeriod(weeklySlices));

      const summed: DurationTotals = sumDurationTotals([
        byPeriod.morning,
        byPeriod.afternoon,
        byPeriod.evening,
      ]);

      expect(summed.focusMs).toBe(weekly.totalFocusDurationMs);
      expect(summed.pauseMs).toBe(weekly.totalPauseDurationMs);
      expect(summed.totalMs).toBe(weekly.totalSessionDurationMs);
    });

    it('12. 요일별(sun ~ sat) 7개 합계는 주간 전체(weekly)와 1ms 오차 없이 일치한다', (): void => {
      const weeklySlices: PomoSessionSlice[] = extractPomoSlicesInRange({
        sessions: complexWeekSessions,
        range: WEEK_RANGE,
      });
      const weekly: PomoSessionAnalysis = analyzePomoSlices(weeklySlices);
      const byDay: GroupedPomoAnalysis<DayOfWeekKst> = analyzeGroupedPomoSlices(
        groupPomoSlicesByDayOfWeek(weeklySlices),
      );

      const summed: DurationTotals = sumDurationTotals(Object.values(byDay));

      expect(summed.focusMs).toBe(weekly.totalFocusDurationMs);
      expect(summed.pauseMs).toBe(weekly.totalPauseDurationMs);
      expect(summed.totalMs).toBe(weekly.totalSessionDurationMs);
      // 토요일(데이터 없음)에도 빈 요일 키가 유지되며 null 비율 반환
      expect(byDay.sat).toEqual({
        sessionCount: 0,
        totalSessionDurationMs: 0,
        totalFocusDurationMs: 0,
        totalPauseDurationMs: 0,
        focusRatio: null,
        pauseRatio: null,
      });
    });
  });
});

interface DurationTotals {
  focusMs: number;
  pauseMs: number;
  totalMs: number;
}

function sumDurationTotals(analyses: PomoSessionAnalysis[]): DurationTotals {
  return analyses.reduce(
    (acc: DurationTotals, item: PomoSessionAnalysis): DurationTotals => ({
      focusMs: acc.focusMs + item.totalFocusDurationMs,
      pauseMs: acc.pauseMs + item.totalPauseDurationMs,
      totalMs: acc.totalMs + item.totalSessionDurationMs,
    }),
    { focusMs: 0, pauseMs: 0, totalMs: 0 },
  );
}

function kstMs(isoWithoutOffset: string): number {
  return Date.parse(`${isoWithoutOffset}+09:00`);
}

function makeSlice(
  overrides: Partial<PomoSessionSlice> = {},
): PomoSessionSlice {
  const startTime: number = overrides.startTime ?? kstMs('2026-11-09T09:00:00');
  const durationMs: number = overrides.durationMs ?? 25 * MINUTE_MS;

  return {
    sessionId: 'session-1',
    segmentId: 'segment-1',
    type: 'focus',
    startTime,
    endTime: startTime + durationMs,
    durationMs,
    reason: null,
    categoryName: null,
    taskId: null,
    taskContent: null,
    ...overrides,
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
    taskContent: 'Build session analysis',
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
