import type { DbTimerSession } from '../../report-payload.types';
import type {
  EarlyEndReasonStat,
  GroupedPomoCompletionAnalysis,
  GroupedPomoSessions,
  PomoCompletionAnalysis,
  PomoCompletionOutcome,
} from '../types';
import * as reasonUtils from '../utils/reason-utils';
import * as statsUtils from '../utils/stats-utils';

/** 계획 달성(completedOrExceeded) 판정 시 타이머 표시·ms 기록 간 1초 미만 엇갈림 허용 쿠션 */
export const PLAN_COMPLETION_TOLERANCE_MS = 1_000;

/**
 * 단일 pomo 세션을 원래 plannedDuration 대비 4가지 완주/조기종료 상태로 분류한다.
 * [x]
 */
export function classifyPomoSessionCompletion(
  session: DbTimerSession,
): PomoCompletionOutcome {
  // NOTE: plannedDuration 필드는 최근에 추가해서, 현재 null인 경우는 2202 rows, non-null인 경우는 178 rows.
  if (
    session.plannedDuration === null ||
    // WARNING: 아래 두 경우는 사실 unplanned가 아니라 다른 예외로 빼야할 것 같은데 ... 어차피 저쪽으로 갈 일이 거의 없으니 미루겠음.
    !Number.isFinite(session.plannedDuration) ||
    session.plannedDuration <= 0
  ) {
    return 'unknownPlan'; // QQQ: planned는 있었지만 필드 추가를 나중에 해서 기록이 안된 것 뿐인데, unplanned라고 해야하나? 그냥 뭐.. 우리가 하고자하는 추천값 계산에서 제외시킨다는 의미로 받아들이면 되는건가 아니면... 무언가 더 좋은 이름이 있으면 알려줘봐... 그런데 별로 의미는 없을 듯.. 어차피 이제부터는 unplanned는 존재하지 않을텐데...? 즉, null로 되는 경우를 말하는거임... 뭐 특별히 오류가 있거나 하지 않으면.. 우리 코드는 null을 사용하지 않음 대신 레거시 db값들 때문에 nullable로 해놓은 것임.
  }

  const focusDurationMs: number = Number.isFinite(session.timeCountedDown)
    ? session.timeCountedDown
    : 0;
  // Allow a 1-second cushion for sub-second gaps between timer UI display and
  // millisecond-level recording on manual stop (e.g., extending a 25m plan and
  // stopping when the UI hits 25m, recorded as 24m 59.7s). Since plan
  // reductions happen in >= 1-minute (60_000ms) increments, a 1_000ms cushion
  // never misclassifies a shortened session as completed.
  if (
    focusDurationMs + PLAN_COMPLETION_TOLERANCE_MS >=
    session.plannedDuration
  ) {
    return 'completedOrExceeded';
  }

  if (session.isEarlyEnded) {
    return 'genuineEarlyEnded';
  }
  return 'shortenedAndCompleted';
}

/**
 * pomo 세션 배열을 기반으로 계획 대비 완주율, 진짜 조기종료율,
 * 조기종료 사유 2중 분포(전체 vs 계획 미달), 순수 집중시간 중앙값을 계산한다.
 * [x]
 */
export function analyzePomoCompletions(
  sessions: DbTimerSession[],
): PomoCompletionAnalysis {
  const pomoSessions: DbTimerSession[] = sessions.filter(
    (session: DbTimerSession): boolean => session.kind === 'pomo',
  );

  const initialAccumulator: CompletionAccumulator = {
    completedOrExceededCount: 0,
    shortenedAndCompletedCount: 0,
    genuineEarlyEndedCount: 0,
    unknownPlanCount: 0,
    allEarlyEndedSessions: [],
    genuineEarlyEndedSessions: [],
    focusDurations: [],
  };

  const accumulated: CompletionAccumulator = pomoSessions.reduce(
    (
      acc: CompletionAccumulator,
      session: DbTimerSession,
    ): CompletionAccumulator => {
      const outcome: PomoCompletionOutcome =
        classifyPomoSessionCompletion(session);

      if (outcome === 'completedOrExceeded') {
        acc.completedOrExceededCount += 1;
      } else if (outcome === 'shortenedAndCompleted') {
        acc.shortenedAndCompletedCount += 1;
      } else if (outcome === 'genuineEarlyEnded') {
        acc.genuineEarlyEndedCount += 1;
        acc.genuineEarlyEndedSessions.push(session);
      } else {
        acc.unknownPlanCount += 1;
      }

      if (session.isEarlyEnded) {
        acc.allEarlyEndedSessions.push(session);
      }

      acc.focusDurations.push(session.timeCountedDown);
      return acc;
    },
    initialAccumulator,
  );

  const totalPomoSessionCount: number = pomoSessions.length;
  const plannedSessionCount: number =
    totalPomoSessionCount - accumulated.unknownPlanCount;
  const planMissedCount: number =
    accumulated.shortenedAndCompletedCount + accumulated.genuineEarlyEndedCount;

  return {
    totalPomoSessionCount,
    plannedSessionCount,
    completedOrExceededCount: accumulated.completedOrExceededCount,
    shortenedAndCompletedCount: accumulated.shortenedAndCompletedCount,
    genuineEarlyEndedCount: accumulated.genuineEarlyEndedCount,
    unknownPlanCount: accumulated.unknownPlanCount,
    plannedCompletionRate:
      plannedSessionCount > 0
        ? accumulated.completedOrExceededCount / plannedSessionCount
        : null,
    shortenedCompletionRate:
      plannedSessionCount > 0
        ? accumulated.shortenedAndCompletedCount / plannedSessionCount
        : null,
    genuineEarlyEndRate:
      plannedSessionCount > 0
        ? accumulated.genuineEarlyEndedCount / plannedSessionCount
        : null,
    planMissRate:
      plannedSessionCount > 0 ? planMissedCount / plannedSessionCount : null,
    allEarlyEndedCount: accumulated.allEarlyEndedSessions.length,
    allEarlyEndReasonStats: buildEarlyEndReasonBreakdown(
      accumulated.allEarlyEndedSessions,
    ),
    genuineEarlyEndReasonStats: buildEarlyEndReasonBreakdown(
      accumulated.genuineEarlyEndedSessions,
    ),
    medianFocusDurationMs: statsUtils.computeMedian(accumulated.focusDurations),
  };
}

/**
 * 키별로 분할된 세션 맵의 모든 키에 analyzePomoCompletions를 일괄 적용한다.
 * [x]
 */
export function analyzeGroupedPomoCompletions<TKey extends string>(
  grouped: GroupedPomoSessions<TKey>,
): GroupedPomoCompletionAnalysis<TKey> {
  const keys: TKey[] = Object.keys(grouped) as TKey[];

  return keys.reduce(
    (
      acc: GroupedPomoCompletionAnalysis<TKey>,
      key: TKey,
    ): GroupedPomoCompletionAnalysis<TKey> => {
      acc[key] = analyzePomoCompletions(grouped[key]);
      return acc;
    },
    {} as GroupedPomoCompletionAnalysis<TKey>,
  );
}

// [x]
interface CompletionAccumulator {
  completedOrExceededCount: number;
  shortenedAndCompletedCount: number;
  genuineEarlyEndedCount: number;
  unknownPlanCount: number;
  allEarlyEndedSessions: DbTimerSession[];
  genuineEarlyEndedSessions: DbTimerSession[];
  focusDurations: number[];
}

// [x]
function buildEarlyEndReasonBreakdown(
  sessions: DbTimerSession[],
): EarlyEndReasonStat[] {
  if (sessions.length === 0) {
    return [];
  }

  const reasonCountMap: Map<string | null, number> = new Map<
    string | null,
    number
  >();

  sessions.forEach((session: DbTimerSession): void => {
    const normalizedReason: string | null = reasonUtils.normalizeReason(
      session.earlyEndReason,
    );
    const currentCount: number = reasonCountMap.get(normalizedReason) ?? 0;
    reasonCountMap.set(normalizedReason, currentCount + 1);
  });

  const totalCount: number = sessions.length;

  return Array.from(reasonCountMap.entries())
    .map(
      ([reason, count]: [
        string | null,
        number,
      ]): EarlyEndReasonStat => ({
        reason,
        count,
        countRatio: count / totalCount,
      }),
    )
    .sort(
      (
        a: EarlyEndReasonStat,
        b: EarlyEndReasonStat,
      ): number => {
        if (b.count !== a.count) {
          return b.count - a.count;
        }
        return reasonUtils.compareNullableReason(a.reason, b.reason);
      },
    );
}
