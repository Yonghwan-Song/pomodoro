# AI 리포트 모듈 완전 가이드 및 문서 색인 (Index)

이 디렉토리는 `nest-server/src/ai-report/` 모듈, 특히 **`report-experiment.ts`**와 **`report-insights.ts`**에서 사용된 **Zod 런타임 검증** 및 **프롬프트 엔지니어링 아키텍처**를 완벽하게 파악하고 마이크로 컨트롤할 수 있도록 정리한 가이드 문서 모음입니다.

---

## 📑 문서 목차 및 색인

|  번호  | 문서명                                             | 주요 내용                                                                                                                                                                                                                                                                                |                                           링크                                           |
| :----: | :------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------: |
| **01** | **Zod 핵심 기초 가이드**                           | • TypeScript의 한계(Type Erasure)와 Zod의 탄생 배경<br>• 원시 타입(`string`, `number`, `boolean`)<br>• 객체(`object`)와 배열(`array`)<br>• `optional`, `nullable`<br>• `parse` vs `safeParse`<br>• `z.infer`를 통한 타입 자동 생성                                                       |                    [01-zod-fundamentals.md](./01-zod-fundamentals.md)                    |
| **02** | **`report-experiment.ts` 코드 라인별 심층 해설**   | • `VariantSchema`: `z.enum`, `nullable` 분석<br>• `ExperimentResultSchema`: `uuid`, 중첩 객체, `displayOrder`의 `.length(2).refine(...)` 완벽 해부<br>• `z.infer<typeof ExperimentResultSchema>` 동작 방식<br>• `interface`와 `Zod Schema`의 병행 활용 및 `z.literal`, `z.unknown`       |  [02-code-walkthrough-report-experiment.md](./02-code-walkthrough-report-experiment.md)  |
| **03** | **Zod 고급 기능 및 실무 치트시트**                 | • 커스텀 검증 (`refine`, `superRefine`)<br>• 데이터 변환 및 전처리 (`transform`, `coerce`)<br>• 기본값(`default`)과 에러 복구(`catch`)<br>• NestJS 환경에서의 실무 핸들링 패턴 (`safeParse`)<br>• 한눈에 보는 Zod 핵심 문법 치트시트                                                     |    [03-advanced-features-and-cheatsheet.md](./03-advanced-features-and-cheatsheet.md)    |
| **04** | **프롬프트 엔지니어링: Role vs Strategy 딥다이브** | • LLM 관점에서 `Role(역할)`과 `Strategy(전략)`의 메커니즘 차이<br>• 사전 확률 분포(Prior Distribution)와 코퍼스 클러스터 전환<br>• 지시가 없는 모호한 회색지대(Underspecified space)에서 Role의 작동 방식<br>• 개발자가 통제할 수 있는 4대 독립변수 레버 (Data, Strategy, Role, Caveats) | [04-prompt-engineering-role-vs-strategy.md](./04-prompt-engineering-role-vs-strategy.md) |
| **05** | **LLM 분석의 한계와 극복 전략**                    | • "자유롭게 분석하라"가 실패하고 데이터 요약에 갇히는 이유<br>• 인간 분석가 vs LLM의 인지 메커니즘 차이 (도구 사용, 목적지 유무)<br>• 경량 모델(Flash Lite)의 한계와 대형 모델의 차이<br>• 2-Step 가설-검증 파이프라인(Hypothesis CoT) 및 문제 프레임 설계                               | [05-overcoming-llm-analysis-limitations.md](./05-overcoming-llm-analysis-limitations.md) |
| **06** | **현재 A/B 실험 워크플로우 구성요소 및 역할 맵**   | • 클라이언트(UI/API)부터 서버, 데이터 파이프라인, LLM 호출, DB 스냅샷까지의 전체 End-to-End 흐름<br>• 현재 워크플로우에서 실제로 실행되는 파일 및 핵심 함수 상세 설명<br>• 현재 쓰이지 않는 레거시 영역(정리 대상 후보) 목록 정리                                            | [06_current_workflow_components_and_roles.md](./06_current_workflow_components_and_roles.md) |
| **07** | **통제 실험 아키텍처 및 4대 독립변수 레버 가이드** | • 확률론적 LLM 시스템을 엔지니어링 차원에서 통제하는 4대 독립변수 레버($X_1$ Data, $X_2$ Strategy, $X_3$ Role, $X_4$ Caveats, $X_5$ Sampling)<br>• 2대 핵심 파일(`report-dataset.ts`, `report-experiment.ts`)의 Region 폴딩 구조 해설<br>• 리포트 불만족 시 상황별 빠른 트러블슈팅 조작 가이드 | [07_controlled_experiment_architecture_and_levers.md](./07_controlled_experiment_architecture_and_levers.md) |

---

## 🧭 `report-experiment.ts` & 프롬프트 코드 ↔ 문서 빠른 매핑표

코드베이스를 읽다가 궁금한 부분이 있다면 아래 표를 통해 바로 해당 해설을 찾아볼 수 있습니다.

```typescript
// 1. 상태값 제한: 'success' | 'failed'
status: z.enum(['success', 'failed'])
👉 01번 문서 5장, 02번 문서 2.1장

// 2. null 허용 (string | null)
error: z.string().nullable()
👉 01번 문서 4장, 02번 문서 2.1장

// 3. UUID 포맷 런타임 검증
id: z.string().uuid()
👉 01번 문서 2장, 02번 문서 2.2장

// 4. 배열 길이 2개 제한 + 중복 방지 커스텀 검증
displayOrder: z.array(z.enum(['A', 'B'])).length(2).refine(...)
👉 02번 문서 2.2장, 03번 문서 1장

// 5. 스키마로부터 TypeScript 타입 자동 생성
export type ExperimentResult = z.infer<typeof ExperimentResultSchema>
👉 01번 문서 7장, 02번 문서 2.3장

// 6. 정확한 문자열 일치 (태그/판별자)
kind: z.literal('weekly-ab-experiment')
👉 01번 문서 5장, 02번 문서 2.4장

// 7. 무엇이든 허용하는 안전한 any 대체재
inputs: z.object({ A: z.unknown(), B: z.unknown() })
👉 01번 문서 2장, 02번 문서 2.4장

// 8. 프롬프트 컴포넌트 모듈화: Role vs Strategy
FREE_PROMPT_ROLE vs FREE_PROMPT_STRATEGY
EDA_PROMPT_ROLE vs EDA_PROMPT_STRATEGY
👉 04번 문서 1장, 2장, 3장

// 9. 프롬프트 독립변수(Independent Variables) 마이크로 컨트롤
Data Layer, Strategy Layer, Role Layer, Caveats Layer
👉 04번 문서 5장

// 10. AI 리포트가 단순 데이터 요약을 넘어 깊은 통찰을 내게 만드는 법
Hypothesis-Driven CoT, 문제 지향형 프레임, 2-Step 파이프라인
👉 05번 문서 4장
```

---

## 💡 추천 학습 순서

1. **AI 리포트의 본질적 한계와 극복 설계가 궁금할 때**:  
   [05-overcoming-llm-analysis-limitations.md](./05-overcoming-llm-analysis-limitations.md)를 먼저 읽고, 왜 단순 요약에 갇히는지와 가설-검증 파이프라인의 필요성을 확인하세요.
2. **프롬프트 컴포넌트(Role, Strategy)를 정밀 튜닝할 때**:  
   [04-prompt-engineering-role-vs-strategy.md](./04-prompt-engineering-role-vs-strategy.md)를 읽고, 각 변수가 모델에 미치는 영향을 파악하세요.
3. **TypeScript & Zod 스키마 코드가 궁금할 때**:  
   [01-zod-fundamentals.md](./01-zod-fundamentals.md)를 읽어 TypeScript와 Zod의 차이점을 잡으세요.
4. **`report-experiment.ts` 파이프라인 전체를 읽을 때**:  
   [02-code-walkthrough-report-experiment.md](./02-code-walkthrough-report-experiment.md)를 열고 코드와 1:1로 대조하며 확인하세요.
5. **스키마 커스텀 확장 및 예외 처리 패턴이 필요할 때**:  
   [03-advanced-features-and-cheatsheet.md](./03-advanced-features-and-cheatsheet.md)의 치트시트를 활용하세요.
