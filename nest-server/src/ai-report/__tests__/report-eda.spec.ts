import { buildEdaReportInput, attachEda, quantile } from '../report-dataset';
import { buildReportInput, DAY, RawSession } from '../report-dataset';
const start = Date.parse('2026-11-02T00:00:00+09:00'),
  end = start + 7 * DAY;
const minute = 60000;
function work(
  id: string,
  from: number,
  minutes: number,
  changes: Partial<RawSession> = {},
): RawSession {
  return {
    id,
    kind: 'pomo',
    startTime: from,
    endTime: from + minutes * minute,
    plannedDuration: null,
    editedDuration: null,
    timeCountedDown: minutes * minute,
    totalPauseLength: 0,
    isEarlyEnded: false,
    earlyEndReason: null,
    segments: [
      {
        startTime: from,
        duration: minutes * minute,
        sequenceOrder: 0,
        type: 'focus',
        categoryId: 'dev',
        categoryName: '개발',
        taskId: 't1',
        taskContent: '작업',
        reason: null,
      },
    ],
    ...changes,
  };
}
function pauseSession(
  lengths: number[],
  from = start,
  id = 'pause',
): RawSession {
  let cursor = from;
  const segments: RawSession['segments'] = [];
  lengths.forEach((length, i) => {
    segments.push({
      ...work('template', cursor, 1).segments[0],
      sequenceOrder: segments.length,
    });
    cursor += minute;
    segments.push({
      ...work('template', cursor, length).segments[0],
      type: 'pause',
      reason: '전화',
      sequenceOrder: segments.length,
    });
    cursor += length * minute;
  });
  return work(id, from, (cursor - from) / minute, {
    segments,
    timeCountedDown: lengths.length * minute,
    totalPauseLength: lengths.reduce((s, x) => s + x, 0) * minute,
  });
}
it('uses documented interpolated quantiles, without sorting/mutating the input', () => {
  const xs = [30, 0, 20, 10];
  expect(quantile(xs, 0.25)).toBe(7.5);
  expect(quantile(xs, 0.9)).toBe(27);
  expect(quantile([9], 0.9)).toBe(9);
  expect(quantile([], 0.5)).toBeNull();
  expect(() => quantile(xs, 1.1)).toThrow();
  expect(() => quantile([NaN], 0.5)).toThrow();
  expect(xs).toEqual([30, 0, 20, 10]);
});
it('describes the same started cohort as the common average, including early ends', () => {
  const raw = [10, 20, 30, 40].map((n, i) =>
    work(`s${i}`, start + i * DAY, n, { isEarlyEnded: i === 0 }),
  );
  const b = buildEdaReportInput(raw, start, end);
  expect(b.eda.current.distributions.startedSessionWork).toMatchObject({
    sampleCount: 4,
    populationCount: 4,
    meanSeconds: 1500,
    medianSeconds: 1500,
    p25Seconds: 1050,
    p75Seconds: 1950,
    iqrSeconds: 900,
    p90Seconds: 2220,
  });
  expect(b.eda.current.distributions.startedSessionWork.meanSeconds).toBe(
    b.current.overview.startedSessionWork.meanFocusSeconds,
  );
});
it('keeps carry-in/break out of the cohort and includes carry-out full work', () => {
  const b = buildEdaReportInput(
    [
      work('in', start - minute, 2),
      work('out', end - minute, 20),
      work('break', start + DAY, 30, { kind: 'break' }),
    ],
    start,
    end,
  );
  expect(b.eda.current.distributions.startedSessionWork).toMatchObject({
    populationCount: 1,
    meanSeconds: 1200,
  });
  expect(b.eda.current.distributions.completeFocusRuns.populationCount).toBe(0);
  expect(b.eda.current.episodeCoverage.boundaryExcludedEpisodes).toBe(2);
});
it('retains small and long pauses and computes top-k shares against the same population', () => {
  const b = buildEdaReportInput([pauseSession([1 / 12, 1, 4, 95])], start, end);
  const p = b.eda.current;
  expect(p.distributions.completePauseEpisodes).toMatchObject({
    sampleCount: 4,
    medianSeconds: 150,
  });
  expect(p.concentration.completePauseEpisodes.top1.value).toBeCloseTo(
    5700 / 6005,
  );
  expect(p.concentration.completePauseEpisodes.top3.value).toBeCloseTo(
    6000 / 6005,
  );
  expect(
    p.distributions.pauseDurationBands
      .map((x) => x.count)
      .reduce((a, b) => a + b, 0),
  ).toBe(4);
  expect(p.distributions.pauseDurationBands[0].duration.numeratorSeconds).toBe(
    5,
  );
  expect(p.episodeCoverage.completePauseTimeShare.value).toBe(1);
});
it('merges pauses split by category changes before computing statistics', () => {
  const one = pauseSession([12]);
  const split = structuredClone(one);
  const original = split.segments.pop()!;
  split.segments.push(
    { ...original, duration: 6 * minute },
    {
      ...original,
      startTime: original.startTime + 6 * minute,
      duration: 6 * minute,
      categoryName: '문서',
      sequenceOrder: 2,
    },
  );
  expect(
    buildEdaReportInput([one], start, end).eda.current.distributions,
  ).toEqual(buildEdaReportInput([split], start, end).eda.current.distributions);
});
it('does not silently omit unavailable sessions from full-cohort distributions or concentration', () => {
  const b = buildEdaReportInput(
    [
      work('known', start, 10),
      work('missing', start + DAY, 10, { segments: [] }),
    ],
    start,
    end,
  );
  expect(b.eda.current.distributions.startedSessionWork).toMatchObject({
    populationCount: 2,
    sampleCount: 1,
    unavailableCount: 1,
    meanSeconds: null,
    medianSeconds: null,
    p90Seconds: null,
  });
  expect(b.eda.current.concentration.startedSessionWork.top1).toMatchObject({
    numeratorSeconds: 600,
    denominatorSeconds: null,
    value: null,
  });
});
it('reports empty and zero denominators as null shares', () => {
  const b = buildEdaReportInput([], start, end);
  expect(b.eda.current.distributions.completeFocusRuns.meanSeconds).toBeNull();
  expect(b.eda.current.concentration.recordedWorkDays.top1.value).toBeNull();
  expect(
    b.eda.current.distributions.focusRunThresholds.every(
      (x) => x.value === null,
    ),
  ).toBe(true);
  expect(
    b.eda.comparisons[0].changeDecomposition.sessionCountFactor,
  ).toBeNull();
  expect(
    b.eda.comparisons[0].changeDecomposition.sessionCountContributionSeconds,
  ).toBeNull();
});
it('counts observed focus-run thresholds without interpreting them as future probabilities', () => {
  const b = buildEdaReportInput(
    [10, 25, 50].map((n, i) => work(`s${i}`, start + i * DAY, n)),
    start,
    end,
  );
  expect(
    b.eda.current.distributions.focusRunThresholds.map((x) => [
      x.numerator,
      x.denominator,
    ]),
  ).toEqual([
    [3, 3],
    [2, 3],
    [1, 3],
  ]);
});
it('decomposes changes exactly and returns factors that multiply to total growth', () => {
  const raw = [
    work('p1', start - 7 * DAY, 40),
    work('p2', start - 6 * DAY, 40),
    ...[0, 1, 2].map((i) => work(`c${i}`, start + i * DAY, 50)),
  ];
  const d = buildEdaReportInput(raw, start, end).eda.comparisons[0]
    .changeDecomposition;
  expect(d.sessionCountFactor).toBe(1.5);
  expect(d.meanSessionWorkFactor).toBe(1.25);
  expect(d.totalWorkFactor).toBe(1.875);
  expect(d.totalWorkSecondsDelta).toBe(4200);
  expect(d.sessionCountContributionSeconds).toBe(2700);
  expect(d.meanWorkContributionSeconds).toBe(1500);
  expect(
    d.sessionCountContributionSeconds + d.meanWorkContributionSeconds,
  ).toBe(d.totalWorkSecondsDelta);
});
it('preserves negative arithmetic contributions and flags unequal periods', () => {
  const raw = [work('prev', start - 7 * DAY, 40), work('now', start, 20)];
  const d = buildEdaReportInput(raw, start, start + DAY).eda.comparisons[0];
  expect(d.durationComparable).toBe(false);
  expect(d.changeDecomposition.meanWorkContributionSeconds).toBe(-1200);
});
it('matches renamed categories by ID, preserves decreases, and reconciles category deltas', () => {
  const a = work('old', start - 7 * DAY, 20),
    b = work('new', start, 10),
    c = work('doc', start + DAY, 30);
  b.segments[0].categoryName = '구현';
  c.segments[0].categoryId = 'doc';
  c.segments[0].categoryName = '문서';
  const changes = buildEdaReportInput([a, b, c], start, end).eda.comparisons[0]
    .categoryChanges;
  expect(changes.find((x) => x.categoryId === 'dev')).toMatchObject({
    currentNames: ['구현'],
    previousNames: ['개발'],
    recordedSecondsDelta: -600,
    sharePercentagePointDelta: -75,
  });
  expect(changes.reduce((sum, x) => sum + x.recordedSecondsDelta, 0)).toBe(
    1200,
  );
  expect(
    changes.find((x) => x.categoryId === 'doc').previousRecordedSeconds,
  ).toBe(0);
});
it('retains unknown categories and null share changes when a historical baseline has no observed work', () => {
  const s = work('unknown', start, 10);
  s.segments[0].categoryId = null;
  s.segments[0].categoryName = null;
  const change = buildEdaReportInput([s], start, end).eda.comparisons[0]
    .categoryChanges[0];
  expect(change).toMatchObject({
    categoryId: null,
    currentNames: [null],
    previousShare: null,
    sharePercentagePointDelta: null,
  });
});
it('attaches B statistics without mutating A or making another source snapshot', () => {
  const raw = [work('a', start, 10)],
    a = buildReportInput(raw, start, end),
    before = JSON.stringify(a),
    rawBefore = JSON.stringify(raw);
  const b = attachEda(a, raw);
  expect(JSON.stringify(a)).toBe(before);
  expect(JSON.stringify(raw)).toBe(rawBefore);
  expect(a).not.toHaveProperty('eda');
  expect(a.current).not.toHaveProperty('edaSamples');
  expect(b.eda.sourceSnapshotHash).toBe(a.sourceSnapshot.hash);
  expect(b.current).toBe(a.current);
  expect(b.eda.history).toHaveLength(4);
  expect(b.eda.current.period).toEqual(a.period);
  const changed = structuredClone(raw);
  changed[0].segments[0].taskContent = '변경';
  expect(() => attachEda(a, changed)).toThrow('mismatch');
});
