import {
  buildPeriodDataset,
  buildReportInput,
  DAY,
  RawSession,
} from '../report-dataset';
import { legacyDataset } from '../legacy/report-compatibility';
const start = Date.parse('2026-11-02T00:00:00+09:00');
function session(
  segments: Partial<RawSession['segments'][number]>[],
  overrides: Partial<RawSession> = {},
): RawSession {
  return {
    id: 's1',
    kind: 'pomo',
    startTime: start,
    endTime: start + 25 * 60000,
    plannedDuration: 25 * 60000,
    editedDuration: 0,
    timeCountedDown: 25 * 60000,
    totalPauseLength: 0,
    isEarlyEnded: false,
    earlyEndReason: null,
    segments: segments.map((s, sequenceOrder) => ({
      startTime: start,
      duration: 0,
      sequenceOrder,
      type: 'focus',
      categoryName: '개발',
      taskId: 't1',
      taskContent: '로그인 수정',
      reason: null,
      ...s,
    })),
    ...overrides,
  };
}
describe('report calculations', () => {
  it('allocates only actual segment time to each category, including unknown', () => {
    const raw = session([
      { duration: 20 * 60000 },
      {
        startTime: start + 20 * 60000,
        duration: 5 * 60000,
        categoryName: null,
      },
    ]);
    const w = buildPeriodDataset([raw], start, start + DAY);
    expect(w.categoryStats.map((s) => s.focusSeconds)).toEqual([1200, 300]);
    expect(w.categoryStats.reduce((n, s) => n + s.focusSeconds, 0)).toBe(
      w.overview.recordedFocusSeconds,
    );
  });
  it('does not turn missing segments into perfect performance', () => {
    const input = buildReportInput([session([])], start, start + DAY);
    expect(input.current.sessions[0].recordedFocusSeconds).toBeNull();
    expect(input.current.coverage.missingSegments).toBe(1);
    expect(input.current.overview.uninterruptedNotEarlyEnded).toEqual({
      numerator: 0,
      denominator: 0,
      value: null,
    });
    expect(legacyDataset(input).summary.focusPurityPct).toBeNull();
  });
  it('preserves gaps and never merges focus across unrecorded time', () => {
    const w = buildPeriodDataset(
      [
        session([
          { duration: 60000 },
          { startTime: start + 120000, duration: 60000 },
        ]),
      ],
      start,
      start + DAY,
    );
    expect(w.coverage.unknownWorkSeconds).toBe(23 * 60);
    expect(w.overview.longestFocusRunSeconds).toBe(60);
    expect(w.sessions[0].timeline.some((i) => i.state === 'unrecorded')).toBe(
      true,
    );
  });
  it('has identical pause statistics when a single pause is split by activity changes', () => {
    const make = (split: boolean) =>
      session(
        split
          ? [
              { type: 'pause', duration: 6000 },
              {
                type: 'pause',
                startTime: start + 6000,
                duration: 6000,
                categoryName: '문서',
              },
            ]
          : [{ type: 'pause', duration: 12000 }],
        { endTime: start + 12000, timeCountedDown: 0, totalPauseLength: 12000 },
      );
    const a = buildPeriodDataset([make(false)], start, start + DAY),
      b = buildPeriodDataset([make(true)], start, start + DAY);
    expect(a.overview).toEqual(b.overview);
    expect(b.overview.pauseEpisodes).toBe(1);
    expect(b.overview.recordedPauseSeconds).toBe(12);
    expect(b.overview.pauseEpisodesUnder10s).toBe(0);
  });
  it('retains long pauses without capping each row', () => {
    const w = buildPeriodDataset(
      [
        session([{ type: 'pause', duration: 90 * 60000 }], {
          endTime: start + 90 * 60000,
          timeCountedDown: 0,
        }),
      ],
      start,
      start + DAY,
    );
    expect(w.overview.recordedPauseSeconds).toBe(5400);
    expect(w.overview.pauseEpisodesOver1h).toBe(1);
  });
  it('splits time at local midnight and clips period edges without inventing full runs', () => {
    const s = session([{ startTime: start - 60000, duration: 120000 }], {
      startTime: start - 60000,
      endTime: start + 60000,
    });
    const w = buildPeriodDataset([s], start, start + DAY);
    expect(w.overview.recordedFocusSeconds).toBe(60);
    expect(w.overview.startedSessions).toBe(0);
    expect(w.overview.longestFocusRunSeconds).toBeNull();
    expect(w.days[0].date).toBe('2026-11-02');
    expect(w.sessions[0].boundaryClipped).toBe(true);
  });
  it('splits noon correctly and preserves task switches, including return to an earlier task', () => {
    const noon = start + 12 * 3600000;
    const w = buildPeriodDataset(
      [
        session(
          [
            { startTime: noon - 60000, duration: 60000 },
            { startTime: noon, duration: 60000, taskId: 't2' },
            { startTime: noon + 60000, duration: 60000 },
          ],
          { startTime: noon - 60000, endTime: noon + 120000 },
        ),
      ],
      start,
      start + DAY,
    );
    expect(w.timeSlots.find((s) => s.slot === 'morning').focusSeconds).toBe(60);
    expect(w.timeSlots.find((s) => s.slot === 'afternoon').focusSeconds).toBe(
      120,
    );
    expect(w.overview.taskSwitches).toBe(2);
    expect(w.overview.longestFocusRunSeconds).toBe(180);
  });
  it('excludes corrupt overlapping segments from observed totals', () => {
    const w = buildPeriodDataset(
      [
        session([
          { duration: 120000 },
          { startTime: start + 60000, duration: 120000 },
        ]),
      ],
      start,
      start + DAY,
    );
    expect(w.overview.recordedFocusSeconds).toBe(0);
    expect(w.sessions[0].qualityFlags).toContain('overlapping-segments');
    expect(w.sessions[0].recordedFocusSeconds).toBeNull();
  });
  it('does not count break timer progress as work', () => {
    const w = buildPeriodDataset(
      [
        session([{ duration: 60000 }], {
          kind: 'break',
          endTime: start + 60000,
        }),
      ],
      start,
      start + DAY,
    );
    expect(w.overview.recordedFocusSeconds).toBe(0);
    expect(w.overview.recordedBreakSeconds).toBe(60);
    expect(w.activityStats).toHaveLength(0);
  });
  it('uses four complete KST weeks and treats empty history as unknown tracking', () => {
    const input = buildReportInput([], start + 2 * DAY, start + 3 * DAY);
    expect(input.history.weeks).toHaveLength(4);
    expect(input.history.weeks[0].period.endExclusive).toBe(
      new Date(start).toISOString(),
    );
    expect(input.history.comparisons[0].durationComparable).toBe(false);
    expect(input.history.weeks[0].coverage.trackingCompleteness).toBe(
      'unknown',
    );
  });
  it('does not mutate raw records and tolerates object property names as category names', () => {
    const raw = session([{ duration: 25 * 60000, categoryName: '__proto__' }]);
    const before = JSON.stringify(raw);
    const input = buildReportInput([raw], start, start + DAY);
    expect(legacyDataset(input).categoryTotals['__proto__'].focusMinutes).toBe(
      25,
    );
    expect(JSON.stringify(raw)).toBe(before);
  });
});

describe('shared calculation contract', () => {
  const minute = 60000;
  const end = start + 7 * DAY;
  const work = (
    id: string,
    from: number,
    minutes: number,
    extra: Partial<RawSession> = {},
  ) =>
    session([{ startTime: from, duration: minutes * minute }], {
      id,
      startTime: from,
      endTime: from + minutes * minute,
      timeCountedDown: minutes * minute,
      ...extra,
    });
  it('uses the full duration of exactly the started work sessions, including early ends and carry-out', () => {
    const w = buildPeriodDataset(
      [
        work('carry-in', start - 10 * minute, 30), // 20 minutes inside, excluded from mean
        work('early', start + DAY, 30, { isEarlyEnded: true }),
        work('carry-out', end - 10 * minute, 60), // 10 minutes inside, all 60 in mean
        work('break', start + 2 * DAY, 15, { kind: 'break' }),
        work('at-end', end, 10),
      ],
      start,
      end,
    );
    expect(w.overview.recordedFocusSeconds).toBe((20 + 30 + 10) * 60);
    expect(w.overview.startedSessions).toBe(2);
    expect(w.overview.startedSessionWork).toEqual({
      sessionCount: 2,
      unavailableSessionCount: 0,
      totalFocusSeconds: 90 * 60,
      meanFocusSeconds: 45 * 60,
      sessionRefs: ['early', 'carry-out'],
      unavailableSessionRefs: [],
    });
    expect(
      w.sessions.find((s) => s.ref === 'carry-out').fullRecordedFocusSeconds,
    ).toBe(3600);
    expect(
      w.sessions.find((s) => s.ref === 'carry-out').recordedFocusSeconds,
    ).toBe(600);
  });
  it('counts a start at the inclusive lower boundary', () => {
    const w = buildPeriodDataset([work('at-start', start, 10)], start, end);
    expect(w.overview.startedSessionWork.meanFocusSeconds).toBe(600);
  });
  it('does not dilute the started-session average by treating missing sessions as zero', () => {
    const missing = session([], {
      id: 'missing',
      startTime: start + DAY,
      endTime: start + DAY + minute,
    });
    const w = buildPeriodDataset(
      [work('known', start, 30), missing],
      start,
      end,
    );
    expect(w.overview.startedSessionWork).toMatchObject({
      sessionCount: 2,
      unavailableSessionCount: 1,
      totalFocusSeconds: null,
      meanFocusSeconds: null,
      unavailableSessionRefs: ['missing'],
    });
    expect(w.overview.recordedFocusSeconds).toBe(1800);
  });
  it('treats gaps after the report end as unavailable for a full-session mean', () => {
    const w = buildPeriodDataset(
      [
        session([{ startTime: end - minute, duration: minute }], {
          startTime: end - minute,
          endTime: end + minute,
        }),
      ],
      start,
      end,
    );
    expect(w.overview.recordedFocusSeconds).toBe(60);
    expect(w.overview.startedSessionWork.meanFocusSeconds).toBeNull();
    expect(w.overview.startedSessionWork.unavailableSessionCount).toBe(1);
  });
  it('returns null for an empty mean and zero for a fully observed pause-only session', () => {
    expect(
      buildPeriodDataset([], start, end).overview.startedSessionWork,
    ).toMatchObject({
      sessionCount: 0,
      totalFocusSeconds: 0,
      meanFocusSeconds: null,
    });
    const w = buildPeriodDataset(
      [session([{ type: 'pause', duration: 25 * minute }])],
      start,
      end,
    );
    expect(w.overview.startedSessionWork.meanFocusSeconds).toBe(0);
  });
  it('provides exact KST calendar boundaries for the selected period and all historical weeks', () => {
    const input = buildReportInput([], start, end);
    expect(input.period).toMatchObject({
      startDateKst: '2026-11-02',
      endDateInclusiveKst: '2026-11-08',
      startLocal: '2026-11-02T00:00:00.000+09:00',
      endExclusiveLocal: '2026-11-09T00:00:00.000+09:00',
    });
    expect(
      input.history.weeks.map((w) => [
        w.period.startDateKst,
        w.period.endDateInclusiveKst,
      ]),
    ).toEqual([
      ['2026-10-26', '2026-11-01'],
      ['2026-10-19', '2026-10-25'],
      ['2026-10-12', '2026-10-18'],
      ['2026-10-05', '2026-10-11'],
    ]);
  });
  it('uses identical full-session average rules for historical weeks', () => {
    const previousEnd = start;
    const input = buildReportInput(
      [
        work('previous-carry-out', previousEnd - minute, 10),
        work('previous-carry-in', previousEnd - 7 * DAY - minute, 2),
      ],
      start,
      end,
    );
    expect(input.history.weeks[0].overview.startedSessionWork).toMatchObject({
      sessionCount: 1,
      totalFocusSeconds: 600,
      meanFocusSeconds: 600,
    });
    expect(input.current.overview.startedSessionWork.sessionCount).toBe(0);
  });
  it('binds time-slot labels to the actual allocation and distinguishes starts from touched sessions', () => {
    const offsets = [0, 5, 9, 12, 18, 22, 24].map((h) => start + h * 3600000);
    const raw = offsets.slice(0, -1).map((from, i) => work(`s${i}`, from, 1));
    const w = buildPeriodDataset(raw, start, end);
    expect(
      w.timeSlots.map((s) => [
        s.slot,
        s.localTimeRange,
        s.focusSeconds,
        s.startedSessions,
      ]),
    ).toEqual([
      ['earlyMorning', '05:00–09:00', 60, 1],
      ['morning', '09:00–12:00', 60, 1],
      ['afternoon', '12:00–18:00', 60, 1],
      ['evening', '18:00–22:00', 60, 1],
      ['night', '22:00–다음 날 05:00', 120, 2],
    ]);
    const noon = start + 12 * 3600000;
    const cross = buildPeriodDataset(
      [work('cross', noon - minute, 2)],
      start,
      end,
    );
    expect(cross.timeSlots.find((s) => s.slot === 'afternoon')).toMatchObject({
      startedSessions: 0,
      observedSessions: 1,
      focusSeconds: 60,
    });
  });
  it('identifies one shared source snapshot independent of row order, including source changes', () => {
    const records = [work('one', start, 10), work('two', start + DAY, 20)];
    const original = JSON.stringify(records);
    const a = buildReportInput(records, start, end);
    const b = buildReportInput([...records].reverse(), start, end);
    expect(a.sourceSnapshot.hash).toBe(b.sourceSnapshot.hash);
    expect(JSON.stringify(records)).toBe(original);
    expect(a.sourceSnapshot.historyPeriod).toMatchObject({
      startDateKst: '2026-10-05',
      endDateInclusiveKst: '2026-11-01',
    });
    const changed = structuredClone(records);
    changed[0].segments[0].taskContent = '다른 작업';
    expect(buildReportInput(changed, start, end).sourceSnapshot.hash).not.toBe(
      a.sourceSnapshot.hash,
    );
    expect(a.calculationVersion).toBe(b.calculationVersion);
  });
});
