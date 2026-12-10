import * as schema from 'src/postgresql/schema';

/**
 * DB 원천 세그먼트 행 (`postgresql/schema.ts`의 `sessionSegments`와 1:1 대응)
 */
export type DbSessionSegment = typeof schema.sessionSegments.$inferSelect;

/**
 * DB 원천 타이머 세션 행 + 정렬된 세그먼트 목록 (`timerSessions` + `segments` 조인 결과)
 */
export type DbTimerSession = typeof schema.timerSessions.$inferSelect & {
  segments: DbSessionSegment[];
};

/**
 * DB → LLM 직결 주간 리포트 최종 페이로드
 * 중간 변환 타입 없이 이 구조 그대로 JSON.stringify 되어 LLM 프롬프트에 전달됩니다.
 */
export interface WeeklyReportLlmPayload {
  period: {
    startDateKst: string; // 'YYYY-MM-DD'
    endDateKst: string; // 'YYYY-MM-DD'
    timezone: 'Asia/Seoul';
  };
  // NOTE: 이거를 그대로 던져주면, 뭐... 알아서 해석하려나? 우선 overview는 그냥 그대로 씨부리겠고...
  // 궁금한 것은 과연 sessions에 대해 어떻게 해석할지가 궁금함.
  currentWeek: {
    overview: {
      totalFocusMinutes: number;
      totalPauseMinutes: number;

      sessionCount: number;
      activeDays: number;

      earlyEndRatePct: number; // TODO: 사실 이것은 맥락을 고려하면 early end rate이 높다고 항상 나쁜 것이라고 해석할 수는 없음.
      dailyFocusMinutes: Record<string, number>; // 'YYYY-MM-DD (요일)': 분

      // TODO: 사용자가 customization할 수 있게 해야함. ai_report기능 commit이후에 upgrade하는 식으로 따로 commit으로 만들기.
      timeSlotFocusMinutes: {
        dawn_00_06: number;
        morning_06_12: number;
        afternoon_12_18: number;
        evening_18_24: number;
      };

      categories: {
        categoryName: string;
        focusMinutes: number;
        sessionCount: number;
      }[];

      // QQQ: 왜 task별로는 안묶지? -> 이거는 아마도
    };
    sessions: {
      startedAtKst: string; // 'YYYY-MM-DD (요일) HH:mm'
      plannedMinutes: number | null;
      editedMinutes: number;
      focusMinutes: number;
      pauseMinutes: number;
      categories: string[];
      tasks: string[];
      isEarlyEnded: boolean;
      earlyEndReason: string | null;
      segments: string[]; // 예: ['집중 25분 (알고리즘: 그래프)', '일시정지 3.2분 (전화)', '집중 15분']
    }[];
  };
  previousWeek: {
    startDateKst: string; // 'YYYY-MM-DD'
    endDateKst: string; // 'YYYY-MM-DD'
    totalFocusMinutes: number;
    sessionCount: number;
    activeDays: number;
  };
  eda: {
    weekOverWeekDecomposition: {
      totalFocusDeltaMinutes: number;
      sessionCountContributionMinutes: number;
      avgDurationContributionMinutes: number;
      summary: string;
    };
    focusDurationQuantilesMinutes: {
      p25: number;
      median: number;
      p75: number;
      p90: number;
      iqr: number;
    } | null;
    focusSegmentThresholds: {
      over10mPct: number;
      over25mPct: number;
      over50mPct: number;
    };
    pauseDurationBands: {
      band:
        'under10s' | '10sTo1m' | '1mTo5m' | '5mTo15m' | '15mTo1h' | 'over1h';
      count: number;
      sharePct: number;
    }[];
    earlyEndByPlannedDuration: {
      band: 'under25m' | '25mTo50m' | 'over50m' | 'unknown';
      sessionCount: number;
      earlyEndCount: number;
      earlyEndRatePct: number;
    }[];
    topFocusSessions: {
      startedAtKst: string;
      focusMinutes: number;
      pauseMinutes: number;
      categories: string[];
      tasks: string[];
    }[];
  };
}
