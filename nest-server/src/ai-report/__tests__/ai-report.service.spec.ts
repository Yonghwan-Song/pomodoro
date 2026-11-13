jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: { object: (x: unknown) => x },
}));
jest.mock('@ai-sdk/google', () => ({
  createGoogleGenerativeAI: () => () => 'model',
}));
import { generateText } from 'ai';
import { AiReportService } from '../ai-report.service';
const generate = generateText as jest.Mock;
const text = '## 작업 흐름\n\n기록된 작업 시간을 분석한 본문입니다.';
function setup() {
  const start = Date.parse('2026-10-26T09:00:00+09:00');
  const onConflictDoNothing = jest.fn().mockResolvedValue(undefined);
  const values = jest.fn().mockReturnValue({ onConflictDoNothing });
  const db = {
    query: {
      users: { findFirst: jest.fn().mockResolvedValue({ id: 'u1' }) },
      weeklyReportSnapshots: {
        findFirst: jest.fn().mockResolvedValue(undefined),
      },
      timerSessions: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 's1',
            kind: 'pomo',
            startTime: start,
            endTime: start + 60000,
            timeCountedDown: 60000,
            totalPauseLength: 0,
            plannedDuration: 60000,
            editedDuration: 0,
            isEarlyEnded: false,
            earlyEndReason: null,
            segments: [
              {
                startTime: start,
                duration: 60000,
                sequenceOrder: 0,
                type: 'focus',
                categoryName: '개발',
                taskId: 't1',
                taskContent: '로그인',
                reason: null,
              },
            ],
          },
        ]),
      },
      pomodoros: { findMany: jest.fn().mockResolvedValue([]) },
    },
    insert: jest.fn().mockReturnValue({ values }),
  };
  return {
    service: new AiReportService(db as never, { get: jest.fn() } as never),
    db,
    values,
  };
}
beforeEach(() => {
  generate.mockReset();
  generate.mockResolvedValue({ text });
});
it('passes the full dataset to a free Markdown writer and preserves its headings and body', async () => {
  const { service, values, db } = setup();
  const response = await service.getWeeklyReport(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  const payload = JSON.parse(generate.mock.calls[0][0].prompt.trim());
  expect(payload.current.sessions[0].timeline).toHaveLength(1);
  expect(payload.history.weeks).toHaveLength(4);
  expect(db.query.timerSessions.findMany).toHaveBeenCalledTimes(1);
  expect(payload.calculationVersion).toBe('1.0.0');
  expect(payload.sourceSnapshot.hash).toBe(
    response.dataset.sourceSnapshot.hash,
  );
  expect(payload.current.overview.startedSessionWork).toMatchObject({
    sessionCount: 1,
    totalFocusSeconds: 60,
    meanFocusSeconds: 60,
  });
  expect(payload.history.weeks[0].period).toMatchObject({
    startDateKst: '2026-10-19',
    endDateInclusiveKst: '2026-10-25',
  });
  expect(
    payload.current.timeSlots.find((s) => s.slot === 'morning'),
  ).toMatchObject({
    localTimeRange: '09:00–12:00',
    timezone: 'Asia/Seoul',
  });
  expect(response.dataset.current.overview.recordedFocusSeconds).toBe(60);
  expect(response.report).toBe(text);
  expect(generate.mock.calls[0][0].output).toBeUndefined();
  expect(generate.mock.calls[0][0].system).toContain('UUID');
  expect(values).toHaveBeenCalledTimes(1);
});
it('rejects invalid dates, incomplete ranges and reversed ranges before fetching session data', async () => {
  const { service, db } = setup();
  for (const range of [
    ['2026-02-30', '2026-03-01'],
    ['2026-10-26', undefined],
    ['2026-11-01', '2026-10-26'],
  ]) {
    await expect(service.getWeeklyReport('u', ...range)).rejects.toThrow();
  }
  expect(db.query.timerSessions.findMany).not.toHaveBeenCalled();
});
it('does not persist empty reports, allowing retry', async () => {
  const { service, values } = setup();
  generate.mockResolvedValueOnce({ text: '   ' });
  const logger = jest.spyOn(console, 'error').mockImplementation(() => {});
  const response = await service.getWeeklyReport(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(response.generationStatus.process).toBe(false);
  expect(values).not.toHaveBeenCalled();
  await service.getWeeklyReport('u', '2026-10-26', '2026-11-01');
  expect(values).toHaveBeenCalledTimes(1);
  logger.mockRestore();
});
it('uses different cache keys for different end dates and changed source data', async () => {
  const { service, values, db } = setup();
  await service.getWeeklyReport('u', '2026-10-26', '2026-11-01');
  await service.getWeeklyReport('u', '2026-10-26', '2026-10-31');
  db.query.timerSessions.findMany.mockResolvedValueOnce([]);
  await service.getWeeklyReport('u', '2026-10-26', '2026-11-01');
  expect(
    new Set(values.mock.calls.map(([value]) => value.weekStart)).size,
  ).toBe(3);
});
it('serves an exact-input cached analysis without calling the model', async () => {
  const { service, values, db } = setup();
  await service.getWeeklyReport('u', '2026-10-26', '2026-11-01');
  db.query.weeklyReportSnapshots.findFirst.mockResolvedValueOnce({
    report: values.mock.calls[0][0].report,
  });
  generate.mockClear();
  const response = await service.getWeeklyReport(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(generate).not.toHaveBeenCalled();
  expect(response.report).toBe(text);
});

it('prepares B EDA data with one source query and no model call or snapshot write', async () => {
  const { service, db, values } = setup();
  const start = Date.parse('2026-10-26T00:00:00+09:00');
  const b = await service.calculateEdaReportInput(
    'u1',
    start,
    start + 7 * 86400000,
  );
  expect(db.query.timerSessions.findMany).toHaveBeenCalledTimes(1);
  expect(b.eda.sourceSnapshotHash).toBe(b.sourceSnapshot.hash);
  expect(b.eda.current.distributions.startedSessionWork.meanSeconds).toBe(60);
  expect(b.eda.history).toHaveLength(4);
  expect(generate).not.toHaveBeenCalled();
  expect(values).not.toHaveBeenCalled();
});

it('runs A/B on one source query with identical model settings and EDA only in B', async () => {
  const { service, db, values } = setup();
  const record = await service.createWeeklyExperiment(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(db.query.timerSessions.findMany).toHaveBeenCalledTimes(1);
  expect(db.query.pomodoros.findMany).not.toHaveBeenCalled();
  expect(generate.mock.calls).toHaveLength(2);
  const a = generate.mock.calls.find(
    ([args]) => args.system === record.prompts.A,
  )![0];
  const b = generate.mock.calls.find(
    ([args]) => args.system === record.prompts.B,
  )![0];
  expect(a.model).toBe(b.model);
  expect(a.temperature).toBe(b.temperature);
  expect(a.system).toBe(record.prompts.A);
  expect(b.system).toBe(record.prompts.B);
  const aInput = record.inputs.A as ReturnType<
    typeof import('../report-dataset').buildReportInput
  >;
  const bInput = record.inputs.B as ReturnType<
    typeof import('../report-dataset').buildEdaReportInput
  >;
  expect(aInput).not.toHaveProperty('eda');
  expect(bInput.eda).toBeDefined();
  expect(aInput.current).toEqual(bInput.current);
  expect(aInput.history).toEqual(bInput.history);
  expect(aInput.sourceSnapshot.hash).toBe(bInput.sourceSnapshot.hash);
  expect(JSON.parse(a.prompt)).toEqual(record.inputs.A);
  expect(JSON.parse(b.prompt)).toEqual(record.inputs.B);
  expect(record.result.variants.A.status).toBe('success');
  expect(record.result.variants.B.status).toBe('success');
  expect(record.result.saved).toBe(true);
  expect(values.mock.calls[0][0].weekStart).toBe(`ab:${record.result.id}`);
  expect(values.mock.calls[0][0].report).toEqual(record);
  expect(record.calls.A).toHaveLength(1);
  expect(record.calls.B).toHaveLength(1);
  expect(record.calls.A[0].stage).toBe('analysis');
  expect(record.calls.B[0].stage).toBe('analysis');
  expect(record.calls.A.some((c) => c.stage === 'synthesis')).toBe(false);
  expect(record.calls.B.some((c) => c.stage === 'synthesis')).toBe(false);
  expect(record.calls.A[0].prompt).toBe(a.prompt);
  expect(record.calls.B[0].prompt).toBe(b.prompt);
  expect(record.calls.A[0].response).toBe(text);
  expect(record.calls.B[0].response).toBe(text);
});

it('does not split or synthesize even when input exceeds 48,000 characters and makes exactly 2 calls', async () => {
  const { service, db } = setup();
  const start = Date.parse('2026-10-26T09:00:00+09:00');
  const largeSessions = Array.from({ length: 60 }, (_, i) => ({
    id: `s_${i}`,
    kind: 'pomo',
    startTime: start + i * 3600000,
    endTime: start + i * 3600000 + 1800000,
    timeCountedDown: 1800000,
    totalPauseLength: 0,
    plannedDuration: 1800000,
    editedDuration: 0,
    isEarlyEnded: false,
    earlyEndReason: null,
    segments: [
      {
        startTime: start + i * 3600000,
        duration: 1800000,
        sequenceOrder: 0,
        type: 'focus',
        categoryName: `카테고리_${i}`,
        taskId: `t_${i}`,
        taskContent: '매우 상세한 작업 내용 설명입니다. '.repeat(30),
        reason: null,
      },
    ],
  }));
  db.query.timerSessions.findMany.mockResolvedValueOnce(largeSessions);
  const record = await service.createWeeklyExperiment(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(JSON.stringify(record.inputs.B).length).toBeGreaterThan(48000);
  expect(generate.mock.calls).toHaveLength(2);
  expect(record.calls.A).toHaveLength(1);
  expect(record.calls.B).toHaveLength(1);
  expect(record.calls.A[0].stage).toBe('analysis');
  expect(record.calls.B[0].stage).toBe('analysis');
  expect(record.calls.A.some((c) => c.stage === 'synthesis')).toBe(false);
  expect(record.calls.B.some((c) => c.stage === 'synthesis')).toBe(false);
  expect(JSON.parse(record.calls.A[0].prompt)).toEqual(record.inputs.A);
  expect(JSON.parse(record.calls.B[0].prompt)).toEqual(record.inputs.B);
  expect(record.result.variants.A.status).toBe('success');
  expect(record.result.variants.B.status).toBe('success');
});

it('handles empty response in one variant as failure while preserving the other', async () => {
  const { service } = setup();
  const { EXPERIMENT_PROMPTS } = require('../report-experiment');
  generate.mockImplementation(async ({ system }: { system: string }) => {
    if (system === EXPERIMENT_PROMPTS.A) {
      return { text: '   ' };
    }
    return { text: 'B 유효 결과' };
  });
  const logger = jest.spyOn(console, 'error').mockImplementation(() => {});
  const record = await service.createWeeklyExperiment(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(record.result.variants.A.status).toBe('failed');
  expect(record.result.variants.A.error).toBe(
    '리포트 생성에 실패했습니다. 새 비교를 실행할 수 있습니다.',
  );
  expect(record.result.variants.B.status).toBe('success');
  expect(record.result.variants.B.report).toBe('B 유효 결과');
  expect(record.calls.A[0].response).toBe('   ');
  expect(record.calls.B[0].response).toBe('B 유효 결과');
  logger.mockRestore();
});
it('creates fresh experiment runs and preserves partial failure without losing the other report', async () => {
  const { service, values } = setup();
  generate.mockRejectedValueOnce(new Error('provider failure'));
  const logger = jest.spyOn(console, 'error').mockImplementation(() => {});
  const one = await service.createWeeklyExperiment(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(one.result.variants.A.status).toBe('failed');
  expect(one.result.variants.B.status).toBe('success');
  expect(one.result.saved).toBe(true);
  expect(one.calls.A[0].response).toBeNull();
  const two = await service.createWeeklyExperiment(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(two.result.id).not.toBe(one.result.id);
  expect(values).toHaveBeenCalledTimes(2);
  logger.mockRestore();
});
it('returns downloadable results even if experiment persistence fails', async () => {
  const { service, db } = setup();
  db.insert.mockImplementation(() => {
    throw new Error('db unavailable');
  });
  const logger = jest.spyOn(console, 'error').mockImplementation(() => {});
  const run = await service.createWeeklyExperiment(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(run.result.saved).toBe(false);
  expect(run.result.variants.A.report).toBe(text);
  expect(run.inputs.B).toHaveProperty('eda');
  logger.mockRestore();
});
it('reloads stored input/prompts/results without querying source rows or regenerating', async () => {
  const { service, db } = setup();
  const record = await service.createWeeklyExperiment(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  db.query.weeklyReportSnapshots.findFirst.mockResolvedValueOnce({
    report: record,
  });
  generate.mockClear();
  db.query.timerSessions.findMany.mockClear();
  const loaded = await service.getWeeklyExperiment('u', record.result.id);
  expect(loaded).toEqual(record);
  expect(generate).not.toHaveBeenCalled();
  expect(db.query.timerSessions.findMany).not.toHaveBeenCalled();
  const { PgDialect } = require('drizzle-orm/pg-core');
  const where = db.query.weeklyReportSnapshots.findFirst.mock.calls[0][0].where;
  const query = new PgDialect().sqlToQuery(where);
  expect(query.params).toEqual(['u1', `ab:${record.result.id}`]);
});
it('rejects invalid ranges, invalid IDs and missing or malformed saved runs', async () => {
  const { service, db } = setup();
  await expect(
    service.createWeeklyExperiment('u', '2026-10-26', '2026-10-27'),
  ).rejects.toThrow();
  await expect(service.getWeeklyExperiment('u', 'bad')).rejects.toThrow();
  expect(db.query.timerSessions.findMany).not.toHaveBeenCalled();
  await expect(
    service.getWeeklyExperiment('u', '11111111-1111-4111-8111-111111111111'),
  ).rejects.toThrow();
  db.query.weeklyReportSnapshots.findFirst.mockResolvedValueOnce({
    report: { processText: 'legacy' },
  });
  await expect(
    service.getWeeklyExperiment('u', '11111111-1111-4111-8111-111111111111'),
  ).rejects.toThrow();
});
it('does not spend model calls on an empty selected week', async () => {
  const { service, db } = setup();
  db.query.timerSessions.findMany.mockResolvedValueOnce([]);
  const record = await service.createWeeklyExperiment(
    'u',
    '2026-10-26',
    '2026-11-01',
  );
  expect(generate).not.toHaveBeenCalled();
  expect(record.result.variants.A.report).toContain('작업 세션이 없어');
});
