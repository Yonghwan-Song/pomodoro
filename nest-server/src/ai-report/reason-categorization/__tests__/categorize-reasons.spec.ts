import type { TimePeriodBucket } from '../../session-analysis';
import { categorizeWeeklyReasons } from '../categorize-reasons';
import type {
  EarlyEndReasonSource,
  GroupedEarlyEndReasonSource,
  GroupedPauseReasonSource,
  PauseReasonSource,
  ReasonClassificationExecutor,
  ReasonClassificationLlmOutput,
  ReasonEventKind,
  WeeklyReasonCategorizationResult,
} from '../types';

describe('categorizeWeeklyReasons (orchestrator)', (): void => {
  it('pause와 genuine earlyEnd를 total에서 수집해 병렬 2회 호출하고 전체 및 선택적 그룹 스코프에 일관되게 재합산한다', async (): Promise<void> => {
    const calls: { eventKind: ReasonEventKind; reasons: string[] }[] = [];

    const mockExecutor: ReasonClassificationExecutor = async ({
      eventKind,
      reasons,
    }: {
      eventKind: ReasonEventKind;
      reasons: string[];
    }): Promise<ReasonClassificationLlmOutput> => {
      calls.push({ eventKind, reasons });

      if (eventKind === 'pause') {
        return {
          categories: [
            { id: 0, label: '좌석·환경' },
            { id: 1, label: '화장실·컨디션' },
          ],
          assignments: [
            { reasonId: 0, categoryId: 0 },
            { reasonId: 1, categoryId: 0 },
            { reasonId: 2, categoryId: 1 },
          ],
        };
      }

      return {
        categories: [
          { id: 0, label: '식사·배고픔' },
          { id: 1, label: '귀가·마무리' },
        ],
        assignments: [
          { reasonId: 0, categoryId: 0 },
          { reasonId: 1, categoryId: 0 },
          { reasonId: 2, categoryId: 1 },
        ],
      };
    };

    const pauseAnalysis: PauseReasonSource = buildPauseFixture([
      { reason: '자리 옮김', count: 2, totalDurationMs: 200_000 },
      { reason: '목아파서 자리 옮김', count: 1, totalDurationMs: 100_000 },
      { reason: '화장실', count: 1, totalDurationMs: 100_000 },
    ]);
    const pauseByTimePeriod: GroupedPauseReasonSource<TimePeriodBucket> = {
      morning: buildPauseFixture([
        { reason: '화장실', count: 1, totalDurationMs: 100_000 },
      ]),
      afternoon: buildPauseFixture([
        { reason: '자리 옮김', count: 2, totalDurationMs: 200_000 },
        { reason: '목아파서 자리 옮김', count: 1, totalDurationMs: 100_000 },
      ]),
      evening: buildPauseFixture([]),
    };
    const completionAnalysis: EarlyEndReasonSource = buildCompletionFixture([
      { reason: '저녁식사', count: 2 },
      { reason: '저녁 식사.', count: 1 },
      { reason: '집에감', count: 1 },
    ]);
    const completionByTimePeriod: GroupedEarlyEndReasonSource<TimePeriodBucket> =
      {
        morning: buildCompletionFixture([]),
        afternoon: buildCompletionFixture([{ reason: '저녁식사', count: 1 }]),
        evening: buildCompletionFixture([
          { reason: '저녁식사', count: 1 },
          { reason: '저녁 식사.', count: 1 },
          { reason: '집에감', count: 1 },
        ]),
      };

    const result: WeeklyReasonCategorizationResult =
      await categorizeWeeklyReasons(
        {
          pauseAnalysis,
          completionAnalysis,
          pauseByTimePeriod,
          completionByTimePeriod,
        },
        mockExecutor,
      );

    // pause 1회 + earlyEnd 1회 = 총 2회만 호출 (그룹별 추가 호출 없음)
    expect(calls).toHaveLength(2);
    expect(
      calls.map(
        (c: { eventKind: ReasonEventKind }): ReasonEventKind => c.eventKind,
      ),
    ).toEqual(['pause', 'earlyEnd']);
    expect(result.hasAnyFallback).toBe(false);

    // pause 전체 및 afternoon 그룹 일관 재합산 검증
    expect(result.pause.total.stats).toHaveLength(2);
    expect(result.pause.total.stats[0].category).toBe('좌석·환경');
    expect(result.pause.total.stats[0].count).toBe(3);
    expect(result.pause.total.stats[0].totalDurationMs).toBe(300_000);
    expect(result.pause.byTimePeriod?.afternoon.stats[0].category).toBe(
      '좌석·환경',
    );
    expect(result.pause.byTimePeriod?.afternoon.stats[0].durationRatio).toBe(1);
    expect(result.pause.byDayOfWeek).toBeUndefined();

    // genuine earlyEnd 전체 및 evening 그룹 일관 재합산 검증
    expect(result.earlyEnd.total.stats).toHaveLength(2);
    expect(result.earlyEnd.total.stats[0].category).toBe('식사·배고픔');
    expect(result.earlyEnd.total.stats[0].count).toBe(3);
    expect(result.earlyEnd.byTimePeriod?.evening.stats[0].category).toBe(
      '식사·배고픔',
    );
    expect(result.earlyEnd.byTimePeriod?.evening.stats[0].count).toBe(2);
    expect(result.earlyEnd.byDayOfWeek).toBeUndefined();
  });

  it('한쪽 사건의 고유 사유가 0건이면 해당 LLM 호출을 스킵하고 skipped_empty를 반환한다', async (): Promise<void> => {
    const invokedKinds: ReasonEventKind[] = [];
    const mockExecutor: ReasonClassificationExecutor = async ({
      eventKind,
    }: {
      eventKind: ReasonEventKind;
      reasons: string[];
    }): Promise<ReasonClassificationLlmOutput> => {
      invokedKinds.push(eventKind);
      return {
        categories: [{ id: 0, label: '화장실·컨디션' }],
        assignments: [{ reasonId: 0, categoryId: 0 }],
      };
    };

    const result: WeeklyReasonCategorizationResult =
      await categorizeWeeklyReasons(
        {
          pauseAnalysis: buildPauseFixture([
            { reason: '화장실', count: 2, totalDurationMs: 120_000 },
          ]),
          completionAnalysis: buildCompletionFixture([
            { reason: null, count: 2 },
          ]),
        },
        mockExecutor,
      );

    expect(invokedKinds).toEqual(['pause']);
    expect(result.pause.status).toBe('categorized');
    expect(result.earlyEnd.status).toBe('skipped_empty');
    expect(result.hasAnyFallback).toBe(false);
    expect(result.earlyEnd.total.stats[0].category).toBeNull();
  });

  it('최초 LLM 호출이 실패해도 지수 백오프 자동 재시도로 복구되면 정상 categorized를 반환한다', async (): Promise<void> => {
    let pauseAttempt: number = 0;
    const observedDelaysMs: number[] = [];

    const mockExecutor: ReasonClassificationExecutor = async ({
      eventKind,
    }: {
      eventKind: ReasonEventKind;
      reasons: string[];
    }): Promise<ReasonClassificationLlmOutput> => {
      if (eventKind === 'pause') {
        pauseAttempt += 1;
        if (pauseAttempt === 1) {
          throw new Error('Transient network timeout');
        }
        return {
          categories: [{ id: 0, label: '좌석·환경' }],
          assignments: [{ reasonId: 0, categoryId: 0 }],
        };
      }
      return {
        categories: [{ id: 0, label: '귀가·마무리' }],
        assignments: [{ reasonId: 0, categoryId: 0 }],
      };
    };

    const result: WeeklyReasonCategorizationResult =
      await categorizeWeeklyReasons(
        {
          pauseAnalysis: buildPauseFixture([
            { reason: '자리 옮김', count: 1, totalDurationMs: 60_000 },
          ]),
          completionAnalysis: buildCompletionFixture([
            { reason: '집에감', count: 1 },
          ]),
        },
        mockExecutor,
        {
          sleep: async (ms: number): Promise<void> => {
            observedDelaysMs.push(ms);
          },
        },
      );

    expect(pauseAttempt).toBe(2);
    expect(observedDelaysMs).toEqual([1_000]);
    expect(result.pause.status).toBe('categorized');
    expect(result.pause.isFallback).toBe(false);
    expect(result.hasAnyFallback).toBe(false);
  });

  it('지수 백오프 2회 재시도 후에도 한쪽이 실패하면 예외를 던지지 않고 해당 쪽만 fallback_raw(원문 보존)로 반환한다', async (): Promise<void> => {
    let pauseAttempts: number = 0;
    const observedDelaysMs: number[] = [];

    const mockExecutor: ReasonClassificationExecutor = async ({
      eventKind,
    }: {
      eventKind: ReasonEventKind;
      reasons: string[];
    }): Promise<ReasonClassificationLlmOutput> => {
      if (eventKind === 'pause') {
        pauseAttempts += 1;
        throw new Error('Gemini 503 unavailable');
      }
      return {
        categories: [{ id: 0, label: '귀가·마무리' }],
        assignments: [{ reasonId: 0, categoryId: 0 }],
      };
    };

    const pauseAnalysis: PauseReasonSource = buildPauseFixture([
      { reason: '자리 옮김', count: 2, totalDurationMs: 180_000 },
    ]);

    const result: WeeklyReasonCategorizationResult =
      await categorizeWeeklyReasons(
        {
          pauseAnalysis,
          completionAnalysis: buildCompletionFixture([
            { reason: '집에감', count: 1 },
          ]),
        },
        mockExecutor,
        {
          sleep: async (ms: number): Promise<void> => {
            observedDelaysMs.push(ms);
          },
        },
      );

    expect(pauseAttempts).toBe(3);
    expect(observedDelaysMs).toEqual([1_000, 2_000]);
    expect(result.hasAnyFallback).toBe(true);
    expect(result.pause.status).toBe('fallback_raw');
    expect(result.pause.isFallback).toBe(true);
    expect(result.pause.errorMessage).toContain('503');
    expect(result.pause.total.stats).toEqual([]);
    expect(result.pause.total.rawStats).toEqual(pauseAnalysis.pauseReasonStats);

    // 반대쪽(earlyEnd)은 독립적으로 정상 분류 유지
    expect(result.earlyEnd.status).toBe('categorized');
    expect(result.earlyEnd.isFallback).toBe(false);
    expect(result.earlyEnd.total.stats[0].category).toBe('귀가·마무리');
  });
});

/** 테스트용 PauseReasonSource 생성 헬퍼 */
function buildPauseFixture(
  items: { reason: string | null; count: number; totalDurationMs: number }[],
): PauseReasonSource {
  const totalPauseDurationMs: number = items.reduce(
    (sum: number, item: { totalDurationMs: number }): number =>
      sum + item.totalDurationMs,
    0,
  );

  return {
    totalPauseDurationMs,
    pauseReasonStats: items.map(
      (item: {
        reason: string | null;
        count: number;
        totalDurationMs: number;
      }): PauseReasonSource['pauseReasonStats'][number] => ({
        reason: item.reason,
        count: item.count,
        totalDurationMs: item.totalDurationMs,
        durationRatio:
          totalPauseDurationMs > 0
            ? item.totalDurationMs / totalPauseDurationMs
            : 0,
      }),
    ),
  };
}

/** 테스트용 EarlyEndReasonSource 생성 헬퍼 (genuineEarlyEnded 전용) */
function buildCompletionFixture(
  genuineItems: { reason: string | null; count: number }[],
): EarlyEndReasonSource {
  const genuineCount: number = genuineItems.reduce(
    (sum: number, item: { count: number }): number => sum + item.count,
    0,
  );

  return {
    genuineEarlyEndedCount: genuineCount,
    genuineEarlyEndReasonStats: genuineItems.map(
      (item: {
        reason: string | null;
        count: number;
      }): EarlyEndReasonSource['genuineEarlyEndReasonStats'][number] => ({
        reason: item.reason,
        count: item.count,
        countRatio: genuineCount > 0 ? item.count / genuineCount : 0,
      }),
    ),
  };
}
