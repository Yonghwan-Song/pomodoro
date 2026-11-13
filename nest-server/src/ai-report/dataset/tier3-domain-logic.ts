/**
 * ============================================================================
 * [Tier 3: Domain Normalizers & Analyzers]
 * 세션 데이터 유효성 검증, 구간 쪼개기/병합, 버킷 배분, 기간 간 요인 분해 도메인 로직
 * ============================================================================
 */

import {
  RawSession,
  Activity,
  Interval,
  ReportSession,
  Bucket,
  PeriodOverviewMetrics,
  EdaPeriod,
  CategoryChangeItem,
  ChangeDecompositionResult,
  KST,
  DAY,
  TIME_SLOTS,
} from './types';

import {
  localDate,
  slotOf,
  seconds,
  ratio,
  median,
  uniquePush,
} from './tier4-utilities';

// ----------------------------------------------------------------------------
// 1. 도메인 임계치 상수 및 내부 인터페이스
// ----------------------------------------------------------------------------

export const PLAN_BAND_SHORT_MS = 25 * 60_000;
export const PLAN_BAND_STANDARD_MS = 50 * 60_000;
export const DISAGREEMENT_THRESHOLD_MS = 1000;

/**
 * [활동 레지스트리 (Activity Registry) 인터페이스]
 * • activities: 발급된 식별자('a1', 'a2'...)를 키로 하고, 실제 고유 활동 메타데이터(카테고리/태스크)를 값으로 보관하는 전체 등록 장부
 * • register: 개별 세그먼트를 전달받아, 중복 여부를 판별한 뒤 번호표('a1', 'a2'...)를 반환하는 등록 함수
 */
export interface ActivityRegistry {
  activities: Record<string, Activity>;
  register: (seg: RawSession['segments'][number]) => string;
}

export interface ProcessedSessionResult {
  session: ReportSession;
  full: Interval[];
  clipped: Interval[];
  updatedLastSessionEnd: number;
  clippedFocusMs: number;
  clippedPauseMs: number;
  clippedUnrecordedMs: number;
}

export interface PeriodOverviewResult {
  workSessionsCount: number;
  metrics: PeriodOverviewMetrics;
}

export interface NormalizedSessionResult {
  intervals: Interval[];
  flags: string[];
  valid: boolean;
}

// ----------------------------------------------------------------------------
// 2. 도메인 정규화 및 분석 함수들
// ----------------------------------------------------------------------------

/**
 * [활동(Activity) 레지스트리 및 식별자(a1, a2..) 발급 팩토리]
 *
 * • 역할:
 *   세그먼트마다 반복 등장하는 동일한 카테고리/태스크 텍스트를 단일 보관소에 등록(Interning)하고,
 *   각 세그먼트에는 가벼운 번호표('a1', 'a2'...)만 부여하도록 관리하는 클로저(Closure) 함수입니다.
 *
 * • 왜 필요한가:
 *   1. 메모리/토큰 절약: 수십 개의 세그먼트가 똑같은 '개발', '로그인 버그 수정' 긴 텍스트 객체를
 *      중복 소유하지 않고, 'a1'이라는 참조 키만 갖게 하여 JSON 페이로드 크기를 대폭 줄입니다.
 *   2. 작업 전환 감지: segA.activityRef !== segB.activityRef 만으로 작업 변경을 즉시 O(1)에 판별합니다.
 *
 * • 반환 구조:
 *   - activities: 이번 주 동안 등록된 모든 고유 활동 사전 { "a1": Activity, "a2": Activity, ... }
 *   - register(seg): 세그먼트를 받아 장부에 등록하고 해당 번호표('a1', 'a2'..)를 반환하는 함수
 */
export function createActivityRegistry(): ActivityRegistry {
  // 최종적으로 리포트 최상단(PeriodDataset.activities)에 담길 고유 활동 사전
  const activities: Record<string, Activity> = Object.create(null);

  // 이미 등록된 활동인지 JSON 문자열을 통해 O(1)로 빠르게 역조회하기 위한 임시 캐시 맵
  // Key: JSON.stringify(Activity), Value: 발급된 식별자 ('a1', 'a2'...)
  const activityKeys = new Map<string, string>();

  /**
   * 세그먼트의 카테고리/태스크 정보를 장부에 등록하고 번호표('a1', 'a2'..)를 발급하는 함수
   */
  const register = (seg: RawSession['segments'][number]): string => {
    // 1. 세그먼트에서 등록 대상이 되는 핵심 활동 메타데이터만 추출
    const value: Activity = {
      categoryId: seg.categoryId ?? null,
      categoryName: seg.categoryName,
      taskId: seg.taskId,
      taskContent: seg.taskContent,
    };

    // 2. 내용 동등성(Equality) 비교를 위해 직렬화
    const key = JSON.stringify(value);

    // 3. 장부에 처음 들어온 활동인 경우: 새로운 번호표 발급 및 장부 등록
    if (!activityKeys.has(key)) {
      const ref = `a${activityKeys.size + 1}`; // 순서대로 a1, a2, a3... 생성
      activityKeys.set(key, ref);
      activities[ref] = value; // 최종 장부에 등록
    }

    // 4. 발급된 (또는 이미 존재하던) 번호표 반환 (예: "a1")
    return activityKeys.get(key)!;
  };

  return { activities, register };
}

/**
 * 사용자의 계획 시간(ms)을 표준 분석 구간('under25min' | '25to50min' | 'over50min' | 'unknown')으로 분류합니다.
 */
export function classifyPlanDurationBand(
  plannedDurationMs: number | null,
): string {
  if (plannedDurationMs === null) return 'unknown';
  if (plannedDurationMs < PLAN_BAND_SHORT_MS) return 'under25min';
  if (plannedDurationMs <= PLAN_BAND_STANDARD_MS) return '25to50min';
  return 'over50min';
}

/**
 * 단일 원본 세션을 검증하고, 기간 경계 클리핑, 무결성 불일치 확인 및 ReportSession 관측 모델로 가공합니다.
 */
export function processReportSession(
  raw: RawSession,
  start: number,
  end: number,
  lastSessionEnd: number,
  registerActivity: (seg: RawSession['segments'][number]) => string,
): ProcessedSessionResult {
  const ref = raw.id;
  const normalized = normalize(raw, registerActivity);

  // 이전 세션 종료 시각보다 먼저 시작된 경우 겹침 플래그 부여 및 무효화
  if (raw.startTime < lastSessionEnd) {
    normalized.flags.push('overlapping-sessions');
    normalized.valid = false;
    normalized.intervals = [
      {
        start: raw.startTime,
        end: raw.endTime,
        state: 'unrecorded',
        activityRef: null,
        reason: null,
      },
    ];
  }
  const updatedLastSessionEnd = Math.max(lastSessionEnd, raw.endTime);

  const full = normalized.intervals;
  const clipped = full
    .map((i) => ({
      ...i,
      start: Math.max(i.start, start),
      end: Math.min(i.end, end),
    }))
    .filter((i) => i.end > i.start);

  // 인접한 동일 상태 구간 압축
  const compact: Interval[] = [];
  for (const i of clipped) {
    const last = compact[compact.length - 1];
    if (
      last &&
      last.end === i.start &&
      last.state === i.state &&
      last.activityRef === i.activityRef &&
      last.reason === i.reason
    )
      last.end = i.end;
    else compact.push({ ...i });
  }

  const duration = (xs: Interval[], state: Interval['state']): number =>
    xs
      .filter((i) => i.state === state)
      .reduce((sum, i) => sum + i.end - i.start, 0);

  const fullFocus = duration(full, 'focus'),
    fullPause = duration(full, 'pause');
  const delta = normalized.valid ? raw.timeCountedDown - fullFocus : null;
  const pauseDelta = normalized.valid
    ? raw.totalPauseLength - fullPause
    : null;

  if (delta !== null && Math.abs(delta) > DISAGREEMENT_THRESHOLD_MS)
    normalized.flags.push('countdown-disagreement');
  if (pauseDelta !== null && Math.abs(pauseDelta) > DISAGREEMENT_THRESHOLD_MS)
    normalized.flags.push('pause-disagreement');

  const inPeriod = raw.startTime >= start;

  const session: ReportSession = {
    ref,
    startedAt: new Date(raw.startTime).toISOString(),
    endedAt: new Date(raw.endTime).toISOString(),
    kind: raw.kind,
    startedInPeriod: inPeriod,
    boundaryClipped: raw.startTime < start || raw.endTime > end,
    provenance: 'unknown',
    plannedSeconds:
      raw.plannedDuration === null ? null : seconds(raw.plannedDuration),
    netAdjustmentSeconds:
      raw.editedDuration === null ? null : seconds(raw.editedDuration),
    targetSeconds:
      raw.plannedDuration === null || raw.editedDuration === null
        ? null
        : seconds(raw.plannedDuration + raw.editedDuration),
    recordedCountdownSeconds: seconds(raw.timeCountedDown),
    earlyEnded: raw.isEarlyEnded,
    earlyEndReason: raw.earlyEndReason,
    recordedFocusSeconds: normalized.valid
      ? seconds(duration(clipped, 'focus'))
      : null,
    recordedPauseSeconds: normalized.valid
      ? seconds(duration(clipped, 'pause'))
      : null,
    fullRecordedFocusSeconds: normalized.valid ? seconds(fullFocus) : null,
    fullUnrecordedSeconds: seconds(duration(full, 'unrecorded')),
    unaccountedSeconds: seconds(duration(clipped, 'unrecorded')),
    countdownMinusSegmentFocusSeconds: delta === null ? null : seconds(delta),
    parentPauseMinusSegmentPauseSeconds:
      pauseDelta === null ? null : seconds(pauseDelta),
    timeline: compact.map((i) => ({
      offsetSeconds: seconds(i.start - raw.startTime),
      durationSeconds: seconds(i.end - i.start),
      state: i.state,
      activityRef: i.activityRef,
      reason: i.reason,
    })),
    qualityFlags: normalized.flags,
  };

  return {
    session,
    full,
    clipped,
    updatedLastSessionEnd,
    clippedFocusMs: duration(clipped, 'focus'),
    clippedPauseMs: duration(clipped, 'pause'),
    clippedUnrecordedMs: duration(clipped, 'unrecorded'),
  };
}

/**
 * 클리핑된 구간들을 요일, 시간대(TIME_SLOTS), 활동/카테고리 버킷에 분배하고 태스크 전환 횟수를 계산합니다.
 */
export function allocateClippedIntervals(
  clipped: Interval[],
  ref: string,
  ctx: {
    days: Record<string, Bucket>;
    slots: Record<string, Bucket>;
    activityStats: Record<string, Bucket>;
    categories: Map<
      string,
      Bucket & { name: string | null; categoryId: string | null }
    >;
    activities: Record<string, Activity>;
  },
): number {
  let taskSwitches = 0;
  let previousTask: string | null | undefined;

  for (const interval of clipped) {
    if (interval.state === 'unrecorded') {
      previousTask = undefined;
      continue;
    }
    if (interval.state === 'focus') {
      const task = ctx.activities[interval.activityRef!].taskId;
      if (previousTask && task && previousTask !== task) {
        taskSwitches++;
        ctx.days[localDate(interval.start)].taskSwitches++;
        ctx.slots[slotOf(interval.start)].taskSwitches++;
      }
      previousTask = task;
    }
    for (const piece of splitInterval(interval)) {
      const date = localDate(piece.start),
        slot = slotOf(piece.start),
        amount = seconds(piece.end - piece.start);
      for (const b of [ctx.days[date], ctx.slots[slot]]) {
        uniquePush(b.sessionRefs, ref);
        uniquePush(b.dates, date);
        if (piece.state === 'focus') {
          b.focusSeconds += amount;
          b.activitySeconds[piece.activityRef!] =
            (b.activitySeconds[piece.activityRef!] ?? 0) + amount;
          const first = new Date(piece.start).toISOString(),
            last = new Date(piece.end).toISOString();
          if (!b.firstRecordedAt || first < b.firstRecordedAt)
            b.firstRecordedAt = first;
          if (!b.lastRecordedAt || last > b.lastRecordedAt)
            b.lastRecordedAt = last;
        } else b.pauseSeconds += amount;
      }
      if (piece.state === 'focus') {
        const a = ctx.activities[piece.activityRef!];
        const stat = (ctx.activityStats[piece.activityRef!] ??= {
          focusSeconds: 0,
          pauseSeconds: 0,
          startedSessions: 0,
          earlyEndedSessions: 0,
          sessionRefs: [],
          dates: [],
          pauseEpisodes: 0,
          taskSwitches: 0,
          focusRunsSeconds: [],
          activitySeconds: Object.create(null),
          firstRecordedAt: null,
          lastRecordedAt: null,
        });
        stat.focusSeconds += amount;
        uniquePush(stat.sessionRefs, ref);
        uniquePush(stat.dates, date);
        const key = JSON.stringify([a.categoryId, a.categoryName]);
        if (!ctx.categories.has(key))
          ctx.categories.set(key, {
            focusSeconds: 0,
            pauseSeconds: 0,
            startedSessions: 0,
            earlyEndedSessions: 0,
            sessionRefs: [],
            dates: [],
            pauseEpisodes: 0,
            taskSwitches: 0,
            focusRunsSeconds: [],
            activitySeconds: Object.create(null),
            firstRecordedAt: null,
            lastRecordedAt: null,
            name: a.categoryName,
            categoryId: a.categoryId,
          });
        const cat = ctx.categories.get(key)!;
        cat.focusSeconds += amount;
        uniquePush(cat.sessionRefs, ref);
        uniquePush(cat.dates, date);
      }
    }
  }

  return taskSwitches;
}

/**
 * 연속 몰입 런(Run) 및 일시정지 에피소드를 분석하고 EDA 표본을 수집합니다.
 */
export function collectEpisodeRunsAndReasons(
  full: Interval[],
  ref: string,
  start: number,
  end: number,
  ctx: {
    days: Record<string, Bucket>;
    slots: Record<string, Bucket>;
    pauseLengths: number[];
    focusLengths: number[];
    taskLengths: number[];
    episodeSamples: {
      sessionRef: string;
      state: 'focus' | 'pause';
      startedAt: string;
      durationSeconds: number;
    }[];
    options: { includeEdaSamples?: boolean };
  },
): number {
  let boundaryExcluded = 0;

  for (const run of runs(full)) {
    if (
      ctx.options.includeEdaSamples &&
      run.state !== 'unrecorded' &&
      run.start < end &&
      run.end > start
    ) {
      if (run.start < start || run.end > end) boundaryExcluded++;
      else
        ctx.episodeSamples.push({
          sessionRef: ref,
          state: run.state,
          startedAt: new Date(run.start).toISOString(),
          durationSeconds: seconds(run.end - run.start),
        });
    }
    if (run.start < start || run.end > end || run.state === 'unrecorded')
      continue;
    const length = seconds(run.end - run.start);
    if (run.state === 'pause') {
      ctx.pauseLengths.push(length);
      ctx.days[localDate(run.start)].pauseEpisodes++;
      ctx.slots[slotOf(run.start)].pauseEpisodes++;
    } else {
      ctx.focusLengths.push(length);
      ctx.days[localDate(run.start)].focusRunsSeconds.push(length);
      ctx.slots[slotOf(run.start)].focusRunsSeconds.push(length);
    }
  }

  for (const run of runs(full, true))
    if (run.state === 'focus' && run.start >= start && run.end <= end)
      ctx.taskLengths.push(seconds(run.end - run.start));

  return boundaryExcluded;
}

/**
 * 단일 기간의 전체 통계 및 세션 성과 지표(Overview)를 집계합니다.
 */
export function buildPeriodOverview(params: {
  sessions: ReportSession[];
  days: Record<string, Bucket>;
  focusMs: number;
  pauseMs: number;
  breakMs: number;
  started: number;
  earlyEnded: number;
  validStarted: number;
  paused: number;
  pausedFinished: number;
  uninterrupted: number;
  taskSwitches: number;
  pauseLengths: number[];
  focusLengths: number[];
  taskLengths: number[];
}): PeriodOverviewResult {
  const pomo = params.sessions.filter((s) => s.kind === 'pomo');
  const startedWorkSessions = pomo.filter((s) => s.startedInPeriod);
  const unavailableWorkSessions = startedWorkSessions.filter(
    (s) => s.fullRecordedFocusSeconds === null || s.fullUnrecordedSeconds > 0,
  );
  // 결측치 발생 시 0으로 대체하지 않고 null로 처리하여 LLM 왜곡 방지
  const startedTotal = unavailableWorkSessions.length
    ? null
    : startedWorkSessions.reduce(
      (sum, s) => sum + s.fullRecordedFocusSeconds!,
      0,
    );

  return {
    workSessionsCount: pomo.length,
    metrics: {
      startedSessions: params.started,
      overlappingWorkSessions: pomo.length,
      recordedFocusSeconds: seconds(params.focusMs),
      recordedPauseSeconds: seconds(params.pauseMs),
      recordedBreakSeconds: seconds(params.breakMs),
      activeDays: Object.values(params.days).filter((d) => d.focusSeconds > 0)
        .length,
      earlyEndRate: ratio(params.earlyEnded, params.started),
      startedSessionWork: {
        sessionCount: startedWorkSessions.length,
        unavailableSessionCount: unavailableWorkSessions.length,
        totalFocusSeconds: startedTotal,
        meanFocusSeconds:
          startedTotal !== null && startedWorkSessions.length
            ? startedTotal / startedWorkSessions.length
            : null,
        sessionRefs: startedWorkSessions.map((s) => s.ref),
        unavailableSessionRefs: unavailableWorkSessions.map((s) => s.ref),
      },
      taskSwitches: params.taskSwitches,
      completeTimelineStartedSessions: params.validStarted,
      uninterruptedNotEarlyEnded: ratio(
        params.uninterrupted,
        params.validStarted,
      ),
      pausedNotEarlyEnded: ratio(params.pausedFinished, params.paused),
      pauseEpisodes: params.pauseLengths.length,
      pauseEpisodesUnder10s: params.pauseLengths.filter((x) => x < 10).length,
      pauseEpisodesOver1h: params.pauseLengths.filter((x) => x > 3600).length,
      medianPauseSeconds: median(params.pauseLengths),
      longestPauseSeconds: params.pauseLengths.length
        ? Math.max(...params.pauseLengths)
        : null,
      medianFocusRunSeconds: median(params.focusLengths),
      longestFocusRunSeconds: params.focusLengths.length
        ? Math.max(...params.focusLengths)
        : null,
      medianSameActivityRunSeconds: median(params.taskLengths),
    },
  };
}

/**
 * DB의 원본 세션(RawSession)을 연속된 상태 구간(Interval[])으로 검증 및 정규화합니다.
 */
export function normalize(
  raw: RawSession,
  activity: (seg: RawSession['segments'][number]) => string,
): NormalizedSessionResult {
  const flags: string[] = [];
  if (
    !Number.isFinite(raw.startTime) ||
    !Number.isFinite(raw.endTime) ||
    raw.endTime < raw.startTime
  ) {
    return {
      intervals: [] as Interval[],
      flags: ['invalid-session-range'],
      valid: false,
    };
  }
  const sorted = [...raw.segments].sort(
    (a, b) => a.startTime - b.startTime || a.sequenceOrder - b.sequenceOrder,
  );
  if (!sorted.length) flags.push('missing-segments');
  let cursor = raw.startTime;
  const intervals: Interval[] = [];
  for (const seg of sorted) {
    const end = seg.startTime + seg.duration;
    if (
      !Number.isFinite(seg.startTime) ||
      !Number.isFinite(seg.duration) ||
      seg.duration < 0 ||
      seg.startTime < raw.startTime ||
      end > raw.endTime
    ) {
      flags.push('invalid-segment-range');
      continue;
    }
    if (!seg.duration) continue;
    if (seg.startTime < cursor) {
      flags.push('overlapping-segments');
      continue;
    }
    if (seg.startTime > cursor)
      intervals.push({
        start: cursor,
        end: seg.startTime,
        state: 'unrecorded',
        activityRef: null,
        reason: null,
      });
    intervals.push({
      start: seg.startTime,
      end,
      state: seg.type,
      activityRef: activity(seg),
      reason: seg.type === 'pause' ? seg.reason?.trim() || null : null,
    });
    cursor = end;
  }
  if (cursor < raw.endTime)
    intervals.push({
      start: cursor,
      end: raw.endTime,
      state: 'unrecorded',
      activityRef: null,
      reason: null,
    });
  if (intervals.some((x) => x.state === 'unrecorded'))
    flags.push('unrecorded-time');
  const valid = !flags.some((x) =>
    [
      'invalid-segment-range',
      'overlapping-segments',
      'missing-segments',
    ].includes(x),
  );
  // Keep corrupt data out of aggregates, without pretending gaps were observed focus/pause.
  return {
    intervals: valid
      ? intervals
      : [
        {
          start: raw.startTime,
          end: raw.endTime,
          state: 'unrecorded' as const,
          activityRef: null,
          reason: null,
        },
      ],
    flags: [...new Set(flags)],
    valid,
  };
}

/**
 * 단일 구간(Interval)이 날짜(자정) 또는 타임슬롯(TIME_SLOTS) 경계를 가로지를 때 조각으로 분할합니다.
 */
export function splitInterval(interval: Interval): Interval[] {
  const result: Interval[] = [];
  for (let cursor = interval.start; cursor < interval.end;) {
    const midnight = Math.floor((cursor + KST) / DAY) * DAY - KST;
    const next = [...TIME_SLOTS.map((s) => s.startHour), 24]
      .sort((a, b) => a - b)
      .map((h) => midnight + h * 3_600_000)
      .find((t) => t > cursor)!;
    const end = Math.min(next, interval.end);
    result.push({ ...interval, start: cursor, end });
    cursor = end;
  }
  return result;
}

/**
 * 인접하고 동일한 상태(또는 동일 활동)를 가진 연속 구간들을 하나로 병합(Run)합니다.
 * ? 동일 활동이란 뭐지 ? ->
 */
export function runs(intervals: Interval[], sameActivity = false): Interval[] {
  const result: Interval[] = [];
  for (const interval of intervals) {
    const last = result[result.length - 1];
    if (
      last &&
      last.end === interval.start &&
      last.state === interval.state &&
      (!sameActivity || last.activityRef === interval.activityRef)
    )
      last.end = interval.end;
    else result.push({ ...interval });
  }
  return result;
}

/**
 * 두 기간 간 카테고리별 집중 시간 변동 및 점유율(Share) %p 변화량을 계산합니다.
 */
export function categoryChanges(
  current: EdaPeriod,
  previous: EdaPeriod,
): CategoryChangeItem[] {
  const key = (c: EdaPeriod['categories'][number]): string =>
    JSON.stringify(c.categoryId ? ['id', c.categoryId] : ['name', c.name]);
  const aggregate = (
    p: EdaPeriod,
  ): Map<
    string,
    {
      categoryId: string | null;
      names: (string | null)[];
      focusSeconds: number;
    }
  > => {
    const rows = new Map<
      string,
      {
        categoryId: string | null;
        names: (string | null)[];
        focusSeconds: number;
      }
    >();
    for (const c of p.categories) {
      const k = key(c),
        row = rows.get(k) ?? {
          categoryId: c.categoryId,
          names: [],
          focusSeconds: 0,
        };
      row.focusSeconds += c.focusSeconds;
      if (!row.names.includes(c.name)) row.names.push(c.name);
      rows.set(k, row);
    }
    return rows;
  };
  const c = aggregate(current),
    p = aggregate(previous);
  const delta =
    current.recordedPeriodFocusSeconds - previous.recordedPeriodFocusSeconds;
  return [...new Set([...c.keys(), ...p.keys()])].sort().map((k) => {
    const now = c.get(k),
      before = p.get(k),
      currentSeconds = now?.focusSeconds ?? 0,
      previousSeconds = before?.focusSeconds ?? 0;
    const currentShare =
      current.recordedPeriodFocusSeconds > 0
        ? currentSeconds / current.recordedPeriodFocusSeconds
        : null;
    const previousShare =
      previous.recordedPeriodFocusSeconds > 0
        ? previousSeconds / previous.recordedPeriodFocusSeconds
        : null;
    return {
      categoryId: now?.categoryId ?? before?.categoryId ?? null,
      currentNames: now?.names ?? [],
      previousNames: before?.names ?? [],
      currentRecordedSeconds: currentSeconds,
      previousRecordedSeconds: previousSeconds,
      recordedSecondsDelta: currentSeconds - previousSeconds,
      currentShare:
        currentShare !== null ? Number(currentShare.toFixed(4)) : null,
      previousShare:
        previousShare !== null ? Number(previousShare.toFixed(4)) : null,
      sharePercentagePointDelta:
        currentShare !== null && previousShare !== null
          ? Number(((currentShare - previousShare) * 100).toFixed(2))
          : null,
      totalRecordedSecondsDelta: delta,
    };
  });
}

/**
 * 두 기간 간의 전체 작업량 변화를 세션 수 요인과 세션당 평균 작업량 요인으로 대칭 2요인 분해합니다.
 */
export function changeDecomposition(
  current: EdaPeriod,
  previous: EdaPeriod,
): ChangeDecompositionResult {
  const c = current.startedSessionWork,
    p = previous.startedSessionWork;
  const available = c.meanFocusSeconds !== null && p.meanFocusSeconds !== null;
  const ratioCalc = (a: number | null, b: number | null): number | null =>
    a !== null && b !== null && b > 0 ? Number((a / b).toFixed(4)) : null;
  return {
    current: c,
    previous: p,
    unavailableReason: available
      ? null
      : 'A cohort is empty or contains unavailable full-session work time.',
    sessionCountFactor: ratioCalc(c.sessionCount, p.sessionCount),
    meanSessionWorkFactor: ratioCalc(c.meanFocusSeconds, p.meanFocusSeconds),
    totalWorkFactor: ratioCalc(c.totalFocusSeconds, p.totalFocusSeconds),
    totalWorkSecondsDelta:
      c.totalFocusSeconds !== null && p.totalFocusSeconds !== null
        ? c.totalFocusSeconds - p.totalFocusSeconds
        : null,
    sessionCountContributionSeconds: available
      ? Math.round(
        ((c.sessionCount - p.sessionCount) *
          (c.meanFocusSeconds! + p.meanFocusSeconds!)) /
        2,
      )
      : null,
    meanWorkContributionSeconds: available
      ? Math.round(
        ((c.meanFocusSeconds! - p.meanFocusSeconds!) *
          (c.sessionCount + p.sessionCount)) /
        2,
      )
      : null,
  };
}
