/**
 * [Role / Layer]
 * - Stage 1 (`session-analysis/`) pure analyzer for Category & Task work breakdown.
 * - Aggregates boundary-clamped `PomoSessionSlice[]` by `categoryName` and by `(taskId | taskContent)`
 *   to compute per-category and per-task focus/pause durations, share of weekly focus, efficiency
 *   (`focusRatio`), unique `sessionCount`, and deduplicated `pauseCount`.
 * - Performs zero unit formatting (returns raw `ms` and `0–1` ratios) and zero LLM/DB I/O.
 *
 * [Call Flow]
 * buildWeeklyReportPayload() (format-weekly-report.ts)
 *   └─▶ analyzePomoWorkBreakdown(slices)
 *         ├─▶ aggregateCategoryStats({ slices, totalWeeklyFocusMs }) → PomoCategoryStat[]
 *         └─▶ aggregateTaskStats({ slices, totalWeeklyFocusMs })     → PomoTaskStat[]
 */
import type {
  PomoCategoryStat,
  PomoSessionSlice,
  PomoTaskStat,
  PomoWorkBreakdownAnalysis,
} from '../types';

type CategoryKey = string;
type TaskKey = string;

const UNCLASSIFIED_KEY = '__unclassified__';

interface CategoryAccumulator {
  categoryName: string | null;
  sessionIds: Set<string>;
  pauseSegmentIds: Set<string>;
  legacyPauseCount: number;
  totalFocusDurationMs: number;
  totalPauseDurationMs: number;
}

interface TaskAccumulator {
  taskId: string | null;
  taskContent: string | null;
  categoryToFocusMsMap: Map<string, number>;
  sessionIds: Set<string>;
  pauseSegmentIds: Set<string>;
  legacyPauseCount: number;
  totalFocusDurationMs: number;
  totalPauseDurationMs: number;
}

/**
 * 경계 정제된 `PomoSessionSlice[]`를 카테고리별·태스크별로 집계해
 * 순수 집중 시간·비중·집중 효율·고유 세션 수·일시정지 건수를 반환한다.
 */
export function analyzePomoWorkBreakdown(
  slices: PomoSessionSlice[],
): PomoWorkBreakdownAnalysis {
  const validSlices: PomoSessionSlice[] = slices.filter(
    (slice: PomoSessionSlice): boolean =>
      Number.isFinite(slice.durationMs) && slice.durationMs > 0,
  );

  let totalWeeklyFocusMs = 0;
  for (const slice of validSlices) {
    if (slice.type === 'focus') {
      totalWeeklyFocusMs += slice.durationMs;
    }
  }

  const categories: PomoCategoryStat[] = aggregateCategoryStats({
    slices: validSlices,
    totalWeeklyFocusMs,
  });
  const tasks: PomoTaskStat[] = aggregateTaskStats({
    slices: validSlices,
    totalWeeklyFocusMs,
  });

  const breakdown: PomoWorkBreakdownAnalysis = {
    categories,
    tasks,
  };
  return breakdown;
}

/** 유효 시간 조각을 `categoryName` 기준으로 합산해 `PomoCategoryStat[]`로 변환한다. */
function aggregateCategoryStats({
  slices,
  totalWeeklyFocusMs,
}: {
  slices: PomoSessionSlice[];
  totalWeeklyFocusMs: number;
}): PomoCategoryStat[] {
  const categoryKeyToAccMap = new Map<CategoryKey, CategoryAccumulator>();

  for (const slice of slices) {
    const normalizedCategory: string | null = normalizeLabel(
      slice.categoryName,
    );
    const key: CategoryKey =
      normalizedCategory === null
        ? UNCLASSIFIED_KEY
        : `cat:${normalizedCategory}`;

    let acc: CategoryAccumulator | undefined = categoryKeyToAccMap.get(key);
    if (acc === undefined) {
      acc = {
        categoryName: normalizedCategory,
        sessionIds: new Set<string>(),
        pauseSegmentIds: new Set<string>(),
        legacyPauseCount: 0,
        totalFocusDurationMs: 0,
        totalPauseDurationMs: 0,
      };
      categoryKeyToAccMap.set(key, acc);
    }

    acc.sessionIds.add(slice.sessionId);

    if (slice.type === 'focus') {
      acc.totalFocusDurationMs += slice.durationMs;
    }
    if (slice.type === 'pause') {
      acc.totalPauseDurationMs += slice.durationMs;
      recordPauseOccurrence(acc, slice.segmentId);
    }
  }

  const stats: PomoCategoryStat[] = Array.from(
    categoryKeyToAccMap.values(),
  ).map((acc: CategoryAccumulator): PomoCategoryStat => {
    const totalSessionDurationMs: number =
      acc.totalFocusDurationMs + acc.totalPauseDurationMs;
    const focusShareRatio: number =
      totalWeeklyFocusMs > 0
        ? acc.totalFocusDurationMs / totalWeeklyFocusMs
        : 0;
    const focusRatio: number | null =
      totalSessionDurationMs > 0
        ? acc.totalFocusDurationMs / totalSessionDurationMs
        : null;
    const pauseCount: number = acc.pauseSegmentIds.size + acc.legacyPauseCount;

    return {
      categoryName: acc.categoryName,
      sessionCount: acc.sessionIds.size,
      totalSessionDurationMs,
      totalFocusDurationMs: acc.totalFocusDurationMs,
      totalPauseDurationMs: acc.totalPauseDurationMs,
      focusShareRatio,
      focusRatio,
      pauseCount,
    };
  });

  stats.sort((a: PomoCategoryStat, b: PomoCategoryStat): number =>
    compareWorkBreakdownItems(
      {
        focusMs: a.totalFocusDurationMs,
        totalMs: a.totalSessionDurationMs,
        label: a.categoryName,
      },
      {
        focusMs: b.totalFocusDurationMs,
        totalMs: b.totalSessionDurationMs,
        label: b.categoryName,
      },
    ),
  );

  return stats;
}

/** 유효 시간 조각을 `(taskId | taskContent)` 기준으로 합산해 `PomoTaskStat[]`로 변환한다. */
function aggregateTaskStats({
  slices,
  totalWeeklyFocusMs,
}: {
  slices: PomoSessionSlice[];
  totalWeeklyFocusMs: number;
}): PomoTaskStat[] {
  const taskKeyToAccMap = new Map<TaskKey, TaskAccumulator>();

  for (const slice of slices) {
    const normalizedTaskId: string | null = normalizeLabel(slice.taskId);
    const normalizedTaskContent: string | null = normalizeLabel(
      slice.taskContent,
    );
    const normalizedCategory: string | null = normalizeLabel(
      slice.categoryName,
    );
    const key: TaskKey = resolveTaskKey({
      taskId: normalizedTaskId,
      taskContent: normalizedTaskContent,
    });

    let acc: TaskAccumulator | undefined = taskKeyToAccMap.get(key);
    if (acc === undefined) {
      acc = {
        taskId: normalizedTaskId,
        taskContent: normalizedTaskContent,
        categoryToFocusMsMap: new Map<string, number>(),
        sessionIds: new Set<string>(),
        pauseSegmentIds: new Set<string>(),
        legacyPauseCount: 0,
        totalFocusDurationMs: 0,
        totalPauseDurationMs: 0,
      };
      taskKeyToAccMap.set(key, acc);
    }

    if (acc.taskContent === null && normalizedTaskContent !== null) {
      acc.taskContent = normalizedTaskContent;
    }

    acc.sessionIds.add(slice.sessionId);

    if (slice.type === 'focus') {
      acc.totalFocusDurationMs += slice.durationMs;
      if (normalizedCategory !== null) {
        const previousMs: number =
          acc.categoryToFocusMsMap.get(normalizedCategory) ?? 0;
        acc.categoryToFocusMsMap.set(
          normalizedCategory,
          previousMs + slice.durationMs,
        );
      }
    }
    if (slice.type === 'pause') {
      acc.totalPauseDurationMs += slice.durationMs;
      recordPauseOccurrence(acc, slice.segmentId);
    }
  }

  const stats: PomoTaskStat[] = Array.from(taskKeyToAccMap.values()).map(
    (acc: TaskAccumulator): PomoTaskStat => {
      const totalSessionDurationMs: number =
        acc.totalFocusDurationMs + acc.totalPauseDurationMs;
      const focusShareRatio: number =
        totalWeeklyFocusMs > 0
          ? acc.totalFocusDurationMs / totalWeeklyFocusMs
          : 0;
      const focusRatio: number | null =
        totalSessionDurationMs > 0
          ? acc.totalFocusDurationMs / totalSessionDurationMs
          : null;
      const pauseCount: number =
        acc.pauseSegmentIds.size + acc.legacyPauseCount;
      const primaryCategoryName: string | null = pickPrimaryCategoryName(
        acc.categoryToFocusMsMap,
      );

      return {
        taskId: acc.taskId,
        taskContent: acc.taskContent,
        categoryName: primaryCategoryName,
        sessionCount: acc.sessionIds.size,
        totalSessionDurationMs,
        totalFocusDurationMs: acc.totalFocusDurationMs,
        totalPauseDurationMs: acc.totalPauseDurationMs,
        focusShareRatio,
        focusRatio,
        pauseCount,
      };
    },
  );

  stats.sort((a: PomoTaskStat, b: PomoTaskStat): number =>
    compareWorkBreakdownItems(
      {
        focusMs: a.totalFocusDurationMs,
        totalMs: a.totalSessionDurationMs,
        label: a.taskContent ?? a.taskId,
      },
      {
        focusMs: b.totalFocusDurationMs,
        totalMs: b.totalSessionDurationMs,
        label: b.taskContent ?? b.taskId,
      },
    ),
  );

  return stats;
}

/** KST 경계 분할로 쪼개진 동일 `pause` 세그먼트의 중복 카운트를 방지한다. */
function recordPauseOccurrence(
  acc: { pauseSegmentIds: Set<string>; legacyPauseCount: number },
  segmentId: string | null,
): void {
  if (segmentId !== null) {
    acc.pauseSegmentIds.add(segmentId);
    return;
  }
  acc.legacyPauseCount += 1;
}

/** 태스크 그룹핑 키를 결정한다 (`taskId` 우선 → `taskContent` → 미지정). */
function resolveTaskKey({
  taskId,
  taskContent,
}: {
  taskId: string | null;
  taskContent: string | null;
}): TaskKey {
  if (taskId !== null) {
    return `id:${taskId}`;
  }
  if (taskContent !== null) {
    return `content:${taskContent}`;
  }
  return UNCLASSIFIED_KEY;
}

/** 단일 태스크에 여러 카테고리가 걸린 경우 집중 시간이 가장 큰 대표 카테고리를 선택한다. */
function pickPrimaryCategoryName(
  categoryToFocusMsMap: Map<string, number>,
): string | null {
  let topCategory: string | null = null;
  let topDurationMs = -1;

  for (const [categoryName, durationMs] of categoryToFocusMsMap.entries()) {
    if (
      durationMs > topDurationMs ||
      (durationMs === topDurationMs &&
        topCategory !== null &&
        categoryName.localeCompare(topCategory, 'ko') < 0)
    ) {
      topCategory = categoryName;
      topDurationMs = durationMs;
    }
  }

  return topCategory;
}

/** 순수 집중 시간 내림차순 → 총 세션 시간 내림차순 → 이름 있음 우선 → 사전순 정렬 비교기. */
function compareWorkBreakdownItems(
  a: { focusMs: number; totalMs: number; label: string | null },
  b: { focusMs: number; totalMs: number; label: string | null },
): number {
  if (b.focusMs !== a.focusMs) {
    return b.focusMs - a.focusMs;
  }
  if (b.totalMs !== a.totalMs) {
    return b.totalMs - a.totalMs;
  }
  if (a.label === null && b.label !== null) {
    return 1;
  }
  if (a.label !== null && b.label === null) {
    return -1;
  }
  if (a.label !== null && b.label !== null) {
    return a.label.localeCompare(b.label, 'ko');
  }
  return 0;
}

/** 공백 문자열을 `null`로 정규화하고, 비어있지 않은 라벨은 양쪽 공백을 제거한다. */
function normalizeLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed: string = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}
