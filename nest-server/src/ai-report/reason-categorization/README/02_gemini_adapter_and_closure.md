# Gemini Adapter, 클로저, 그리고 LLM API 호출 구조

> **대상 파일**: [`../gemini-reason-classifier.ts`](../gemini-reason-classifier.ts)  
> **함께 보기**: [01_reading_guide.md](./01_reading_guide.md), [03_ports_and_adapters.md](./03_ports_and_adapters.md)

`gemini-reason-classifier.ts`는 `reason-categorization/` 모듈 전체에서 **유일하게 AI SDK(`ai`, `@ai-sdk/google`)에 의존하며 실제 Gemini API 호출을 수행하는 어댑터(Adapter)** 파일입니다.

> **패키지 소속 참고**: `ai`와 `@ai-sdk/google`은 Google 공식 SDK(`@google/genai`)나 JS 표준이 아니라 **둘 다 Vercel AI SDK 소속**입니다.
> - `ai`: Vercel의 통합 추상화 코어 (`generateText`, `Output.object`)
> - `@ai-sdk/google`: Vercel(`@ai-sdk` 조직)이 만든 Google Gemini 연결용 프로바이더 어댑터 (`createGoogle`)

---

## 0. 이름만 보고 감 잡는 3단어 치트시트 (`Factory` · `Provider` · `Adapter`)

코드에서 아래 세 단어가 보이면 교과서 정의보다 **영어 단어의 역할 감각**으로 바로 읽으면 됩니다.

1. **`Factory` (보통 `create...`로 시작하는 함수)** — *"지금 당장 일하는 애가 아니라, 설정을 받아 일할 놈을 찍어내 돌려주는 함수"*
   - `createGoogle({ apiKey })`: 지금 API 호출 안 함. `apiKey`가 세팅된 `googleProvider`를 생성해 반환.
   - `createGeminiReasonClassifier({ apiKey, modelName })`: 지금 분류 안 함. 실제 분류할 `executor` 함수를 생성해 반환.
2. **`Provider` (`...Provider`)** — *"공급자(조달 창구). 내가 필요한 리소스/모델을 요청하면 꺼내다 주는 놈"*
   - `googleProvider('gemini-3.5-flash-lite')`: *"구글 공급자야, `gemini-3.5-flash-lite` 모델 핸들 하나 꺼내줘."* (`axios.create({ baseURL, headers })`로 인증된 클라이언트를 만들어 두는 것과 비슷하며, 이 시점에는 네트워크 요청이 나가지 않음. 실제 HTTP 요청은 `await generateText(...)` 시점에 발생.)
   - NestJS의 Provider(`PG_DB_BY_DRIZZLE` 등)나 React의 `<ThemeProvider>`도 모두 *"하위 코드에 필요한 걸 공급해 주는 창구"*라는 같은 의미.
3. **`Port` & `Adapter`** — *"Port = 콘센트 구멍(규격), Adapter = 돼지코(변환기)"*
   - Port: `ReasonClassificationExecutor` (*"사유 목록 넣으면 카테고리 결과 돌려주는 함수 규격"*)
   - Adapter: `gemini-reason-classifier.ts` (*"외부 Vercel AI SDK를 감싸 위 규격에 맞게 끼워주는 번역기"*)

> **한 줄 연결**: **`createGoogle`(공장)**이 **`googleProvider`(구글 모델 공급자)**를 만들어 주고, 그걸 감싼 **`createGeminiReasonClassifier`(어댑터 공장)**가 우리 규격(**Port**)에 맞는 함수를 찍어낸다.

---

## 1. Port & Adapter가 여기서 어떻게 맞물리는가?

```text
[코어 (SDK 비의존)]                        [어댑터 (SDK 전담)]
categorize-reasons.ts                      gemini-reason-classifier.ts
  └─▶ reason-classifier.ts                   └─ createGeminiReasonClassifier(options)
        └─▶ executor({ eventKind, reasons }) ──▶ 반환된 클로저 함수 (Port 구현체)
              ▲                                     └─▶ generateText(...)  ← 실제 Gemini HTTP 호출
              │
   Port: ReasonClassificationExecutor (../types.ts)
```

- **Port ([`../types.ts`](../types.ts))**: `ReasonClassificationExecutor` 함수 타입(`({ eventKind, reasons }) => Promise<ReasonClassificationLlmOutput>`)만 정의합니다. 코어 레이어(`categorize-reasons.ts`, `reason-classifier.ts`)는 이 시그니처만 알고 Gemini인지 테스트용 Mock인지 전혀 모릅니다.
- **Adapter ([`../gemini-reason-classifier.ts`](../gemini-reason-classifier.ts))**: 위 포트 규격에 맞춰 실제 Gemini API를 호출하는 함수를 생성해 반환합니다.
- **클로저(Closure) 팩토리를 쓴 이유**: `apiKey`, `modelName`, `thinkingLevel`, `temperature` 같은 **Gemini 전용 설정을 바깥 팩토리 함수에 숨겨두고**, 코어에는 오직 `({ eventKind, reasons })`만 넘기면 되도록 인터페이스를 단순하게 맞추기 위함입니다. (클래스로 치면 `constructor(options)`에 필드를 저장하고 `execute()` 메서드만 노출하는 것과 같습니다.)

---

## 2. 반환된 클로저가 캡처·참조하는 바깥 스코프 변수

`createGeminiReasonClassifier(options)`의 실행이 끝난 뒤에도 반환된 `async` 함수는 아래 변수들을 기억(캡처)하고 사용합니다.

### 바깥 함수 스코프(`createGeminiReasonClassifier`)에서 캡처한 지역 변수 (4개)
| 변수명 | 역할 |
| :--- | :--- |
| `googleProvider` | `apiKey`가 바인딩된 Google AI 프로바이더 인스턴스 (`createGoogle({ apiKey })` 반환값) |
| `modelName` | 기본값 처리가 끝난 모델 ID 문자열 (기본: `'gemini-3.5-flash-lite'`) |
| `temperature` | 샘플링 온도 (기본: `0`) |
| `thinkingLevel` | 추론 강도 (기본: `'minimal'`) |

*(매개변수 `options` 자체는 클로저 내부에서 직접 참조하지 않고, 위 4개 변수에 이미 정규화·생성된 결과만 캡처합니다. `options.apiKey`는 `googleProvider` 내부로 넘어가 간접 유지됩니다.)*

### 모듈 최상위 스코프(`import`)에서 참조하는 식별자 (3개)
- `classifierPrompt` (`../reason-classifier-prompt.ts` 네임스페이스)
- `generateText` (`ai`)
- `Output` (`ai`)

---

## 3. AI / LLM 관련 변수·함수 총정리 (실행 흐름 순)

### ① 모델·인증 준비 (바깥 스코프에서 1회 생성 → 클로저 캡처)
| 식별자 | 출처 | 역할 |
| :--- | :--- | :--- |
| `createGoogle` | `@ai-sdk/google` | `apiKey`를 묶어 Google Gemini API 호출용 프로바이더 팩토리(`googleProvider`)를 생성 |
| `googleProvider(modelName)` | 내부 클로저 | 사용할 구체 모델 객체 선택 (기본 `'gemini-3.5-flash-lite'`) |
| `temperature` | 옵션 (기본 `0`) | 생성 무작위성 제어. `0`으로 두어 분류 결과를 최대한 일관적·결정적으로 유지 |
| `thinkingLevel` / `GoogleLanguageModelOptions` | `@ai-sdk/google` | Gemini 전용 `thinkingConfig` 옵션. 기본 `'minimal'`로 깊은 추론을 생략해 속도·비용 최적화 |

### ② 프롬프트 & 출력 스키마 조립 (클로저 호출 때마다 동적 조립)
| 식별자 | 출처 | 역할 |
| :--- | :--- | :--- |
| `instructions` | `classifierPrompt.buildReasonClassificationSystemPrompt(eventKind)` | 시스템 지시문 (`ai v7`에서 구 `system` 대체. 역할·사건 정의·추상화 원칙·참고 예시·출력 무결성 규칙) |
| `prompt` | `classifierPrompt.buildReasonClassificationUserPrompt(eventKind, reasons)` | 유저 프롬프트 (이번 주 고유 사유 목록 `[{ reasonId, text }]` JSON) |
| `Output.object({ schema })` | `ai` | **Structured Output 강제기**. LLM이 자유 문장이 아니라 `ReasonClassificationOutputSchema`(Zod: `categories` + `assignments`)에 맞는 JSON만 반환하도록 강제하고 자동 파싱·검증 |

### ③ 실제 LLM 호출 & 결과 반환
| 식별자 | 출처 | 역할 |
| :--- | :--- | :--- |
| `generateText({ ... })` | `ai` | **실제 Gemini API 네트워크 요청이 발생하는 핵심 함수** (`Output.object`와 결합해 구조화 JSON 생성) |
| `maxRetries: 0` | `generateText` 옵션 | SDK 내부 재시도를 끄고, 재시도·Fallback 제어권을 코어(`../reason-classifier.ts`)에 일임 |
| `result.output` | `generateText` 반환값 | Zod 검증을 통과한 `ReasonClassificationLlmOutput` 객체를 꺼내 Port 규격대로 반환 |

---

## 4. 한 문장 요약

> **`createGoogle`로 모델(어디로 보낼지)을 준비하고, `instructions`/`prompt` + `Output.object(Zod)`로 질문과 답안지 양식을 묶어서, `generateText()` 한 방으로 Gemini를 호출한 뒤 검증된 JSON(`result.output`)만 Port 밖으로 넘겨주는 파일**입니다.
