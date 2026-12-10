import type {
  DbSessionSegment,
  DbTimerSession,
} from '../../report-payload.types';
import {
  FOCUS_DURATION_SNAP_STEP_MS,
  FOCUS_RECOMMENDATION_CHALLENGE_QUANTILE,
  FOCUS_RECOMMENDATION_CONSERVATIVE_QUANTILE,
  FOCUS_RECOMMENDATION_RECOMMENDED_QUANTILE,
  INTER_SESSION_STITCH_THRESHOLD_MS,
  MIN_RECOMMENDATION_TIER_GAP_MS,
  MIN_RECOMMENDED_FOCUS_DURATION_MS,
  MIN_VALID_FOCUS_RUN_MS,
  analyzeGroupedPomoFocusRuns,
  analyzePomoFocusRuns,
  buildFocusDurationRecommendations,
  extractPomoFocusRunsByDayOfWeek,
  extractPomoFocusRunsByTimePeriod,
  extractPomoFocusRunsInRange,
  groupPomoFocusRunsByDayOfWeek,
  groupPomoFocusRunsByTimePeriod,
  toPomoFocusRuns,
} from '../index';
import type {
  DayOfWeekKst,
  EpochTimeRange,
  FocusDurationRecommendations,
  GroupedPomoFocusRunAnalysis,
  PomoFocusRun,
  PomoFocusRunAnalysis,
  TimePeriodBucket,
} from '../types';

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

// 2026-11-09(월) 00:00:00 KST ~ 2026-11-16(월) 00:00:00 KST
const WEEK_RANGE: EpochTimeRange = {
  startMs: kstMs('2026-11-09T00:00:00'),
  endMs: kstMs('2026-11-16T00:00:00'),
};

describe('focus-run-analysis (지표 4)', (): void => {
  describe('1단계 세션 내부 병합 & 정렬/필터/레거시 fallback', (): void => {
    it('1. 같은 세션 내 연속 focus는 백필 30초 gap이 있어도 sum(duration)으로 합치고 pause에서 분할한다', (): void => {
      const t0: number = kstMs('2026-11-09T09:00:00');
      const sessions: DbTimerSession[] = [
        // 시간순 역전 입력으로 비파괴 정렬 검증
        makeSession({
          id: 'pomo-later',
          startTime: t0 + 120 * MINUTE_MS,
          endTime: t0 + 145 * MINUTE_MS,
          timeCountedDown: 25 * MINUTE_MS,
          plannedDuration: 25 * MINUTE_MS,
          segments: [
            makeSegment({
              id: 'seg-l1',
              timerSessionId: 'pomo-later',
              sequenceOrder: 1,
              type: 'focus',
              startTime: t0 + 120 * MINUTE_MS,
              duration: 25 * MINUTE_MS,
            }),
          ],
        }),
        makeSession({
          id: 'break-ignored',
          kind: 'break',
          startTime: t0 + 60 * MINUTE_MS,
          endTime: t0 + 65 * MINUTE_MS,
          timeCountedDown: 5 * MINUTE_MS,
          segments: [
            makeSegment({
              id: 'seg-b1',
              timerSessionId: 'break-ignored',
              sequenceOrder: 1,
              type: 'focus',
              startTime: t0 + 60 * MINUTE_MS,
              duration: 5 * MINUTE_MS,
            }),
          ],
        }),
        makeSession({
          id: 'pomo-earlier',
          startTime: t0,
          endTime: t0 + 50 * MINUTE_MS + 30 * SECOND_MS,
          timeCountedDown: 40 * MINUTE_MS,
          plannedDuration: 45 * MINUTE_MS,
          isEarlyEnded: true,
          segments: [
            // sequenceOrder 역전 + duration 0 세그먼트 포함
            makeSegment({
              id: 'seg-e4',
              timerSessionId: 'pomo-earlier',
              sequenceOrder: 4,
              type: 'focus',
              startTime: t0 + 35 * MINUTE_MS + 30 * SECOND_MS,
              duration: 15 * MINUTE_MS,
            }),
            makeSegment({
              id: 'seg-e3',
              timerSessionId: 'pomo-earlier',
              sequenceOrder: 3,
              type: 'pause',
              startTime: t0 + 25 * MINUTE_MS + 30 * SECOND_MS,
              duration: 10 * MINUTE_MS,
              reason: '화장실',
            }),
            makeSegment({
              id: 'seg-e2',
              timerSessionId: 'pomo-earlier',
              sequenceOrder: 2,
              type: 'focus',
              // 앞 focus(t0 ~ t0+10m) 뒤 30초 백필 내부 gap 후 15m 시작
              startTime: t0 + 10 * MINUTE_MS + 30 * SECOND_MS,
              duration: 15 * MINUTE_MS,
              categoryName: 'Algorithms',
            }),
            makeSegment({
              id: 'seg-e0',
              timerSessionId: 'pomo-earlier',
              sequenceOrder: 0,
              type: 'focus',
              startTime: t0,
              duration: 0,
            }),
            makeSegment({
              id: 'seg-e1',
              timerSessionId: 'pomo-earlier',
              sequenceOrder: 1,
              type: 'focus',
              startTime: t0,
              duration: 10 * MINUTE_MS,
              categoryName: 'Study',
            }),
          ],
        }),
      ];

      const runs: PomoFocusRun[] = toPomoFocusRuns(sessions);

      expect(runs).toEqual([
        {
          sessionIds: ['pomo-earlier'],
          startTime: t0,
          endTime: t0 + 25 * MINUTE_MS + 30 * SECOND_MS,
          // 10m + 15m = 25m (30초 내부 gap이 포함되지 않아야 함)
          durationMs: 25 * MINUTE_MS,
        },
        {
          sessionIds: ['pomo-earlier'],
          startTime: t0 + 35 * MINUTE_MS + 30 * SECOND_MS,
          endTime: t0 + 50 * MINUTE_MS + 30 * SECOND_MS,
          durationMs: 15 * MINUTE_MS,
        },
        {
          sessionIds: ['pomo-later'],
          startTime: t0 + 120 * MINUTE_MS,
          endTime: t0 + 145 * MINUTE_MS,
          durationMs: 25 * MINUTE_MS,
        },
      ]);
      // 원본 배열 순서가 변하지 않았는지 확인
      expect(sessions[0].id).toBe('pomo-later');
    });

    it('2. segments가 빈 레거시 세션은 totalPauseLength 유무에 따라 이어붙이기 가능 여부를 결정한다', (): void => {
      const t0: number = kstMs('2026-11-09T10:00:00');
      const sessions: DbTimerSession[] = [
        // 레거시 1: pause 없음 -> 다음 세션과 20초 간격이면 이어붙이기 가능
        makeSession({
          id: 'legacy-clean',
          startTime: t0,
          endTime: t0 + 25 * MINUTE_MS,
          timeCountedDown: 25 * MINUTE_MS,
          plannedDuration: null,
          totalPauseLength: 0,
          segments: [],
        }),
        makeSession({
          id: 'native-next',
          startTime: t0 + 25 * MINUTE_MS + 20 * SECOND_MS,
          endTime: t0 + 55 * MINUTE_MS + 20 * SECOND_MS,
          timeCountedDown: 30 * MINUTE_MS,
          plannedDuration: 30 * MINUTE_MS,
          segments: [
            makeSegment({
              id: 'seg-n1',
              timerSessionId: 'native-next',
              sequenceOrder: 1,
              type: 'focus',
              startTime: t0 + 25 * MINUTE_MS + 20 * SECOND_MS,
              duration: 30 * MINUTE_MS,
            }),
          ],
        }),
        // 레거시 2: pause 있음 -> 뒤 세션과 10초 간격이어도 이어붙이지 않음
        makeSession({
          id: 'legacy-paused',
          startTime: t0 + 90 * MINUTE_MS,
          endTime: t0 + 120 * MINUTE_MS,
          timeCountedDown: 20 * MINUTE_MS,
          totalPauseLength: 10 * MINUTE_MS,
          plannedDuration: null,
          segments: [],
        }),
        makeSession({
          id: 'after-legacy-paused',
          startTime: t0 + 120 * MINUTE_MS + 10 * SECOND_MS,
          endTime: t0 + 135 * MINUTE_MS + 10 * SECOND_MS,
          timeCountedDown: 15 * MINUTE_MS,
          plannedDuration: 15 * MINUTE_MS,
          segments: [
            makeSegment({
              id: 'seg-alp',
              timerSessionId: 'after-legacy-paused',
              sequenceOrder: 1,
              type: 'focus',
              startTime: t0 + 120 * MINUTE_MS + 10 * SECOND_MS,
              duration: 15 * MINUTE_MS,
            }),
          ],
        }),
      ];

      const runs: PomoFocusRun[] = toPomoFocusRuns(sessions);

      expect(runs).toHaveLength(3);
      expect(runs[0]).toEqual({
        sessionIds: ['legacy-clean', 'native-next'],
        startTime: t0,
        endTime: t0 + 55 * MINUTE_MS + 20 * SECOND_MS,
        durationMs: 55 * MINUTE_MS,
      });
      expect(runs[1]).toEqual({
        sessionIds: ['legacy-paused'],
        startTime: t0 + 90 * MINUTE_MS,
        endTime: t0 + 90 * MINUTE_MS + 20 * MINUTE_MS,
        durationMs: 20 * MINUTE_MS,
      });
      expect(runs[2].sessionIds).toEqual(['after-legacy-paused']);
    });
  });

  describe('2단계 세션 간 < 1분 break 스킵 이어붙이기 & 경계 방어', (): void => {
    it('3. 59,999ms 간격은 이어붙이고 60,000ms·음수 겹침은 분리하며 3세션 연쇄(120분)를 복원한다', (): void => {
      const t0: number = kstMs('2026-11-10T13:00:00');
      const s1End: number = t0 + 45 * MINUTE_MS;
      const s2Start: number = s1End + (INTER_SESSION_STITCH_THRESHOLD_MS - 1); // +59,999ms -> stitch
      const s2End: number = s2Start + 45 * MINUTE_MS;
      const s3Start: number = s2End + 15 * SECOND_MS; // +15s -> 3연속 stitch
      const s3End: number = s3Start + 30 * MINUTE_MS;
      const s4Start: number = s3End + INTER_SESSION_STITCH_THRESHOLD_MS; // 정확히 60,000ms -> NO stitch
      const s4End: number = s4Start + 25 * MINUTE_MS;
      const s5Start: number = s4End - 1; // 음수 gap(-1ms) -> NO stitch
      const s5End: number = s5Start + 20 * MINUTE_MS;

      const sessions: DbTimerSession[] = [
        makeSingleFocusSession('s1', t0, 45 * MINUTE_MS),
        makeSingleFocusSession('s2', s2Start, 45 * MINUTE_MS),
        makeSingleFocusSession('s3', s3Start, 30 * MINUTE_MS, {
          plannedDuration: 30 * MINUTE_MS,
          isEarlyEnded: false,
        }),
        makeSingleFocusSession('s4', s4Start, 25 * MINUTE_MS),
        makeSingleFocusSession('s5', s5Start, 20 * MINUTE_MS),
      ];

      const runs: PomoFocusRun[] = toPomoFocusRuns(sessions);

      expect(runs).toHaveLength(3);
      expect(runs[0]).toEqual({
        sessionIds: ['s1', 's2', 's3'],
        startTime: t0,
        endTime: s3End,
        durationMs: 120 * MINUTE_MS,
      });
      expect(runs[1].sessionIds).toEqual(['s4']);
      expect(runs[1].durationMs).toBe(25 * MINUTE_MS);
      expect(runs[2].sessionIds).toEqual(['s5']);
      expect(runs[2].endTime).toBe(s5End);
      expect(runs[2].durationMs).toBe(20 * MINUTE_MS);
    });

    it('4. 앞 세션이 긴 trailing pause로 끝났거나 다음 세션이 pause로 시작하면 60초 미만 간격이어도 절대 이어붙이지 않는다', (): void => {
      const t0: number = kstMs('2026-11-10T15:00:00');
      // 1) 앞 세션이 F(20m) -> P(60m)으로 끝나고 10초 뒤 새 pomo가 focus로 시작 (실제 DB 26쌍 오탐 방지 검증)
      const prevTrailingPause: DbTimerSession = makeSession({
        id: 'prev-trailing-pause',
        startTime: t0,
        endTime: t0 + 80 * MINUTE_MS,
        timeCountedDown: 20 * MINUTE_MS,
        totalPauseLength: 60 * MINUTE_MS,
        isEarlyEnded: true,
        segments: [
          makeSegment({
            id: 'ptp-1',
            timerSessionId: 'prev-trailing-pause',
            sequenceOrder: 1,
            type: 'focus',
            startTime: t0,
            duration: 20 * MINUTE_MS,
          }),
          makeSegment({
            id: 'ptp-2',
            timerSessionId: 'prev-trailing-pause',
            sequenceOrder: 2,
            type: 'pause',
            startTime: t0 + 20 * MINUTE_MS,
            duration: 60 * MINUTE_MS,
          }),
        ],
      });
      const nextStartsFocus: DbTimerSession = makeSingleFocusSession(
        'next-focus',
        t0 + 80 * MINUTE_MS + 10 * SECOND_MS,
        30 * MINUTE_MS,
      );

      // 2) pause-only pomo 세션이 중간에 끼면 연쇄가 끊긴다
      const beforeEmpty: DbTimerSession = makeSingleFocusSession(
        'before-pause-only',
        t0 + 130 * MINUTE_MS,
        25 * MINUTE_MS,
      );
      const pauseOnlyMid: DbTimerSession = makeSession({
        id: 'pause-only-mid',
        startTime: t0 + 155 * MINUTE_MS + 5 * SECOND_MS,
        endTime: t0 + 155 * MINUTE_MS + 15 * SECOND_MS,
        timeCountedDown: 0,
        totalPauseLength: 10 * SECOND_MS,
        isEarlyEnded: true,
        segments: [
          makeSegment({
            id: 'pom-1',
            timerSessionId: 'pause-only-mid',
            sequenceOrder: 1,
            type: 'pause',
            startTime: t0 + 155 * MINUTE_MS + 5 * SECOND_MS,
            duration: 10 * SECOND_MS,
          }),
        ],
      });
      const afterPauseOnly: DbTimerSession = makeSingleFocusSession(
        'after-pause-only',
        t0 + 155 * MINUTE_MS + 20 * SECOND_MS,
        25 * MINUTE_MS,
      );

      // 3) 다음 세션이 pause로 시작하면 이어붙이지 않는다
      const beforeLeadingPause: DbTimerSession = makeSingleFocusSession(
        'before-leading-pause',
        t0 + 200 * MINUTE_MS,
        25 * MINUTE_MS,
      );
      const nextStartsPause: DbTimerSession = makeSession({
        id: 'next-starts-pause',
        startTime: t0 + 225 * MINUTE_MS + 5 * SECOND_MS,
        endTime: t0 + 256 * MINUTE_MS + 5 * SECOND_MS,
        timeCountedDown: 30 * MINUTE_MS,
        totalPauseLength: 1 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'nsp-1',
            timerSessionId: 'next-starts-pause',
            sequenceOrder: 1,
            type: 'pause',
            startTime: t0 + 225 * MINUTE_MS + 5 * SECOND_MS,
            duration: 1 * MINUTE_MS,
          }),
          makeSegment({
            id: 'nsp-2',
            timerSessionId: 'next-starts-pause',
            sequenceOrder: 2,
            type: 'focus',
            startTime: t0 + 226 * MINUTE_MS + 5 * SECOND_MS,
            duration: 30 * MINUTE_MS,
          }),
        ],
      });

      const runs: PomoFocusRun[] = toPomoFocusRuns([
        prevTrailingPause,
        nextStartsFocus,
        beforeEmpty,
        pauseOnlyMid,
        afterPauseOnly,
        beforeLeadingPause,
        nextStartsPause,
      ]);

      expect(runs).toHaveLength(6);
      runs.forEach((run: PomoFocusRun): void => {
        expect(run.sessionIds).toHaveLength(1);
      });
    });

    it('5. 다중 Run 세션끼리(F1->P->F2 + F3->P->F4) < 60초 간격이면 경계의 F2+F3만 이어붙인다', (): void => {
      const t0: number = kstMs('2026-11-11T14:00:00');
      const s1: DbTimerSession = makeSession({
        id: 'multi-1',
        startTime: t0,
        endTime: t0 + 40 * MINUTE_MS,
        timeCountedDown: 35 * MINUTE_MS,
        totalPauseLength: 5 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'm1-f1',
            timerSessionId: 'multi-1',
            sequenceOrder: 1,
            type: 'focus',
            startTime: t0,
            duration: 15 * MINUTE_MS,
          }),
          makeSegment({
            id: 'm1-p1',
            timerSessionId: 'multi-1',
            sequenceOrder: 2,
            type: 'pause',
            startTime: t0 + 15 * MINUTE_MS,
            duration: 5 * MINUTE_MS,
          }),
          makeSegment({
            id: 'm1-f2',
            timerSessionId: 'multi-1',
            sequenceOrder: 3,
            type: 'focus',
            startTime: t0 + 20 * MINUTE_MS,
            duration: 20 * MINUTE_MS,
          }),
        ],
      });
      const s2Start: number = t0 + 40 * MINUTE_MS + 30 * SECOND_MS;
      const s2: DbTimerSession = makeSession({
        id: 'multi-2',
        startTime: s2Start,
        endTime: s2Start + 45 * MINUTE_MS,
        timeCountedDown: 40 * MINUTE_MS,
        totalPauseLength: 5 * MINUTE_MS,
        segments: [
          makeSegment({
            id: 'm2-f3',
            timerSessionId: 'multi-2',
            sequenceOrder: 1,
            type: 'focus',
            startTime: s2Start,
            duration: 25 * MINUTE_MS,
          }),
          makeSegment({
            id: 'm2-p2',
            timerSessionId: 'multi-2',
            sequenceOrder: 2,
            type: 'pause',
            startTime: s2Start + 25 * MINUTE_MS,
            duration: 5 * MINUTE_MS,
          }),
          makeSegment({
            id: 'm2-f4',
            timerSessionId: 'multi-2',
            sequenceOrder: 3,
            type: 'focus',
            startTime: s2Start + 30 * MINUTE_MS,
            duration: 15 * MINUTE_MS,
          }),
        ],
      });

      const runs: PomoFocusRun[] = toPomoFocusRuns([s1, s2]);

      expect(runs).toEqual([
        {
          sessionIds: ['multi-1'],
          startTime: t0,
          endTime: t0 + 15 * MINUTE_MS,
          durationMs: 15 * MINUTE_MS,
        },
        {
          sessionIds: ['multi-1', 'multi-2'],
          startTime: t0 + 20 * MINUTE_MS,
          endTime: s2Start + 25 * MINUTE_MS,
          durationMs: 45 * MINUTE_MS,
        },
        {
          sessionIds: ['multi-2'],
          startTime: s2Start + 30 * MINUTE_MS,
          endTime: s2Start + 45 * MINUTE_MS,
          durationMs: 15 * MINUTE_MS,
        },
      ]);
    });
  });

  describe('< 1분 노이즈 필터 · 3단계 추천 · 범위/그룹 불변식', (): void => {
    it('6. 안 A(< 1분 제외) 경계, 중앙값·최장 기록, 소표본 추천 유지, 0건 null 규칙을 검증한다', (): void => {
      const t0: number = kstMs('2026-11-12T13:00:00');
      const runs: PomoFocusRun[] = [
        // 59,999ms: < 1분 노이즈 -> 제외
        makeRun({
          startTime: t0,
          durationMs: MIN_VALID_FOCUS_RUN_MS - 1,
        }),
        // 정확히 60,000ms (1분): 포함!
        makeRun({
          startTime: t0 + 5 * MINUTE_MS,
          durationMs: MIN_VALID_FOCUS_RUN_MS,
        }),
        makeRun({
          startTime: t0 + 10 * MINUTE_MS,
          durationMs: 10 * MINUTE_MS,
        }),
        makeRun({
          startTime: t0 + 25 * MINUTE_MS,
          durationMs: 20 * MINUTE_MS,
        }),
        makeRun({
          startTime: t0 + 50 * MINUTE_MS,
          durationMs: 25 * MINUTE_MS,
        }),
        makeRun({
          startTime: t0 + 80 * MINUTE_MS,
          durationMs: 30 * MINUTE_MS,
          sessionIds: ['a', 'b'],
        }),
        makeRun({
          startTime: t0 + 120 * MINUTE_MS,
          durationMs: 45 * MINUTE_MS,
          sessionIds: ['c', 'd', 'e'],
        }),
      ];

      const analysis: PomoFocusRunAnalysis = analyzePomoFocusRuns(runs);

      // 유효 Run: [1m, 10m, 20m, 25m, 30m, 45m] -> n=6, min=1m, q1=12.5m, median=22.5m, mean=131/6m, q3=28.75m, max=45m, iqr=16.25m
      expect(analysis).toMatchObject({
        validRunCount: 6,
        excludedShortRunCount: 1,
        minFocusRunMs: 1 * MINUTE_MS,
        q1FocusRunMs: 12.5 * MINUTE_MS,
        medianFocusRunMs: 22.5 * MINUTE_MS,
        q3FocusRunMs: 28.75 * MINUTE_MS,
        maxFocusRunMs: 45 * MINUTE_MS,
        iqrFocusRunMs: 16.25 * MINUTE_MS,
        sortedValidRunDurationsMs: [
          1 * MINUTE_MS,
          10 * MINUTE_MS,
          20 * MINUTE_MS,
          25 * MINUTE_MS,
          30 * MINUTE_MS,
          45 * MINUTE_MS,
        ],
        recommendations: {
          conservativeMs: 25 * MINUTE_MS,
          recommendedMs: 30 * MINUTE_MS,
          challengeMs: 35 * MINUTE_MS,
        },
      });
      expect(analysis.meanFocusRunMs).toBeCloseTo((131 / 6) * MINUTE_MS, 5);
      expect(
        analysis.distributionBins.map(
          (bin): { label: string; count: number } => ({
            label: bin.label,
            count: bin.count,
          }),
        ),
      ).toEqual([
        { label: '1-10m', count: 1 },
        { label: '10-20m', count: 1 },
        { label: '20-30m', count: 2 },
        { label: '30-40m', count: 1 },
        { label: '40-50m', count: 1 },
        { label: '50-60m', count: 0 },
        { label: '60m+', count: 0 },
      ]);

      // 소표본 1건도 null로 막지 않고 계산 + validRunCount: 1 노출
      const singleValid: PomoFocusRunAnalysis = analyzePomoFocusRuns([
        makeRun({ startTime: t0, durationMs: 28 * MINUTE_MS }),
      ]);
      expect(singleValid).toMatchObject({
        validRunCount: 1,
        excludedShortRunCount: 0,
        minFocusRunMs: 28 * MINUTE_MS,
        q1FocusRunMs: 28 * MINUTE_MS,
        medianFocusRunMs: 28 * MINUTE_MS,
        meanFocusRunMs: 28 * MINUTE_MS,
        q3FocusRunMs: 28 * MINUTE_MS,
        maxFocusRunMs: 28 * MINUTE_MS,
        iqrFocusRunMs: 0,
        sortedValidRunDurationsMs: [28 * MINUTE_MS],
        recommendations: {
          conservativeMs: 30 * MINUTE_MS,
          recommendedMs: 35 * MINUTE_MS,
          challengeMs: 40 * MINUTE_MS,
        },
      });

      // 전부 < 1분 노이즈인 경우: 통계·추천 null, 노이즈 카운트는 보존
      const onlyShort: PomoFocusRunAnalysis = analyzePomoFocusRuns([
        makeRun({
          startTime: t0,
          durationMs: 30 * SECOND_MS,
          sessionIds: ['x', 'y'],
        }),
      ]);
      expect(onlyShort).toEqual({
        validRunCount: 0,
        excludedShortRunCount: 1,
        minFocusRunMs: null,
        q1FocusRunMs: null,
        medianFocusRunMs: null,
        meanFocusRunMs: null,
        q3FocusRunMs: null,
        maxFocusRunMs: null,
        iqrFocusRunMs: null,
        distributionBins: [],
        sortedValidRunDurationsMs: [],
        recommendations: null,
      });

      // 빈 배열 입력
      expect(analyzePomoFocusRuns([])).toEqual({
        validRunCount: 0,
        excludedShortRunCount: 0,
        minFocusRunMs: null,
        q1FocusRunMs: null,
        medianFocusRunMs: null,
        meanFocusRunMs: null,
        q3FocusRunMs: null,
        maxFocusRunMs: null,
        iqrFocusRunMs: null,
        distributionBins: [],
        sortedValidRunDurationsMs: [],
        recommendations: null,
      });
    });

    it('7. buildFocusDurationRecommendations는 p50/p65/p75 분위수 기반 5분 스냅·최소 10분 하한·최소 5분 간격 보장·최대 상한 없음을 만족한다', (): void => {
      expect(FOCUS_DURATION_SNAP_STEP_MS).toBe(5 * MINUTE_MS);
      expect(MIN_RECOMMENDED_FOCUS_DURATION_MS).toBe(10 * MINUTE_MS);
      expect(MIN_RECOMMENDATION_TIER_GAP_MS).toBe(5 * MINUTE_MS);
      expect(FOCUS_RECOMMENDATION_CONSERVATIVE_QUANTILE).toBe(0.5);
      expect(FOCUS_RECOMMENDATION_RECOMMENDED_QUANTILE).toBe(0.65);
      expect(FOCUS_RECOMMENDATION_CHALLENGE_QUANTILE).toBe(0.75);

      // 11월 4주차 실사용 쌍봉 분포 (p50=26.2m, p65=34.1m, p75=42.9m) -> 25 / 35 / 45분 (실제 산포 반영!)
      const novWeek4: FocusDurationRecommendations | null =
        buildFocusDurationRecommendations({
          conservativeRawMs: 26.2 * MINUTE_MS,
          recommendedRawMs: 34.1 * MINUTE_MS,
          challengeRawMs: 42.9 * MINUTE_MS,
        });
      expect(novWeek4).toEqual({
        conservativeMs: 25 * MINUTE_MS,
        recommendedMs: 35 * MINUTE_MS,
        challengeMs: 45 * MINUTE_MS,
      });

      // 분포가 좁은 경우 (p50=25m, p65=26m, p75=27m) -> 스냅 충돌 방지로 최소 5분 간격(25 / 30 / 35분) 보장
      expect(
        buildFocusDurationRecommendations({
          conservativeRawMs: 25 * MINUTE_MS,
          recommendedRawMs: 26 * MINUTE_MS,
          challengeRawMs: 27 * MINUTE_MS,
        }),
      ).toEqual({
        conservativeMs: 25 * MINUTE_MS,
        recommendedMs: 30 * MINUTE_MS,
        challengeMs: 35 * MINUTE_MS,
      });

      // 극단적 저점 (3 / 4 / 5분) -> 하한(10분) 클램핑 후 최소 5분 간격 (10 / 15 / 20분, 겹치지 않음!)
      expect(
        buildFocusDurationRecommendations({
          conservativeRawMs: 3 * MINUTE_MS,
          recommendedRawMs: 4 * MINUTE_MS,
          challengeRawMs: 5 * MINUTE_MS,
        }),
      ).toEqual({
        conservativeMs: 10 * MINUTE_MS,
        recommendedMs: 15 * MINUTE_MS,
        challengeMs: 20 * MINUTE_MS,
      });

      // Study Timer 장시간 집중자 (상한 없음): 88 / 102 / 118분 -> 90 / 100 / 120분
      expect(
        buildFocusDurationRecommendations({
          conservativeRawMs: 88 * MINUTE_MS,
          recommendedRawMs: 102 * MINUTE_MS,
          challengeRawMs: 118 * MINUTE_MS,
        }),
      ).toEqual({
        conservativeMs: 90 * MINUTE_MS,
        recommendedMs: 100 * MINUTE_MS,
        challengeMs: 120 * MINUTE_MS,
      });

      // 경계 반올림(2.5분/7.5분 경계: Math.round) & 비정상 입력(null)
      expect(
        buildFocusDurationRecommendations({
          conservativeRawMs: 32.5 * MINUTE_MS,
          recommendedRawMs: 37.5 * MINUTE_MS,
          challengeRawMs: 47.5 * MINUTE_MS,
        }),
      ).toEqual({
        conservativeMs: 35 * MINUTE_MS,
        recommendedMs: 40 * MINUTE_MS,
        challengeMs: 50 * MINUTE_MS,
      });
      expect(
        buildFocusDurationRecommendations({
          conservativeRawMs: null,
          recommendedRawMs: 30 * MINUTE_MS,
          challengeRawMs: 40 * MINUTE_MS,
        }),
      ).toBeNull();
      expect(
        buildFocusDurationRecommendations({
          conservativeRawMs: 0,
          recommendedRawMs: 30 * MINUTE_MS,
          challengeRawMs: 40 * MINUTE_MS,
        }),
      ).toBeNull();
      expect(
        buildFocusDurationRecommendations({
          conservativeRawMs: -5 * MINUTE_MS,
          recommendedRawMs: 30 * MINUTE_MS,
          challengeRawMs: 40 * MINUTE_MS,
        }),
      ).toBeNull();
      expect(
        buildFocusDurationRecommendations({
          conservativeRawMs: Number.NaN,
          recommendedRawMs: 30 * MINUTE_MS,
          challengeRawMs: 40 * MINUTE_MS,
        }),
      ).toBeNull();
    });

    it('8. KST 경계/주간 경계 귀속(run.startTime 기준, 분할 금지) 및 시간대·요일별 합산 불변식을 만족한다', (): void => {
      // 일 23:40(이번 주) + 월 00:10:20(다음 주) -> 이어붙여진 뒤 run.startTime(일 23:40) 기준으로 이번 주에 귀속
      const sunNightStart: number = kstMs('2026-11-15T23:40:00');
      const monEarlyStart: number = kstMs('2026-11-16T00:10:20');

      const sessions: DbTimerSession[] = [
        // 월 11:50 ~ 12:30 (정오를 넘지만 자르지 않고 오전 morning으로 유지)
        makeSingleFocusSession(
          'mon-cross-noon',
          kstMs('2026-11-09T11:50:00'),
          40 * MINUTE_MS,
        ),
        // 화 15:00 (< 1분 노이즈도 포함시켜 합산 불변식 검증)
        makeSingleFocusSession(
          'tue-short',
          kstMs('2026-11-10T15:00:00'),
          30 * SECOND_MS,
        ),
        // 화 15:20 (유효 Run)
        makeSingleFocusSession(
          'tue-afternoon',
          kstMs('2026-11-10T15:20:00'),
          30 * MINUTE_MS,
        ),
        // 일 23:40 + 월 00:10:20 (간격 20초 -> 50분 단일 Run, 이번 주 sun/evening 귀속)
        makeSingleFocusSession('sun-tail', sunNightStart, 30 * MINUTE_MS),
        makeSingleFocusSession('next-mon-head', monEarlyStart, 20 * MINUTE_MS),
      ];

      const weeklyRuns: PomoFocusRun[] = extractPomoFocusRunsInRange({
        sessions,
        range: WEEK_RANGE,
      });
      expect(weeklyRuns).toHaveLength(4);
      expect(weeklyRuns[0].durationMs).toBe(40 * MINUTE_MS);
      expect(weeklyRuns[3].sessionIds).toEqual(['sun-tail', 'next-mon-head']);
      expect(weeklyRuns[3].durationMs).toBe(50 * MINUTE_MS);

      // 다음 주 범위에서는 일 23:40에 시작한 stitched Run이 중복 집계되지 않아야 함
      const nextWeekRuns: PomoFocusRun[] = extractPomoFocusRunsInRange({
        sessions,
        range: {
          startMs: kstMs('2026-11-16T00:00:00'),
          endMs: kstMs('2026-11-23T00:00:00'),
        },
      });
      expect(nextWeekRuns).toEqual([]);

      // 역전된 범위 방어
      expect(
        extractPomoFocusRunsInRange({
          sessions,
          range: { startMs: WEEK_RANGE.endMs, endMs: WEEK_RANGE.startMs },
        }),
      ).toEqual([]);

      // 단일 추출 헬퍼
      expect(
        extractPomoFocusRunsByTimePeriod(weeklyRuns, 'morning').map(
          (run: PomoFocusRun): string => run.sessionIds[0],
        ),
      ).toEqual(['mon-cross-noon']);
      expect(
        extractPomoFocusRunsByDayOfWeek(weeklyRuns, 'sun').map(
          (run: PomoFocusRun): number => run.durationMs,
        ),
      ).toEqual([50 * MINUTE_MS]);

      // 그룹별 합산 === 주간 전체
      const weekly: PomoFocusRunAnalysis = analyzePomoFocusRuns(weeklyRuns);
      const byPeriod: GroupedPomoFocusRunAnalysis<TimePeriodBucket> =
        analyzeGroupedPomoFocusRuns(groupPomoFocusRunsByTimePeriod(weeklyRuns));
      const byDay: GroupedPomoFocusRunAnalysis<DayOfWeekKst> =
        analyzeGroupedPomoFocusRuns(groupPomoFocusRunsByDayOfWeek(weeklyRuns));

      const expectedSums: FocusRunSummarySums = {
        validRunCount: weekly.validRunCount,
        excludedShortRunCount: weekly.excludedShortRunCount,
      };

      expect(sumFocusRunAnalyses(Object.values(byPeriod))).toEqual(
        expectedSums,
      );
      expect(sumFocusRunAnalyses(Object.values(byDay))).toEqual(expectedSums);
      expect(byDay.sat).toEqual({
        validRunCount: 0,
        excludedShortRunCount: 0,
        minFocusRunMs: null,
        q1FocusRunMs: null,
        medianFocusRunMs: null,
        meanFocusRunMs: null,
        q3FocusRunMs: null,
        maxFocusRunMs: null,
        iqrFocusRunMs: null,
        distributionBins: [],
        sortedValidRunDurationsMs: [],
        recommendations: null,
      });
    });
  });
});

interface FocusRunSummarySums {
  validRunCount: number;
  excludedShortRunCount: number;
}

function sumFocusRunAnalyses(
  analyses: PomoFocusRunAnalysis[],
): FocusRunSummarySums {
  return analyses.reduce(
    (
      acc: FocusRunSummarySums,
      item: PomoFocusRunAnalysis,
    ): FocusRunSummarySums => ({
      validRunCount: acc.validRunCount + item.validRunCount,
      excludedShortRunCount:
        acc.excludedShortRunCount + item.excludedShortRunCount,
    }),
    {
      validRunCount: 0,
      excludedShortRunCount: 0,
    },
  );
}

function kstMs(isoWithoutOffset: string): number {
  return Date.parse(`${isoWithoutOffset}+09:00`);
}

function makeSegment(
  overrides: Partial<DbSessionSegment> = {},
): DbSessionSegment {
  const startTime: number = overrides.startTime ?? kstMs('2026-11-09T09:00:00');
  const duration: number = overrides.duration ?? 25 * MINUTE_MS;

  return {
    id: 'seg-1',
    userId: 'user-1',
    timerSessionId: 'session-1',
    sequenceOrder: 1,
    type: 'focus',
    startTime,
    duration,
    endTime: overrides.endTime ?? startTime + duration,
    categoryName: null,
    categoryId: null,
    taskId: null,
    taskContent: null,
    todoistTaskId: null,
    reason: null,
    ...overrides,
  };
}

function makeSession(overrides: Partial<DbTimerSession> = {}): DbTimerSession {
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

function makeSingleFocusSession(
  id: string,
  startTime: number,
  durationMs: number,
  overrides: Partial<DbTimerSession> = {},
): DbTimerSession {
  return makeSession({
    id,
    startTime,
    endTime: startTime + durationMs,
    plannedDuration: overrides.plannedDuration ?? durationMs,
    timeCountedDown: durationMs,
    segments: [
      makeSegment({
        id: `${id}-seg-1`,
        timerSessionId: id,
        sequenceOrder: 1,
        type: 'focus',
        startTime,
        duration: durationMs,
      }),
    ],
    ...overrides,
  });
}

function makeRun(overrides: Partial<PomoFocusRun> = {}): PomoFocusRun {
  const startTime: number = overrides.startTime ?? kstMs('2026-11-12T13:00:00');
  const durationMs: number = overrides.durationMs ?? 25 * MINUTE_MS;

  return {
    sessionIds: ['session-1'],
    startTime,
    endTime: overrides.endTime ?? startTime + durationMs,
    durationMs,
    ...overrides,
  };
}
