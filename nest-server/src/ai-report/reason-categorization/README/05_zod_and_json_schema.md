# Zod의 기원, Type Erasure, 그리고 JSON Schema로 LLM 출력을 강제하는 원리

> **대상 파일**: [`../reason-classifier-prompt.ts`](../reason-classifier-prompt.ts), [`../gemini-reason-classifier.ts`](../gemini-reason-classifier.ts)  
> **함께 보기**: [01_reading_guide.md](./01_reading_guide.md), [02_gemini_adapter_and_closure.md](./02_gemini_adapter_and_closure.md), [01-zod-fundamentals.md](../../README/01-zod-fundamentals.md)

---

## 1. Zod의 기원과 역사 — 원래 AI용 라이브러리가 아니었습니다

Zod는 LLM 때문에 만들어진 라이브러리가 아닙니다. **2020년(ChatGPT 등장 이전)**, Colin McDonnell이 **TypeScript 생태계의 고질적인 이중 관리 문제**를 해결하기 위해 만든 순수 TS 런타임 데이터 검증 라이브러리입니다.

### Zod 이전의 문제 (이중 정의의 고통)

백엔드나 프론트엔드에서 외부 데이터(HTTP 요청 바디, React 폼 입력, `.env` 환경변수, 외부 API 응답 등)를 받을 때, 개발자는 똑같은 데이터 모양을 **매번 두 번씩 중복 작성**해야 했습니다:

1. **컴파일 타임용 TypeScript 타입**: `interface User { id: number; label: string }`
2. **런타임 검증 코드**: `if (typeof x.id !== 'number' ...)` 또는 별도의 검증 라이브러리(`joi`, `yup`) / 수동 JSON Schema

둘 중 한쪽만 수정하고 다른 쪽을 깜빡하면, 컴파일은 통과하는데 런타임에 터지는 버그가 끊임없이 발생했습니다.

### Zod의 핵심 혁신: Single Source of Truth (단일 진실 공급원)

Zod는 **`z.object(...)` 한 번만 작성하면** 아래 세 가지를 하나의 정의로 동기화해 버렸습니다:

1. **컴파일 타임 TS 타입 자동 추론** (`z.infer<typeof Schema>`)
2. **런타임 데이터 검증** (`schema.parse(data)` / `schema.safeParse(data)`)
3. **표준 JSON Schema 변환** (OpenAPI/Swagger, MCP 툴 스키마, AI SDK 등)

React나 NestJS 같은 거대 프레임워크는 아니지만, `axios`처럼 **"TS 개발자라면 누구나 겪는 문제를 가장 깔끔하게 풀어낸 표준 유틸리티"**로 자리 잡았습니다.

### 왜 AI 코드베이스에서 자주 보일까요?

이후 LLM의 Structured Output(구조화 JSON 출력)과 Tool Calling 시대가 열리면서, Vercel AI SDK · OpenAI SDK · MCP 등이 *"이미 TS 개발자들이 다 쓰는 Zod 객체를 그대로 받아서 JSON Schema로 변환해 쓰자"*고 채택했기 때문입니다.

---

## 2. 왜 그냥 TS `type` / `interface`를 넘길 수 없나요? (Type Erasure)

TypeScript 파일(`.ts`)은 Node.js(V8)가 직접 실행하지 못하므로, 빌드 시 **순수 JavaScript 파일(`.js`)로 변환(트랜스파일, Transpile)**됩니다. _(C++처럼 바이너리 기계어로 컴파일되는 단계가 아니라, `.ts` → `.js` 소스 변환 단계입니다.)_

이 과정에서 **TypeScript 전용 문법(`interface`, `type`, `: number`, `satisfies`, `as`)은 100% 지워집니다(Type Erasure).**

```ts
// 우리가 작성한 .ts 파일
export interface IndexedCategoryLabel {
  id: number;
  label: CategoryLabel;
}
const temperature: number = options.temperature ?? 0;
```

```js
// Node.js가 실제로 실행하는 .js 파일 (dist/ 안)
// ← interface IndexedCategoryLabel은 흔적도 없이 삭제됨!
const temperature = options.temperature ?? 0; // ← `: number`도 삭제됨!
```

- 따라서 실행 중인 서버(런타임)에는 `interface`가 존재하지 않으므로, 함수 인자로 넘기거나 Google 서버로 보낼 수 없습니다.
- 반면 `z.object({ ... })`는 TS 타입 문법이 아니라 **일반 JS 함수 호출**이므로 `.js` 파일에 그대로 살아남아 런타임 힙 메모리에 실제 객체로 올라갑니다.

---

## 3. 헷갈리기 쉬운 용어 3가지 구분

### ① Zod 객체

`const ReasonClassificationOutputSchema = z.object({ ... })`를 실행해서 만들어진 **우리 Node.js 메모리 위의 일반 JS 객체(`ZodObject` 인스턴스)**입니다.

- 우리가 적은 규칙 메타데이터(`min: 1`, `max: 6`, `int` 등)와 검증 메서드(`.parse()`, `.safeParse()`)를 품고 있습니다.
- 다만 이건 JS/Zod 전용 메모리 객체라서, 이 상태 그대로는 HTTP로 Google 서버에 보낼 수 없습니다.

### ② JSON Schema

`JSON`이 데이터를 적는 문법(`{"id": 0, "label": "좌석·환경"}`)이라면, **`JSON Schema`는 "어떤 JSON 데이터가 올바른 모양인지 설명하기 위해, 그 규칙 자체를 JSON 문법으로 적어두는 국제 표준 규약"**입니다.

- 단순한 "예시 객체 1개"만으로는 `배열 길이 1~6개`, `0 이상의 정수`, `필수 필드` 같은 추상적 제약을 표현할 수 없습니다.
- `type`, `properties`, `minimum`, `minItems`, `maxItems`, `required` 같은 표준 키워드로 이 제약을 정확히 기술하며, Python·Go·TS·Google Gemini·OpenAI·Swagger 어디서나 공통으로 알아듣는 표준어입니다.

### ③ JSON 명세서 (HTTP 요청 바디)

별도의 `.json` 파일이 아니라, **HTTP POST 요청 본문(Google API의 `responseSchema` 필드)에 실려 전송되는 JSON Schema 데이터**입니다. 응답 데이터가 반드시 지켜야 할 요구 조건을 명시해 두었다는 뜻에서 명세서(Specification)라고 부릅니다.

---

## 4. 우리 코드에서의 실제 변환 및 2중 방어 흐름

[`../reason-classifier-prompt.ts`](../reason-classifier-prompt.ts)의 `ReasonClassificationOutputSchema`는 `Output.object({ schema })`를 통해 아래 표준 JSON Schema로 자동 변환됩니다:

```json
{
  "type": "object",
  "properties": {
    "categories": {
      "type": "array",
      "minItems": 1,
      "maxItems": 6,
      "items": {
        "type": "object",
        "properties": {
          "id": { "type": "integer", "minimum": 0 },
          "label": { "type": "string", "minLength": 1 }
        },
        "required": ["id", "label"]
      }
    },
    "assignments": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "reasonId": { "type": "integer", "minimum": 0 },
          "categoryId": { "type": "integer", "minimum": 0 }
        },
        "required": ["reasonId", "categoryId"]
      }
    }
  },
  "required": ["categories", "assignments"]
}
```

| Zod 메서드                   | 표준 JSON Schema 키워드                                        |
| :--------------------------- | :------------------------------------------------------------- |
| `z.object({ ... })`          | `"type": "object"`, `"properties"`, `"required"`               |
| `z.array(...).min(1).max(6)` | `"type": "array"`, `"minItems": 1`, `"maxItems": 6`, `"items"` |
| `z.number().int().min(0)`    | `"type": "integer"`, `"minimum": 0`                            |
| `z.string().min(1)`          | `"type": "string"`, `"minLength": 1`                           |

### 실제 요청·응답 2단계

1. **보낼 때 (Google 서버의 Constrained Decoding)**:  
   변환된 JSON Schema가 Google Gemini API의 `responseSchema` 필드로 전송됩니다. Google 서버의 생성 엔진은 이 규칙을 해석해, **LLM이 토큰을 1개씩 생성할 때 스키마를 위반하는 토큰의 확률을 아예 0으로 차단**합니다.
2. **받을 때 (우리 서버의 Zod 최종 검증)**:  
   Google에서 JSON이 돌아오면, 우리 서버의 Zod 객체가 `.trim()` 같은 후처리와 최종 스키마 검증을 한 번 더 수행해 통과한 데이터만 `result.output`으로 반환합니다. (실패 시 예외가 발생해 `reason-classifier.ts`의 재시도·Fallback 정책이 동작합니다.)

---

## 5. 한 문장 요약

> **개발자는 TS 친화적인 Zod 객체로 스키마를 딱 한 번만 정의**하면, ① 컴파일 타임 TS 타입 추론, ② Google 서버로 보낼 **표준 JSON Schema 자동 변환(Constrained Decoding)**, ③ 응답 **런타임 최종 검증**까지 세 가지를 한 번에 해결할 수 있습니다.
