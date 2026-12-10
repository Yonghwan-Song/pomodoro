import type {
  ReasonClassificationExecutor,
  ReasonClassificationLlmOutput,
  ReasonEventKind,
  ReasonText,
} from '../../reason-categorization/types';
import type { DbTimerSession } from '../../report-payload.types';
import { buildWeeklyReportPayload } from '../format-weekly-report';
import type { WeeklyReportPayload } from '../types';

const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

type DbSegment = DbTimerSession['segments'][number];

interface MakeSegmentParams {
  id: string;
  timerSessionId: string;
  startTime: number;
  duration: number;
  sequenceOrder: number;
  type: 'focus' | 'pause';
  reason?: string | null;
  categoryName?: string | null;
  taskId?: string | null;
  taskContent?: string | null;
}

/** 테스트용 DB 세그먼트 픽스처를 생성한다. */
function makeSegment({
  id,
  timerSessionId,
  startTime,
  duration,
  sequenceOrder,
  type,
  reason = null,
  categoryName = null,
  taskId = null,
  taskContent = null,
}: MakeSegmentParams): DbSegment {
  return {
    id,
    userId: 'u1',
    timerSessionId,
    startTime,
    endTime: startTime + duration,
    duration,
    sequenceOrder,
    type,
    categoryId: null,
    categoryName,
    taskId,
    taskContent,
    todoistTaskId: null,
    reason,
  };
}

describe('buildWeeklyReportPayload (3단계 Formatter)', (): void => {
  const weekStartMs: number = Date.parse('2026-11-02T00:00:00+09:00');
  const weekEndMs: number = weekStartMs + 7 * DAY_MS;

  it('1단계 4개 지표(total·시간대·요일)와 2단계 사유 카테고리(total)를 분·% 소수점 1자리로 조립한다', async (): Promise<void> => {
    // 월요일 오전: 25분 계획, 25분 집중 + 5분 일시정지('점심식사') → 완주
    const monMorningStart: number = Date.parse('2026-11-02T10:00:00+09:00');
    const session1: DbTimerSession = {
      id: 's1',
      userId: 'u1',
      kind: 'pomo',
      startTime: monMorningStart,
      endTime: monMorningStart + 30 * MIN_MS,
      timeCountedDown: 25 * MIN_MS,
      totalPauseLength: 5 * MIN_MS,
      plannedDuration: 25 * MIN_MS,
      editedDuration: 0,
      isEarlyEnded: false,
      earlyEndReason: null,
      segments: [
        makeSegment({
          id: 'seg-1',
          timerSessionId: 's1',
          startTime: monMorningStart,
          duration: 15 * MIN_MS,
          sequenceOrder: 0,
          type: 'focus',
          categoryName: '개발',
          taskId: 't1',
          taskContent: '포맷터',
        }),
        makeSegment({
          id: 'seg-2',
          timerSessionId: 's1',
          startTime: monMorningStart + 15 * MIN_MS,
          duration: 5 * MIN_MS,
          sequenceOrder: 1,
          type: 'pause',
          reason: '점심식사',
        }),
        makeSegment({
          id: 'seg-3',
          timerSessionId: 's1',
          startTime: monMorningStart + 20 * MIN_MS,
          duration: 10 * MIN_MS,
          sequenceOrder: 2,
          type: 'focus',
          categoryName: '개발',
          taskId: 't1',
          taskContent: '포맷터',
        }),
      ],
    };

    // 화요일 오후: 30분 계획, 15분 집중 후 조기종료('집에감')
    const tueAfternoonStart: number = Date.parse('2026-11-03T14:00:00+09:00');
    const session2: DbTimerSession = {
      id: 's2',
      userId: 'u1',
      kind: 'pomo',
      startTime: tueAfternoonStart,
      endTime: tueAfternoonStart + 15 * MIN_MS,
      timeCountedDown: 15 * MIN_MS,
      totalPauseLength: 0,
      plannedDuration: 30 * MIN_MS,
      editedDuration: 0,
      isEarlyEnded: true,
      earlyEndReason: '집에감',
      segments: [
        makeSegment({
          id: 'seg-4',
          timerSessionId: 's2',
          startTime: tueAfternoonStart,
          duration: 15 * MIN_MS,
          sequenceOrder: 0,
          type: 'focus',
          categoryName: '개발',
          taskId: 't2',
          taskContent: '리뷰',
        }),
      ],
    };

    const mockExecutor: jest.Mock<
      Promise<ReasonClassificationLlmOutput>,
      [{ eventKind: ReasonEventKind; reasons: ReasonText[] }]
    > = jest.fn(
      async ({
        eventKind,
      }: {
        eventKind: ReasonEventKind;
        reasons: ReasonText[];
      }): Promise<ReasonClassificationLlmOutput> => {
        if (eventKind === 'pause') {
          return {
            categories: [{ id: 0, label: '식사·간식' }],
            assignments: [{ reasonId: 0, categoryId: 0 }],
          };
        }
        return {
          categories: [{ id: 0, label: '귀가·마무리' }],
          assignments: [{ reasonId: 0, categoryId: 0 }],
        };
      },
    );

    const payload: WeeklyReportPayload = await buildWeeklyReportPayload({
      startDate: '2026-11-02',
      endDate: '2026-11-08',
      range: { startMs: weekStartMs, endMs: weekEndMs },
      sessions: [session1, session2],
      reasonClassifierExecutor: mockExecutor as ReasonClassificationExecutor,
    });

    expect(payload.period).toEqual({
      startDate: '2026-11-02',
      endDate: '2026-11-08',
      timezone: 'Asia/Seoul',
    });
    expect(payload.hasData).toBe(true);
    expect(payload.hasAnyReasonFallback).toBe(false);

    // 지표 1: 총 45분 중 집중 40분(88.9%), 일시정지 5분(11.1%)
    expect(payload.focusEfficiency.total).toEqual({
      sessionCount: 2,
      totalSessionMinutes: 45,
      totalFocusMinutes: 40,
      totalPauseMinutes: 5,
      focusRatePercent: 88.9,
      pauseRatePercent: 11.1,
    });
    expect(payload.focusEfficiency.byTimePeriod.morning.totalFocusMinutes).toBe(
      25,
    );
    expect(
      payload.focusEfficiency.byTimePeriod.afternoon.totalFocusMinutes,
    ).toBe(15);
    expect(payload.focusEfficiency.byDayOfWeek.mon.totalFocusMinutes).toBe(25);
    expect(payload.focusEfficiency.byDayOfWeek.tue.totalFocusMinutes).toBe(15);

    // 지표 2A: 숫자 지표 + 그룹별 사유 원문 미포함 + total 카테고리화
    expect(payload.pause.total).toEqual({
      pauseCount: 1,
      totalPauseMinutes: 5,
      avgPauseMinutes: 5,
      medianPauseMinutes: 5,
      maxPauseMinutes: 5,
    });
    expect(payload.pause.byTimePeriod.morning.pauseCount).toBe(1);
    expect(payload.pause.byTimePeriod.morning).not.toHaveProperty('rawStats');
    expect(payload.pause.reasons.status).toBe('categorized');
    expect(payload.pause.reasons.categories).toEqual([
      {
        category: '식사·간식',
        count: 1,
        totalMinutes: 5,
        durationSharePercent: 100,
        sourceReasons: [
          {
            reason: '점심식사',
            count: 1,
            totalMinutes: 5,
            durationSharePercent: 100,
          },
        ],
      },
    ]);

    // 지표 2B: 2건 중 1건 완주(50%), 1건 진짜 조기종료(50%)
    expect(payload.completion.total.plannedCompletionRatePercent).toBe(50);
    expect(payload.completion.total.genuineEarlyEndRatePercent).toBe(50);
    expect(payload.completion.total.medianFocusMinutes).toBe(20);
    expect(payload.completion.earlyEndReasons.status).toBe('categorized');
    expect(payload.completion.earlyEndReasons.categories[0].category).toBe(
      '귀가·마무리',
    );
    expect(
      payload.completion.earlyEndReasons.categories[0].countSharePercent,
    ).toBe(100);

    // 지표 4: Focus Run [10m, 15m, 15m] → 5수 요약 + 평균 13.3분 + IQR 2.5분 + 추천 [15, 20, 25]
    expect(payload.focusRun.total).toEqual({
      validRunCount: 3,
      excludedShortRunCount: 0,
      minFocusRunMinutes: 10,
      q1FocusRunMinutes: 12.5,
      medianFocusRunMinutes: 15,
      meanFocusRunMinutes: 13.3,
      q3FocusRunMinutes: 15,
      maxFocusRunMinutes: 15,
      iqrFocusRunMinutes: 2.5,
      recommendations: {
        conservativeMinutes: 15,
        recommendedMinutes: 20,
        challengeMinutes: 25,
      },
    });
    expect(payload.focusRun.sortedRunMinutes).toEqual([10, 15, 15]);
    expect(
      payload.focusRun.distributionBins.find(
        (bin): boolean => bin.label === '10-20m',
      ),
    ).toEqual({
      label: '10-20m',
      count: 3,
      sharePercent: 100,
    });
    expect(mockExecutor).toHaveBeenCalledTimes(2);
  });

  it('주간 세션이 0건이면 LLM을 호출하지 않고 hasData: false 정상 응답을 반환한다', async (): Promise<void> => {
    const mockExecutor: jest.Mock = jest.fn();

    const payload: WeeklyReportPayload = await buildWeeklyReportPayload({
      startDate: '2026-11-02',
      endDate: '2026-11-08',
      range: { startMs: weekStartMs, endMs: weekEndMs },
      sessions: [],
      reasonClassifierExecutor: mockExecutor as ReasonClassificationExecutor,
    });

    expect(mockExecutor).not.toHaveBeenCalled();
    expect(payload.hasData).toBe(false);
    expect(payload.hasAnyReasonFallback).toBe(false);
    expect(payload.focusEfficiency.total.sessionCount).toBe(0);
    expect(payload.focusEfficiency.total.focusRatePercent).toBeNull();
    expect(payload.pause.reasons.status).toBe('skipped_empty');
    expect(payload.completion.earlyEndReasons.status).toBe('skipped_empty');
    expect(payload.focusRun.total.recommendations).toBeNull();
  });

  it('2단계 pause 분류가 fallback_raw로 실패하면 hasAnyReasonFallback: true와 rawStats를 정직하게 보존한다', async (): Promise<void> => {
    const monStart: number = Date.parse('2026-11-02T10:00:00+09:00');
    const session: DbTimerSession = {
      id: 's1',
      userId: 'u1',
      kind: 'pomo',
      startTime: monStart,
      endTime: monStart + 20 * MIN_MS,
      timeCountedDown: 15 * MIN_MS,
      totalPauseLength: 5 * MIN_MS,
      plannedDuration: 25 * MIN_MS,
      editedDuration: 0,
      isEarlyEnded: true,
      earlyEndReason: '피곤함',
      segments: [
        makeSegment({
          id: 'seg-1',
          timerSessionId: 's1',
          startTime: monStart,
          duration: 15 * MIN_MS,
          sequenceOrder: 0,
          type: 'focus',
        }),
        makeSegment({
          id: 'seg-2',
          timerSessionId: 's1',
          startTime: monStart + 15 * MIN_MS,
          duration: 5 * MIN_MS,
          sequenceOrder: 1,
          type: 'pause',
          reason: '화장실',
        }),
      ],
    };

    const mockExecutor: ReasonClassificationExecutor = async ({
      eventKind,
    }: {
      eventKind: ReasonEventKind;
      reasons: ReasonText[];
    }): Promise<ReasonClassificationLlmOutput> => {
      if (eventKind === 'pause') {
        throw new Error('Gemini timeout');
      }
      return {
        categories: [{ id: 0, label: '피로·컨디션' }],
        assignments: [{ reasonId: 0, categoryId: 0 }],
      };
    };

    const payload: WeeklyReportPayload = await buildWeeklyReportPayload({
      startDate: '2026-11-02',
      endDate: '2026-11-08',
      range: { startMs: weekStartMs, endMs: weekEndMs },
      sessions: [session],
      reasonClassifierExecutor: mockExecutor,
    });

    expect(payload.hasAnyReasonFallback).toBe(true);
    expect(payload.pause.reasons.status).toBe('fallback_raw');
    expect(payload.pause.reasons.isFallback).toBe(true);
    expect(payload.pause.reasons.categories).toEqual([]);
    expect(payload.pause.reasons.rawStats).toEqual([
      {
        reason: '화장실',
        count: 1,
        totalMinutes: 5,
        durationSharePercent: 100,
      },
    ]);
    expect(payload.completion.earlyEndReasons.status).toBe('categorized');
    expect(payload.completion.earlyEndReasons.isFallback).toBe(false);
  });
});
