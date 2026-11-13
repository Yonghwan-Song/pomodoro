import { buildReportInput, DAY } from '../report-dataset';
import {
  partitionInput,
  validateEvidence,
  ReportAnalysis,
} from '../legacy/report-insights';
const start = Date.parse('2026-11-02T00:00:00+09:00');
const input = buildReportInput([], start, start + DAY);
const analysis = (
  metricPaths: string[],
  sessionRefs: string[] = [],
): ReportAnalysis => ({
  insights: [
    {
      observation: '관찰',
      interpretation: null,
      limitations: [],
      suggestedExperiment: null,
      evidence: { metricPaths, sessionRefs },
    },
  ],
  limitations: [],
});
it('accepts scalar evidence paths and rejects nonexistent paths and fabricated session references', () => {
  expect(() =>
    validateEvidence(
      analysis(['current.overview.recordedFocusSeconds']),
      input,
      new Set(),
    ),
  ).not.toThrow();
  for (const paths of [
    [],
    ['current.overview'],
    ['current.foo'],
    ['current.__proto__.x'],
  ]) {
    expect(() => validateEvidence(analysis(paths), input, new Set())).toThrow();
  }
  expect(() =>
    validateEvidence(analysis([], ['made-up']), input, new Set()),
  ).toThrow();
});
it('partitions oversized session timelines without dropping any interval', () => {
  const data = structuredClone(input);
  const intervals = Array.from({ length: 100 }, (_, i) => ({
    offsetSeconds: i * 60,
    durationSeconds: 60,
    state: 'focus' as const,
    activityRef: 'a1',
    reason: null,
  }));
  data.current.sessions = [
    {
      ref: 's1',
      timeline: intervals,
    } as (typeof data.current.sessions)[number],
  ];
  const chunks = partitionInput(data, 6000);
  expect(chunks.length).toBeGreaterThan(1);
  expect(
    chunks.flatMap((c) => c.current.sessions.flatMap((s) => s.timeline)),
  ).toEqual(intervals);
});
