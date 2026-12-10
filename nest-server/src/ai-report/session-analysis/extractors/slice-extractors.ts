import type {
  DayOfWeekKst,
  GroupedPomoSlices,
  PomoSessionSlice,
  ScopedSessionsInput,
  TimePeriodBucket,
} from '../types';
import * as kstTime from '../utils/kst-time';
import {
  clampPomoSlicesToRange,
  splitPomoSlicesByDayAndTimePeriod,
  toPomoTimeSlices,
} from './slice-normalizer';

/**
 * 주어진 조회 범위(range)로 가져온 세션들에서 pomo 시간 조각을 추출한다.
 * (세그먼트 평탄화 → range 경계 클램핑 → KST 00:00/12:00/18:00 경계 분할)
 * [x]
 */
export function extractPomoSlicesInRange(
  input: ScopedSessionsInput,
): PomoSessionSlice[] {
  const pomoSlices: PomoSessionSlice[] = toPomoTimeSlices(input.sessions);
  const clampedSlices: PomoSessionSlice[] = clampPomoSlicesToRange(
    pomoSlices,
    input.range,
  );
  return splitPomoSlicesByDayAndTimePeriod(clampedSlices);
}

/**
 * 특정 KST 요일에 해당하는 시간 조각만 추출한다.
 * [x]
 */
export function extractPomoSlicesByDayOfWeek(
  slices: PomoSessionSlice[],
  dayOfWeek: DayOfWeekKst,
): PomoSessionSlice[] {
  return splitPomoSlicesByDayAndTimePeriod(slices).filter(
    (slice: PomoSessionSlice): boolean =>
      kstTime.getDayOfWeek(slice.startTime) === dayOfWeek,
  );
}

/**
 * 특정 KST 시간대 버킷(morning / afternoon / evening)에 해당하는 시간 조각만 추출한다.
 * [x]
 */
export function extractPomoSlicesByTimePeriod(
  slices: PomoSessionSlice[],
  period: TimePeriodBucket,
): PomoSessionSlice[] {
  return splitPomoSlicesByDayAndTimePeriod(slices).filter(
    (slice: PomoSessionSlice): boolean =>
      kstTime.getTimePeriodBucket(slice.startTime) === period,
  );
}

/**
 * 시간 조각을 KST 3구간(morning / afternoon / evening)으로 분할 그룹핑한다.
 * [x]
 */
export function groupPomoSlicesByTimePeriod(
  slices: PomoSessionSlice[],
): GroupedPomoSlices<TimePeriodBucket> {
  const initial: GroupedPomoSlices<TimePeriodBucket> = {
    morning: [],
    afternoon: [],
    evening: [],
  };

  return splitPomoSlicesByDayAndTimePeriod(slices).reduce(
    (
      acc: GroupedPomoSlices<TimePeriodBucket>,
      slice: PomoSessionSlice,
    ): GroupedPomoSlices<TimePeriodBucket> => {
      const period: TimePeriodBucket = kstTime.getTimePeriodBucket(
        slice.startTime,
      );
      acc[period].push(slice);
      return acc;
    },
    initial,
  );
}

/**
 * 시간 조각을 KST 7요일(sun ~ sat)로 분할 그룹핑한다.
 * [x]
 */
export function groupPomoSlicesByDayOfWeek(
  slices: PomoSessionSlice[],
): GroupedPomoSlices<DayOfWeekKst> {
  const initial: GroupedPomoSlices<DayOfWeekKst> = {
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  };

  return splitPomoSlicesByDayAndTimePeriod(slices).reduce(
    (
      acc: GroupedPomoSlices<DayOfWeekKst>,
      slice: PomoSessionSlice,
    ): GroupedPomoSlices<DayOfWeekKst> => {
      const day: DayOfWeekKst = kstTime.getDayOfWeek(slice.startTime);
      acc[day].push(slice);
      return acc;
    },
    initial,
  );
}
