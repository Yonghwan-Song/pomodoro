/**
 * [역할 / 계층]
 * - 2단계 사유 카테고리화의 "최상위 오케스트레이터" (외부 호출자 진입점).
 * - 수집(collector) → 병렬 2회 분류(classifier) → 결정론적 재합산(reaggregator)을 하나로 연결한다.
 *
 * [호출 구도 & 실행 흐름]
 * caller (ai-report.service.ts 등)
 *   └─▶ categorizeWeeklyReasons(input, executor, options)
 *         ├─ 1) 주간 전체(`total`) 스코프에서 고유 원문 수집 [순수 TS]
 *         │      ├─▶ reasonCollector.collectUniquePauseReasons(input.pauseAnalysis)
 *         │      └─▶ reasonCollector.collectUniqueEarlyEndReasons(input.completionAnalysis)
 *         ├─ 2) 사건별 분리 + Promise.all 병렬 2회 LLM 분류 (0건 스킵 / 1회 재시도 / 실패 시 fallback_raw)
 *         │      ├─▶ reasonClassifier.classifyReasonList('pause', ...)
 *         │      └─▶ reasonClassifier.classifyReasonList('earlyEnd', ...)
 *         └─ 3) 획득한 매핑표를 전체 및 전달된 선택적 그룹(시간대/요일) 스코프에 일관 재합산 [순수 TS]
 *                ├─▶ buildWeeklyPauseSection()    → reasonReaggregator.buildPauseCategorizationResult() / buildGroupedPauseCategorization()
 *                └─▶ buildWeeklyEarlyEndSection() → reasonReaggregator.buildEarlyEndCategorizationResult() / buildGroupedEarlyEndCategorization()
 *         └─▶ 반환: WeeklyReasonCategorizationResult (hasAnyFallback 캐싱 보호 신호 포함)
 */
import * as reasonClassifier from './reason-classifier';
import * as reasonCollector from './reason-collector';
import * as reasonReaggregator from './reason-reaggregator';
import type {
  ReasonClassificationExecutor,
  ReasonClassificationOutcome,
  WeeklyReasonCategorizationInput,
  WeeklyReasonCategorizationResult,
} from './types';

/**
 * 2단계 최상위 오케스트레이터:
 * 1) 주간 전체(`total`) 2A(일시정지) / 2B(진짜 계획 미달 조기종료) 분석 결과에서 `null` 제외 고유 사유를 각각 수집
 *    - 전제(불변식): 선택적 그룹 필드(`*ByTimePeriod`, `*ByDayOfWeek`)는 `total`과 동일한 주간 데이터에서
 *      파생된 분할(부분집합)이므로 사유 수집은 `total` 단독으로 충분하다.
 *      (예외적으로 불일치 사유가 들어오더라도 재합산 시 `resolveCategoryKey`가 `'기타'`로 안전 보정한다.)
 * 2) `pause`와 `earlyEnd`를 `Promise.all`로 병렬 2회 호출해 사건별 맞춤 매핑표 획득 (0건이면 스킵, 실패 시 1회 재시도 → 원문 Fallback)
 * 3) 획득한 단일 매핑표를 전체 및 전달된 선택적 그룹 스코프에 1ms 오차 없이 결정론적으로 재합산
 */
export async function categorizeWeeklyReasons(
  input: WeeklyReasonCategorizationInput,
  executor: ReasonClassificationExecutor,
  options?: reasonClassifier.ClassifyReasonListOptions, // QQQ: Why is this optional though LLM's classification of collected reasons is our... core feature..? <- 재시도 횟수 옵션이라 optional
): Promise<WeeklyReasonCategorizationResult> {
  const uniquePauseReasons: string[] =
    reasonCollector.collectUniquePauseReasons(input.pauseAnalysis);
  const uniqueEarlyEndReasons: string[] =
    reasonCollector.collectUniqueEarlyEndReasons(input.completionAnalysis);

  const [pauseOutcome, earlyEndOutcome]: [
    ReasonClassificationOutcome,
    ReasonClassificationOutcome,
  ] = await Promise.all([
    reasonClassifier.classifyReasonList(
      'pause',
      uniquePauseReasons,
      executor,
      options,
    ),
    reasonClassifier.classifyReasonList(
      'earlyEnd',
      uniqueEarlyEndReasons,
      executor,
      options,
    ),
  ]);

  const hasAnyFallback: boolean =
    pauseOutcome.isFallback || earlyEndOutcome.isFallback;
  const pause: WeeklyReasonCategorizationResult['pause'] =
    buildWeeklyPauseSection(input, pauseOutcome);
  const earlyEnd: WeeklyReasonCategorizationResult['earlyEnd'] =
    buildWeeklyEarlyEndSection(input, earlyEndOutcome);

  return {
    hasAnyFallback,
    pause,
    earlyEnd,
  };
}

/**
 * 일시정지(`pause`) 섹션의 전체(`total`) 및 선택적 그룹(`byTimePeriod`, `byDayOfWeek`) 재합산 결과를 조립한다.
 * - 전달되지 않은(`undefined`) 그룹 키는 객체에 추가하지 않는다.
 */
function buildWeeklyPauseSection(
  input: WeeklyReasonCategorizationInput,
  pauseOutcome: ReasonClassificationOutcome,
): WeeklyReasonCategorizationResult['pause'] {
  const section: WeeklyReasonCategorizationResult['pause'] = {
    status: pauseOutcome.status,
    isFallback: pauseOutcome.isFallback,
    errorMessage: pauseOutcome.errorMessage,
    total: reasonReaggregator.buildPauseCategorizationResult(
      input.pauseAnalysis,
      pauseOutcome,
    ),
  };

  if (input.pauseByTimePeriod !== undefined) {
    section.byTimePeriod = reasonReaggregator.buildGroupedPauseCategorization(
      input.pauseByTimePeriod,
      pauseOutcome,
    );
  }

  if (input.pauseByDayOfWeek !== undefined) {
    section.byDayOfWeek = reasonReaggregator.buildGroupedPauseCategorization(
      input.pauseByDayOfWeek,
      pauseOutcome,
    );
  }

  return section;
}

/**
 * 조기종료(`earlyEnd`) 섹션의 전체(`total`) 및 선택적 그룹(`byTimePeriod`, `byDayOfWeek`) 재합산 결과를 조립한다.
 * - 전달되지 않은(`undefined`) 그룹 키는 객체에 추가하지 않는다.
 */
function buildWeeklyEarlyEndSection(
  input: WeeklyReasonCategorizationInput,
  earlyEndOutcome: ReasonClassificationOutcome,
): WeeklyReasonCategorizationResult['earlyEnd'] {
  const section: WeeklyReasonCategorizationResult['earlyEnd'] = {
    status: earlyEndOutcome.status,
    isFallback: earlyEndOutcome.isFallback,
    errorMessage: earlyEndOutcome.errorMessage,
    total: reasonReaggregator.buildEarlyEndCategorizationResult(
      input.completionAnalysis,
      earlyEndOutcome,
    ),
  };

  if (input.completionByTimePeriod !== undefined) {
    section.byTimePeriod =
      reasonReaggregator.buildGroupedEarlyEndCategorization(
        input.completionByTimePeriod,
        earlyEndOutcome,
      );
  }

  if (input.completionByDayOfWeek !== undefined) {
    section.byDayOfWeek = reasonReaggregator.buildGroupedEarlyEndCategorization(
      input.completionByDayOfWeek,
      earlyEndOutcome,
    );
  }

  return section;
}
