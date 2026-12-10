/**
 * [역할 / 계층]
 * - 2단계 사유 분류의 "Gemini LLM 어댑터" (이 모듈에서 유일하게 `ai` / `@ai-sdk/google` SDK에 의존).
 * - `ReasonClassificationExecutor` 포트 구현체를 생성하며, 재시도·Fallback 정책은 `reason-classifier.ts`에 위임한다.
 *
 * [호출 구도 & 실행 흐름]
 * createGeminiReasonClassifier({ apiKey, modelName?, thinkingLevel?, temperature? })
 *   └─▶ 반환: ReasonClassificationExecutor 함수
 *         └─ 호출 시 ({ eventKind, reasons }):
 *              ├─▶ classifierPrompt.buildReasonClassificationSystemPrompt(eventKind)
 *              ├─▶ classifierPrompt.buildReasonClassificationUserPrompt(eventKind, reasons)
 *              ├─▶ generateText({ model: gemini-3.5-flash-lite, output: Output.object(Schema),
 *              │                  temperature: 0, maxRetries: 0, thinkingLevel: 'minimal' })
 *              └─▶ 반환: result.output (ReasonClassificationLlmOutput)
 */
// [패키지 소속 참고] 아래 두 패키지는 Google 공식 SDK(`@google/genai`)나 JS 표준이 아니라 둘 다 Vercel AI SDK 소속이다.
// - `@ai-sdk/google`: Vercel(`@ai-sdk` 조직)이 만든 Google Gemini 연결용 프로바이더 어댑터 (`createGoogle` 제공)
// - `ai`: Vercel이 npm 패키지명 `ai`를 선점해 쓰는 통합 추상화 코어 (`generateText`, `Output.object` 등 모델 공통 인터페이스 제공)
import { createGoogle, type GoogleLanguageModelOptions } from '@ai-sdk/google';
import { generateText, Output } from 'ai';
import * as classifierPrompt from './reason-classifier-prompt';
import type {
  ReasonClassificationExecutor,
  ReasonClassificationLlmOutput,
  ReasonEventKind,
} from './types';

/** 2단계 경량 사유 분류 기본 Gemini 모델 (비용·속도 최적화) */
export const DEFAULT_REASON_CLASSIFIER_MODEL = 'gemini-3.5-flash-lite';

/** Gemini 사유 분류기 생성 옵션 */
export interface GeminiReasonClassifierOptions {
  apiKey: string;
  modelName?: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  temperature?: number;
}

/**
 * Vercel AI SDK(`generateText` + `Output.object`) 기반 Gemini 경량 사유 분류 실행기를 생성한다.
 * - `ai-report.service.ts`의 본 리포트용 모델(`thinkingLevel: 'high'`)과 분리해
 *   기본 `gemini-3.5-flash-lite` + `thinkingLevel: 'minimal'`로 빠르고 결정적으로 분류한다.
 */
export function createGeminiReasonClassifier(
  options: GeminiReasonClassifierOptions,
): ReasonClassificationExecutor {
  const modelName: string =
    options.modelName !== undefined && options.modelName.trim().length > 0
      ? options.modelName.trim()
      : DEFAULT_REASON_CLASSIFIER_MODEL;
  const thinkingLevel: 'minimal' | 'low' | 'medium' | 'high' =
    options.thinkingLevel ?? 'minimal';
  // NOTE: `temperature`: 다음 토큰 선택 시 확률 분포의 무작위성(창의성)을 조절하는 값 (보통 0~2).
  // 0에 가까울수록 확률이 가장 높은 토큰만 일관되게 선택하므로, 창의적 글쓰기가 아닌 분류·JSON 추출 작업에서는 기본값 0을 사용한다.
  const temperature: number = options.temperature ?? 0;
  // `apiKey`와 Google REST API 기본 주소·헤더를 미리 묶어둔 모델 생성용 래퍼 (이 시점엔 네트워크 요청 없음).
  const googleProvider = createGoogle({
    apiKey: options.apiKey,
  });

  return async ({
    eventKind,
    reasons,
  }: {
    eventKind: ReasonEventKind;
    reasons: string[];
  }): Promise<ReasonClassificationLlmOutput> => {
    const instructions: string =
      classifierPrompt.buildReasonClassificationSystemPrompt(eventKind);
    const prompt: string = classifierPrompt.buildReasonClassificationUserPrompt(
      eventKind,
      reasons,
    );

    // DESIGN:
    // `googleProvider(modelName)`은 Google Gemini REST API 엔드포인트로 HTTP POST를 보내는 메서드(`doGenerate`)를 품은 래퍼 객체다.
    // 아래 `generateText`가 내부에서 그 메서드를 호출해 실제 Google API 요청을 날리고, 응답 JSON을 Zod 스키마로 검증해 반환한다.
    const result = await generateText({
      model: googleProvider(modelName),
      output: Output.object({
        schema: classifierPrompt.ReasonClassificationOutputSchema,
      }),
      // `instructions`(개발자 고정 규칙 → Gemini `systemInstruction`, 구 `system`)와 `prompt`(DB에서 꺼낸 사용자 자유 텍스트 → `role: "user"`)를
      // 권한·역할 경계로 분리해 간접 프롬프트 인젝션 및 지시/데이터 혼동을 방지한다. (상세: `./README/04_system_vs_user_prompt.md`)
      instructions,
      prompt,
      temperature,
      // 재시도는 `classifyReasonList`에서 스키마 오류까지 통합 제어하므로 SDK 내부 재시도는 비활성화한다.
      maxRetries: 0,
      providerOptions: {
        google: {
          thinkingConfig: {
            thinkingLevel,
          },
        } satisfies GoogleLanguageModelOptions,
      },
    });

    return result.output;
  };
}
