/**
 * ============================================================================
 * [Domain Data Models & Constants]
 * 주간 세션 데이터셋 생성에 사용되는 핵심 상수, DB 원본 및 정규화 타입 정의
 * ============================================================================
 */

// ============================================================================
// 1. 핵심 시스템 제어 상수 (Core System Constants)
// ============================================================================

/**
 * [표준 주간 계산 로직 버전]
 * • 역할: 주간 뽀모도로 시간 합산, 경계 자르기 등 기본 계산 알고리즘의 버전 태그
 * • 왜 필요한가: 공식(예: 휴식 시간 인정 기준)이 바뀌었을 때 이전 계산 캐시를 무효화(Bust)하기 위함
 * • 어디에 쓰이는가: WeeklyReportInput.calculationVersion 및 DB 캐시 키 구성
 */
export const REPORT_CALCULATION_VERSION = '1.0.0';

/**
 * [EDA 통계 분석 엔진 버전]
 * • 역할: 분위수(Quantile), 요인 분해, 집중도 등 통계 증강 파이프라인의 버전 태그
 * • 왜 필요한가: EDA 통계 수식이 개선되었을 때 A/B 실험 캐시를 구분하기 위함
 * • 어디에 쓰이는가: EdaReportInput.eda.version
 */
export const EDA_VERSION = '1.1.0';

/**
 * [하루 밀리초(ms) 단위 상수]
 * • 역할: 24 * 60 * 60 * 1000 = 86,400,000ms
 * • 왜 필요한가: 타임스탬프를 KST 자정(00:00:00) 기준으로 쪼개거나 7일 단위 주간을 역추적할 때 사용
 * • 어디에 쓰이는가: splitInterval(), buildReportInput()의 4주 히스토리 루프
 */
export const DAY = 86_400_000;

/**
 * [한국 표준시(KST) UTC 오프셋 밀리초]
 * • 역할: UTC+9 = 9 * 3,600 * 1000 = 32,400,000ms
 * • 왜 필요한가: UTC 기준 타임스탬프를 한국 시간(00:00~24:00) 기준으로 날짜와 시간대를 자르기 위함
 * • 어디에 쓰이는가: localDate(), localTimestamp(), slotOf()
 */
export const KST = 9 * 3_600_000;

/**
 * [하루 5대 시간대(Time Slot) 구간 정의]
 * • 역할: 하루 24시간을 생활 리듬에 맞춘 5개 시간대 구간으로 정의
 * • 왜 필요한가: LLM이 "오전에 몰입하고 저녁에 집중력이 흐려진다" 같은 생활 패턴 분석을 할 수 있도록 배분하기 위함
 * • 어디에 쓰이는가: slotOf(), splitInterval(), PeriodDataset.timeSlots
 */
export const TIME_SLOTS = [
  {
    slot: 'earlyMorning',
    label: '이른 아침',
    startHour: 5,
    endHour: 9,
    localTimeRange: '05:00–09:00',
  },
  {
    slot: 'morning',
    label: '오전',
    startHour: 9,
    endHour: 12,
    localTimeRange: '09:00–12:00',
  },
  {
    slot: 'afternoon',
    label: '오후',
    startHour: 12,
    endHour: 18,
    localTimeRange: '12:00–18:00',
  },
  {
    slot: 'evening',
    label: '저녁',
    startHour: 18,
    endHour: 22,
    localTimeRange: '18:00–22:00',
  },
  {
    slot: 'night',
    label: '밤',
    startHour: 22,
    endHour: 5,
    localTimeRange: '22:00–다음 날 05:00',
  },
] as const;

export type TimeSlotName = (typeof TIME_SLOTS)[number]['slot'];

// ============================================================================
// 2. DB 원본 및 정규화 도메인 모델 (Raw DB & Normalized Models)
// ============================================================================

/**
 * [DB 원본 세션 레코드]
 * • 역할: PostgreSQL의 timerSessions 테이블과 세그먼트(sessionSegments) 조인 결과를 그대로 담는 원천 데이터 모델
 * • 왜 필요한가: DB의 날것(Raw) 형태 그대로 메모리에 올려 계산 엔진으로 전달하기 위함
 * • 어디에 쓰이는가: buildReportInput(), buildPeriodDataset(), processReportSession()의 첫 번째 인자
 */
export interface RawSession {
  id: string;
  kind: 'pomo' | 'break'; // 뽀모도로 작업 세션인지 일반 휴식 세션인지 구분
  startTime: number; // 세션 시작 ms (UTC)
  endTime: number; // 세션 종료 ms (UTC)
  plannedDuration: number | null; // 사용자가 타이머 시작 시 목표했던 시간 (ms)
  editedDuration: number | null; // 타이머 도중 시간 증감 조정한 분량 (ms)
  timeCountedDown: number; // 클라이언트 타이머가 실제로 카운트다운한 시간 (ms)
  totalPauseLength: number; // 타이머가 일시정지 상태에 머문 총 시간 (ms)
  isEarlyEnded: boolean; // 목표 시간을 채우지 못하고 조기 종료했는지 여부
  earlyEndReason: string | null; // 조기 종료 시 사용자가 입력한 사유 텍스트
  segments: {
    startTime: number;
    duration: number;
    sequenceOrder: number;
    type: 'focus' | 'pause'; // 세그먼트가 집중인지 일시정지인지
    categoryName: string | null; // 카테고리명 (예: "코딩", "운동")
    categoryId?: string | null;
    taskId: string | null; // 구체적 할 일 식별자
    taskContent: string | null; // 할 일 제목/내용 텍스트
    reason: string | null; // 일시정지 사유 (예: "전화", "화장실")
  }[];
}

/**
 * [활동 식별자 및 메타데이터]
 * • 역할: 카테고리와 태스크 정보의 고유 조합(Activity)을 나타내는 메타데이터
 * • 왜 필요한가: 세션마다 반복되는 긴 카테고리명/태스크 내용을 'a1', 'a2' 같은 가벼운 참조 키로 인터닝(Interning)하여 메모리를 절약하고 태스크 전환을 감지하기 위함
 * • 어디에 쓰이는가: PeriodDataset.activities, createActivityRegistry()
 */
export interface Activity {
  categoryId: string | null;
  categoryName: string | null;
  taskId: string | null;
  taskContent: string | null;
}

/**
 * [최소 단위 상태 구간 (타임라인 조각)]
 * • 역할: 시작 시각, 종료 시각, 상태(focus/pause/unrecorded)를 갖는 불변의 시간 블록
 * • 왜 필요한가: 복잡한 세그먼트들을 겹침 없이 연속적인 시간 타임라인으로 정렬하고 자정/슬롯 경계에서 자르기 위함
 * • 어디에 쓰이는가: normalize(), splitInterval(), runs(), ReportSession.timeline
 */
export interface Interval {
  start: number; // 시작 타임스탬프 (ms)
  end: number; // 종료 타임스탬프 (ms)
  state: 'focus' | 'pause' | 'unrecorded'; // 몰입, 정지, 또는 기록 누락 공백
  activityRef: string | null; // Activity 캐시 참조 키 ('a1', 'a2' 등)
  reason: string | null; // 일시정지 사유 (pause 상태일 때만 존재)
}

/**
 * [정규화된 단일 세션 관측 모델]
 * • 역할: DB 원본 세션 1개를 검증하고, 오차를 계산하며, 경계를 자른 최종 세션 분석 객체
 * • 왜 필요한가: 겹친 세션, 누락된 시간, DB 기록과 세그먼트 간의 불일치를 플래그로 달아 LLM이 오염된 데이터를 신뢰하지 못하게 방어하기 위함
 * • 어디에 쓰이는가: PeriodDataset.sessions, formatReportLlmPayload()의 개별 세션 스토리라인 생성
 */
export interface ReportSession {
  ref: string; // 세션 고유 ID
  startedAt: string; // ISO 8601 시작 시각
  endedAt: string; // ISO 8601 종료 시각
  kind: 'pomo' | 'break';
  startedInPeriod: boolean; // 이번 분석 주간(월~일) 범위 안에서 시작된 세션인지 여부
  boundaryClipped: boolean; // 주간 경계(일요일 밤~월요일 새벽)에 걸쳐서 시간이 잘렸는지 여부
  provenance: 'unknown';
  plannedSeconds: number | null; // 계획 시간 (초)
  netAdjustmentSeconds: number | null; // 도중 시간 조정량 (초)
  targetSeconds: number | null; // 최종 목표 시간 (초)
  recordedCountdownSeconds: number; // 카운트다운 누적 시간 (초)
  earlyEnded: boolean; // 조기 종료 여부
  earlyEndReason: string | null; // 조기 종료 사유
  recordedFocusSeconds: number | null; // [이번 주 안으로 잘린] 관측 집중 시간 (초)
  recordedPauseSeconds: number | null; // [이번 주 안으로 잘린] 관측 일시정지 시간 (초)
  /** 세션 시작~종료 전체 범위의 집중 시간 (다음 주로 넘어간 시간 포함, 평균 계산용) */
  fullRecordedFocusSeconds: number | null;
  fullUnrecordedSeconds: number; // 세션 내 기록 누락된 공백 시간 (초)
  unaccountedSeconds: number | null; // 정산되지 않은 불명 시간 (초)
  countdownMinusSegmentFocusSeconds: number | null; // DB 카운트다운 시간과 세그먼트 합산 간의 오차 (초)
  parentPauseMinusSegmentPauseSeconds: number | null; // DB 일시정지 시간과 세그먼트 일시정지 합산 간의 오차 (초)
  timeline: {
    offsetSeconds: number; // 세션 시작점으로부터 몇 초 뒤에 시작했는지
    durationSeconds: number; // 해당 상태 구간의 지속 시간 (초)
    state: Interval['state'];
    activityRef: string | null;
    reason: string | null;
  }[];
  qualityFlags: string[]; // ['overlapping-segments', 'unrecorded-time', 'countdown-disagreement' 등 품질 경고]
}

/**
 * NOTE: 관심사(시간대, 요일 등)에 따른 통계치를 따로 저장하기 위한 instance
 * • 관심사 별로 (예를 들면, 요일(days), 시간대(slots), 활동(activities) ) 집중 시간과 세션 횟수같은 통계치를 계산/합산하기 위함.
 * • buildPeriodDataset(), allocateClippedIntervals() 에서 쓰인다.
 */
export interface Bucket {
  focusSeconds: number; // 누적 몰입 시간 (초)
  pauseSeconds: number; // 누적 일시정지 시간 (초)
  startedSessions: number; // 해당 버킷 범위 내에서 시작된 세션 수
  earlyEndedSessions: number; // 해당 버킷 범위 내에서 조기 종료된 세션 수
  sessionRefs: string[]; // 해당 버킷에 시간을 기여한 고유 세션 ID 목록
  dates: string[]; // 포함된 날짜 목록 (YYYY-MM-DD)
  pauseEpisodes: number; // 일시정지 에피소드 발생 횟수
  taskSwitches: number; // 태스크 전환 횟수
  focusRunsSeconds: number[]; // 연속 몰입 런(Run) 길이 배열 (초)
  activitySeconds: Record<string, number>; // 활동(a1, a2..)별 집중 시간 맵
  firstRecordedAt: string | null; // 버킷 내 첫 기록 시각
  lastRecordedAt: string | null; // 버킷 내 마지막 기록 시각
}

// ============================================================================
// 3. 통계 연산 및 기초 반환 모델 (Primitive Calculation & Return Types)
// ============================================================================

/**
 * [비율 연산 결과 모델]
 * • 역할: 분자, 분모 및 0으로 나누기(Division by Zero) 방어가 적용된 비율 값
 * • 왜 필요한가: 분모가 0일 때 NaN이나 Infinity가 뜨는 것을 막고 null로 안전하게 전달하기 위함
 * • 어디에 쓰이는가: ratio(), earlyEndRate, uninterruptedNotEarlyEnded
 */
export interface RatioResult {
  numerator: number; // 분자 (예: 조기종료 세션 2개)
  denominator: number; // 분모 (예: 전체 시작 세션 10개)
  value: number | null; // 계산된 비율 (0.2) 또는 null
}

/**
 * [점유율(Share) 연산 결과 모델]
 * • 역할: 전체 시간 중 특정 카테고리/구간이 차지하는 비중 (소수점 4자리)
 * • 왜 필요한가: 통계에서 백분율 및 비중을 일관된 포맷으로 나타내기 위함
 * • 어디에 쓰이는가: share(), pauseBands.duration, category.share
 */
export interface ShareResult {
  numeratorSeconds: number; // 해당 항목의 시간 (초)
  denominatorSeconds: number | null; // 전체 분모 시간 (초)
  value: number | null; // 비율 (예: 0.3542) 또는 null
}

/**
 * [리포트 기간 메타데이터]
 * • 역할: 분석 대상 기간의 UTC 및 KST 시작/종료 시점과 날짜 문자열 팩
 * • 왜 필요한가: 서버/DB의 UTC 시간과 한국 사용자의 KST 날짜 간 혼선을 원천 방지하기 위함
 * • 어디에 쓰이는가: reportPeriod(), PeriodDataset.period, WeeklyReportInput.period
 */
export interface ReportPeriodMetadata {
  start: string; // UTC ISO 시작 시각 (예: '2026-10-25T15:00:00.000Z')
  endExclusive: string; // UTC ISO 종료 시각 (미포함 상한)
  timezone: string; // 기준 타임존 ('Asia/Seoul')
  startLocal: string; // KST ISO 시작 시각 (+09:00)
  endExclusiveLocal: string; // KST ISO 종료 시각 (+09:00)
  startDateKst: string; // KST 기준 시작 날짜 (예: '2026-10-26')
  endDateInclusiveKst: string; // KST 기준 마지막 날짜 (예: '2026-11-01')
}

/**
 * [통계 요약이 완료된 불변 버킷]
 * • 역할: 임시 수납용 Bucket에 관측 세션 수, 시간당 정지 빈도, 몰입 런 중앙값 등을 최종 계산하여 붙인 모델
 * • 왜 필요한가: 프론트엔드 및 LLM이 일별/시간대별 버킷 통계를 한눈에 읽을 수 있도록 요약하기 위함
 * • 어디에 쓰이는가: describe(), PeriodDataset.days, PeriodDataset.timeSlots
 */
export type DescribedBucket<T extends Bucket = Bucket> = T & {
  observedSessions: number; // 해당 버킷에 걸친 고유 세션 수
  observedDays: number; // 기록이 관측된 일수
  pauseEpisodesPerFocusHour: RatioResult; // 몰입 1시간당 일시정지 빈도
  medianFocusRunSeconds: number | null; // 연속 몰입 런의 중앙값 (초)
  longestFocusRunSeconds: number | null; // 최장 연속 몰입 런 길이 (초)
};

// ============================================================================
// 4. 주간 종합 데이터셋 모델 (Weekly Aggregate Dataset Models)
// ============================================================================

/**
 * [주간 종합 성능 지표 팩 (Overview)]
 * • 역할: 이번 주 전체의 핵심 지표(총 집중 시간, 일시정지 시간, 조기종료율, 평균 세션 몰입도 등) 총괄
 * • 왜 필요한가: 리포트 상단 요약 카드 및 LLM의 핵심 총평 문장을 작성하기 위함
 * • 어디에 쓰이는가: PeriodDataset.overview, DB weeklyReports.metrics 컬럼에 저장
 */
export interface PeriodOverviewMetrics {
  startedSessions: number; // 이번 주에 시작된 뽀모도로 세션 수
  overlappingWorkSessions: number; // 이번 주에 걸친 전체 뽀모도로 세션 수
  recordedFocusSeconds: number; // 이번 주 기간 내 순수 집중 시간 합계 (초)
  recordedPauseSeconds: number; // 이번 주 기간 내 일시정지 시간 합계 (초)
  recordedBreakSeconds: number; // 이번 주 기간 내 휴식 타이머 시간 합계 (초)
  activeDays: number; // 실제로 1초라도 집중한 활동 일수 (0~7일)
  earlyEndRate: RatioResult; // 조기 종료율 (조기종료 세션 / 시작 세션)
  /** 시작 세션 기준 순수 평균 작업량 코호트 */
  startedSessionWork: {
    sessionCount: number; // 유효 세션 수
    unavailableSessionCount: number; // 누락/오류로 평균에서 제외된 불완전 세션 수
    totalFocusSeconds: number | null; // 결측치가 없을 때의 전체 집중 시간 (초)
    meanFocusSeconds: number | null; // 1개 세션당 평균 집중 시간 (초, 결측치 있으면 엄격히 null)
    sessionRefs: string[]; // 집계 대상 세션 ID 배열
    unavailableSessionRefs: string[]; // 불완전 세션 ID 배열
  };
  taskSwitches: number; // 다른 할 일(Task)로 갈아탄 횟수
  completeTimelineStartedSessions: number; // 데이터 누락 없는 완전한 타임라인 세션 수
  uninterruptedNotEarlyEnded: RatioResult; // 정지 없이 끝까지 완주한 세션 비율
  pausedNotEarlyEnded: RatioResult; // 도중에 멈췄지만 조기 종료하지 않고 끝까지 마친 비율
  pauseEpisodes: number; // 일시정지 발생 총 횟수
  pauseEpisodesUnder10s: number; // 10초 미만의 초단기 멈춤 횟수
  pauseEpisodesOver1h: number; // 1시간 이상의 장기 방치/이탈 횟수
  medianPauseSeconds: number | null; // 일시정지 시간의 중앙값 (초)
  longestPauseSeconds: number | null; // 최장 일시정지 시간 (초)
  medianFocusRunSeconds: number | null; // 연속 몰입 시간의 중앙값 (초)
  longestFocusRunSeconds: number | null; // 최장 연속 몰입 시간 (초)
  medianSameActivityRunSeconds: number | null; // 동일 작업 연속 몰입 중앙값 (초)
}

/**
 * [데이터 추적 완전성 및 품질 지표]
 * • 역할: 이번 주 데이터 중 누락되거나 플래그가 붙은 세션이 얼마나 있는지 측정
 * • 왜 필요한가: 앱 오작동이나 미기록으로 인한 데이터 결함을 LLM에게 솔직하게 알리기 위함
 * • 어디에 쓰이는가: PeriodDataset.coverage
 */
export interface PeriodCoverage {
  sessions: number; // 전체 세션 수
  workSessions: number; // 뽀모도로 작업 세션 수
  missingSegments: number; // 세그먼트가 유실된 세션 수
  flaggedSessions: number; // 품질 경고가 붙은 세션 수
  unknownWorkSeconds: number; // 정산되지 않은 불명 시간 (초)
  sessionsWithUnknownPlan: number; // 목표 계획시간이 저장되지 않은 세션 수
  provenance: 'unknown';
  trackingCompleteness: 'unknown';
}

/**
 * [1개 주간 기간의 완전한 통계 팩]
 * • 역할: 단일 주간(현재 주 또는 과거 특정 주)에 대한 모든 정규화 세션 및 집계 결과
 * • 왜 필요한가: buildPeriodDataset()의 출력물이며, 주간 리포트의 모든 원천 근거가 담겨 있음
 * • 어디에 쓰이는가: buildPeriodDataset() 반환값, WeeklyReportInput.current
 */
export interface PeriodDataset {
  period: ReportPeriodMetadata; // 분석 기간 (시작/종료)
  activities: Record<string, Activity>; // 인터닝된 활동(Activity) 참조 사전
  coverage: PeriodCoverage; // 데이터 품질 지표
  overview: PeriodOverviewMetrics; // 종합 성능 지표
  days: ({ date: string } & DescribedBucket<Bucket>)[]; // 일별 버킷 통계 (월~일 7개)
  timeSlots: ((typeof TIME_SLOTS)[number] & {
    timezone: 'Asia/Seoul';
    endExclusive: true;
    wrapsMidnight: boolean;
  } & DescribedBucket<Bucket>)[]; // 5대 시간대별 버킷 통계
  activityStats: ({ activityRef: string } & DescribedBucket<Bucket>)[]; // 활동별 통계
  categoryStats: DescribedBucket<
    Bucket & { name: string | null; categoryId: string | null }
  >[]; // 카테고리별 통계
  planGroups: {
    plannedDurationBand: string; // 'under25min' | '25to50min' | 'over50min'
    sessions: number;
    earlyEnded: number;
    sessionRefs: string[];
    earlyEndRate: RatioResult; // 계획 시간대별 조기 종료율
  }[];
  sessions: ReportSession[]; // 정규화된 개별 세션 관측 모델 배열
  edaSamples?: {
    episodes: {
      sessionRef: string;
      state: 'focus' | 'pause';
      startedAt: string;
      durationSeconds: number;
    }[];
    boundaryExcludedEpisodes: number;
  };
}

/**
 * [과거 주차 비교용 경량 세션 팩]
 * • 역할: 과거 4주치 히스토리용 세션 데이터 (메모리 절약을 위해 무거운 상세 timeline 제거)
 * • 왜 필요한가: 과거 데이터는 주간 총합 비교만 필요하므로 불필요한 메모리/토큰 낭비를 막기 위함
 * • 어디에 쓰이는가: WeeklyReportInput.history.weeks
 */
export type HistoryWeekDataset = Omit<PeriodDataset, 'sessions'> & {
  sessions: Omit<ReportSession, 'timeline'>[];
};

/**
 * [표준 주간 리포트 최종 입력 데이터셋 (Variant A)]
 * • 역할: 이번 주 데이터 + 직전 4주 비교 데이터 + 캐시용 스냅샷 해시가 결합된 최상위 페이로드
 * • 왜 필요한가: AI 리포트 생성 서비스(AiReportService)가 LLM을 호출하고 결과를 DB에 저장하는 기본 계약 모델
 * • 어디에 쓰이는가: buildReportInput() 반환값, writeExperimentReport() 입력, DB weeklyReports.report 저장
 */
export interface WeeklyReportInput {
  schemaVersion: string; // JSON 스키마 규격 버전 ('4.2')
  calculationVersion: string; // 통계 공식 버전 ('1.0.0')
  sourceSnapshot: {
    hash: string; // 원본 세션 레코드들의 SHA-256 지문 (캐시 키 생성 및 변조 방지용)
    sessionCount: number; // 스냅샷에 포함된 원본 세션 수
    historyWeeks: number; // 포함된 과거 주차 수 (4주)
    historyPeriod: ReportPeriodMetadata; // 과거 4주의 전체 기간 범위
  };
  period: ReportPeriodMetadata; // 이번 주 리포트 기간
  definitions: Record<string, string>; // LLM 환각 방지 지표 설명 사전 (REPORT_DEFINITIONS)
  current: PeriodDataset; // 이번 주 실제 데이터 팩 (핵심)
  history: {
    weeks: HistoryWeekDataset[]; // 직전 4개 캘린더 주차의 데이터 배열
    comparisons: {
      period: ReportPeriodMetadata;
      durationComparable: boolean;
      focusSecondsDelta: number; // 저번 주 대비 집중 시간 증감량 (초)
      currentSamples: PeriodCoverage;
      previousSamples: PeriodCoverage;
      currentEarlyEndRate: RatioResult;
      previousEarlyEndRate: RatioResult;
    }[];
  };
}

// ============================================================================
// 5. EDA 고급 통계 증강 모델 (EDA Statistical Augmentation Types)
// ============================================================================

/**
 * [수치 관측치 분포 요약 통계량]
 * • 역할: 집중 시간 또는 일시정지 시간의 분위수(P25, P75, P90, IQR) 및 중심 경향치
 * • 왜 필요한가: 단순 평균값의 왜곡(이상치 영향)을 피하고 사용자의 실제 '중앙값'과 '지속력 산포도'를 제공하기 위함
 * • 어디에 쓰이는가: distribution(), EdaPeriod.distributions
 */
export interface DistributionStats {
  sampleCount: number; // 유효 표본 수
  unavailableCount: number; // 결측치 수
  populationCount: number; // 전체 모집단 수
  meanSeconds: number | null; // 평균 시간 (초)
  medianSeconds: number | null; // 중앙값 (P50, 초)
  p25Seconds: number | null; // 하위 25% 분위수 (초)
  p75Seconds: number | null; // 상위 25% (P75) 분위수 (초)
  p90Seconds: number | null; // 상위 10% (P90) 몰입 구간 길이 (초)
  iqrSeconds: number | null; // 사분위범위 IQR = P75 - P25 (초, 일관성 지표)
  minSeconds: number | null; // 최단 시간 (초)
  maxSeconds: number | null; // 최장 시간 (초)
}

/**
 * [상위 집중도(Concentration) 통계 모델]
 * • 역할: 파레토 법칙(80/20 법칙)에 따라 상위 1개(Top-1) 및 상위 3개(Top-3) 세션/활동의 점유율 계산
 * • 왜 필요한가: "단 3개의 세션이 이번 주 전체 집중의 60%를 차지했다" 같은 몰입 편중 현상을 규명하기 위함
 * • 어디에 쓰이는가: concentration(), EdaPeriod.concentration
 */
export interface ConcentrationStats<
  T extends { ref: string; seconds: number } = { ref: string; seconds: number },
> {
  rankingComplete: boolean; // 결측치 없이 순위가 완전한지 여부
  populationCount: number;
  observedCount: number;
  unavailableCount: number;
  top1: {
    requestedCount: number;
    selectedCount: number;
    items: T[]; // 1위 항목
    numeratorSeconds: number;
    denominatorSeconds: number | null;
    value: number | null; // 1위의 비중 (예: 0.32)
  };
  top3: {
    requestedCount: number;
    selectedCount: number;
    items: T[]; // 1~3위 항목들
    numeratorSeconds: number;
    denominatorSeconds: number | null;
    value: number | null; // 상위 3개의 누적 비중 (예: 0.65)
  };
}

/**
 * [단일 주간 EDA 심층 통계 팩]
 * • 역할: 뽀모도로 세션 지속력의 분위수 분포, 일시정지 시간대 밴드, 카테고리 점유율을 담은 분석 렌즈
 * • 왜 필요한가: Variant B(EDA 모델)에게 인간 수준의 통계적 시야를 제공하기 위함
 * • 어디에 쓰이는가: buildEdaPeriod() 반환값, EdaReportInput.eda.current
 */
export interface EdaPeriod {
  period: ReportPeriodMetadata;
  coverage: PeriodCoverage;
  startedSessionWork: PeriodOverviewMetrics['startedSessionWork'];
  distributions: {
    startedSessionWork: DistributionStats; // 뽀모도로 세션별 작업량 분포 (P25, Median, P75)
    completeFocusRuns: DistributionStats; // 방해 없는 순수 몰입 런 길이 분포
    completePauseEpisodes: DistributionStats; // 일시정지 길이 분포
    focusRunThresholds: {
      thresholdSeconds: number; // 기준 시간 (예: 1500초 = 25분)
      count: number;
      total: number;
      ratio: number | null; // 25분 이상 완주율
    }[];
    pauseDurationBands: {
      fromSecondsInclusive: number | null; // 구간 하한 (초)
      toSecondsExclusive: number | null; // 구간 상한 (초, 3600초 초과 등)
      count: number; // 멈춤 횟수
      countShare: number | null; // 멈춤 횟수 비중
      duration: ShareResult; // 해당 멈춤 구간의 시간 비중
    }[];
  };
  concentration: {
    completePauseEpisodes: ConcentrationStats<{
      ref: string;
      startedAt: string;
      seconds: number;
    }>; // 멈춤 시간의 상위 집중도
    startedSessionWork: ConcentrationStats<{
      ref: string;
      startedAtKst: string;
      seconds: number;
      category: string;
      task: string | null;
      earlyEnded: boolean;
      earlyEndReason: string | null;
    }>; // 주간 작업 시간의 상위 세션 집중도
    recordedWorkDays: ConcentrationStats<{
      ref: string;
      seconds: number;
    }>; // 요일별 몰입 집중도 (특정 요일 몰빵 여부)
  };
  episodeCoverage: {
    boundaryExcludedEpisodes: number;
    completePauseEpisodeSeconds: number;
    recordedPeriodPauseSeconds: number;
    completePauseTimeShare: ShareResult;
    sourceSessionCount: number;
    observedDays: number;
  };
  categories: {
    categoryId: string | null;
    name: string | null;
    focusSeconds: number;
    observedSessions: number;
    observedDays: number;
    share: number | null; // 카테고리별 시간 점유율
  }[];
  recordedPeriodFocusSeconds: number;
}

/**
 * [주차 간 카테고리별 비중 변화]
 * • 역할: 저번 주와 이번 주의 카테고리별 몰입 시간 증감 및 점유율(%p) 변화량
 * • 왜 필요한가: "이번 주는 저번 주 대비 '개발' 비중이 15%p 증가하고 '회의'가 줄었다"를 계산하기 위함
 * • 어디에 쓰이는가: categoryChanges(), EdaReportInput.eda.comparisons
 */
export interface CategoryChangeItem {
  categoryId: string | null;
  currentNames: (string | null)[]; // 이번 주 카테고리명
  previousNames: (string | null)[]; // 이전 주 카테고리명
  currentRecordedSeconds: number; // 이번 주 시간 (초)
  previousRecordedSeconds: number; // 이전 주 시간 (초)
  recordedSecondsDelta: number; // 시간 증감량 (초)
  currentShare: number | null; // 이번 주 점유율 (0~1)
  previousShare: number | null; // 이전 주 점유율 (0~1)
  sharePercentagePointDelta: number | null; // 점유율 포인트 증감 (%p)
  totalRecordedSecondsDelta: number; // 전체 주간 작업 시간의 총 증감 (초)
}

/**
 * [주차 간 작업량 대칭 2요인 분해 모델 (Decomposition)]
 * • 역할: 총 작업 시간의 변화를 ① '세션 횟수 요인'과 ② '세션당 지속 시간 요인'으로 대칭 분해
 * • 왜 필요한가: 작업 시간이 줄었을 때, "타이머를 덜 켜서 줄어든 것인지(빈도)" vs "세션당 집중을 짧게 해서 줄어든 것인지(지속력)" 인과관계를 밝히기 위함
 * • 어디에 쓰이는가: changeDecomposition(), EdaReportInput.eda.comparisons
 */
export interface ChangeDecompositionResult {
  current: PeriodOverviewMetrics['startedSessionWork'];
  previous: PeriodOverviewMetrics['startedSessionWork'];
  unavailableReason: string | null; // 결측치가 있어 분해가 불가능할 때의 사유
  sessionCountFactor: number | null; // 세션 수 배율 (예: 1.2배)
  meanSessionWorkFactor: number | null; // 회당 평균 집중시간 배율 (예: 0.9배)
  totalWorkFactor: number | null; // 총 작업시간 배율
  totalWorkSecondsDelta: number | null; // 총 작업시간 차이 (초)
  sessionCountContributionSeconds: number | null; // 횟수 변화로 인해 발생한 시간 변화량 (초)
  meanWorkContributionSeconds: number | null; // 지속력 변화로 인해 발생한 시간 변화량 (초)
}

/**
 * [EDA 증강 리포트 최종 입력 데이터셋 (Variant B)]
 * • 역할: 표준 WeeklyReportInput에 EDA 심층 통계 팩(`eda`)을 덧붙인 확장 데이터셋
 * • 왜 필요한가: 데이터 사이언티스트 페르소나(Variant B)에게 거시 이상치와 통계 인과관계를 주입하기 위함
 * • 어디에 쓰이는가: buildEdaReportInput(), attachEda() 반환값, B안 프롬프트 스토리라인 생성
 */
export interface EdaReportInput extends WeeklyReportInput {
  eda: {
    version: string;
    sourceSnapshotHash: string;
    definitions: Record<string, string>; // EDA_DEFINITIONS
    current: EdaPeriod; // 이번 주 EDA 심층 통계
    history: EdaPeriod[]; // 과거 4주의 EDA 심층 통계
    comparisons: {
      previousPeriod: ReportPeriodMetadata;
      durationComparable: boolean;
      currentCoverage: PeriodCoverage;
      previousCoverage: PeriodCoverage;
      changeDecomposition: ChangeDecompositionResult; // 2요인 분해
      categoryChanges: CategoryChangeItem[]; // 카테고리 %p 변동
    }[];
  };
}
