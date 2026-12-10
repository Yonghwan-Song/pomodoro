import type { DayOfWeekKst, TimePeriodBucket } from '../types';

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

const DAY_OF_WEEK_KEYS: readonly DayOfWeekKst[] = [
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
];

export function getDayOfWeek(epochMs: number): DayOfWeekKst {
  return DAY_OF_WEEK_KEYS[new Date(epochMs + KST_OFFSET_MS).getUTCDay()];
}

// TODO: 나중에 사용자가 자기 자신만의 고유 리듬에 따라서 이 bucket의 경계를 설정할 수 있게 하기.
export function getTimePeriodBucket(epochMs: number): TimePeriodBucket {
  const hour: number = getHour(epochMs);
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

/**
 * 주어진 시각 이후 가장 빠른 KST 경계 시각(12:00, 18:00, 다음날 00:00)을 epoch ms로 반환한다.
 */
export function getNextDayOrTimePeriodStartMs(epochMs: number): number {
  const kstDate: Date = new Date(epochMs + KST_OFFSET_MS);
  const year: number = kstDate.getUTCFullYear();
  const month: number = kstDate.getUTCMonth();
  const day: number = kstDate.getUTCDate();
  const hour: number = kstDate.getUTCHours();

  if (hour < 12) {
    return Date.UTC(year, month, day, 12, 0, 0, 0) - KST_OFFSET_MS;
  }
  if (hour < 18) {
    return Date.UTC(year, month, day, 18, 0, 0, 0) - KST_OFFSET_MS;
  }
  return Date.UTC(year, month, day + 1, 0, 0, 0, 0) - KST_OFFSET_MS;
}

function getHour(epochMs: number): number {
  return new Date(epochMs + KST_OFFSET_MS).getUTCHours();
}
