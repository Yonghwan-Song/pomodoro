/**
 * [Level 1 — 정규화기(Normalizer)] 원천 DB 세션(DbTimerSession[]) → 경계 정제된 시간 조각(PomoSessionSlice[])
 *
 * 왜 파일명이 `normalizer`인가?
 * - 여기서 "정규화(Normalize)"란, DB에 저장된 날것의 세션·세그먼트(break 혼재, 주간 범위 밖으로 삐져나온 구간,
 *   자정·정오·18시 경계를 걸친 긴 세그먼트, 레거시 segments: [] 세션, 공백/빈 사유 문자열)를
 *   하위 분석기가 경계 걱정 없이 바로 합산할 수 있는 "표준 원자 조각(PomoSessionSlice[])"으로 정제·변환한다는 뜻이다.
 * - Focus Run 레인의 `focus-run-normalizer.ts`(DB 세션 → PomoFocusRun[])와 대칭되는 Level 1 계층이다.
 *
 * 모듈 전체에서의 위치:
 *   DbTimerSession[]
 *     ──▶ [이 파일] slice-normalizer.ts  (Level 1: 평탄화 → 범위 클램핑 → KST 00/12/18 경계 분할)
 *     ──▶ slice-extractors.ts            (Level 2: 주간 범위·요일·시간대별 추출/그룹핑)
 *     ──▶ focus-efficiency.ts (지표 1) / pause-analysis.ts (지표 2A)
 *
 * 이 파일 내부의 논리적 구조 (Top-Down):
 *   1. `toPomoTimeSlices` (1단계 평탄화)
 *        └── `pomoSessionToTimeSlices`: `kind === 'pomo'` 세그먼트 평탄화 + 사유 정규화(`reasonUtils`) + 레거시 fallback
 *   2. `clampPomoSlicesToRange` (2단계 범위 자르기)
 *        └── 각 조각을 반열린 구간 `[range.startMs, range.endMs)`로 클램핑(메타데이터 보존)
 *   3. `splitPomoSlicesByDayAndTimePeriod` (3단계 KST 경계 분할)
 *        └── `splitPomoSliceByDayAndTimePeriod`: KST `00:00`/`12:00`/`18:00` 경계(`kstTime`)마다 분할
 */

import type {
  DbSessionSegment,
  DbTimerSession,
} from '../../report-payload.types';
import type { EpochTimeRange, PomoSessionSlice } from '../types';
import * as kstTime from '../utils/kst-time';
import * as reasonUtils from '../utils/reason-utils';

/**
 * 원천 DB 세션 배열에서 kind === 'pomo'인 세그먼트만 PomoTimeSlice[]로 평탄화한다.
 * [x]
 */
export function toPomoTimeSlices(
  sessions: DbTimerSession[],
): PomoSessionSlice[] {
  return (
    sessions
      .filter((session: DbTimerSession): boolean => session.kind === 'pomo')
      // NOTE: From here -> flatMap
      .flatMap((session: DbTimerSession): PomoSessionSlice[] =>
        pomoSessionToTimeSlices(session),
      )
  );
}

/**
 * 각 시간 조각을 반열린 범위 [range.startMs, range.endMs)로 클램핑(자르기)한다.
 * 즉, range안에 있는 부분 만큼만 도려낸다.
 * QQQ: slices는 분명히 아직 range에 의해 엄밀하게 잘려서 재조정 되기 전인데 (우리가 논의한 바로는 거의 week단위),
 * 왜 모든 slice에 대해 검사를 하는거야? 내가 수학 잘 못해서 이해가 안가는데,
 * 혹시 가장 작은 startTime과 가장 큰 endTime부터 좁혀와야하는거 아닌가? ... 내 말은 잘려나가는 것은 결국 만약 잘려나간다면,
 * 한개에서 두개정도일 듯 한데 왜 다 검사하지? 이미 우리는 순서대로 slices를 정렬할 수도 있지 않나? db에 애초에 order도 있을텐데 (nest-server/src/postgresql/schema.ts:L446)
 * ANSWER:
 * 1) 숨은 전제 제거: 앞/뒤 끝만 좁혀오면 "입력 정렬 + 구간 비중복"이 깨졌을 때 조용히 오답이 나지만, 전체 flatMap은 입력 순서와 무관하게 항상 정확하다.
 * 2) 성능 차이 없음: 원본을 보존하며 새 배열을 만드는 비용이 어차피 O(N)이고, 주간 수십~수백 건에서 min/max 비교 비용은 무시할 수준이다.
 * 3) 단순성: 앞/뒤 경계 포인터 분기보다 [max(start), min(end)] 교집합 정의를 그대로 쓰는 편이 엣지 케이스 버그가 적다.
 * [x]
 */
export function clampPomoSlicesToRange(
  slices: PomoSessionSlice[],
  range: EpochTimeRange,
): PomoSessionSlice[] {
  if (range.endMs <= range.startMs) {
    return [];
  }

  // .map()으로 null을 반환한 뒤 .filter()로 거르는 대신, flatMap에서 [] (제외) 또는 [조각] (유지)을 반환해 필터링과 변환을 한 번에 처리한다.
  return slices.flatMap((slice: PomoSessionSlice): PomoSessionSlice[] => {
    const clampedStart: number = Math.max(slice.startTime, range.startMs);
    const clampedEnd: number = Math.min(slice.endTime, range.endMs);
    const durationMs: number = clampedEnd - clampedStart;
    if (durationMs <= 0) {
      return [];
    }
    return [
      {
        ...slice,
        startTime: clampedStart,
        endTime: clampedEnd,
        durationMs,
      },
    ];
  });
}

/**
 * 각 시간 조각을 KST 00:00 / 12:00 / 18:00 경계에서 분할한다.
 * 분할된 조각은 정확히 1개의 KST 요일과 1개의 KST 시간대 버킷에 속한다.
 * [x]
 */
export function splitPomoSlicesByDayAndTimePeriod(
  slices: PomoSessionSlice[],
): PomoSessionSlice[] {
  return slices.flatMap((slice: PomoSessionSlice): PomoSessionSlice[] =>
    splitPomoSliceByDayAndTimePeriod(slice),
  );
}

// [x]
function pomoSessionToTimeSlices(session: DbTimerSession): PomoSessionSlice[] {
  if (session.segments.length > 0) {
    return session.segments
      .filter((segment: DbSessionSegment): boolean => segment.duration > 0)
      .map((segment: DbSessionSegment): PomoSessionSlice => ({
        sessionId: session.id,
        segmentId: segment.id,
        type: segment.type,
        startTime: segment.startTime,
        // DB에서는 endTime이 Generated Column(start_time + duration)이라 항상 같지만,
        // 테스트처럼 DB를 거치지 않는 가짜 객체에서는 duration만 수정해 endTime과 어긋날 수 있어 직접 계산한다.
        endTime: segment.startTime + segment.duration,
        durationMs: segment.duration,
        reason:
          segment.type === 'pause'
            ? reasonUtils.normalizeReason(segment.reason)
            : null,
        categoryName: segment.categoryName ?? null,
        taskId: segment.taskId ?? null,
        taskContent: segment.taskContent ?? null,
      }));
  }

  // 레거시 방어 경로: segments가 비어 있는 과거 pomo 세션도 후보 B(timeCountedDown + totalPauseLength) 합계를 보존한다.
  const fallbackSlices: PomoSessionSlice[] = [];
  if (session.timeCountedDown > 0) {
    fallbackSlices.push({
      sessionId: session.id,
      segmentId: null,
      type: 'focus',
      startTime: session.startTime,
      endTime: session.startTime + session.timeCountedDown,
      durationMs: session.timeCountedDown,
      reason: null,
      categoryName: null,
      taskId: null,
      taskContent: null,
    });
  }
  const pauseStart: number =
    session.startTime + Math.max(session.timeCountedDown, 0);
  if (session.totalPauseLength > 0) {
    fallbackSlices.push({
      sessionId: session.id,
      segmentId: null,
      type: 'pause',
      startTime: pauseStart,
      endTime: pauseStart + session.totalPauseLength,
      durationMs: session.totalPauseLength,
      reason: null,
      categoryName: null,
      taskId: null,
      taskContent: null,
    });
  }
  return fallbackSlices;
}

/**
 * 단일 시간 조각을 KST 경계(00:00, 12:00, 18:00)마다 왼쪽에서 오른쪽으로 잘라 나눈다.
 * 예: 11:30~18:20 조각 → [11:30, 12:00), [12:00, 18:00), [18:00, 18:20) 3조각
 * [x]
 */
function splitPomoSliceByDayAndTimePeriod(
  slice: PomoSessionSlice,
): PomoSessionSlice[] {
  if (
    !Number.isFinite(slice.startTime) ||
    !Number.isFinite(slice.endTime) ||
    slice.endTime <= slice.startTime
  ) {
    return [];
  }

  const result: PomoSessionSlice[] = [];
  // cursor: 아직 자르지 않고 남아 있는 구간의 시작 시각 (가위 위치)
  let cursor: number = slice.startTime;

  // NOTE: 예를 들어 11:30 ~ 18:20 조각이 있다고 하면, 총 3개의 조각으로 분할된다.
  while (cursor < slice.endTime) {
    const nextBoundaryMs: number =
      kstTime.getNextDayOrTimePeriodStartMs(cursor);
    // 조각의 끝과 다음 경계선 중 더 먼저 오는 시각까지만 이번 토막으로 자른다.
    const chunkEnd: number = Math.min(slice.endTime, nextBoundaryMs);
    result.push({
      ...slice,
      startTime: cursor,
      endTime: chunkEnd,
      durationMs: chunkEnd - cursor,
    });
    // 방금 자른 끝 지점으로 가위(cursor)를 이동해 남은 구간을 이어서 처리한다.
    cursor = chunkEnd;
  }

  return result;
}
