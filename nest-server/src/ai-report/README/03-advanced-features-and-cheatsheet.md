# 03. Zod 고급 기능과 실무 치트시트

> **대상**: Zod를 프로젝트에서 본격적으로 활용하거나 NestJS 환경에서 효과적으로 쓰고 싶은 개발자  
> **목적**: 커스텀 검증, 데이터 변환, 실무 에러 처리 및 필수 문법 치트시트 제공

---

## 1. 커스텀 검증: `refine`과 `superRefine`

기본 검증 메서드(`min`, `max`, `uuid` 등)로 해결할 수 없는 도메인 로직이나 복합 필드 검증에 사용합니다.

### 1.1 `refine`: 간단한 불리언 조건 검증
`report-experiment.ts`에서 사용된 방식입니다. 첫 번째 인자로 불리언을 반환하는 함수를 넣고, 두 번째 인자로 에러 메시지를 지정할 수 있습니다.

```typescript
const PasswordSchema = z
  .object({
    password: z.string().min(8),
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: '비밀번호가 일치하지 않습니다.',
    path: ['confirmPassword'], // 에러가 표시될 특정 필드 지정
  });
```

### 1.2 `superRefine`: 더 정밀한 다중 에러 제어
조건별로 서로 다른 에러 메시지를 추가해야 할 때 유용합니다.
```typescript
const CustomSchema = z.string().superRefine((val, ctx) => {
  if (val.length < 5) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '최소 5자 이상이어야 합니다.',
    });
  }
  if (!/[!@#$%^&*]/.test(val)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '특수문자가 최소 1개 포함되어야 합니다.',
    });
  }
});
```

---

## 2. 데이터 변환과 자동 형변환 (`transform` & `coerce`)

### 2.1 `transform`: 검증 후 데이터 가공
검증을 통과한 데이터를 원하는 형태로 전처리하여 반환합니다.
```typescript
// 공백 제거 및 소문자화
const NormalizedEmailSchema = z
  .string()
  .email()
  .transform((val) => val.trim().toLowerCase());

// ISO 문자열을 Date 객체로 변환
const DateSchema = z
  .string()
  .datetime()
  .transform((str) => new Date(str));
```

### 2.2 `z.coerce`: 강제 형변환 (쿼리 파라미터 / 환경변수 파싱 시 필수)
URL 쿼리 스트링(`?page=1`)이나 환경변수(`PORT=3000`)는 원래 모든 값이 `string`으로 들어옵니다. 이를 숫자나 불리언으로 자동 변환해줍니다.
```typescript
const QuerySchema = z.object({
  page: z.coerce.number().default(1),    // '1' -> 1
  limit: z.coerce.number().default(20),  // '20' -> 20
  includeDrafts: z.coerce.boolean(),     // 'true' -> true
});
```

---

## 3. 기본값(`default`)과 대체값(`catch`)

- `default(기본값)`: 입력값이 `undefined`일 때 기본값을 채워줍니다.
- `catch(대체값)`: 검증에 실패했을 때 에러를 던지지 않고 대체값을 적용합니다.

```typescript
const SettingsSchema = z.object({
  theme: z.enum(['light', 'dark']).default('light'), // 입력 생략 시 'light'
  retryCount: z.number().catch(3), // 잘못된 값이 오더라도 3으로 복구
});
```

---

## 4. 실무 에러 핸들링 패턴 (`safeParse`)

NestJS 서비스나 유틸리티 함수에서 데이터를 안전하게 검증하고 다루는 정석 패턴입니다.

```typescript
import { z } from 'zod';
import { ExperimentRecordSchema, ExperimentRecord } from './report-experiment';

export function loadAndVerifyExperimentRecord(rawJson: unknown): ExperimentRecord {
  const parseResult = ExperimentRecordSchema.safeParse(rawJson);

  if (!parseResult.success) {
    // 1. ZodError를 보기 좋게 포맷팅
    const formattedError = parseResult.error.format();
    console.error('실험 레코드 손상 감지:', JSON.stringify(formattedError, null, 2));

    // 2. 구체적인 에러 메시지와 함께 도메인 예외 던지기
    throw new Error(
      `실험 레코드 형식이 올바르지 않습니다: ${parseResult.error.issues
        .map((i) => `[${i.path.join('.')}] ${i.message}`)
        .join(', ')}`
    );
  }

  // 성공 시 parseResult.data는 완벽한 ExperimentRecord 타입으로 안전하게 사용 가능
  return parseResult.data;
}
```

---

## 5. NestJS에서 Zod vs class-validator 비교

NestJS에서는 전통적으로 `class-validator` + `class-transformer` 조합을 자주 사용하지만, 최근에는 **Zod**를 선호하는 트렌드가 강합니다.

| 구분 | `class-validator` + 데코레이터 | `Zod` |
| :--- | :--- | :--- |
| **방식** | 클래스 필드 위에 `@IsString()` 등 데코레이터 선언 | 독립된 함수형 스키마 선언 (`z.object({...})`) |
| **TypeScript 동기화** | 클래스와 타입을 수동으로 맞춰야 함 | `z.infer`로 100% 자동 동기화 |
| **타입 안전성** | 런타임 검증과 TS 컴파일러 사이 틈이 발생할 수 있음 | 런타임과 컴파일타임이 완벽히 일치 |
| **JSON/동적 데이터** | 별도 DTO 클래스로 인스턴스화 필요 (`plainToInstance`) | `schema.parse(json)` 한 줄로 즉시 완료 |
| **코드 번들 크기** | `reflect-metadata` 필요, 무거움 | 가볍고 종속성이 적음 |

NestJS에서 DTO 검증용 파이프로 사용할 때는 커스텀 `ZodValidationPipe`를 만들어 컨트롤러에 `@UsePipes(new ZodValidationPipe(MySchema))` 형태로 붙여서 쓸 수 있습니다.

---

## 6. 핵심 문법 빠른 치트시트

```typescript
// 원시 타입
z.string()
z.number()
z.boolean()
z.null()
z.undefined()
z.unknown()

// 문자열 유효성
z.string().email()
z.string().url()
z.string().uuid()
z.string().regex(/^[A-Z]+$/)
z.string().min(1).max(100)

// 숫자 유효성
z.number().int()
z.number().positive()
z.number().min(0).max(100)

// 배열과 객체
z.array(z.string())
z.array(z.number()).min(1).length(2)
z.object({ a: z.string(), b: z.number() })

// 열거형 및 유니온
z.literal('value')
z.enum(['A', 'B', 'C'])
z.union([z.string(), z.number()])

// 널/언디파인드/옵셔널
z.string().optional()  // string | undefined
z.string().nullable()  // string | null
z.string().nullish()   // string | null | undefined

// 검증 및 변환
z.string().refine((val) => val.startsWith('prefix'))
z.string().transform((val) => val.toUpperCase())
z.coerce.number()      // '123' -> 123

// 파싱 및 타입 추출
const data = MySchema.parse(input)          // 실패 시 throw
const result = MySchema.safeParse(input)    // { success, data } 또는 { success, error }
type MyType = z.infer<typeof MySchema>      // TS 타입 추출
```
