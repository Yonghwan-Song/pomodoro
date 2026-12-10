# 02. `report-experiment.ts` 코드 라인별 심층 해설

> **대상**: `report-experiment.ts`에 작성된 Zod 스키마 코드를 완벽하게 이해하고 싶은 개발자  
> **목적**: 실제 코드 스니펫과 Zod 문법의 1:1 매핑 및 실무적 의미 파악

---

## 1. 전체 개요: 이 파일에서 Zod를 왜 썼을까?

`report-experiment.ts`는 **주간 AI 리포트 생성 시 A/B 테스트 실험 결과(Experiment Record/Result)**를 다룹니다.
- LLM에 요청을 보내고 응답을 받아 실험군(A)과 대조군(B)의 리포트를 저장하거나 비교하는 구조입니다.
- 외부 API 호출(LLM), 파일 저장, DB 저장 등 외부 I/O가 많이 개입되므로, 데이터의 형태가 누락되거나 잘못된 타입으로 오염되는 것을 **런타임에 엄격히 방어**하기 위해 Zod를 사용했습니다.

---

## 2. 코드 블록별 상세 해설

### 2.1 `VariantSchema` (A/B 변형 결과 스키마)

```typescript
const VariantSchema = z.object({
  status: z.enum(['success', 'failed']),
  report: z.string(),
  error: z.string().nullable(),
  promptVersion: z.string(),
  inputHash: z.string(),
});
```

#### 문법 분해
- `z.enum(['success', 'failed'])`:
  - `status` 필드는 오직 `'success'` 또는 `'failed'`라는 두 문자열 중 하나만 올 수 있습니다.
  - TypeScript의 `'success' | 'failed'` 유니온 타입과 일치하며, 런타임에 오타(`'succes'` 등)나 다른 값이 들어오면 검증 에러를 냅니다.
- `report: z.string()`:
  - 생성된 마크다운 리포트 문자열입니다. 반드시 `string`이어야 합니다.
- `error: z.string().nullable()`:
  - 실패 시 에러 메시지가 들어가고, 성공 시에는 `null`이 들어갑니다.
  - 만약 `undefined`가 들어오면 실패합니다 (`null`만 허용). TypeScript로는 `string | null`에 해당합니다.
- `promptVersion: z.string()`, `inputHash: z.string()`:
  - 실험에 사용된 프롬프트 버전 및 입력값의 무결성 검증용 해시 문자열입니다.

---

### 2.2 `ExperimentResultSchema` (실험 메타데이터 및 결과)

이 파일에서 가장 정교하게 구성된 스키마입니다.

```typescript
export const ExperimentResultSchema = z.object({
  id: z.string().uuid(),
  version: z.string(),
  createdAt: z.string(),
  period: z.object({
    startDateKst: z.string(),
    endDateInclusiveKst: z.string(),
    timezone: z.string(),
  }),
  model: z.string(),
  temperature: z.number(),
  sourceSnapshotHash: z.string(),
  calculationVersion: z.string(),
  edaVersion: z.string(),
  displayOrder: z
    .array(z.enum(['A', 'B']))
    .length(2)
    .refine((order) => new Set(order).size === 2),
  saved: z.boolean(),
  variants: z.object({ A: VariantSchema, B: VariantSchema }),
});
```

#### 핵심 포인트 해설

1. **`id: z.string().uuid()`**:
   - 단순 문자열이 아니라, `550e8400-e29b-41d4-a716-446655440000` 같은 표준 **UUID v4 형식**인지 정규식 수준에서 런타임 검증합니다.
2. **`period: z.object({...})`**:
   - 객체 안에 또 다른 객체를 중첩(Nested Object) 정의한 형태입니다.
3. **`displayOrder: z.array(z.enum(['A', 'B'])).length(2).refine(...)` ⭐ [하이라이트]**:
   - 체이닝(Chaining)을 통해 복합 제약조건을 걸어둔 대표적인 모범 사례입니다.
   - `z.enum(['A', 'B'])`: 배열의 원소는 `'A'` 또는 `'B'`여야 합니다.
   - `z.array(...).length(2)`: 배열의 길이는 정확히 2개여야 합니다 (예: `['A', 'B']` 또는 `['B', 'A']`).
   - `.refine((order) => new Set(order).size === 2)`:
     - **커스텀 검증 함수**입니다. 길이가 2이더라도 `['A', 'A']`처럼 같은 값이 중복으로 들어오는 것을 방지합니다.
     - `new Set(['A', 'B']).size`는 `2`이므로 통과, `new Set(['A', 'A']).size`는 `1`이므로 검증 실패 처리됩니다.
     - 사용자에게 A와 B를 랜덤한 순서로 블라인드 노출하기 위한 장치임을 알 수 있습니다.
4. **`variants: z.object({ A: VariantSchema, B: VariantSchema })`**:
   - 앞서 선언한 `VariantSchema`를 재사용하여 A 변형과 B 변형의 결과를 각각 담도록 구조화했습니다.

---

### 2.3 `z.infer`를 통한 TypeScript 타입 생성

```typescript
export type ExperimentResult = z.infer<typeof ExperimentResultSchema>;
```

- 별도로 `interface ExperimentResult { ... }`를 손으로 일일이 타이핑하지 않아도, Zod가 스키마 정의를 기반으로 완벽한 정적 타입을 만들어줍니다.
- 결과 타입은 아래와 같이 자동 계산됩니다:
  ```typescript
  type ExperimentResult = {
    id: string;
    version: string;
    createdAt: string;
    period: {
      startDateKst: string;
      endDateInclusiveKst: string;
      timezone: string;
    };
    model: string;
    temperature: number;
    sourceSnapshotHash: string;
    calculationVersion: string;
    edaVersion: string;
    displayOrder: ('A' | 'B')[];
    saved: boolean;
    variants: {
      A: {
        status: 'success' | 'failed';
        report: string;
        error: string | null;
        promptVersion: string;
        inputHash: string;
      };
      B: { ... };
    };
  }
  ```

---

### 2.4 TypeScript `interface`와 Zod Schema의 공존 비교

코드의 라인 65~99를 보면 흥미로운 패턴이 있습니다:

```typescript
// 1. 수동으로 작성된 TypeScript 인터페이스들
export interface ExperimentCall {
  stage: 'analysis' | 'synthesis';
  prompt: string;
  response: string | null;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
}

export interface ExperimentRecord {
  kind: 'weekly-ab-experiment';
  result: ExperimentResult;
  inputs: { A: unknown; B: unknown };
  prompts: typeof EXPERIMENT_PROMPTS;
  calls: { A: ExperimentCall[]; B: ExperimentCall[] };
}

// 2. 그에 대응하는 Zod 런타임 스키마들
const CallSchema = z.object({
  stage: z.enum(['analysis', 'synthesis']),
  prompt: z.string(),
  response: z.string().nullable(),
  usage: z
    .object({
      inputTokens: z.number().optional(),
      outputTokens: z.number().optional(),
      totalTokens: z.number().optional(),
    })
    .optional(),
});

export const ExperimentRecordSchema = z.object({
  kind: z.literal('weekly-ab-experiment'),
  result: ExperimentResultSchema,
  inputs: z.object({ A: z.unknown(), B: z.unknown() }),
  prompts: z.object({ A: z.string(), B: z.string() }),
  calls: z.object({ A: z.array(CallSchema), B: z.array(CallSchema) }),
});
```

#### 왜 인터페이스와 스키마를 둘 다 썼을까?
- `ExperimentCall`과 `ExperimentRecord`는 타입스크립트 인터페이스로 정의되어 있어 컴파일 타임에 코드 작성용 타입 힌트를 제공합니다.
- `CallSchema`와 `ExperimentRecordSchema`는 이 데이터를 JSON 파일로 디스크에 저장하거나 DB/API로부터 다시 읽어들일 때 **"데이터가 손상되거나 변조되지 않았는가?"**를 런타임에 확인(`safeParse` 등)하기 위해 만들어진 검증기입니다.
- **문법 포인트**:
  - `kind: z.literal('weekly-ab-experiment')`: JSON 문서를 열었을 때 이 파일이 주간 AB 실험 레코드인지 확인하는 식별자(Tag) 역할을 합니다.
  - `inputs: z.object({ A: z.unknown(), B: z.unknown() })`: 입력 데이터의 구체적인 내부 구조는 아직 다양할 수 있으므로, 어떤 값이 와도 좋지만 프로퍼티 `A`, `B`는 존재해야 함을 보장합니다.
  - `usage: z.object({...}).optional()`: 토큰 사용량 정보는 모델 제공자나 에러 여부에 따라 없을 수도 있으므로 `.optional()`로 처리되었습니다.

---

## 3. 요약: Zod 덕분에 보호받는 것들

1. **UUID 검증**: 잘못된 ID 포맷으로 인한 DB 질의 실패를 조기에 차단.
2. **A/B 무결성 검증**: `displayOrder`가 항상 2개이며 서로 다른 A, B인지 런타임 보장.
3. **LLM 응답 보호**: `error`와 `report`가 누락되거나 타입이 바뀌는 상황 방지.
4. **타입 중복 최소화**: `ExperimentResult`는 `z.infer`를 통해 스키마 변경 시 자동으로 타입이 갱신됨.
