import { analyzePomoWorkBreakdown } from '../analyzers/work-breakdown-analysis';
import type { PomoSessionSlice, PomoWorkBreakdownAnalysis } from '../types';

const MIN_MS = 60_000;

function createSlice(
  overrides: Partial<PomoSessionSlice> = {},
): PomoSessionSlice {
  return {
    sessionId: 'session-1',
    segmentId: 'seg-1',
    type: 'focus',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_000_000 + 25 * MIN_MS,
    durationMs: 25 * MIN_MS,
    reason: null,
    categoryName: '알고리즘',
    taskId: 'task-1',
    taskContent: 'DP 문제 풀이',
    ...overrides,
  };
}

describe('analyzePomoWorkBreakdown', (): void => {
  it('returns empty arrays when slices are empty or have non-positive duration', (): void => {
    const empty: PomoWorkBreakdownAnalysis = analyzePomoWorkBreakdown([]);
    const nonPositive: PomoWorkBreakdownAnalysis = analyzePomoWorkBreakdown([
      createSlice({ durationMs: 0 }),
    ]);

    expect(empty).toEqual({ categories: [], tasks: [] });
    expect(nonPositive).toEqual({ categories: [], tasks: [] });
  });

  it('aggregates categories with focus share, focus efficiency, unique sessions, and deduplicated pauseCount', (): void => {
    const slices: PomoSessionSlice[] = [
      // Session 1: 알고리즘 30m focus + 10m pause (split across boundary with same segmentId)
      createSlice({
        sessionId: 's1',
        segmentId: 'seg-f1',
        type: 'focus',
        durationMs: 30 * MIN_MS,
        categoryName: '알고리즘',
        taskId: 't-algo',
        taskContent: 'DP 복습',
      }),
      createSlice({
        sessionId: 's1',
        segmentId: 'seg-p1',
        type: 'pause',
        durationMs: 4 * MIN_MS,
        categoryName: '알고리즘',
        taskId: 't-algo',
        taskContent: 'DP 복습',
      }),
      createSlice({
        sessionId: 's1',
        segmentId: 'seg-p1',
        type: 'pause',
        durationMs: 6 * MIN_MS,
        categoryName: '알고리즘',
        taskId: 't-algo',
        taskContent: 'DP 복습',
      }),
      // Session 1 also has 10m focus in 영어 + Session 2 has 40m focus in 영어
      createSlice({
        sessionId: 's1',
        segmentId: 'seg-f2',
        type: 'focus',
        durationMs: 10 * MIN_MS,
        categoryName: '영어',
        taskId: 't-eng',
        taskContent: '리스닝',
      }),
      createSlice({
        sessionId: 's2',
        segmentId: 'seg-f3',
        type: 'focus',
        durationMs: 40 * MIN_MS,
        categoryName: '영어',
        taskId: 't-eng',
        taskContent: '리스닝',
      }),
      // Session 3: uncategorized whitespace-only category 20m focus
      createSlice({
        sessionId: 's3',
        segmentId: 'seg-f4',
        type: 'focus',
        durationMs: 20 * MIN_MS,
        categoryName: '   ',
        taskId: null,
        taskContent: null,
      }),
    ];

    const result: PomoWorkBreakdownAnalysis = analyzePomoWorkBreakdown(slices);

    // Total focus = 50m (영어) + 30m (알고리즘) + 20m (미분류) = 100m
    expect(result.categories).toHaveLength(3);
    expect(result.categories[0]).toEqual({
      categoryName: '영어',
      sessionCount: 2,
      totalSessionDurationMs: 50 * MIN_MS,
      totalFocusDurationMs: 50 * MIN_MS,
      totalPauseDurationMs: 0,
      focusShareRatio: 0.5,
      focusRatio: 1,
      pauseCount: 0,
    });
    expect(result.categories[1]).toEqual({
      categoryName: '알고리즘',
      sessionCount: 1,
      totalSessionDurationMs: 40 * MIN_MS,
      totalFocusDurationMs: 30 * MIN_MS,
      totalPauseDurationMs: 10 * MIN_MS,
      focusShareRatio: 0.3,
      focusRatio: 0.75,
      pauseCount: 1,
    });
    expect(result.categories[2]).toEqual({
      categoryName: null,
      sessionCount: 1,
      totalSessionDurationMs: 20 * MIN_MS,
      totalFocusDurationMs: 20 * MIN_MS,
      totalPauseDurationMs: 0,
      focusShareRatio: 0.2,
      focusRatio: 1,
      pauseCount: 0,
    });

    const totalShare: number = result.categories.reduce(
      (sum: number, item): number => sum + item.focusShareRatio,
      0,
    );
    expect(totalShare).toBeCloseTo(1, 10);
  });

  it('aggregates tasks by taskId/taskContent and assigns primary category by largest focus duration', (): void => {
    const slices: PomoSessionSlice[] = [
      createSlice({
        sessionId: 's1',
        segmentId: 'f1',
        type: 'focus',
        durationMs: 15 * MIN_MS,
        categoryName: '개발',
        taskId: 'todo-1',
        taskContent: null,
      }),
      createSlice({
        sessionId: 's2',
        segmentId: 'f2',
        type: 'focus',
        durationMs: 35 * MIN_MS,
        categoryName: '백엔드',
        taskId: 'todo-1',
        taskContent: '캐싱 구현',
      }),
      createSlice({
        sessionId: 's3',
        segmentId: 'f3',
        type: 'focus',
        durationMs: 25 * MIN_MS,
        categoryName: '독서',
        taskId: null,
        taskContent: 'ISLP 3장 읽기',
      }),
      createSlice({
        sessionId: 's4',
        segmentId: 'f4',
        type: 'focus',
        durationMs: 25 * MIN_MS,
        categoryName: '독서',
        taskId: null,
        taskContent: null,
      }),
    ];

    const result: PomoWorkBreakdownAnalysis = analyzePomoWorkBreakdown(slices);

    expect(result.tasks).toHaveLength(3);
    expect(result.tasks[0]).toEqual({
      taskId: 'todo-1',
      taskContent: '캐싱 구현',
      categoryName: '백엔드',
      sessionCount: 2,
      totalSessionDurationMs: 50 * MIN_MS,
      totalFocusDurationMs: 50 * MIN_MS,
      totalPauseDurationMs: 0,
      focusShareRatio: 0.5,
      focusRatio: 1,
      pauseCount: 0,
    });
    expect(result.tasks[1]).toEqual({
      taskId: null,
      taskContent: 'ISLP 3장 읽기',
      categoryName: '독서',
      sessionCount: 1,
      totalSessionDurationMs: 25 * MIN_MS,
      totalFocusDurationMs: 25 * MIN_MS,
      totalPauseDurationMs: 0,
      focusShareRatio: 0.25,
      focusRatio: 1,
      pauseCount: 0,
    });
    expect(result.tasks[2]).toEqual({
      taskId: null,
      taskContent: null,
      categoryName: '독서',
      sessionCount: 1,
      totalSessionDurationMs: 25 * MIN_MS,
      totalFocusDurationMs: 25 * MIN_MS,
      totalPauseDurationMs: 0,
      focusShareRatio: 0.25,
      focusRatio: 1,
      pauseCount: 0,
    });
  });
});
