jest.mock('ai', (): Record<string, unknown> => ({
  generateText: jest.fn(),
  Output: {
    object: (config: unknown): unknown => config,
  },
}));

jest.mock('@ai-sdk/google', (): Record<string, unknown> => ({
  createGoogle: jest.fn(
    (): ((modelId: string) => string) =>
      (modelId: string): string =>
        `mock-google:${modelId}`,
  ),
}));

import { generateText } from 'ai';
import {
  DEFAULT_REASON_CLASSIFIER_MODEL,
  createGeminiReasonClassifier,
} from '../gemini-reason-classifier';
import type {
  ReasonClassificationExecutor,
  ReasonClassificationLlmOutput,
} from '../types';

const mockedGenerateText: jest.Mock = generateText as jest.Mock;

describe('gemini-reason-classifier', (): void => {
  beforeEach((): void => {
    mockedGenerateText.mockReset();
  });

  it('기본 경량 모델(gemini-3.5-flash-lite)과 minimal thinkingLevel로 generateText를 호출하고 output을 반환한다', async (): Promise<void> => {
    const expectedOutput: ReasonClassificationLlmOutput = {
      categories: [{ id: 0, label: '좌석·환경' }],
      assignments: [{ reasonId: 0, categoryId: 0 }],
    };
    mockedGenerateText.mockResolvedValueOnce({ output: expectedOutput });

    const executor: ReasonClassificationExecutor = createGeminiReasonClassifier({
      apiKey: 'test-key',
    });
    const output: ReasonClassificationLlmOutput = await executor({
      eventKind: 'pause',
      reasons: ['자리 옮김'],
    });

    expect(output).toEqual(expectedOutput);
    expect(mockedGenerateText).toHaveBeenCalledTimes(1);

    const callArg: Record<string, unknown> = mockedGenerateText.mock
      .calls[0][0] as Record<string, unknown>;
    expect(callArg.model).toBe(`mock-google:${DEFAULT_REASON_CLASSIFIER_MODEL}`);
    expect(callArg.temperature).toBe(0);
    expect(callArg.maxRetries).toBe(0);
    expect(callArg.providerOptions).toEqual({
      google: {
        thinkingConfig: {
          thinkingLevel: 'minimal',
        },
      },
    });
  });
});
