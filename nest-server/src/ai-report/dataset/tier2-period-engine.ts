/**
 * ============================================================================
 * [Tier 2: Core Period Aggregation Engines]
 * 특정 기간의 원본 세션들을 취합하여 표준 통계 또는 EDA 파생 통계를 산출하는 엔진
 * ============================================================================
 */

import {
  RawSession,
  Bucket,
  ReportSession,
  PeriodDataset,
  EdaPeriod,
  WeeklyReportInput,
  EdaReportInput,
  DAY,
  KST,
  TIME_SLOTS,
  EDA_VERSION,
} from './types';

import {
  localDate,
  slotOf,
  reportPeriod,
  seconds,
  ratio,
  share,
  distribution,
  concentration,
  bucket,
  describe,
  uniquePush,
} from './tier4-utilities';

import {
  createActivityRegistry,
  classifyPlanDurationBand,
  processReportSession,
  allocateClippedIntervals,
  collectEpisodeRunsAndReasons,
  buildPeriodOverview,
  categoryChanges,
  changeDecomposition,
} from './tier3-domain-logic';

/** EDA 증강 리포트(Variant B) 통계 정의 사전 */
export const EDA_DEFINITIONS: Record<string, string> = {
  units:
    'Durations in seconds, fractions 0..1, share differences in percentage points.',
  quantiles:
    'Linear interpolation at zero-based rank (n-1)*p. IQR=P75-P25. No outlier removal, statistical significance or causal inference.',
  sessionDistribution:
    'Whole-session work of pomo starts in the period, including early ends and carry-out.',
  episodeDistribution:
    'Observed complete focus runs/pause episodes wholly inside the period.',
  concentration: 'Top-k sum divided by the total of the SAME population.',
  decomposition:
    'Total started-session work = count * mean on the identical cohort. Factors multiply; contributions use symmetric two-factor decomposition.',
  categories:
    'Period-clipped observed time, matched by category ID or exact snapshot name.',
  comparison: 'Each preceding calendar week compared separately.',
} as const;

/**
 * 단일 기간(주간, 과거 특정 주 등)에 대한 정규화 세션 목록 및 집계 통계를 산출하는 오케스트레이션 함수입니다.
 */
export function buildPeriodDataset(
  rawSessions: RawSession[],
  start: number,
  end: number,
  options: { includeEdaSamples?: boolean } = {},
): PeriodDataset {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    throw new Error('Invalid report period');

  //#region  분석의 관점이 되는 값들 initialization - by days, slots, activities, categories
  // 1) 일별 통계 바구니 객체 - Key: KST 기준 날짜 문자열 ('YYYY-MM-DD')
  // 예시: '2026-10-26', '2026-10-27', '2026-11-01'
  const days: Record<string, Bucket> = Object.create(null);
  for (let t = start; t < end; t += DAY) days[localDate(t)] = bucket();

  // 2) 하루 5개 시간대별 통계 바구니 객체 - Key: TimeSlotName 리터럴
  // 예시: 'earlyMorning', 'morning', 'afternoon', 'evening', 'night'
  const slots = Object.fromEntries(TIME_SLOTS.map((s) => [s.slot, bucket()]));

  // 3) 고유 활동(Activity)별 통계 바구니 객체 - Key: ActivityRegistry가 발급한 인터닝 참조 식별자 ('a' + 순번)
  // 예시: 'a1', 'a2', 'a3' (각각 { categoryName: '개발', taskContent: '로그인 수정' } 등에 매핑됨)
  const activityStats: Record<string, Bucket> = Object.create(null);

  // 4) 카테고리별 통계 바구니 맵
  // • Key 형태: JSON.stringify([categoryId, categoryName])
  //   예시: '["cat_123","개발"]', '["cat_456","운동"]', '[null,null]' (카테고리 미지정)
  // • 왜 categoryId와 categoryName을 둘 다 Key에 넣는가?
  //   - categoryId가 필요한 이유: 사용자가 설정에서 카테고리 이름을 변경(예: '개발' → '구현')하더라도
  //     주차 간 비교(categoryChanges) 시 ID를 기준으로 동일 카테고리임을 추적하기 위함입니다.
  //   - categoryName도 함께 넣는 이유: 과거/삭제 데이터처럼 categoryId가 null인 경우 서로 다른 이름의 기록들이
  //     하나로 뭉치는 것을 막고, 한 주 내에서의 스냅샷 라벨 변경 이력을 보존하기 위함입니다.
  // • 왜 Value에 '& { name, categoryId }'를 합쳐놓았는가?
  //!   범용 Bucket 타입에는 카테고리 이름/ID 필드가 없고 Key는 JSON.stringify() 문자열 덩어리이므로,
  //!   최종 반환 시 Key를 JSON.parse()로 다시 풀지 않고 `[...categories.values()]`만으로 바로 꺼내 쓰기 위함입니다.
  const categories = new Map<
    string,
    Bucket & { name: string | null; categoryId: string | null }
  >();
  //#endregion

  const sessions: ReportSession[] = [];
  const episodeSamples: {
    sessionRef: string;
    state: 'focus' | 'pause';
    startedAt: string;
    durationSeconds: number;
  }[] = [];
  let boundaryExcludedEpisodes = 0;
  const planGroups = new Map<
    string,
    { sessions: number; earlyEnded: number; sessionRefs: string[] }
  >();

  let focusMs = 0,
    pauseMs = 0,
    breakMs = 0,
    unknownMs = 0;
  const pauseLengths: number[] = [],
    focusLengths: number[] = [],
    taskLengths: number[] = [];
  let started = 0,
    earlyEnded = 0,
    validStarted = 0,
    paused = 0,
    pausedFinished = 0,
    uninterrupted = 0;
  let taskSwitches = 0,
    lastSessionEnd = -Infinity;

  const sortedSessions = [...rawSessions].sort(
    (a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id),
  );

  const { activities, register: registerActivity } = createActivityRegistry();

  for (const raw of sortedSessions) {
    if (raw.startTime >= end || raw.endTime <= start) continue;

    // 1) 세션 위생 검증, 기간 경계 클리핑, 오차 측정
    const {
      session,
      full,
      clipped,
      updatedLastSessionEnd,
      clippedFocusMs,
      clippedPauseMs,
      clippedUnrecordedMs,
    } = processReportSession(raw, start, end, lastSessionEnd, registerActivity);
    lastSessionEnd = updatedLastSessionEnd;
    sessions.push(session);

    // 휴식(break) 세션은 별도 집계 후 워크세션 로직 제외
    if (raw.kind === 'break') {
      breakMs += clippedFocusMs;
      continue;
    }

    unknownMs += clippedUnrecordedMs;

    // 2) 분석 대상 기간 내 시작된 작업 세션 통계 추적
    if (session.startedInPeriod) {
      started++;
      for (const b of [
        days[localDate(raw.startTime)],
        slots[slotOf(raw.startTime)],
      ]) {
        b.startedSessions++;
        if (raw.isEarlyEnded) b.earlyEndedSessions++;
      }

      const planKey = classifyPlanDurationBand(raw.plannedDuration);
      if (!planGroups.has(planKey)) {
        planGroups.set(planKey, {
          sessions: 0,
          earlyEnded: 0,
          sessionRefs: [],
        });
      }
      const planGroup = planGroups.get(planKey)!;
      planGroup.sessions++;
      if (raw.isEarlyEnded) {
        earlyEnded++;
        planGroup.earlyEnded++;
      }
      planGroup.sessionRefs.push(session.ref);

      const isCleanSession =
        !session.qualityFlags.includes('invalid-session-range') &&
        !session.qualityFlags.includes('overlapping-segments') &&
        !session.qualityFlags.includes('missing-segments') &&
        !session.qualityFlags.includes('unrecorded-time');

      if (isCleanSession) {
        validStarted++;
        const hadPause = full.some((i) => i.state === 'pause');
        if (hadPause) {
          paused++;
          if (!raw.isEarlyEnded) pausedFinished++;
        } else if (!raw.isEarlyEnded) uninterrupted++;
      }
    }

    // 3) 일별/시간대별/활동별 버킷 시간 배분 및 태스크 전환 감지
    taskSwitches += allocateClippedIntervals(clipped, session.ref, {
      days,
      slots,
      activityStats,
      categories,
      activities,
    });

    focusMs += clippedFocusMs;
    pauseMs += clippedPauseMs;

    // 4) 연속 몰입 런 및 일시정지 에피소드 분석
    boundaryExcludedEpisodes += collectEpisodeRunsAndReasons(
      full,
      session.ref,
      start,
      end,
      {
        days,
        slots,
        pauseLengths,
        focusLengths,
        taskLengths,
        episodeSamples,
        options,
      },
    );
  }

  // 5) 최종 요약 메트릭 생성
  const overview = buildPeriodOverview({
    sessions,
    days,
    focusMs,
    pauseMs,
    breakMs,
    started,
    earlyEnded,
    validStarted,
    paused,
    pausedFinished,
    uninterrupted,
    taskSwitches,
    pauseLengths,
    focusLengths,
    taskLengths,
  });

  return {
    period: reportPeriod(start, end),
    activities,
    coverage: {
      sessions: sessions.length,
      workSessions: overview.workSessionsCount,
      missingSegments: sessions
        .filter((s) => s.kind === 'pomo')
        .filter((s) => s.qualityFlags.includes('missing-segments')).length,
      flaggedSessions: sessions
        .filter((s) => s.kind === 'pomo')
        .filter((s) => s.qualityFlags.length).length,
      unknownWorkSeconds: seconds(unknownMs),
      sessionsWithUnknownPlan: sessions
        .filter((s) => s.kind === 'pomo')
        .filter((s) => s.plannedSeconds === null).length,
      provenance: 'unknown',
      trackingCompleteness: 'unknown',
    },
    overview: overview.metrics,
    days: Object.entries(days).map(([date, b]) => ({ date, ...describe(b) })),
    timeSlots: TIME_SLOTS.map((s) => ({
      ...s,
      timezone: 'Asia/Seoul',
      endExclusive: true,
      wrapsMidnight: s.startHour > s.endHour,
      ...describe(slots[s.slot]),
    })),
    activityStats: Object.entries(activityStats).map(([activityRef, b]) => ({
      activityRef,
      ...describe(b),
    })),
    categoryStats: [...categories.values()].map((b) => describe(b)),
    planGroups: [...planGroups.entries()].map(([plannedDurationBand, g]) => ({
      plannedDurationBand,
      ...g,
      earlyEndRate: ratio(g.earlyEnded, g.sessions),
    })),
    sessions,
    ...(options.includeEdaSamples
      ? { edaSamples: { episodes: episodeSamples, boundaryExcludedEpisodes } }
      : {}),
  };
}

/**
 * 단일 기간에 대해 EDA 지표(분위수, 집중/휴식 분포, 집중도, 카테고리 점유율 등)를 계산합니다.
 */
export function buildEdaPeriod(
  raw: RawSession[],
  start: number,
  end: number,
): EdaPeriod {
  const period = buildPeriodDataset(raw, start, end, {
    includeEdaSamples: true,
  });
  const cohort = period.sessions.filter(
    (s) => s.kind === 'pomo' && s.startedInPeriod,
  );
  const available = cohort.filter(
    (s) => s.fullRecordedFocusSeconds !== null && s.fullUnrecordedSeconds === 0,
  );
  const unavailable = cohort.length - available.length;
  const episodes = period.edaSamples!.episodes;
  const pauses = episodes.filter((e) => e.state === 'pause'),
    focus = episodes.filter((e) => e.state === 'focus');
  const pauseTotal = pauses.reduce((sum, e) => sum + e.durationSeconds, 0);
  const atLeast = (
    thresholdSeconds: number,
  ): {
    thresholdSeconds: number;
    count: number;
    total: number;
    ratio: number | null;
  } => ({
    thresholdSeconds,
    count: focus.filter((e) => e.durationSeconds >= thresholdSeconds).length,
    total: focus.length,
    ratio: focus.length
      ? Number(
        (
          focus.filter((e) => e.durationSeconds >= thresholdSeconds).length /
          focus.length
        ).toFixed(4),
      )
      : null,
  });
  const pauseBands = [
    [0, 10],
    [10, 60],
    [60, 300],
    [300, 900],
    [900, 3600],
    [3600, null],
  ].map(([lower, upper]) => {
    const selected = pauses.filter(
      (e) =>
        e.durationSeconds >= lower! &&
        (upper === null || e.durationSeconds < upper),
    );
    return {
      fromSecondsInclusive: lower,
      toSecondsExclusive: upper,
      count: selected.length,
      countShare: pauses.length
        ? Number((selected.length / pauses.length).toFixed(4))
        : null,
      duration: share(
        selected.reduce((sum, e) => sum + e.durationSeconds, 0),
        pauseTotal,
      ),
    };
  });

  // Map session metadata to concentration items so LLM has direct context
  const sessionWorkItems = available.map((s) => {
    const mainCategory =
      s.timeline
        .filter((t) => t.state === 'focus' && t.activityRef)
        .map((t) => period.activities[t.activityRef!]?.categoryName)
        .find(Boolean) || 'Uncategorized';
    const mainTask =
      s.timeline
        .filter((t) => t.state === 'focus' && t.activityRef)
        .map((t) => period.activities[t.activityRef!]?.taskContent)
        .find(Boolean) || null;
    return {
      ref: s.ref,
      startedAtKst: new Date(Date.parse(s.startedAt) + KST)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 16),
      seconds: s.fullRecordedFocusSeconds!,
      category: mainCategory,
      task: mainTask,
      earlyEnded: s.earlyEnded,
      earlyEndReason: s.earlyEndReason,
    };
  });

  return {
    period: period.period,
    coverage: period.coverage,
    startedSessionWork: period.overview.startedSessionWork,
    distributions: {
      startedSessionWork: distribution(
        available.map((s) => s.fullRecordedFocusSeconds!),
        unavailable,
      ),
      completeFocusRuns: distribution(focus.map((e) => e.durationSeconds)),
      completePauseEpisodes: distribution(pauses.map((e) => e.durationSeconds)),
      focusRunThresholds: [600, 1500, 3000].map(atLeast),
      pauseDurationBands: pauseBands,
    },
    concentration: {
      completePauseEpisodes: concentration(
        pauses.map((e) => ({
          ref: `${e.sessionRef}@${e.startedAt}`,
          startedAt: e.startedAt,
          seconds: e.durationSeconds,
        })),
      ),
      startedSessionWork: concentration(sessionWorkItems, unavailable),
      recordedWorkDays: concentration(
        period.days.map((d) => ({ ref: d.date, seconds: d.focusSeconds })),
      ),
    },
    episodeCoverage: {
      boundaryExcludedEpisodes: period.edaSamples!.boundaryExcludedEpisodes,
      completePauseEpisodeSeconds: pauseTotal,
      recordedPeriodPauseSeconds: period.overview.recordedPauseSeconds,
      completePauseTimeShare: share(
        pauseTotal,
        period.overview.recordedPauseSeconds,
      ),
      sourceSessionCount: new Set(episodes.map((e) => e.sessionRef)).size,
      observedDays: new Set(
        episodes.map((e) =>
          new Date(Date.parse(e.startedAt) + KST).toISOString().slice(0, 10),
        ),
      ).size,
    },
    categories: period.categoryStats.map((c) => ({
      categoryId: c.categoryId,
      name: c.name,
      focusSeconds: c.focusSeconds,
      observedSessions: c.observedSessions,
      observedDays: c.observedDays,
      share:
        period.overview.recordedFocusSeconds > 0
          ? Number(
            (c.focusSeconds / period.overview.recordedFocusSeconds).toFixed(
              4,
            ),
          )
          : null,
    })),
    recordedPeriodFocusSeconds: period.overview.recordedFocusSeconds,
  };
}

/**
 * 기본 주간 데이터셋(WeeklyReportInput)에 EDA 지표 및 주차 간 요인 분해 비교를 결합합니다.
 */
export function deriveEda(
  common: WeeklyReportInput,
  raw: RawSession[],
): EdaReportInput {
  const start = Date.parse(common.period.start),
    end = Date.parse(common.period.endExclusive);
  const current = buildEdaPeriod(raw, start, end);
  const weeks = common.history.weeks.map((w) =>
    buildEdaPeriod(
      raw,
      Date.parse(w.period.start),
      Date.parse(w.period.endExclusive),
    ),
  );
  return {
    ...common,
    eda: {
      version: EDA_VERSION,
      sourceSnapshotHash: common.sourceSnapshot.hash,
      definitions: EDA_DEFINITIONS,
      current,
      history: weeks,
      comparisons: weeks.map((w) => ({
        previousPeriod: w.period,
        durationComparable:
          end - start ===
          Date.parse(w.period.endExclusive) - Date.parse(w.period.start),
        currentCoverage: current.coverage,
        previousCoverage: w.coverage,
        changeDecomposition: changeDecomposition(current, w),
        categoryChanges: categoryChanges(current, w),
      })),
    },
  };
}
