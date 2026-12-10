import type {
  GroupedPomoAnalysis,
  GroupedPomoSlices,
  PomoSessionAnalysis,
  PomoSessionSlice,
} from '../types';

interface PomoSliceAccumulator {
  sessionIds: Set<string>;
  totalFocusDurationMs: number;
  totalPauseDurationMs: number;
}

/**
 * 시간 조각 배열(PomoTimeSlice[])을 단일 순회로 집계해
 * 고유 세션 수, 집중/일시정지/총 시간(ms), 0~1 비율을 계산한다.
 * [x]
 */
export function analyzePomoSlices(
  slices: PomoSessionSlice[],
): PomoSessionAnalysis {
  const initialAccumulator: PomoSliceAccumulator = {
    sessionIds: new Set<string>(),
    totalFocusDurationMs: 0,
    totalPauseDurationMs: 0,
  };

  const accumulated: PomoSliceAccumulator = slices.reduce(
    (
      acc: PomoSliceAccumulator,
      slice: PomoSessionSlice,
    ): PomoSliceAccumulator => {
      if (!Number.isFinite(slice.durationMs) || slice.durationMs <= 0) {
        return acc;
      }

      acc.sessionIds.add(slice.sessionId);
      if (slice.type === 'focus') {
        acc.totalFocusDurationMs += slice.durationMs;
      } else {
        acc.totalPauseDurationMs += slice.durationMs;
      }
      return acc;
    },
    initialAccumulator,
  );

  // 후보 B 분모 정의: 집중 시간 + 일시정지 시간의 합
  const totalSessionDurationMs: number =
    accumulated.totalFocusDurationMs + accumulated.totalPauseDurationMs;
  const focusRatio: number | null =
    totalSessionDurationMs > 0
      ? accumulated.totalFocusDurationMs / totalSessionDurationMs
      : null;
  const pauseRatio: number | null =
    totalSessionDurationMs > 0
      ? accumulated.totalPauseDurationMs / totalSessionDurationMs
      : null;

  return {
    sessionCount: accumulated.sessionIds.size,
    totalSessionDurationMs,
    totalFocusDurationMs: accumulated.totalFocusDurationMs,
    totalPauseDurationMs: accumulated.totalPauseDurationMs,
    focusRatio,
    pauseRatio,
  };
}

/**
 * 키별로 분할된 시간 조각 맵의 모든 키에 analyzePomoSlices를 일괄 적용한다.
 * [x]
 */
export function analyzeGroupedPomoSlices<TKey extends string>(
  grouped: GroupedPomoSlices<TKey>,
): GroupedPomoAnalysis<TKey> {
  const keys: TKey[] = Object.keys(grouped) as TKey[];

  return keys.reduce(
    (acc: GroupedPomoAnalysis<TKey>, key: TKey): GroupedPomoAnalysis<TKey> => {
      acc[key] = analyzePomoSlices(grouped[key]);
      return acc;
    },
    {} as GroupedPomoAnalysis<TKey>,
  );
}
