# 01. Zod 핵심 기초 가이드

> **대상**: TypeScript는 알지만 Zod나 런타임 스키마 검증 라이브러리를 처음 접하는 개발자  
> **목적**: Zod의 존재 이유, 기본 문법, 데이터 검증 방식 이해하기

---

## 1. Zod란 무엇이고 왜 필요할까?

### 1.1 TypeScript의 결정적인 한계: "런타임에는 아무것도 없다"
TypeScript는 개발 시점(컴파일 타임)에 코드의 버그를 잡는 훌륭한 정적 타입 시스템입니다.  
하지만 브라우저나 Node.js 환경에서 자바스크립트로 실행될 때는 **모든 타입 정보가 완전히 사라집니다(Type Erasure)**.

```typescript
// TypeScript 코드
interface User {
  id: string;
  age: number;
}

function processUser(user: User) {
  console.log(user.age.toFixed(0));
}

// 런타임에 외부 API나 DB, 사용자 요청에서 데이터가 들어옴:
const rawData = JSON.parse('{"id": 123, "age": "스물다섯"}');

// TypeScript 컴파일러를 속이거나 as any/unknown을 거치면:
processUser(rawData as User); 
// 💥 런타임 에러 발생! user.age.toFixed is not a function
```

TypeScript 타입 선언만으로는 **외부에서 들어오는 데이터(API 응답, DB 조회 결과, 유저 입력, 환경 변수 등)**가 실제로 그 형태를 지키고 있는지 런타임에 알 수 없습니다.

### 1.2 Zod의 해결 방식: "런타임 검증 + 정적 타입 추론의 결합"
**Zod**는 **TypeScript-first 런타임 스키마 선언 및 데이터 검증(Validation) 라이브러리**입니다.

1. **스키마 정의**: 런타임에 실행 가능한 "규격(Schema)"을 자바스크립트 객체로 정의합니다.
2. **런타임 검증**: 들어온 데이터를 스키마로 검사(`parse`)하여 규격과 다르면 에러를 던지거나 알려줍니다.
3. **정적 타입 자동 생성**: 스키마로부터 TypeScript 타입을 `z.infer<typeof Schema>`를 통해 100% 일치하도록 뽑아냅니다. (중복 작성 불필요!)

```
[ 단일 진실 공급원 (Single Source of Truth) ]
                Zod Schema
               /          \
  (런타임) 데이터 검증     (컴파일타임) TypeScript 타입 자동 생성
```

---

## 2. 기본 타입(Primitives) 정의하기

Zod는 `import { z } from 'zod';` 형태로 가져와 사용합니다.

```typescript
import { z } from 'zod';

// 1. 기본 원시 타입
const nameSchema = z.string();       // string
const ageSchema = z.number();        // number
const isActiveSchema = z.boolean();  // boolean
const anySchema = z.unknown();       // unknown (무엇이든 가능하지만 사용 전 검증 필요)

// 2. 세부 제약 조건(Validation Rules)
const emailSchema = z.string().email();       // 유효한 이메일 형식
const uuidSchema = z.string().uuid();         // UUID v4 형식 (report-experiment.ts에 사용됨)
const positiveInt = z.number().int().positive(); // 양의 정수
const minMaxStr = z.string().min(2).max(50);  // 2자 이상 50자 이하
```

---

## 3. 객체(Object)와 배열(Array)

### 3.1 `z.object({...})`
객체의 프로퍼티별 스키마를 정의합니다.
```typescript
const UserSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  age: z.number(),
});
```

### 3.2 `z.array(...)`
배열 내부 요소의 타입을 지정합니다.
```typescript
const TagsSchema = z.array(z.string()); // string[]
const UsersSchema = z.array(UserSchema); // User[]

// 길이 제약
const TwoItems = z.array(z.string()).length(2); // 길이가 정확히 2인 배열
```

---

## 4. 선택적 값과 null 다루기

TypeScript의 `name?: string`과 `name: string | null`을 표현하는 방법입니다.

| TypeScript 타입 | Zod 문법 | 설명 |
| :--- | :--- | :--- |
| `string \| undefined` | `z.string().optional()` | 값이 없거나 `undefined` 허용 |
| `string \| null` | `z.string().nullable()` | 값이 `null`인 경우 허용 |
| `string \| null \| undefined` | `z.string().nullish()` | `null` 또는 `undefined` 모두 허용 |

```typescript
const ProfileSchema = z.object({
  bio: z.string().nullable(),       // string | null (DB에서 null로 저장되는 필드에 자주 씀)
  website: z.string().optional(),   // string | undefined (요청 시 생략 가능한 필드)
});
```

---

## 5. 리터럴과 열거형 (Literal & Enum)

정확히 일치해야 하는 값이나, 정해진 문자열 목록 중 하나여야 할 때 사용합니다.

```typescript
// 1. Literal: 특정 단 하나의 값만 허용
const KindSchema = z.literal('weekly-ab-experiment');
// TS 타입: 'weekly-ab-experiment'

// 2. Enum: 지정된 문자열 목록 중 하나
const StatusSchema = z.enum(['success', 'failed']);
// TS 타입: 'success' | 'failed'
```

---

## 6. 스키마로 데이터 검증하기 (`parse` vs `safeParse`)

스키마를 만들었다면 실제 데이터를 넣어서 검증합니다. 두 가지 주요 메서드가 있습니다.

### 방법 1: `schema.parse(data)`
검증에 성공하면 검증된 데이터를 반환하고, 실패하면 `ZodError` 예외를 **throw**합니다.
```typescript
try {
  const result = UserSchema.parse(someData);
  console.log('검증 성공:', result);
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error('검증 실패 원인:', error.issues);
  }
}
```

### 방법 2: `schema.safeParse(data)` (실무에서 적극 권장)
예외를 던지지 않고 결과를 객체로 반환하므로 `try/catch` 없이 깔끔하게 분기 처리할 수 있습니다.
```typescript
const result = UserSchema.safeParse(someData);

if (result.success) {
  // result.data는 완벽하게 타입 추론됨
  console.log('유저 이름:', result.data.name);
} else {
  // result.error에 상세 에러 정보가 들어있음
  console.error('에러 목록:', result.error.format());
}
```

---

## 7. 스키마에서 TypeScript 타입 추출하기 (`z.infer`)

Zod의 가장 큰 강점입니다. 스키마를 정의한 뒤 `z.infer<typeof 스키마>`를 사용하면 동일한 인터페이스를 두 번 작성할 필요가 없습니다.

```typescript
export const UserSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  age: z.number().optional(),
});

// ⭐ TypeScript 타입 자동 추출!
export type User = z.infer<typeof UserSchema>;

/*
추출된 User 타입은 아래와 정확히 동일합니다:
type User = {
  id: string;
  name: string;
  age?: number | undefined;
}
*/
```

이 방식을 사용하면 스키마에 필드를 추가하거나 변경할 때 **TypeScript 타입도 자동으로 업데이트**되므로, 런타임 검증 로직과 컴파일타임 타입이 불일치하는 버그를 원천 차단할 수 있습니다.
