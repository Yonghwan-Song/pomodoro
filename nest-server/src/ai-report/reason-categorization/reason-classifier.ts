/**
 * [역할 / 계층]
 * - 2단계 사유 분류의 "순수 TS 실행 제어 레이어" (LLM SDK 의존성 없음).
 * - 실제 Gemini 호출은 `executor` 포트로 주입받으며, 이 파일은 0건 스킵·자동 재시도·정직한 Fallback 정책만 책임진다.
 *
 * [호출 구도 & 실행 흐름]
 * categorizeWeeklyReasons()  (categorize-reasons.ts, Promise.all 병렬 호출)
 *   └─▶ classifyReasonList(eventKind, uniqueReasons, executor, options)
 *         ├─ 1) uniqueReasons.length === 0
 *         │      └─▶ 즉시 반환: status = 'skipped_empty' (LLM 호출 0회)
 *         ├─ 2) 1 + maxRetries(기본 2회 = 총 3회) 시도 루프 + 지수 백오프(1초 → 2초):
 *         │      ├─▶ executor({ eventKind, reasons })             // 주입된 LLM 어댑터 호출 (gemini-reason-classifier.ts)
 *         │      ├─▶ classifierPrompt.resolveReasonToCategoryMap() // 사전+인덱스 → Map<ReasonText, CategoryLabel> 변환
 *         │      ├─▶ assignedValidCount === 0 이면 예외 발생 → 백오프 대기 후 재시도 트리거
 *         │      └─▶ 성공 시 반환: status = 'categorized' (isFallback: false)
 *         └─ 3) 모든 시도 실패 시 예외를 삼키고 안전하게 반환:
 *                ├─▶ formatErrorMessage(lastError)
 *                └─▶ status = 'fallback_raw' (isFallback: true, 원문 유지 신호)
 *
 * [입출력 타입 관계]
 * - 입력 포트: ReasonClassificationExecutor (실제 구현: createGeminiReasonClassifier / 테스트: Mock)
 * - 중간 계약: ReasonClassificationLlmOutput ──(resolveReasonToCategoryMap)──▶ ReasonToCategoryMapResult
 * - 최종 출력: ReasonClassificationOutcome ('categorized' | 'skipped_empty' | 'fallback_raw')
 */
import * as classifierPrompt from './reason-classifier-prompt';
import type {
  CategoryLabel,
  ReasonToCategoryMapResult,
  ReasonClassificationExecutor,
  ReasonClassificationLlmOutput,
  ReasonClassificationOutcome,
  ReasonEventKind,
  ReasonText,
} from './types';

/** 2단계 사유 분류 실패 시 자동 재시도 횟수 (최초 1회 + 자동 재시도 2회 = 총 3회 시도) */
export const DEFAULT_REASON_CLASSIFIER_MAX_RETRIES = 2;

/** 2단계 사유 분류 재시도 지수 백오프 기본 대기 시간 (1차 실패 후 1초 → 2차 실패 후 2초) */
export const DEFAULT_REASON_CLASSIFIER_BASE_RETRY_DELAY_MS = 1_000;

/** `classifyReasonList` 실행 옵션 */
export interface ClassifyReasonListOptions {
  /** 최초 호출 실패 시 추가 재시도 횟수 (기본값: 2) */
  maxRetries?: number; // QQQ: 아니 여기에 왜 optional이 있는거지?.. 만약 optional이면 유의미한 field가 하나도 없는 경우도 가능하다는건데?.. Default값 할당하려고 한거구나.. 맞나?
  /** 지수 백오프 초기 대기 시간 ms (`attempt`번째 실패 후 `baseRetryDelayMs * 2^attempt` 대기, 기본값: 1,000ms) */
  baseRetryDelayMs?: number;
  /** 테스트에서 실제 타이머 없이 대기 시간을 검증하기 위한 sleep 주입 훅 */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * 단일 사건(`pause` 또는 `earlyEnd`)의 고유 원문 사유 목록을 분류한다.
 * - 고유 사유가 0건이면 LLM 호출을 스킵하고 `skipped_empty`를 반환한다.
 * - 호출 또는 파싱이 실패하면 지수 백오프(기본 1초 → 2초)로 최대 `maxRetries`(기본 2회) 자동 재시도한다.
 * - 최종 실패 시 예외를 밖으로 던지지 않고 `fallback_raw` (`isFallback: true`)를 반환해
 *   주간 리포트 전체가 중단되지 않도록 보호한다.
 */
export async function classifyReasonList(
  eventKind: ReasonEventKind,
  uniqueReasons: readonly ReasonText[],
  executor: ReasonClassificationExecutor,
  options?: ClassifyReasonListOptions,
): Promise<ReasonClassificationOutcome> {
  // 1) 분류할 고유 사유가 없으면 LLM 호출을 생략하고 즉시 반환
  if (uniqueReasons.length === 0) {
    return {
      eventKind,
      status: 'skipped_empty',
      isFallback: false,
      errorMessage: null,
      reasonToCategoryMap: new Map<ReasonText, CategoryLabel>(),
      omittedFallbackCount: 0,
    };
  }

  const maxRetries: number = Math.max(
    0,
    options?.maxRetries ?? DEFAULT_REASON_CLASSIFIER_MAX_RETRIES,
  );
  const baseRetryDelayMs: number = Math.max(
    0,
    options?.baseRetryDelayMs ?? DEFAULT_REASON_CLASSIFIER_BASE_RETRY_DELAY_MS,
  );
  const sleepFn: (ms: number) => Promise<void> = options?.sleep ?? waitMs;
  const totalAttempts: number = 1 + maxRetries;
  let lastError: unknown = null;

  for (let attempt: number = 0; attempt < totalAttempts; attempt += 1) {
    try {
      const llmOutput: ReasonClassificationLlmOutput = await executor({
        eventKind,
        reasons: [...uniqueReasons],
      });
      const resolvedMapResult: ReasonToCategoryMapResult =
        classifierPrompt.resolveReasonToCategoryMap(uniqueReasons, llmOutput); // NOTE: Any error is not supposed to be thrown by this function.

      // IMPT: Error is thrown here manually.. not inside the resolveReasonToCategoryMap function above.
      if (resolvedMapResult.assignedValidCount === 0) {
        throw new Error(
          `LLM returned zero valid reason assignments for ${eventKind} (${uniqueReasons.length} inputs).`,
        );
      }

      // 2) 시도 성공 시 재시도 루프를 즉시 종료하고 결과 반환
      return {
        eventKind,
        status: 'categorized',
        isFallback: false,
        errorMessage: null,
        reasonToCategoryMap: resolvedMapResult.reasonToCategoryMap,
        omittedFallbackCount: resolvedMapResult.omittedFallbackCount,
      };
    } catch (error: unknown) {
      // NOTE: 1. executor함수 - gemini api관련, zod schema 검증 관련 2. assignedValidCount === 0일때 manually throw한 에러.
      lastError = error;

      const hasRemainingAttempts: boolean = attempt < totalAttempts - 1;
      if (hasRemainingAttempts) {
        const delayMs: number = computeRetryDelayMs({
          attemptIndex: attempt,
          baseRetryDelayMs,
        });
        if (delayMs > 0) {
          await sleepFn(delayMs);
        }
      }
    }
  }

  // 3) 모든 시도가 실패(catch)해 루프를 끝까지 통과한 경우에만 fallback 반환
  return {
    eventKind,
    status: 'fallback_raw',
    isFallback: true,
    errorMessage: formatErrorMessage(lastError),
    reasonToCategoryMap: new Map<ReasonText, CategoryLabel>(),
    omittedFallbackCount: 0,
  };
}

/** 실패 회차(`attemptIndex`, 0부터 시작)에 따른 지수 백오프 대기 시간(ms)을 계산한다. */
function computeRetryDelayMs({
  attemptIndex,
  baseRetryDelayMs,
}: {
  attemptIndex: number;
  baseRetryDelayMs: number;
}): number {
  return baseRetryDelayMs * 2 ** attemptIndex;
}

/** 지정된 밀리초 동안 비동기 대기한다. */
function waitMs(ms: number): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    setTimeout(resolve, ms);
  });
}

/** 알 수 없는 예외 객체를 로깅/진단용 단일 문자열 메시지로 정규화한다. */
function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return 'Unknown reason classification error';
}
