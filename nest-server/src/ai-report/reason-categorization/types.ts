/**
 * [역할 / 계층]
 * - 2단계 사유 카테고리화 모듈(`reason-categorization/`)의 공용 도메인 계약 & 타입 정의.
 *
 * [타입 위계질서 (Input → LLM 계약 → 단일 결과 → 주간 오케스트레이터 출력)]
 * 1. 입력 소스 (1단계 session-analysis에서 필요한 필드만 Pick — ISP)
 *    ├─ PauseReasonSource          (totalPauseDurationMs, pauseReasonStats)
 *    │   └─ GroupedPauseReasonSource<TKey>
 *    └─ EarlyEndReasonSource       (genuineEarlyEndedCount, genuineEarlyEndReasonStats)
 *        └─ GroupedEarlyEndReasonSource<TKey>
 *
 * 2. LLM 경계 계약 (단일 호출 사전+인덱스 매핑)
 *    IndexedReasonText[] ──(ReasonClassificationExecutor)──▶ ReasonClassificationLlmOutput
 *                                                              ├─ categories: IndexedCategoryLabel[]
 *                                                              └─ assignments: ReasonIdToCategoryId[]
 *    ──(resolveReasonToCategoryMap)──▶ ReasonToCategoryMapResult ──▶ ReasonClassificationOutcome (ReasonClassificationMeta + reasonToCategoryMap)
 *
 * 3. 재합산 출력 (단일 스코프 / 그룹별)
 *    ├─ PauseReasonCategorizationResult      (stats: CategorizedPauseReasonStat[], rawStats)
 *    │   └─ GroupedPauseReasonCategorization<TKey>
 *    └─ EarlyEndReasonCategorizationResult   (stats: CategorizedEarlyEndReasonStat[], rawStats)
 *        └─ GroupedEarlyEndReasonCategorization<TKey>
 *
 * 4. 최상위 오케스트레이터 입출력
 *    WeeklyReasonCategorizationInput ──(categorizeWeeklyReasons)──▶ WeeklyReasonCategorizationResult
 */
import type {
  DayOfWeekKst,
  EarlyEndReasonStat,
  PauseReasonStat,
  PomoCompletionAnalysis,
  PomoPauseAnalysis,
  TimePeriodBucket,
} from '../session-analysis';

/**
 * 2단계 일시정지 사유 재합산에 실제로 필요한 최소 입력 계약 (ISP)
 * - 구조적 타이핑으로 1단계 `PomoPauseAnalysis`를 그대로 전달할 수 있다.
 */
export type PauseReasonSource = Pick<
  PomoPauseAnalysis,
  'totalPauseDurationMs' | 'pauseReasonStats'
>;

/**
 * 2단계 조기종료 사유 재합산에 실제로 필요한 최소 입력 계약 (ISP)
 * - 구조적 타이핑으로 1단계 `PomoCompletionAnalysis`를 그대로 전달할 수 있다.
 * - 1단계 `PomoCompletionAnalysis`는 `allEarlyEnd*` 원본 통계를 그대로 유지하지만,
 *   2단계 사유 분류는 생산성 마이너스(계획 미달 중단) 개선에 집중하기 위해 `genuineEarlyEnded`만 대상으로 삼는다.
 */
export type EarlyEndReasonSource = Pick<
  PomoCompletionAnalysis,
  'genuineEarlyEndedCount' | 'genuineEarlyEndReasonStats'
>;

/** 그룹별 일시정지 사유 입력 맵 */
export type GroupedPauseReasonSource<TKey extends string> = Record<
  TKey,
  PauseReasonSource
>;

/** 그룹별 조기종료 사유 입력 맵 */
export type GroupedEarlyEndReasonSource<TKey extends string> = Record<
  TKey,
  EarlyEndReasonSource
>;

/** 2단계 사유 분류 대상 사건 유형 (일시정지 vs 조기종료) */
export type ReasonEventKind = 'pause' | 'earlyEnd';

/** 사용자가 입력한 정규화된 원문 사유 텍스트 (예: "의자 삐그덕거려서 자리 옮김") */
export type ReasonText = string;

/** LLM이 생성하거나 누락 시 보정('기타')된 상위 카테고리 라벨 (예: "좌석·환경") */
export type CategoryLabel = string;

/**
 * 2단계 사유 분류 처리 상태
 * - categorized   : LLM이 고유 사유를 정상 분류해 카테고리별로 재합산 완료
 * - skipped_empty : null 제외 고유 원문 사유가 0건이라 LLM 호출을 생략
 *   - 발생 조건: 기록 자체가 0건이거나, 기록은 있으나 사유가 전부 미기입(`null`)이라 `uniqueReasons`가 빈 배열 `[]`일 때
 *   - 별도 분리 이유:
 *     1. 불필요한 LLM API 호출 차단 (비용·지연 시간 절약)
 *     2. `fallback_raw`와 구분 — 둘 다 빈 Map이지만 `skipped_empty`는 장애가 아닌 정상 상태(`isFallback: false`)이므로 캐싱을 정상 허용
 *     3. 미기입(`null`) 사유만 있을 때도 재합산 정상 경로를 타 `stats: [{ category: null, ... }]`로 정상 집계 (억지로 `stats: []`로 비우지 않음)
 * - fallback_raw  : 1회 재시도 후에도 LLM 분류에 실패해 1단계 원문 그대로 정직하게 반환 (`isFallback: true`, `stats: []`, `rawStats` 보존)
 */
export type ReasonCategorizationStatus =
  'categorized' | 'skipped_empty' | 'fallback_raw';

/** LLM 누락/이상 categoryId 방어용 기본 라벨 */
export const FALLBACK_OTHER_CATEGORY_LABEL: CategoryLabel = '기타';

/** LLM 자유 라벨 과분할 방지용 최대 카테고리 개수 */
export const MAX_GENERATED_CATEGORIES = 6;

/** 카테고리 라벨 최대 글자 수 (Zod 스키마 폭주 방지용 넉넉한 상한) */
export const MAX_CATEGORY_LABEL_LENGTH = 30;

/** LLM 입력 단위 (인덱스 기반 매칭용) */
export interface IndexedReasonText {
  reasonId: number;
  text: ReasonText;
}

/** LLM 출력 JSON 내 사전(카테고리 ID + 라벨) 항목 */
export interface IndexedCategoryLabel {
  id: number;
  label: CategoryLabel;
}

/** LLM 출력 JSON 내 개별 사유 배정 항목 (`reasonId` → `categoryId` 쌍) */
export interface ReasonIdToCategoryId {
  reasonId: number;
  categoryId: number;
}

/**
 * LLM Structured Output 전체 응답 계약
 *
 * [왜 `categories` 사전 + `assignments` 번호 매핑으로 분리했는가?]
 * - 각 사유마다 LLM이 카테고리 문자열을 매번 직접 타이핑하게 두면, 같은 의미라도
 *   `"식사/간식"` vs `"식사 / 간식"` vs `"식사 및 간식"`처럼 표기 흔들림(label drift)이 생겨
 *   순수 TS 재합산 시 서로 다른 카테고리로 쪼개지는 문제가 발생한다.
 * - 이를 구조적으로 차단하기 위해 단일 JSON 응답 안에서
 *   1) `categories`에 이번 주 카테고리 사전(`id`, `label`)을 먼저 한 번만 정의하고,
 *   2) `assignments`에서는 원문·라벨 문자열 대신 숫자 `reasonId` → `categoryId`만 참조하게 강제한다.
 * - 동일 구조의 Zod 스키마 및 파서는 `reason-classifier-prompt.ts`의 `ReasonClassificationOutputSchema` 참고.
 */
//1. 여기까지는 그냥 LLM이 만들어주는 것이니까 어떤 의문도 갖지 않고 있음. 그런데,
export interface ReasonClassificationLlmOutput {
  categories: IndexedCategoryLabel[];
  assignments: ReasonIdToCategoryId[];
}

/**2. `resolveReasonToCategoryMap`의 정규화 결과 */
export interface ReasonToCategoryMapResult {
  reasonToCategoryMap: Map<ReasonText, CategoryLabel>;
  assignedValidCount: number;
  omittedFallbackCount: number;
}

/**
 * 단일 사건(pause 또는 earlyEnd) 분류 실행 과정에서 발생하는 상태·진단 메타데이터
 * - `isFallback`: `status === 'fallback_raw'` 여부 (4단계 스냅샷 영구 캐싱 방지 신호)
 */
export interface ReasonClassificationMeta {
  eventKind: ReasonEventKind;
  status: ReasonCategorizationStatus;
  isFallback: boolean;
  errorMessage: string | null;
  /** LLM이 일부 reasonId를 누락하거나 잘못된 categoryId를 반환해 '기타'로 보정한 건수 */
  omittedFallbackCount: number;
}

/**
 * 단일 사건(pause 또는 earlyEnd) 분류 실행 결과
 * - `reasonToCategoryMap`: 정규화된 원문 문자열 → 카테고리 라벨 매핑표
 * - `isFallback`: `status === 'fallback_raw'` 여부 (4단계 스냅샷 영구 캐싱 방지 신호)
 * 3.
 */
export interface ReasonClassificationOutcome extends ReasonClassificationMeta {
  reasonToCategoryMap: ReadonlyMap<ReasonText, CategoryLabel>;
}

/** LLM 호출을 추상화한 분류 실행기 포트 (테스트 시 Mock 주입 용도) */
export type ReasonClassificationExecutor = (params: {
  eventKind: ReasonEventKind;
  reasons: ReasonText[];
}) => Promise<ReasonClassificationLlmOutput>;

/** 지표 2A: 카테고리별로 재합산된 일시정지 사유 항목 (단위: ms / 0~1 소수, 원문 보존) */
// IMPT: What I want from LLM ultimately
export interface CategorizedPauseReasonStat {
  category: CategoryLabel | null; // LLM 자유 라벨 (미기입 버킷은 null)
  count: number; // 카테고리 내 pause 총 건수
  totalDurationMs: number; // 카테고리 내 pause 총 시간 (ms, 1ms 오차 없음)
  /**
   * 2단계 카테고리 합산 일시정지 시간 비중 (0 ~ 1 소수).
   * - 분자: 이 `category`에 묶인 원문 사유들의 `totalDurationMs` 합계 (= Σ `rawReasons[i].totalDurationMs`)
   * - 분모: 같은 스코프의 전체 일시정지 시간 (`PomoPauseAnalysis.totalPauseDurationMs`, 1단계 `PauseReasonStat.durationRatio`와 분모 동일)
   */
  durationRatio: number;
  rawReasons: PauseReasonStat[]; // 1단계 원문 집계 항목들 (최종 리포트 세부 맥락 보존)
}

/** 지표 2B: 카테고리별로 재합산된 조기종료 사유 항목 (단위: 0~1 소수, 원문 보존) */
// IMPT: What I want from LLM ultimately
export interface CategorizedEarlyEndReasonStat {
  category: CategoryLabel | null; // LLM 자유 라벨 (미기입 버킷은 null)
  count: number; // 카테고리 내 조기종료 세션 수
  /**
   * 2단계 카테고리 합산 조기종료 건수 비중 (0 ~ 1 소수).
   * - 분자: 이 `category`에 묶인 원문 사유들의 `count` 합계 (= Σ `rawReasons[i].count`)
   * - 분모: 같은 스코프의 진짜(계획 미달) 조기종료 전체 건수 (`PomoCompletionAnalysis.genuineEarlyEndedCount`, 1단계 `genuineEarlyEndReasonStats`의 `countRatio`와 분모 동일)
   */
  countRatio: number;
  rawReasons: EarlyEndReasonStat[]; // 1단계 원문 집계 항목들 (최종 리포트 세부 맥락 보존)
}

/** 지표 2A: 단일 스코프 일시정지 사유 카테고리화 결과 */
export interface PauseReasonCategorizationResult {
  status: ReasonCategorizationStatus;
  isFallback: boolean;
  errorMessage: string | null;
  /** categorized / skipped_empty 시 카테고리별 재합산 결과, fallback_raw 시 빈 배열 */
  stats: CategorizedPauseReasonStat[];
  /** 항상 1단계 원본 유지 (fallback_raw 시 UI/최종 리포트 LLM이 그대로 활용) */
  // NOTE: Each `CategorizedPauseReasonStat` also has a `rawReasons` field of the same type,
  // but it only contains the reasons belonging to that specific `category`.
  // In contrast, this `rawStats` holds the flat, ungrouped list of all raw reasons across every category.
  rawStats: PauseReasonStat[];
}

/** 지표 2B: 단일 스코프 진짜(계획 미달) 조기종료 사유 카테고리화 결과 */
export interface EarlyEndReasonCategorizationResult {
  status: ReasonCategorizationStatus;
  isFallback: boolean;
  errorMessage: string | null;
  /** categorized / skipped_empty 시 카테고리별 재합산 결과, fallback_raw 시 빈 배열 */
  stats: CategorizedEarlyEndReasonStat[];
  /** 항상 1단계 원본 유지 (fallback_raw 시 UI/최종 리포트 LLM이 그대로 활용) */
  rawStats: EarlyEndReasonStat[];
}

/** 그룹별 일시정지 사유 카테고리화 결과 맵 */
export type GroupedPauseReasonCategorization<TKey extends string> = Record<
  TKey,
  PauseReasonCategorizationResult
>;

/** 그룹별 진짜(계획 미달) 조기종료 사유 카테고리화 결과 맵 */
export type GroupedEarlyEndReasonCategorization<TKey extends string> = Record<
  TKey,
  EarlyEndReasonCategorizationResult
>;

/**
 * 2단계 주간 사유 카테고리화 오케스트레이터 입력
 *
 * [전제(불변식): 전체집합(`total`) vs 분할(부분집합)]
 * - LLM 분류용 고유 원문 사유는 주간 전체집합인 `pauseAnalysis` / `completionAnalysis`에서만 수집한다.
 * - 선택적 그룹 필드(`*ByTimePeriod`, `*ByDayOfWeek`)는 그룹별 재합산이 필요할 때만 넘기며,
 *   넘겨주는 그룹 데이터는 반드시 `pauseAnalysis` / `completionAnalysis`와 동일한 주간 데이터에서
 *   파생된 분할(부분집합)이어야 한다.
 * - 1단계 `session-analysis/` 정상 파이프라인에서는 이 포함 관계가 수학적으로 항상 보장되며,
 *   예외적으로 `total`에 없는 사유가 섞여 들어오더라도 재합산 단계 `resolveCategoryKey`가 `'기타'`로 안전 보정한다.
 */
export interface WeeklyReasonCategorizationInput {
  pauseAnalysis: PauseReasonSource;
  completionAnalysis: EarlyEndReasonSource;
  pauseByTimePeriod?: GroupedPauseReasonSource<TimePeriodBucket>;
  pauseByDayOfWeek?: GroupedPauseReasonSource<DayOfWeekKst>;
  completionByTimePeriod?: GroupedEarlyEndReasonSource<TimePeriodBucket>;
  completionByDayOfWeek?: GroupedEarlyEndReasonSource<DayOfWeekKst>;
}

/** 2단계 주간 사유 카테고리화 오케스트레이터 출력 */
export interface WeeklyReasonCategorizationResult {
  /** pause 또는 earlyEnd 중 하나라도 fallback_raw가 발생했는지 여부 (캐싱 보호 신호) */
  hasAnyFallback: boolean;
  pause: {
    status: ReasonCategorizationStatus;
    isFallback: boolean;
    errorMessage: string | null;
    total: PauseReasonCategorizationResult;
    byTimePeriod?: GroupedPauseReasonCategorization<TimePeriodBucket>;
    byDayOfWeek?: GroupedPauseReasonCategorization<DayOfWeekKst>;
  };
  earlyEnd: {
    status: ReasonCategorizationStatus;
    isFallback: boolean;
    errorMessage: string | null;
    total: EarlyEndReasonCategorizationResult;
    byTimePeriod?: GroupedEarlyEndReasonCategorization<TimePeriodBucket>;
    byDayOfWeek?: GroupedEarlyEndReasonCategorization<DayOfWeekKst>;
  };
}
