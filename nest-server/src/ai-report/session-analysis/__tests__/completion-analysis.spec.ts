import type { DbTimerSession } from '../../report-payload.types';
import {
  PLAN_COMPLETION_TOLERANCE_MS,
  analyzeGroupedPomoCompletions,
  analyzePomoCompletions,
  classifyPomoSessionCompletion,
} from '../analyzers/completion-analysis';
import {
  extractPomoSessionsByDayOfWeek,
  extractPomoSessionsByTimePeriod,
  extractPomoSessionsInRange,
  groupPomoSessionsByDayOfWeek,
  groupPomoSessionsByTimePeriod,
} from '../extractors/session-extractors';
import type {
  DayOfWeekKst,
  EpochTimeRange,
  GroupedPomoCompletionAnalysis,
  PomoCompletionAnalysis,
  TimePeriodBucket,
} from '../types';

const MINUTE_MS = 60 * 1000;

// 2026-11-09(월) 00:00:00 KST ~ 2026-11-16(월) 00:00:00 KST
const WEEK_RANGE: EpochTimeRange = {
  startMs: kstMs('2026-11-09T00:00:00'),
  endMs: kstMs('2026-11-16T00:00:00'),
};

describe('completion-analysis (지표 2B)', (): void => {
  describe('classifyPomoSessionCompletion (4-상태 대칭 분류 & 1초 쿠션)', (): void => {
    it('1. editedDuration > 0 / === 0 / < 0 및 unknownPlan 9가지 조합을 정확히 분류한다', (): void => {
      // edited > 0 (연장): 4가지
      const extFinished: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 10 * MINUTE_MS,
        timeCountedDown: 35 * MINUTE_MS,
        isEarlyEnded: false,
      });
      const extStoppedMidExtension: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 10 * MINUTE_MS,
        timeCountedDown: 30 * MINUTE_MS,
        isEarlyEnded: true,
        earlyEndReason: '할 일 끝남',
      });
      const extStoppedAtOriginalPlan: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 10 * MINUTE_MS,
        timeCountedDown: 25 * MINUTE_MS,
        isEarlyEnded: true,
        earlyEndReason: '원래 목표 완료',
      });
      const extStoppedUnderPlan: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 10 * MINUTE_MS,
        timeCountedDown: 18 * MINUTE_MS,
        isEarlyEnded: true,
        earlyEndReason: '피로',
      });

      // edited === 0 (수정 없음): 2가지
      const uneditedFinished: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 0,
        timeCountedDown: 25 * MINUTE_MS,
        isEarlyEnded: false,
      });
      const uneditedStoppedUnderPlan: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 0,
        timeCountedDown: 15 * MINUTE_MS,
        isEarlyEnded: true,
        earlyEndReason: '집중 저하',
      });

      // edited < 0 (축소): 2가지
      const shortenedFinished: DbTimerSession = makeSession({
        plannedDuration: 50 * MINUTE_MS,
        editedDuration: -25 * MINUTE_MS,
        timeCountedDown: 25 * MINUTE_MS,
        isEarlyEnded: false,
      });
      const shortenedStoppedEarly: DbTimerSession = makeSession({
        plannedDuration: 50 * MINUTE_MS,
        editedDuration: -10 * MINUTE_MS,
        timeCountedDown: 18 * MINUTE_MS,
        isEarlyEnded: true,
        earlyEndReason: '너무 피곤함',
      });

      // unplanned: plannedDuration === null 또는 0
      const unknownPlanNull: DbTimerSession = makeSession({
        plannedDuration: null,
        editedDuration: null,
        timeCountedDown: 20 * MINUTE_MS,
        isEarlyEnded: false,
      });
      const unknownPlanZero: DbTimerSession = makeSession({
        plannedDuration: 0,
        editedDuration: 0,
        timeCountedDown: 10 * MINUTE_MS,
        isEarlyEnded: true,
      });

      expect(classifyPomoSessionCompletion(extFinished)).toBe(
        'completedOrExceeded',
      );
      expect(classifyPomoSessionCompletion(extStoppedMidExtension)).toBe(
        'completedOrExceeded',
      );
      expect(classifyPomoSessionCompletion(extStoppedAtOriginalPlan)).toBe(
        'completedOrExceeded',
      );
      expect(classifyPomoSessionCompletion(extStoppedUnderPlan)).toBe(
        'genuineEarlyEnded',
      );
      expect(classifyPomoSessionCompletion(uneditedFinished)).toBe(
        'completedOrExceeded',
      );
      expect(classifyPomoSessionCompletion(uneditedStoppedUnderPlan)).toBe(
        'genuineEarlyEnded',
      );
      expect(classifyPomoSessionCompletion(shortenedFinished)).toBe(
        'shortenedAndCompleted',
      );
      expect(classifyPomoSessionCompletion(shortenedStoppedEarly)).toBe(
        'genuineEarlyEnded',
      );
      expect(classifyPomoSessionCompletion(unknownPlanNull)).toBe(
        'unknownPlan',
      );
      expect(classifyPomoSessionCompletion(unknownPlanZero)).toBe(
        'unknownPlan',
      );
    });

    it('2. 1_000ms 허용 오차 경계와 -1분 축소 완주를 정확히 구분한다', (): void => {
      const within300ms: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 10 * MINUTE_MS,
        timeCountedDown: 25 * MINUTE_MS - 300,
        isEarlyEnded: true,
      });
      const exact1000msBoundary: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 0,
        timeCountedDown: 25 * MINUTE_MS - PLAN_COMPLETION_TOLERANCE_MS,
        isEarlyEnded: true,
      });
      const missedBy1001ms: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: 0,
        timeCountedDown: 25 * MINUTE_MS - (PLAN_COMPLETION_TOLERANCE_MS + 1),
        isEarlyEnded: true,
      });
      const shortenedByOneMinute: DbTimerSession = makeSession({
        plannedDuration: 25 * MINUTE_MS,
        editedDuration: -1 * MINUTE_MS,
        timeCountedDown: 24 * MINUTE_MS,
        isEarlyEnded: false,
      });

      expect(PLAN_COMPLETION_TOLERANCE_MS).toBe(1_000);
      expect(classifyPomoSessionCompletion(within300ms)).toBe(
        'completedOrExceeded',
      );
      expect(classifyPomoSessionCompletion(exact1000msBoundary)).toBe(
        'completedOrExceeded',
      );
      expect(classifyPomoSessionCompletion(missedBy1001ms)).toBe(
        'genuineEarlyEnded',
      );
      expect(classifyPomoSessionCompletion(shortenedByOneMinute)).toBe(
        'shortenedAndCompleted',
      );
    });
  });

  describe('analyzePomoCompletions (2중 사유 분석 · 비율 · 중앙값)', (): void => {
    it('3. QQQ5 시나리오(10세션 중 6건 isEarlyEnded / 4건 genuineEarlyEnded)에서 all vs genuine 사유 분포와 비율을 정확히 산출한다', (): void => {
      const sessions: DbTimerSession[] = [
        // S1: 25분 계획 + 15분 연장, 35분 종료 (isEarlyEnded: true → 초과 달성)
        makeSession({
          id: 's1',
          plannedDuration: 25 * MINUTE_MS,
          editedDuration: 15 * MINUTE_MS,
          timeCountedDown: 35 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '할 일 끝남',
        }),
        // S2: 25분 계획 + 10분 연장, 28분 종료 (isEarlyEnded: true → 초과 달성)
        makeSession({
          id: 's2',
          plannedDuration: 25 * MINUTE_MS,
          editedDuration: 10 * MINUTE_MS,
          timeCountedDown: 28 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '회의 시작',
        }),
        // S3~S6: 진짜 조기종료 4건 (공백 trim + 빈 문자열 → null 정규화 포함)
        makeSession({
          id: 's3',
          plannedDuration: 50 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 20 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '  너무 피곤함  ',
        }),
        makeSession({
          id: 's4',
          plannedDuration: 50 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 25 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '집중 안 됨',
        }),
        makeSession({
          id: 's5',
          plannedDuration: 50 * MINUTE_MS,
          editedDuration: -10 * MINUTE_MS,
          timeCountedDown: 18 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '너무 피곤함',
        }),
        makeSession({
          id: 's6',
          plannedDuration: 50 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 30 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '   ',
        }),
        // S7~S10: 정석 완주 4건
        makeSession({
          id: 's7',
          plannedDuration: 25 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 25 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSession({
          id: 's8',
          plannedDuration: 25 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 25 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSession({
          id: 's9',
          plannedDuration: 25 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 25 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSession({
          id: 's10',
          plannedDuration: 25 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 25 * MINUTE_MS,
          isEarlyEnded: false,
        }),
      ];

      const result: PomoCompletionAnalysis = analyzePomoCompletions(sessions);

      expect(result.totalPomoSessionCount).toBe(10);
      expect(result.plannedSessionCount).toBe(10);
      expect(result.completedOrExceededCount).toBe(6);
      expect(result.shortenedAndCompletedCount).toBe(0);
      expect(result.genuineEarlyEndedCount).toBe(4);
      expect(result.unknownPlanCount).toBe(0);

      expect(result.plannedCompletionRate).toBeCloseTo(0.6, 12);
      expect(result.shortenedCompletionRate).toBe(0);
      expect(result.genuineEarlyEndRate).toBeCloseTo(0.4, 12);
      expect(result.planMissRate).toBeCloseTo(0.4, 12);

      expect(result.allEarlyEndedCount).toBe(6);
      expect(result.allEarlyEndReasonStats).toEqual([
        { reason: '너무 피곤함', count: 2, countRatio: 2 / 6 },
        { reason: '집중 안 됨', count: 1, countRatio: 1 / 6 },
        { reason: '할 일 끝남', count: 1, countRatio: 1 / 6 },
        { reason: '회의 시작', count: 1, countRatio: 1 / 6 },
        { reason: null, count: 1, countRatio: 1 / 6 },
      ]);
      expect(result.genuineEarlyEndReasonStats).toEqual([
        { reason: '너무 피곤함', count: 2, countRatio: 0.5 },
        { reason: '집중 안 됨', count: 1, countRatio: 0.25 },
        { reason: null, count: 1, countRatio: 0.25 },
      ]);
      // 정렬된 timeCountedDown: [18, 20, 25, 25, 25, 25, 25, 28, 30, 35] → 중앙값 25분
      expect(result.medianFocusDurationMs).toBe(25 * MINUTE_MS);
    });

    it('4. unknownPlan·shortenedAndCompleted 혼재 시 plannedSessionCount에서만 unknownPlan을 제외하고 median은 전체 pomo로 계산한다', (): void => {
      const sessions: DbTimerSession[] = [
        makeSession({
          id: 'p1',
          plannedDuration: 50 * MINUTE_MS,
          editedDuration: -20 * MINUTE_MS,
          timeCountedDown: 30 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSession({
          id: 'p2',
          plannedDuration: 25 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 25 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSession({
          id: 'u1',
          plannedDuration: null,
          editedDuration: null,
          timeCountedDown: 10 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSession({
          id: 'b1',
          kind: 'break',
          plannedDuration: 5 * MINUTE_MS,
          editedDuration: 0,
          timeCountedDown: 5 * MINUTE_MS,
          isEarlyEnded: false,
        }),
      ];

      const result: PomoCompletionAnalysis = analyzePomoCompletions(sessions);

      expect(result.totalPomoSessionCount).toBe(3);
      expect(result.plannedSessionCount).toBe(2);
      expect(result.completedOrExceededCount).toBe(1);
      expect(result.shortenedAndCompletedCount).toBe(1);
      expect(result.genuineEarlyEndedCount).toBe(0);
      expect(result.unknownPlanCount).toBe(1);
      expect(result.plannedCompletionRate).toBe(0.5);
      expect(result.shortenedCompletionRate).toBe(0.5);
      expect(result.genuineEarlyEndRate).toBe(0);
      expect(result.planMissRate).toBe(0.5);
      // 전체 pomo [10분, 25분, 30분] → 중앙값 25분
      expect(result.medianFocusDurationMs).toBe(25 * MINUTE_MS);
    });

    it('5. unknownPlan 세션만 있으면 비율은 모두 null이고 totalPomoSessionCount·medianFocusDurationMs·allEarlyEnded는 계산된다', (): void => {
      const sessions: DbTimerSession[] = [
        makeSession({
          id: 'u1',
          plannedDuration: null,
          timeCountedDown: 12 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '외출',
        }),
        makeSession({
          id: 'u2',
          plannedDuration: null,
          timeCountedDown: 20 * MINUTE_MS,
          isEarlyEnded: false,
        }),
      ];

      const result: PomoCompletionAnalysis = analyzePomoCompletions(sessions);

      expect(result.totalPomoSessionCount).toBe(2);
      expect(result.plannedSessionCount).toBe(0);
      expect(result.unknownPlanCount).toBe(2);
      expect(result.plannedCompletionRate).toBeNull();
      expect(result.shortenedCompletionRate).toBeNull();
      expect(result.genuineEarlyEndRate).toBeNull();
      expect(result.planMissRate).toBeNull();
      expect(result.allEarlyEndedCount).toBe(1);
      expect(result.allEarlyEndReasonStats).toEqual([
        { reason: '외출', count: 1, countRatio: 1 },
      ]);
      expect(result.genuineEarlyEndReasonStats).toEqual([]);
      expect(result.medianFocusDurationMs).toBe(16 * MINUTE_MS);
    });

    it('6. 빈 배열 또는 break 전용 입력이면 카운트 0, 비율/중앙값 null, 빈 사유 배열을 반환한다', (): void => {
      const expectedEmpty: PomoCompletionAnalysis = {
        totalPomoSessionCount: 0,
        plannedSessionCount: 0,
        completedOrExceededCount: 0,
        shortenedAndCompletedCount: 0,
        genuineEarlyEndedCount: 0,
        unknownPlanCount: 0,
        plannedCompletionRate: null,
        shortenedCompletionRate: null,
        genuineEarlyEndRate: null,
        planMissRate: null,
        allEarlyEndedCount: 0,
        allEarlyEndReasonStats: [],
        genuineEarlyEndReasonStats: [],
        medianFocusDurationMs: null,
      };

      const breakOnly: DbTimerSession = makeSession({
        id: 'break-only',
        kind: 'break',
      });

      expect(analyzePomoCompletions([])).toEqual(expectedEmpty);
      expect(analyzePomoCompletions([breakOnly])).toEqual(expectedEmpty);
    });
  });

  describe('session-extractors & 그룹 일괄 분석 (후보 A: session.startTime 기준)', (): void => {
    it('7. 주간·시간대·요일 경계에 걸친 세션은 startTime 기준으로 단 1곳에만 귀속되고 UTC↔KST 날짜 전환도 정확하다', (): void => {
      const crossingPrevWeek: DbTimerSession = makeSession({
        id: 'prev-week-sun',
        startTime: kstMs('2026-11-08T23:30:00'),
        endTime: kstMs('2026-11-09T00:30:00'),
      });
      const crossingNoonMon: DbTimerSession = makeSession({
        id: 'mon-noon',
        startTime: kstMs('2026-11-09T11:30:00'),
        endTime: kstMs('2026-11-09T12:30:00'),
      });
      const utcWedNight: DbTimerSession = makeSession({
        id: 'utc-wed-kst-thu',
        startTime: Date.parse('2026-11-11T15:30:00Z'), // KST 목요일 00:30
        endTime: Date.parse('2026-11-11T16:00:00Z'),
      });
      const crossingNextWeek: DbTimerSession = makeSession({
        id: 'this-week-sun-end',
        startTime: kstMs('2026-11-15T23:40:00'),
        endTime: kstMs('2026-11-16T00:20:00'),
      });
      const breakSession: DbTimerSession = makeSession({
        id: 'break-in-week',
        kind: 'break',
        startTime: kstMs('2026-11-10T10:00:00'),
        endTime: kstMs('2026-11-10T10:05:00'),
      });

      const inWeek: DbTimerSession[] = extractPomoSessionsInRange({
        sessions: [
          crossingPrevWeek,
          crossingNoonMon,
          utcWedNight,
          crossingNextWeek,
          breakSession,
        ],
        range: WEEK_RANGE,
      });

      expect(
        inWeek.map((session: DbTimerSession): string => session.id),
      ).toEqual(['mon-noon', 'utc-wed-kst-thu', 'this-week-sun-end']);

      expect(
        extractPomoSessionsByTimePeriod(inWeek, 'morning').map(
          (session: DbTimerSession): string => session.id,
        ),
      ).toEqual(['mon-noon', 'utc-wed-kst-thu']);
      expect(extractPomoSessionsByTimePeriod(inWeek, 'afternoon')).toEqual([]);
      expect(
        extractPomoSessionsByDayOfWeek(inWeek, 'thu').map(
          (session: DbTimerSession): string => session.id,
        ),
      ).toEqual(['utc-wed-kst-thu']);
      expect(extractPomoSessionsByDayOfWeek(inWeek, 'wed')).toEqual([]);
      expect(
        extractPomoSessionsInRange({
          sessions: [crossingNoonMon],
          range: { startMs: WEEK_RANGE.endMs, endMs: WEEK_RANGE.startMs },
        }),
      ).toEqual([]);
    });

    it('8. 시간대별·요일별 카운트 합계는 주간 전체와 정확히 일치하고 빈 그룹은 null/[]로 유지된다', (): void => {
      const weekInput: DbTimerSession[] = [
        makeSession({
          id: 'g1',
          startTime: kstMs('2026-11-09T09:00:00'),
          plannedDuration: 25 * MINUTE_MS,
          timeCountedDown: 25 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSession({
          id: 'g2',
          startTime: kstMs('2026-11-10T14:00:00'),
          plannedDuration: 50 * MINUTE_MS,
          editedDuration: -20 * MINUTE_MS,
          timeCountedDown: 30 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSession({
          id: 'g3',
          startTime: kstMs('2026-11-11T21:00:00'),
          plannedDuration: 50 * MINUTE_MS,
          timeCountedDown: 20 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '피곤',
        }),
        makeSession({
          id: 'g4',
          startTime: kstMs('2026-11-13T19:30:00'),
          plannedDuration: null,
          timeCountedDown: 15 * MINUTE_MS,
          isEarlyEnded: true,
          earlyEndReason: '전화',
        }),
      ];

      const weeklySessions: DbTimerSession[] = extractPomoSessionsInRange({
        sessions: weekInput,
        range: WEEK_RANGE,
      });
      const weekly: PomoCompletionAnalysis =
        analyzePomoCompletions(weeklySessions);
      const byPeriod: GroupedPomoCompletionAnalysis<TimePeriodBucket> =
        analyzeGroupedPomoCompletions(
          groupPomoSessionsByTimePeriod(weeklySessions),
        );
      const byDay: GroupedPomoCompletionAnalysis<DayOfWeekKst> =
        analyzeGroupedPomoCompletions(
          groupPomoSessionsByDayOfWeek(weeklySessions),
        );

      const periodTotals: CompletionCountSums = sumCompletionCounts(
        Object.values(byPeriod),
      );
      const dayTotals: CompletionCountSums = sumCompletionCounts(
        Object.values(byDay),
      );

      const expectedCounts: CompletionCountSums = {
        totalPomoSessionCount: weekly.totalPomoSessionCount,
        plannedSessionCount: weekly.plannedSessionCount,
        completedOrExceededCount: weekly.completedOrExceededCount,
        shortenedAndCompletedCount: weekly.shortenedAndCompletedCount,
        genuineEarlyEndedCount: weekly.genuineEarlyEndedCount,
        unknownPlanCount: weekly.unknownPlanCount,
        allEarlyEndedCount: weekly.allEarlyEndedCount,
      };

      expect(periodTotals).toEqual(expectedCounts);
      expect(dayTotals).toEqual(expectedCounts);
      expect(byDay.sat).toEqual({
        totalPomoSessionCount: 0,
        plannedSessionCount: 0,
        completedOrExceededCount: 0,
        shortenedAndCompletedCount: 0,
        genuineEarlyEndedCount: 0,
        unknownPlanCount: 0,
        plannedCompletionRate: null,
        shortenedCompletionRate: null,
        genuineEarlyEndRate: null,
        planMissRate: null,
        allEarlyEndedCount: 0,
        allEarlyEndReasonStats: [],
        genuineEarlyEndReasonStats: [],
        medianFocusDurationMs: null,
      });
    });
  });
});

interface CompletionCountSums {
  totalPomoSessionCount: number;
  plannedSessionCount: number;
  completedOrExceededCount: number;
  shortenedAndCompletedCount: number;
  genuineEarlyEndedCount: number;
  unknownPlanCount: number;
  allEarlyEndedCount: number;
}

function sumCompletionCounts(
  analyses: PomoCompletionAnalysis[],
): CompletionCountSums {
  return analyses.reduce(
    (
      acc: CompletionCountSums,
      item: PomoCompletionAnalysis,
    ): CompletionCountSums => ({
      totalPomoSessionCount:
        acc.totalPomoSessionCount + item.totalPomoSessionCount,
      plannedSessionCount: acc.plannedSessionCount + item.plannedSessionCount,
      completedOrExceededCount:
        acc.completedOrExceededCount + item.completedOrExceededCount,
      shortenedAndCompletedCount:
        acc.shortenedAndCompletedCount + item.shortenedAndCompletedCount,
      genuineEarlyEndedCount:
        acc.genuineEarlyEndedCount + item.genuineEarlyEndedCount,
      unknownPlanCount: acc.unknownPlanCount + item.unknownPlanCount,
      allEarlyEndedCount: acc.allEarlyEndedCount + item.allEarlyEndedCount,
    }),
    {
      totalPomoSessionCount: 0,
      plannedSessionCount: 0,
      completedOrExceededCount: 0,
      shortenedAndCompletedCount: 0,
      genuineEarlyEndedCount: 0,
      unknownPlanCount: 0,
      allEarlyEndedCount: 0,
    },
  );
}

function kstMs(isoWithoutOffset: string): number {
  return Date.parse(`${isoWithoutOffset}+09:00`);
}

function makeSession(
  overrides: Partial<DbTimerSession> = {},
): DbTimerSession {
  const startTime: number = overrides.startTime ?? kstMs('2026-11-09T09:00:00');
  const timeCountedDown: number = overrides.timeCountedDown ?? 25 * MINUTE_MS;

  return {
    id: 'session-1',
    userId: 'user-1',
    kind: 'pomo',
    startTime,
    endTime: overrides.endTime ?? startTime + timeCountedDown,
    plannedDuration: 25 * MINUTE_MS,
    editedDuration: 0,
    timeCountedDown,
    totalPauseLength: 0,
    isEarlyEnded: false,
    earlyEndReason: null,
    segments: [],
    ...overrides,
  };
}
