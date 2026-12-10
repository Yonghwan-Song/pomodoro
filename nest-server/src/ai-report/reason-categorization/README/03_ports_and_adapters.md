# Ports & Adapters (Hexagonal) 패턴 정리 — `reason-categorization/` 실제 코드 기준

> **목적**: Gemini Web의 항구/콘센트 비유 설명을 **실제 우리 코드베이스(`nest-server/src/ai-report/reason-categorization/`)와 1:1로 대조·교정**해, 핵심 로직·포트·어댑터·외부 SDK의 경계를 한눈에 이해할 수 있도록 정리한 문서다.

---

## 0. 추상화 요약 다이어그램 (한눈에 보기)

### A. 아키텍처 경계 & 의존성 방향 (Ports & Adapters)

```mermaid
flowchart LR
  subgraph CORE["도메인 코어 (100% 순수 TS · 외부 SDK 의존 0)"]
    ORCH["오케스트레이터 (categorize-reasons.ts)"]
    LOGIC["핵심 로직: 스킵 · 1회 재시도 · Fallback (reason-classifier.ts)"]
    PORT(["Port 계약: ReasonClassificationExecutor (types.ts)"])
    ORCH --> LOGIC
    LOGIC -->|"규격에만 의존"| PORT
  end

  subgraph ADAPTERS["어댑터 계층 (포트 구현체 · 언제든 교체 가능)"]
    GEMINI_ADAPTER["운영 어댑터: createGeminiReasonClassifier"]
    MOCK_ADAPTER["테스트 어댑터: mockExecutor (Jest)"]
    FUTURE_ADAPTER["향후 확장: OpenAI / Claude 어댑터"]
  end

  subgraph EXTERNAL["외부 세계 (남의 라이브러리 · API 서버)"]
    AI_SDK["Vercel AI SDK + Google Gemini API"]
  end

  GEMINI_ADAPTER -.->|"Port 규격 구현"| PORT
  MOCK_ADAPTER -.->|"Port 규격 구현"| PORT
  FUTURE_ADAPTER -.->|"Port 규격 구현"| PORT
  GEMINI_ADAPTER -->|"프롬프트 번역 · Zod 검증"| AI_SDK
```

### B. 런타임 실행 흐름 (재시도 & Fallback 경계)

```mermaid
sequenceDiagram
  participant Caller as 호출자 (categorize-reasons.ts)
  participant Core as 핵심 로직 (reason-classifier.ts)
  participant Adapter as 어댑터 (gemini-reason-classifier.ts)
  participant External as 외부 도구 (Vercel AI SDK / Gemini)

  Caller->>Core: classifyReasonList(eventKind, uniqueReasons, executor)
  alt uniqueReasons.length === 0
    Core-->>Caller: status = "skipped_empty" (LLM 호출 0회)
  else uniqueReasons.length > 0
    loop 최대 2회 시도 (최초 1회 + 자동 재시도 1회)
      Core->>Adapter: executor({ eventKind, reasons })
      Adapter->>External: generateText + Output.object(Zod Schema)
      External-->>Adapter: 구조화된 JSON 응답
      Adapter-->>Core: ReasonClassificationLlmOutput (categories + assignments)
    end
    alt 유효 매핑 성공
      Core-->>Caller: status = "categorized" (Map 반환)
    else 2회 모두 실패
      Core-->>Caller: status = "fallback_raw" (isFallback: true, 원문 유지)
    end
  end
```

---

## 1. 구성 요소 1:1 매핑표 (우리 코드 기준)

| 코드 요소 (실제 위치) | 실제 소프트웨어 역할 | 항구·무역 비유 | 콘센트 비유 |
|---|---|---|---|
| **핵심 로직**: `classifyReasonList()` ([reason-classifier.ts](../reason-classifier.ts#L49-L109)) | 0건 스킵·1회 자동 재시도·`fallback_raw` 정책을 소유한 순수 TS 비즈니스 로직 | 국내 본사 | 우리 집 전기 배선 |
| **포트 (Port)**: `ReasonClassificationExecutor` ([types.ts](../types.ts#L130-L133)) | 핵심 로직이 요구하는 입출력 **함수 타입 규격(계약)** | 항구 부두 규격 (컨테이너 규격) | 한국 220V 벽면 콘센트 |
| **어댑터 팩토리 (Adapter)**: `createGeminiReasonClassifier()` ([gemini-reason-classifier.ts](../gemini-reason-classifier.ts#L44-L94)) | 설정(`apiKey`, 모델명 등)을 받아 외부 SDK를 호출하고 포트 규격에 맞춰 반환하는 **번역 함수 생성기** | 전용 무역선 (원재료 싣고 가서 포장해 옴) | 110V↔220V 변환기 (돼지코) |
| **테스트용 어댑터**: `mockExecutor` ([categorize-reasons.spec.ts](../__tests__/categorize-reasons.spec.ts#L22-L54)) | 네트워크 없이 메모리에서 즉시 결과를 돌려주는 테스트용 포트 구현체 | 모의 훈련용 바지선 | 테스터기 (가짜 부하) |
| **외부 도구 (External SDK)**: `ai` (`generateText`, `Output.object`) + `@ai-sdk/google` (`createGoogle`) | 실제 Gemini HTTP 요청·Structured Output 파싱을 수행하는 외부 라이브러리·구글 서버 | 해외 하청 공장 (구글) | 미국산 110V 가전제품 |
| **인자 (Input)**: `{ eventKind, reasons }` | 어댑터 함수에 넘기는 순수 도메인 입력 | 수출 화물 (가공 전 원재료) | 보내는 입력 신호 |
| **반환값 (Output)**: `Promise<ReasonClassificationLlmOutput>` | 어댑터가 포트 규격에 맞춰 돌려주는 구조화된 결과 (`categories` + `assignments`) | 수입 화물 (우리 규격 완제품) | 돌아오는 출력 신호 |

---

## 2. Gemini Web 예시 vs 실제 우리 코드의 차이점 4가지

Gemini Web의 설명은 패턴 본질(포트·어댑터·외부 SDK의 경계)을 아주 정확히 짚었지만, **간략화된 예시 코드와 실제 우리 구현 사이에는 4가지 중요한 차이**가 있다.

1. **외부 SDK가 다름**
   - *Gemini Web 예시*: Google 공식 SDK(`geminiSdk.models.generateContent`) 직접 호출 후 `rawResponse.text` 수동 포장.
   - *우리 실제 코드*: **Vercel AI SDK (`ai` + `@ai-sdk/google`)**의 `generateText` + `Output.object({ schema: ReasonClassificationOutputSchema })`를 사용해 Zod 스키마 검증까지 어댑터 경계 안에서 끝낸다.
2. **어댑터가 단순 함수가 아니라 "팩토리 함수 + 클로저" 형태**
   - *Gemini Web 예시*: `const geminiAdapter: ReasonClassificationExecutor = async (input) => ...`
   - *우리 실제 코드*: `createGeminiReasonClassifier({ apiKey, modelName, thinkingLevel, temperature })`를 한 번 호출해 환경 설정을 클로저에 묶은 뒤, 포트 규격(`ReasonClassificationExecutor`)을 만족하는 함수를 반환한다.
3. **반환값과 책임 분담이 더 정교함**
   - *Gemini Web 예시*: `{ category: string }` 단일 문자열 반환.
   - *우리 실제 코드*: 경량 모델의 표기 흔들림을 막기 위해 `ReasonClassificationLlmOutput` (`{ categories: [{ id, label }], assignments: [{ reasonId, categoryId }] }`)을 반환한다.
   - 또한 **어댑터 안에서는 `maxRetries: 0`으로 두고 재시도를 하지 않는다.** HTTP 오류뿐 아니라 *"JSON은 왔는데 유효 배정이 0건인 오류"*까지 통합 제어하기 위해 **재시도·Fallback 정책은 전부 핵심 로직(`reason-classifier.ts`)**이 소유한다.
4. **이미 실제로 2개의 어댑터를 갈아끼워 쓰고 있음**
   - 운영/라이브 검증: `createGeminiReasonClassifier(...)`
   - 단위 테스트: `categorize-reasons.spec.ts`의 `mockExecutor`
   - 덕분에 Jest 환경에서 ESM 전용 패키지(`@ai-sdk/google`)를 전혀 로드하지 않고도 핵심 로직의 스킵·1회 재시도·부분 `fallback_raw`를 순수 TS로 빠르게 검증할 수 있었다.

---

## 3. 실제 코드 흐름 한눈에 보기

```text
[호출자: categorize-reasons.ts / ai-report.service.ts]
   │  executor(어댑터)를 주입해서 호출
   ▼
[핵심 로직: reason-classifier.ts]  ──▶  (SDK import 0개! 순수 TS)
   │  1. 고유 사유 0건이면 즉시 skipped_empty 반환
   │  2. 1 + maxRetries 루프 안에서 포트 호출:
   │       executor({ eventKind, reasons })   ◀── [포트: ReasonClassificationExecutor]
   │  3. resolveReasonToCategoryMap()로 검증·변환
   │  4. 모두 실패하면 예외 대신 fallback_raw 반환
   │
   ├──────────────(운영 환경에서 꽂는 어댑터)──────────────┐
   │                                                      ▼
   │                            [어댑터: gemini-reason-classifier.ts]
   │                              • buildReasonClassificationSystemPrompt / UserPrompt
   │                              • generateText + Output.object(Zod Schema)
   │                              • model: gemini-3.5-flash-lite, thinkingLevel: 'minimal'
   │                                                      │
   │                                                      ▼
   │                                    [외부 도구: Vercel AI SDK / Google Gemini API]
   │
   └──────────────(테스트 환경에서 꽂는 어댑터)────────────┐
                                                          ▼
                                [테스트 어댑터: categorize-reasons.spec.ts의 mockExecutor]
                                  • API 호출·비용 없이 성공 / 1회 실패 후 복구 / 2회 실패 시뮬레이션
```

---

## 4. 실제 우리 코드 발췌 (포트 vs 어댑터 경계)

```ts
// [1. Port — types.ts] 핵심 로직이 요구하는 계약 (SDK 타입이 전혀 섞이지 않음)
export type ReasonClassificationExecutor = (params: {
  eventKind: ReasonEventKind;
  reasons: string[];
}) => Promise<ReasonClassificationLlmOutput>;

// [2. Adapter Factory — gemini-reason-classifier.ts] 외부 SDK를 포트 규격으로 번역·포장
export function createGeminiReasonClassifier(
  options: GeminiReasonClassifierOptions,
): ReasonClassificationExecutor {
  const googleProvider = createGoogle({ apiKey: options.apiKey });

  return async ({ eventKind, reasons }): Promise<ReasonClassificationLlmOutput> => {
    const instructions = classifierPrompt.buildReasonClassificationSystemPrompt(eventKind);
    const prompt = classifierPrompt.buildReasonClassificationUserPrompt(eventKind, reasons);

    // [3. 외부 도구 — Vercel AI SDK + Google Gemini]
    const result = await generateText({
      model: googleProvider(modelName),
      output: Output.object({ schema: classifierPrompt.ReasonClassificationOutputSchema }),
      instructions,
      prompt,
      temperature,
      maxRetries: 0,
      providerOptions: { google: { thinkingConfig: { thinkingLevel } } },
    });

    // 우리 포트 규격(ReasonClassificationLlmOutput)으로 반환
    return result.output;
  };
}
```

### 한 줄 요약
- **Port (`ReasonClassificationExecutor`)**: *"무엇을 주고 무엇을 받을지"*를 정한 **타입 계약** (핵심 로직 편).
- **Adapter (`createGeminiReasonClassifier`)**: 그 계약에 맞춰 **외부 SDK를 호출·번역해 주는 우리가 짠 래퍼 함수** (외부 세계와의 경계).
- **External SDK (`ai`, `@ai-sdk/google`)**: 어댑터 안에서만 숨겨 쓰는 **남의 도구**. 나중에 OpenAI나 Anthropic으로 바꿔도 어댑터 파일 1개만 새로 만들면 `reason-classifier.ts`와 `types.ts`는 단 한 줄도 수정할 필요가 없다.
