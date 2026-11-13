/**
 * AI 주간 리포트 v2 (과정 중심) - LLM 전달용 주간 데이터셋 DTO
 *
 * 서버(TS/DB)가 산수 및 이상치 필터링(10초 미만 노이즈 제외, 1시간 Pause Cap)을
 * 사전 완료한 뒤, LLM 프롬프트에 JSON 형태로 주입할 데이터 규격입니다.
 *
 * 자유롭게 필드를 수정하거나 추가/삭제하고 주석을 달아보세요!
 */

// -------------------------------------------------------------
// [1] 주간 핵심 종합 요약 지표 (서버가 계산 완료한 팩트 수치)
// -------------------------------------------------------------
export interface ProcessWeeklySummary {
  /** 총 타이머 실행 횟수 (pomo + break 전체) */
  totalSessions: number;

  /** 포모도로 집중 세션 수 */
  pomoSessions: number;

  /** 휴식(break) 세션 수 */
  breakSessions: number;

  /** 총 순수 집중 시간 (분 단위, 예: 1165.1분) */
  totalFocusMinutes: number;

  /**
   * 보정된 총 일시정지 시간 (분 단위)
   * 1회당 최대 60분까지만 인정하는 상한선(Cap)이 적용된 수치입니다.
   */
  totalPauseMinutes: number;

  /**
   * 이상치 보정 전 원본 일시정지 시간 (분 단위)
   * 밤새 켜두고 잔 방치 세션 등이 포함된 원본 수치입니다. (비교용)
   */
  rawPauseMinutes: number;

  /**
   * 주간 몰입 순도 (%)
   * 공식: totalFocusMs / (totalFocusMs + totalPauseMs) * 100
   */
  focusPurityPct: number;

  /**
   * 클린 세션 (무중단 세션) 통계
   * 10초 이상의 유의미한 멈춤이 한 번도 없었던 완벽한 몰입 세션
   */
  cleanSessions: {
    count: number; // 횟수
    pct: number; // 전체 포모도로 세션 중 비율 (%)
  };

  /**
   * 회복 세션 (Resilience) 통계
   * 도중에 멈춤(Pause)이 1회 이상 발생했으나, 조기 종료하지 않고 끝까지 완주한 세션
   */
  resilientSessions: {
    count: number; // 횟수
    pct: number; // 멈춤이 발생했던 세션들 중 완주 비율 (%)
  };

  /**
   * 몰입 연장 세션 통계
   * 계획된 타이머가 끝난 후 사용자가 직접 +5분 이상 연장하여 몰입을 이어간 세션
   */
  extendedSessions: {
    count: number; // 연장한 세션 수
  };

  /**
   * 조기 종료 (포기) 세션 통계
   */
  earlyEndedSessions: {
    count: number; // 조기 종료 횟수
    reasons: string[]; // 기록된 조기 종료 사유 목록 (중복 제거)
  };

  /**
   * 1시간(60분) 초과 장기 방치/이탈 세션 횟수
   * (타이머를 일시정지해두고 깜빡 잊었거나 외출/수면한 경우)
   */
  longPauseCount: number;
}

// -------------------------------------------------------------
// [2] 카테고리별 집중 분포
// -------------------------------------------------------------
export interface CategoryFocusStat {
  focusMinutes: number; // 해당 카테고리 총 순수 집중 시간 (분)
  sessionCount: number; // 해당 카테고리가 포함된 세션 수
}

// -------------------------------------------------------------
// [3] 시간대별 몰입 흐름 (골든 타임 / 취약 시간대 분석용)
// -------------------------------------------------------------
export interface TimeSlotStat {
  focusMin: number; // 해당 시간대 총 집중 분
  purityPct: number; // 해당 시간대 몰입 순도 (%)
  sessions: number; // 해당 시간대 세션 수
}

export interface TimeSlotSummary {
  earlyMorning: TimeSlotStat; // 이른 아침 (05:00 ~ 09:00)
  morning: TimeSlotStat; // 오전 (09:00 ~ 12:00)
  afternoon: TimeSlotStat; // 오후 (12:00 ~ 18:00)
  evening: TimeSlotStat; // 저녁 (18:00 ~ 22:00)
  night: TimeSlotStat; // 심야 (22:00 ~ 05:00)
}

// -------------------------------------------------------------
// [4] 개별 포모도로 세션 상세 요약
// (LLM이 독특한 패턴이나 작업 전환 흐름을 자유롭게 발견할 수 있는 재료)
// -------------------------------------------------------------
export interface ProcessSessionItem {
  /** 시작 요일 및 날짜 (예: "09. 28. (월)") */
  date: string;

  /** 시작 시각 (예: "20:19") */
  time: string;

  /** 순수 집중 시간 (분) */
  focusMinutes: number;

  /** 1시간 Cap 보정된 일시정지 시간 (분) */
  pauseMinutes: number;

  /** 10초 이상 유의미한 일시정지 횟수 */
  pauseCount: number;

  /** 해당 세션의 몰입 순도 (%) */
  purityPct: number;

  /** 무중단 클린 세션 여부 (pauseCount === 0) */
  isClean: boolean;

  /** 멈춤이 있었으나 포기하지 않고 끝까지 완주했는지 여부 */
  isResilient: boolean;

  /** +5분 등 시간 연장 여부 */
  isExtended: boolean;

  /** 조기 종료(포기) 여부 */
  isEarlyEnded: boolean;

  /** 조기 종료 사유 (있는 경우) */
  earlyEndReason?: string | null;

  /** 세션 내에서 다룬 카테고리 목록 (작업 전환 관찰용) */
  categories: string[];
}

// -------------------------------------------------------------
// [★] 전체 통합 데이터셋 (LLM에 JSON으로 변환되어 주입되는 최종 객체)
// -------------------------------------------------------------
export interface ProcessWeeklyReportDataset {
  /** [1] 주간 핵심 종합 요약 지표 */
  summary: ProcessWeeklySummary;

  /** [2] 카테고리별 집중 통계 (예: { "Implementation": { focusMinutes: 820, sessionCount: 26 } }) */
  categoryTotals: Record<string, CategoryFocusStat>;

  /** [3] 시간대별 몰입 흐름 (골든 타임) */
  timeSlotSummary: TimeSlotSummary;

  /** [4] 개별 포모도로 세션들의 상세 과정 목록 */
  sessions: ProcessSessionItem[];
}

// =============================================================
// [참고용 샘플 데이터 객체]
// 실제 DB 실측 데이터(2026-09-28 ~ 2026-10-04)를 이 타입에 대입해본 예시입니다.
// =============================================================
export const SAMPLE_PROCESS_WEEKLY_DATASET: ProcessWeeklyReportDataset = {
  summary: {
    totalSessions: 66,
    pomoSessions: 36,
    breakSessions: 30,
    totalFocusMinutes: 1165.1,
    totalPauseMinutes: 614.5,
    rawPauseMinutes: 1895.1,
    focusPurityPct: 65,
    cleanSessions: {
      count: 18,
      pct: 50,
    },
    resilientSessions: {
      count: 10,
      pct: 56,
    },
    extendedSessions: {
      count: 0,
    },
    earlyEndedSessions: {
      count: 11,
      reasons: [],
    },
    longPauseCount: 6,
  },
  categoryTotals: {
    Implementation: { focusMinutes: 820.5, sessionCount: 26 },
    Documentation: { focusMinutes: 120.0, sessionCount: 4 },
    Resume: { focusMinutes: 55.0, sessionCount: 2 },
  },
  timeSlotSummary: {
    earlyMorning: { focusMin: 50, purityPct: 100, sessions: 1 },
    morning: { focusMin: 147, purityPct: 95, sessions: 4 },
    afternoon: { focusMin: 480, purityPct: 58, sessions: 16 },
    evening: { focusMin: 380, purityPct: 78, sessions: 12 },
    night: { focusMin: 108, purityPct: 60, sessions: 3 },
  },
  sessions: [
    {
      date: '09. 28. (월)',
      time: '20:19',
      focusMinutes: 30,
      pauseMinutes: 0,
      pauseCount: 0,
      purityPct: 100,
      isClean: true,
      isResilient: false,
      isExtended: false,
      isEarlyEnded: false,
      categories: ['Implementation'],
    },
    {
      date: '09. 28. (월)',
      time: '16:54',
      focusMinutes: 25,
      pauseMinutes: 60,
      pauseCount: 2,
      purityPct: 29,
      isClean: false,
      isResilient: true,
      isExtended: false,
      isEarlyEnded: false,
      categories: ['Implementation'],
    },
  ],
};
