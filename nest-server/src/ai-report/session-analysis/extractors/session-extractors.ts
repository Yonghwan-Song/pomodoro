import type { DbTimerSession } from '../../report-payload.types';
import type {
  DayOfWeekKst,
  GroupedPomoSessions,
  ScopedSessionsInput,
  TimePeriodBucket,
} from '../types';
import * as kstTime from '../utils/kst-time';

/**
 * session.startTime 기준으로 반열린 범위 [range.startMs, range.endMs)에 속하는 pomo 세션만 추출한다.
 */
export function extractPomoSessionsInRange(
  input: ScopedSessionsInput,
): DbTimerSession[] {
  if (input.range.endMs <= input.range.startMs) {
    return [];
  }

  return input.sessions.filter(
    (session: DbTimerSession): boolean =>
      isValidPomoSession(session) &&
      session.startTime >= input.range.startMs &&
      session.startTime < input.range.endMs,
  );
}

/**
 * session.startTime의 KST 요일 기준으로 특정 요일 pomo 세션만 추출한다.
 */
export function extractPomoSessionsByDayOfWeek(
  sessions: DbTimerSession[],
  dayOfWeek: DayOfWeekKst,
): DbTimerSession[] {
  return sessions.filter(
    (session: DbTimerSession): boolean =>
      isValidPomoSession(session) &&
      kstTime.getDayOfWeek(session.startTime) === dayOfWeek,
  );
}

/**
 * session.startTime의 KST 시간대 버킷 기준으로 특정 시간대 pomo 세션만 추출한다.
 */
export function extractPomoSessionsByTimePeriod(
  sessions: DbTimerSession[],
  period: TimePeriodBucket,
): DbTimerSession[] {
  return sessions.filter(
    (session: DbTimerSession): boolean =>
      isValidPomoSession(session) &&
      kstTime.getTimePeriodBucket(session.startTime) === period,
  );
}

/**
 * pomo 세션을 session.startTime의 KST 3구간(morning / afternoon / evening)으로 그룹핑한다.
 */
export function groupPomoSessionsByTimePeriod(
  sessions: DbTimerSession[],
): GroupedPomoSessions<TimePeriodBucket> {
  const initial: GroupedPomoSessions<TimePeriodBucket> = {
    morning: [],
    afternoon: [],
    evening: [],
  };

  return sessions
    .filter((session: DbTimerSession): boolean => isValidPomoSession(session))
    .reduce(
      (
        acc: GroupedPomoSessions<TimePeriodBucket>,
        session: DbTimerSession,
      ): GroupedPomoSessions<TimePeriodBucket> => {
        const period: TimePeriodBucket = kstTime.getTimePeriodBucket(
          session.startTime,
        );
        acc[period].push(session);
        return acc;
      },
      initial,
    );
}

/**
 * pomo 세션을 session.startTime의 KST 7요일(sun ~ sat)로 그룹핑한다.
 */
export function groupPomoSessionsByDayOfWeek(
  sessions: DbTimerSession[],
): GroupedPomoSessions<DayOfWeekKst> {
  const initial: GroupedPomoSessions<DayOfWeekKst> = {
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  };

  return sessions
    .filter((session: DbTimerSession): boolean => isValidPomoSession(session))
    .reduce(
      (
        acc: GroupedPomoSessions<DayOfWeekKst>,
        session: DbTimerSession,
      ): GroupedPomoSessions<DayOfWeekKst> => {
        const day: DayOfWeekKst = kstTime.getDayOfWeek(session.startTime);
        acc[day].push(session);
        return acc;
      },
      initial,
    );
}

function isValidPomoSession(session: DbTimerSession): boolean {
  return session.kind === 'pomo' && Number.isFinite(session.startTime);
}
