/**
 * [Level 2 — 스코프 추출·그룹핑] 복원된 Focus Run(PomoFocusRun[])을 주간 범위·요일·시간대로 필터링/그룹핑한다.
 *
 * 모듈 전체에서의 위치:
 *   DbTimerSession[]
 *     ──▶ focus-run-normalizer.ts             (Level 1: 내부 병합 + < 1분 이어붙이기 → PomoFocusRun[])
 *     ──▶ [이 파일] focus-run-extractors.ts   (Level 2: run.startTime 기준 범위·요일·시간대 추출/그룹핑)
 *     ──▶ focus-run-analysis.ts               (Level 2: < 1분 제외 · 중앙값 · 3단계 추천 산출)
 *
 * 이 파일 내부의 호출 순서 및 위계 (Top-Down):
 *   호출 체인: `extractPomoFocusRunsInRange({ sessions, range })` [1회 복원 + 기간 자르기]
 *               ──▶ 그 리턴값(`PomoFocusRun[]`)을 `ByDayOfWeek` / `ByTimePeriod` / `groupBy*`에 재사용 전달
 *   1. 주간 범위 진입점: `extractPomoFocusRunsInRange`
 *        • 순서가 핵심: `toPomoFocusRuns()`로 세션 간 이어붙이기를 먼저 완료한 뒤 `run.startTime`으로 범위 필터
 *        • (일 23:40 + 월 00:10 연쇄가 주간 경계에 잘리지 않고 시작 주간에 단일 귀속되도록 보장)
 *   2. 단일 필터 & 그룹핑 (기존 `session-extractors.ts`와 동일 패턴, `run.startTime` KST 기준 — 경계 분할 없음):
 *        • `extractPomoFocusRunsByDayOfWeek` / `extractPomoFocusRunsByTimePeriod`
 *        • `groupPomoFocusRunsByTimePeriod` (`morning` / `afternoon` / `evening`)
 *        • `groupPomoFocusRunsByDayOfWeek` (`sun` ~ `sat`)
 *   3. 하단 방어 헬퍼: `isValidFocusRun` (`startTime`·`durationMs` 유한/양수 검증)
 */
import type {
  DayOfWeekKst,
  GroupedPomoFocusRuns,
  PomoFocusRun,
  ScopedSessionsInput,
  TimePeriodBucket,
} from '../types';
import * as kstTime from '../utils/kst-time';
import { toPomoFocusRuns } from './focus-run-normalizer';

/**
 * 전체 입력 세션에서 무중단 집중 구간(Focus Run)을 먼저 복원한 뒤,
 * run.startTime 기준으로 반열린 범위 [range.startMs, range.endMs)에 시작점이 속한 Run만 추출한다.
 * (세션 경계를 넘는 이어붙이기 연속성을 보존하기 위해 범위 필터링 전에 toPomoFocusRuns를 수행한다.)
 * [x]
 */
export function extractPomoFocusRunsInRange(
  input: ScopedSessionsInput,
): PomoFocusRun[] {
  if (input.range.endMs <= input.range.startMs) {
    return [];
  }

  return toPomoFocusRuns(input.sessions).filter(
    (run: PomoFocusRun): boolean =>
      isValidFocusRun(run) &&
      run.startTime >= input.range.startMs &&
      run.startTime < input.range.endMs,
  );
}

/**
 * run.startTime의 KST 요일 기준으로 특정 요일에 속하는 Focus Run만 추출한다.
 */
export function extractPomoFocusRunsByDayOfWeek(
  runs: PomoFocusRun[],
  dayOfWeek: DayOfWeekKst,
): PomoFocusRun[] {
  return runs.filter(
    (run: PomoFocusRun): boolean =>
      isValidFocusRun(run) && kstTime.getDayOfWeek(run.startTime) === dayOfWeek,
  );
}

/**
 * run.startTime의 KST 시간대 버킷 기준으로 특정 시간대에 속하는 Focus Run만 추출한다.
 * - 왜 extractPomoFocusRunsInRange를 재사용하지 않는가?
 *   1) extractPomoFocusRunsInRange는 단일 연속 구간 [startMs, endMs)(주간·일간 등) 전용이다.
 *   2) 반면 주간 morning/afternoon/evening은 7일 × 3구간 = 21개의 비연속 구간이라 range를 21번 만들어
 *      toPomoFocusRuns를 반복 호출하면 비효율적이다.
 *   3) 따라서 앞단에서 1회 복원·기간 필터링된 PomoFocusRun[]을 재사용해 각 Run의 KST 시각 버킷만 판별한다.
 */
export function extractPomoFocusRunsByTimePeriod(
  runs: PomoFocusRun[],
  period: TimePeriodBucket,
): PomoFocusRun[] {
  return runs.filter(
    (run: PomoFocusRun): boolean =>
      isValidFocusRun(run) &&
      kstTime.getTimePeriodBucket(run.startTime) === period,
  );
}

/**
 * Focus Run을 run.startTime의 KST 3구간(morning / afternoon / evening)으로 그룹핑한다.
 */
export function groupPomoFocusRunsByTimePeriod(
  runs: PomoFocusRun[],
): GroupedPomoFocusRuns<TimePeriodBucket> {
  const initial: GroupedPomoFocusRuns<TimePeriodBucket> = {
    morning: [],
    afternoon: [],
    evening: [],
  };

  return runs
    .filter(isValidFocusRun)
    .reduce(
      (
        acc: GroupedPomoFocusRuns<TimePeriodBucket>,
        run: PomoFocusRun,
      ): GroupedPomoFocusRuns<TimePeriodBucket> => {
        const period: TimePeriodBucket = kstTime.getTimePeriodBucket(
          run.startTime,
        );
        acc[period].push(run);
        return acc;
      },
      initial,
    );
}

/**
 * Focus Run을 run.startTime의 KST 7요일(sun ~ sat)로 그룹핑한다.
 */
export function groupPomoFocusRunsByDayOfWeek(
  runs: PomoFocusRun[],
): GroupedPomoFocusRuns<DayOfWeekKst> {
  const initial: GroupedPomoFocusRuns<DayOfWeekKst> = {
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  };

  return runs
    .filter(isValidFocusRun)
    .reduce(
      (
        acc: GroupedPomoFocusRuns<DayOfWeekKst>,
        run: PomoFocusRun,
      ): GroupedPomoFocusRuns<DayOfWeekKst> => {
        const day: DayOfWeekKst = kstTime.getDayOfWeek(run.startTime);
        acc[day].push(run);
        return acc;
      },
      initial,
    );
}

/**
 * startTime과 durationMs가 유한한 양수인 정상 Focus Run만 통과시키는 방어 필터
 * (외부 호출자가 잘못된 Run 객체를 직접 넘겼을 때 NaN/0ms 오염을 방지한다.)
 */
function isValidFocusRun(run: PomoFocusRun): boolean {
  return (
    Number.isFinite(run.startTime) &&
    Number.isFinite(run.durationMs) &&
    run.durationMs > 0
  );
}
