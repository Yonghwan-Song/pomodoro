import {
  collectUniqueEarlyEndReasons,
  collectUniquePauseReasons,
} from '../reason-collector';
import type { EarlyEndReasonSource, PauseReasonSource } from '../types';

describe('reason-collector', (): void => {
  it('주간 전체 pause 분석 결과에서 null·공백 사유를 제외하고 중복 제거된 고유 원문을 첫 등장 순으로 추출한다', (): void => {
    const total: PauseReasonSource = createPauseSource([
      {
        reason: '자리 옮김',
        count: 3,
        totalDurationMs: 600_000,
        durationRatio: 0.45,
      },
      { reason: null, count: 2, totalDurationMs: 300_000, durationRatio: 0.2 },
      { reason: '   ', count: 1, totalDurationMs: 60_000, durationRatio: 0.05 },
      {
        reason: '화장실',
        count: 2,
        totalDurationMs: 240_000,
        durationRatio: 0.2,
      },
      {
        reason: '  화장실  ',
        count: 1,
        totalDurationMs: 120_000,
        durationRatio: 0.1,
      },
    ]);

    const uniqueReasons: string[] = collectUniquePauseReasons(total);

    expect(uniqueReasons).toEqual(['자리 옮김', '화장실']);
  });

  it('주간 전체 genuineEarlyEnd 분석 결과에서 null·공백 사유를 제외하고 고유 원문을 첫 등장 순으로 추출한다', (): void => {
    const total: EarlyEndReasonSource = createEarlyEndSource([
      { reason: '저녁식사', count: 2, countRatio: 0.4 },
      { reason: null, count: 1, countRatio: 0.2 },
      { reason: '   ', count: 1, countRatio: 0.2 },
      { reason: '집에감', count: 1, countRatio: 0.2 },
    ]);

    const uniqueReasons: string[] = collectUniqueEarlyEndReasons(total);

    expect(uniqueReasons).toEqual(['저녁식사', '집에감']);
  });
});

/** 테스트용 최소 PauseReasonSource 픽스처를 생성한다. */
function createPauseSource(
  pauseReasonStats: PauseReasonSource['pauseReasonStats'],
): PauseReasonSource {
  const totalPauseDurationMs: number = pauseReasonStats.reduce(
    (
      sum: number,
      item: PauseReasonSource['pauseReasonStats'][number],
    ): number => sum + item.totalDurationMs,
    0,
  );
  return {
    totalPauseDurationMs,
    pauseReasonStats,
  };
}

/** 테스트용 최소 EarlyEndReasonSource 픽스처를 생성한다. */
function createEarlyEndSource(
  genuineEarlyEndReasonStats: EarlyEndReasonSource['genuineEarlyEndReasonStats'],
): EarlyEndReasonSource {
  const genuineEarlyEndedCount: number = genuineEarlyEndReasonStats.reduce(
    (
      sum: number,
      item: EarlyEndReasonSource['genuineEarlyEndReasonStats'][number],
    ): number => sum + item.count,
    0,
  );

  return {
    genuineEarlyEndedCount,
    genuineEarlyEndReasonStats,
  };
}
