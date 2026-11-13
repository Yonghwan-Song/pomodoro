import {
  writeExperimentReport,
  ExperimentCall,
} from '../report-experiment';

it('serializes full input to JSON and executes exactly 1 analysis call even when exceeding 48,000 characters', async () => {
  const calls: ExperimentCall[] = [];
  const largeInput = {
    current: {
      sessions: Array.from({ length: 60 }, (_, i) => ({
        id: `s_${i}`,
        content: '장시간 집중 작업 기록 데이터입니다. '.repeat(50),
      })),
    },
    history: { weeks: [] },
  };
  const serialized = JSON.stringify(largeInput);
  expect(serialized.length).toBeGreaterThan(48000);

  const generate = jest.fn().mockResolvedValue({
    text: '## 전체 주간 분석 리포트\n\n모든 데이터가 한 번에 전달되었습니다.',
    usage: { inputTokens: 15000, outputTokens: 1200, totalTokens: 16200 },
  });

  const result = await writeExperimentReport(largeInput, calls, generate);

  expect(generate).toHaveBeenCalledTimes(1);
  expect(generate.mock.calls[0][0]).toBe(serialized);
  expect(result).toBe(
    '## 전체 주간 분석 리포트\n\n모든 데이터가 한 번에 전달되었습니다.',
  );
  expect(calls).toHaveLength(1);
  expect(calls[0].stage).toBe('analysis');
  expect(calls[0].prompt).toBe(serialized);
  expect(calls[0].response).toBe(result);
  expect(calls[0].usage).toEqual({
    inputTokens: 15000,
    outputTokens: 1200,
    totalTokens: 16200,
  });
  expect(calls.some((c) => c.stage === 'synthesis')).toBe(false);
});

it('retains failed call evidence with null response when generate throws', async () => {
  const calls: ExperimentCall[] = [];
  const input = { key: 'value' };
  const generate = jest
    .fn()
    .mockRejectedValue(new Error('Context window limit exceeded'));

  await expect(
    writeExperimentReport(input, calls, generate),
  ).rejects.toThrow('Context window limit exceeded');

  expect(calls).toHaveLength(1);
  expect(calls[0].stage).toBe('analysis');
  expect(calls[0].prompt).toBe(JSON.stringify(input));
  expect(calls[0].response).toBeNull();
});

it('retains call evidence and rejects empty output', async () => {
  const calls: ExperimentCall[] = [];
  const input = { key: 'value' };

  await expect(
    writeExperimentReport(input, calls, async () => ({ text: '   ' })),
  ).rejects.toThrow('빈 분석 결과가 반환됐습니다.');

  expect(calls).toHaveLength(1);
  expect(calls[0].stage).toBe('analysis');
  expect(calls[0].prompt).toBe(JSON.stringify(input));
  expect(calls[0].response).toBe('   ');
});
