/**
 * [역할 / 계층]
 * - 2단계 사유 카테고리화의 "고유 원문 수집 레이어" (100% 순수 TS, LLM/I/O 없음).
 * - 주간 전체집합(`total`) 분석 결과에서 `null`/공백을 제외한 고유 사유 문자열만 뽑아 LLM 호출 입력을 최소화한다.
 * - 시간대별·요일별 그룹 데이터는 `total`의 분할(부분집합)이므로 별도 평탄화 없이 `total` 단독에서만 수집한다.
 *
 * [호출 구도 & 함수 계층]
 * categorizeWeeklyReasons()  (categorize-reasons.ts)
 *   ├─▶ collectUniquePauseReasons(total)     → string[] (첫 등장 순 중복 제거)
 *   │     └─▶ addNonNullReasons({ targetSet, reasonStats: total.pauseReasonStats })           [내부 헬퍼]
 *   └─▶ collectUniqueEarlyEndReasons(total)  → string[] (genuineEarlyEnd 기준 첫 등장 순 중복 제거)
 *         └─▶ addNonNullReasons({ targetSet, reasonStats: total.genuineEarlyEndReasonStats }) [내부 헬퍼]
 */
import type { EarlyEndReasonStat, PauseReasonStat } from '../session-analysis';
import type { EarlyEndReasonSource, PauseReasonSource } from './types';

/**
 * 주간 전체(`total`) 일시정지 사유 소스에서 미기입(`null`)·공백을 제외한
 * 고유 원문 사유 목록을 결정적 순서(첫 등장 순)로 추출한다.
 * - 그룹별 맵(`byTimePeriod`, `byDayOfWeek`)은 `total`의 분할(부분집합)이므로 별도 순회하지 않는다.
 */
export function collectUniquePauseReasons(source: PauseReasonSource): string[] {
  const uniqueReasons: Set<string> = new Set<string>();
  addNonNullReasons({
    targetSet: uniqueReasons,
    reasonStats: source.pauseReasonStats,
  });
  return Array.from(uniqueReasons);
}

/**
 * 주간 전체(`total`) 진짜(계획 미달) 조기종료 사유 소스(`genuineEarlyEndReasonStats`)에서
 * 미기입(`null`)·공백을 제외한 고유 원문 사유 목록을 결정적 순서(첫 등장 순)로 추출한다.
 * - 그룹별 맵(`byTimePeriod`, `byDayOfWeek`)은 `total`의 분할(부분집합)이므로 별도 순회하지 않는다.
 */
export function collectUniqueEarlyEndReasons(
  source: EarlyEndReasonSource,
): string[] {
  const uniqueReasons: Set<string> = new Set<string>();
  addNonNullReasons({
    targetSet: uniqueReasons,
    reasonStats: source.genuineEarlyEndReasonStats,
  });
  return Array.from(uniqueReasons);
}

interface AddNonNullReasonsParams {
  targetSet: Set<string>;
  reasonStats: readonly PauseReasonStat[] | readonly EarlyEndReasonStat[];
}

/**
 * 사유 통계 배열에서 공백/미기입(`null`)을 제외한 정규화 사유만 집합에 추가한다.
 */
function addNonNullReasons({
  targetSet,
  reasonStats,
}: AddNonNullReasonsParams): void {
  for (const reasonStat of reasonStats) {
    if (reasonStat.reason !== null) {
      const trimmed: string = reasonStat.reason.trim();
      if (trimmed.length > 0) {
        targetSet.add(trimmed);
      }
    }
  }
}
