import type {
  EarlyEndReasonStat,
  PauseReasonStat,
} from '../../session-analysis';
import { resolveReasonToCategoryMap } from '../reason-classifier-prompt';
import {
  buildPauseCategorizationResult,
  reaggregateEarlyEndReasonStats,
  reaggregatePauseReasonStats,
} from '../reason-reaggregator';
import {
  FALLBACK_OTHER_CATEGORY_LABEL,
  type CategorizedEarlyEndReasonStat,
  type CategorizedPauseReasonStat,
  type CategoryLabel,
  type ReasonToCategoryMapResult,
  type PauseReasonCategorizationResult,
  type PauseReasonSource,
  type ReasonClassificationOutcome,
  type ReasonText,
} from '../types';

describe('reason-reaggregator & parser', (): void => {
  it('pause 원문 통계를 매핑표대로 1ms 오차 없이 재합산하고 null 미기입 분리 및 누락 사유 기타 보정을 수행한다', (): void => {
    const totalPauseDurationMs: number = 1_000_000;
    const rawStats: PauseReasonStat[] = [
      {
        reason: '자리 옮김',
        count: 3,
        totalDurationMs: 300_001,
        durationRatio: 300_001 / totalPauseDurationMs,
      },
      {
        reason: '목아파서 자리 옮김',
        count: 2,
        totalDurationMs: 199_999,
        durationRatio: 199_999 / totalPauseDurationMs,
      },
      {
        reason: '화장실',
        count: 4,
        totalDurationMs: 250_000,
        durationRatio: 250_000 / totalPauseDurationMs,
      },
      {
        reason: null,
        count: 2,
        totalDurationMs: 150_000,
        durationRatio: 150_000 / totalPauseDurationMs,
      },
      {
        reason: '매핑 누락 사유',
        count: 1,
        totalDurationMs: 100_000,
        durationRatio: 100_000 / totalPauseDurationMs,
      },
    ];

    const reasonToCategoryMap: Map<ReasonText, CategoryLabel> = new Map<
      ReasonText,
      CategoryLabel
    >([
      ['자리 옮김', '좌석·환경'],
      ['목아파서 자리 옮김', '좌석·환경'],
      ['화장실', '화장실·컨디션'],
    ]);

    const result: CategorizedPauseReasonStat[] = reaggregatePauseReasonStats(
      rawStats,
      totalPauseDurationMs,
      reasonToCategoryMap,
    );

    expect(
      result.map(
        (item: CategorizedPauseReasonStat): CategoryLabel | null =>
          item.category,
      ),
    ).toEqual([
      '좌석·환경',
      '화장실·컨디션',
      null,
      FALLBACK_OTHER_CATEGORY_LABEL,
    ]);

    expect(result[0]).toEqual({
      category: '좌석·환경',
      count: 5,
      totalDurationMs: 500_000,
      durationRatio: 0.5,
      rawReasons: [rawStats[0], rawStats[1]],
    });

    // 1ms 오차 없는 총합 및 비율 합 1.0 불변식 검증
    const sumCount: number = result.reduce(
      (sum: number, item: CategorizedPauseReasonStat): number =>
        sum + item.count,
      0,
    );
    const sumDurationMs: number = result.reduce(
      (sum: number, item: CategorizedPauseReasonStat): number =>
        sum + item.totalDurationMs,
      0,
    );
    const sumRatio: number = result.reduce(
      (sum: number, item: CategorizedPauseReasonStat): number =>
        sum + item.durationRatio,
      0,
    );

    expect(sumCount).toBe(12);
    expect(sumDurationMs).toBe(totalPauseDurationMs);
    expect(sumRatio).toBeCloseTo(1, 10);
  });

  it('earlyEnd 원문 통계를 카테고리별로 재합산하고 count·countRatio 합계 1.0을 유지한다', (): void => {
    const rawStats: EarlyEndReasonStat[] = [
      { reason: '저녁식사', count: 2, countRatio: 2 / 6 },
      { reason: '저녁 식사.', count: 1, countRatio: 1 / 6 },
      { reason: '집에감', count: 2, countRatio: 2 / 6 },
      { reason: null, count: 1, countRatio: 1 / 6 },
    ];

    const reasonToCategoryMap: Map<ReasonText, CategoryLabel> = new Map<
      ReasonText,
      CategoryLabel
    >([
      ['저녁식사', '식사·배고픔'],
      ['저녁 식사.', '식사·배고픔'],
      ['집에감', '귀가·마무리'],
    ]);

    const result: CategorizedEarlyEndReasonStat[] =
      reaggregateEarlyEndReasonStats(rawStats, 6, reasonToCategoryMap);

    expect(result).toEqual([
      {
        category: '식사·배고픔',
        count: 3,
        countRatio: 0.5,
        rawReasons: [rawStats[0], rawStats[1]],
      },
      {
        category: '귀가·마무리',
        count: 2,
        countRatio: 2 / 6,
        rawReasons: [rawStats[2]],
      },
      {
        category: null,
        count: 1,
        countRatio: 1 / 6,
        rawReasons: [rawStats[3]],
      },
    ]);

    const sumRatio: number = result.reduce(
      (sum: number, item: CategorizedEarlyEndReasonStat): number =>
        sum + item.countRatio,
      0,
    );
    expect(sumRatio).toBeCloseTo(1, 10);
  });

  it('fallback_raw 상태일 때는 억지 기타 100% 대신 stats를 비우고 rawStats와 isFallback=true를 정직하게 반환한다', (): void => {
    const source: PauseReasonSource = {
      totalPauseDurationMs: 600_000,
      pauseReasonStats: [
        {
          reason: '자리 옮김',
          count: 1,
          totalDurationMs: 400_000,
          durationRatio: 400_000 / 600_000,
        },
        {
          reason: '화장실',
          count: 1,
          totalDurationMs: 200_000,
          durationRatio: 200_000 / 600_000,
        },
      ],
    };

    const outcome: ReasonClassificationOutcome = {
      eventKind: 'pause',
      status: 'fallback_raw',
      isFallback: true,
      errorMessage: 'API timeout',
      reasonToCategoryMap: new Map<ReasonText, CategoryLabel>(),
      omittedFallbackCount: 0,
    };

    const result: PauseReasonCategorizationResult =
      buildPauseCategorizationResult(source, outcome);

    expect(result.status).toBe('fallback_raw');
    expect(result.isFallback).toBe(true);
    expect(result.errorMessage).toBe('API timeout');
    expect(result.stats).toEqual([]);
    expect(result.rawStats).toEqual(source.pauseReasonStats);
  });

  it('skipped_empty 상태에서도 null(미기입) pause가 있으면 category: null 버킷을 정상 유지한다', (): void => {
    const source: PauseReasonSource = {
      totalPauseDurationMs: 120_000,
      pauseReasonStats: [
        { reason: null, count: 2, totalDurationMs: 120_000, durationRatio: 1 },
      ],
    };

    const outcome: ReasonClassificationOutcome = {
      eventKind: 'pause',
      status: 'skipped_empty',
      isFallback: false,
      errorMessage: null,
      reasonToCategoryMap: new Map<ReasonText, CategoryLabel>(),
      omittedFallbackCount: 0,
    };

    const result: PauseReasonCategorizationResult =
      buildPauseCategorizationResult(source, outcome);

    expect(result.status).toBe('skipped_empty');
    expect(result.isFallback).toBe(false);
    expect(result.stats).toEqual([
      {
        category: null,
        count: 2,
        totalDurationMs: 120_000,
        durationRatio: 1,
        rawReasons: source.pauseReasonStats,
      },
    ]);
  });

  it('resolveReasonToCategoryMap은 사전+인덱스 매핑을 변환하고 누락/범위초과 항목을 기타로 안전하게 보정한다', (): void => {
    const uniqueReasons: ReasonText[] = [
      '점심식사',
      '빵사먹으러',
      '알수없는 사유',
    ];
    const parsed: ReasonToCategoryMapResult = resolveReasonToCategoryMap(
      uniqueReasons,
      {
        categories: [{ id: 0, label: '  식사·간식  ' }],
        assignments: [
          { reasonId: 0, categoryId: 0 },
          { reasonId: 0, categoryId: 99 }, // 중복 reasonId 무시 (first-win)
          { reasonId: 1, categoryId: 0 },
          { reasonId: 2, categoryId: 999 }, // 존재하지 않는 categoryId → 기타 보정
          { reasonId: 50, categoryId: 0 }, // 범위 초과 reasonId 무시
        ],
      },
    );

    expect(parsed.assignedValidCount).toBe(2);
    expect(parsed.omittedFallbackCount).toBe(1);
    expect(parsed.reasonToCategoryMap.get('점심식사')).toBe('식사·간식');
    expect(parsed.reasonToCategoryMap.get('빵사먹으러')).toBe('식사·간식');
    expect(parsed.reasonToCategoryMap.get('알수없는 사유')).toBe(
      FALLBACK_OTHER_CATEGORY_LABEL,
    );
  });
});
