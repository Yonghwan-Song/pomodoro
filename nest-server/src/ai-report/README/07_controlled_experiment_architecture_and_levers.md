# 07. 통제 실험 아키텍처 및 4대 독립변수 레버 가이드 (Controlled Experiment Architecture & Levers)

이 문서는 `ai-report` 모듈의 코드베이스가 **왜 전통적인 백엔드 계층 구조(Service, DTO, Repository) 대신 "독립변수 레버(Independent Variable Levers)" 중심의 아키텍처로 재설계되었는지**, 그리고 **리포트 품질을 개선할 때 어떤 레버를 어떻게 조작해야 하는지**를 설명하는 핵심 엔지니어링 가이드입니다.

---

## 1. 아키텍처 철학: 왜 "독립변수 레버"인가?

### ① 전통적 소프트웨어 vs LLM 시스템의 차이
- **전통적 웹 백엔드 (결정론적, Deterministic)**:
  `Input → 함수 로직 → 100% 예측 가능한 고정 Output`
  - 따라서 기능이나 역할 단위(`controller`, `service`, `dto`)로 쪼개는 것이 자연스럽습니다.
- **생성형 AI 리포트 (확률론적, Probabilistic / Stochastic)**:
  `P(Output | Context) ~ Model(Data, Prompts, Temperature)`
  - 결과물(리포트 본문, 분석 깊이, 말투, 토큰량)은 모델의 확률분포에서 샘플링되는 **종속변수(Dependent Variable, $Y$)**입니다.
  - 결과가 무작위성을 가지므로, 개발자가 통제할 수 있는 **입력 변수(Independent Variables, $X$)**가 코드베이스에 명확히 드러나지 않으면 시스템을 제어할 수 없어 극심한 엔지니어링 스트레스가 발생합니다.

### ② 설계 목표
> **"내가 쥐고 흔들 수 있는 손잡이(독립변수 레버)를 코드 구조에 1:1로 노출하여, 확률적 출력을 과학적으로 통제(Micro Control)한다."**

---

## 2. 개발자가 통제하는 4대 독립변수 레버 총정리

**결과물($Y$)을 변화시키기 위해 개발자가 조작하는 4대 레버는 다음과 같습니다:**

```
[개발자가 조작하는 4대 독립변수 레버 ($X$)]

$X_1$. Data Lever (입력 데이터 계층)
  ├── 무엇을 보여줄 것인가? (시야의 범위)
  └── 파일: report-dataset.ts

$X_2$. Strategy Lever (사고 전략 계층)  <-- [가장 강력한 행동 변화 요인]
  ├── 어떤 순서와 인과로 생각하게 만들 것인가? (자유 서술 vs Top-Down CoT)
  └── 파일: report-experiment.ts (Region 1)

$X_3$. Role Lever (페르소나 계층)        <-- [어휘군, 톤, 회색지대 태도 결정]
  ├── 어떤 어휘와 말투를 채택할 것인가? (전문 분석관 vs 데이터 사이언티스트)
  └── 파일: report-experiment.ts (Region 1)

$X_4$. Caveats Lever (가드레일 계층)     <-- [환각 및 서식 깨짐 차단]
  ├── 무엇을 절대 하지 말아야 하는가? (결측치 오단정 금지, LaTeX 금지)
  └── 파일: report-experiment.ts (Region 1)

+ $X_5$. Sampling Lever (확률 제어 파라미터)
  └── temperature: 0.4 (결정론적 안정성 vs 표현 다양성의 균형점)
```

---

## 3. 코드베이스 파일 매핑 및 Region 구조

현재 `nest-server/src/ai-report/`의 파일들은 이 레버들에 맞춰 **정확히 2개의 핵심 통제 파일**로 집약되어 있습니다.

### 1) [dataset/](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset) 디렉토리 : $X_1$ Data Lever 전담 (Tier 1 ~ 4 파일 분리)
LLM이 분석할 **"사실 데이터의 깊이"**를 통제하며, 단일 파일의 인지 과부하를 막기 위해 **계층별 전용 파일과 단일 디렉토리(`dataset/`)**로 물리 분리되었습니다:

- **[dataset/types.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/types.ts)**:
  - 도메인 핵심 상수 (`REPORT_CALCULATION_VERSION`, `EDA_VERSION`, `DAY`, `KST`, `TIME_SLOTS`)
  - DB 원본/정규화/반환 타입 인터페이스 (`RawSession`, `ReportSession`, `PeriodDataset`, `WeeklyReportInput`, `EdaPeriod` 등)
- **[dataset/tier1-entrypoints.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier1-entrypoints.ts)**:
  - 외부 서비스/컨트롤러가 직접 호출하는 최상위 조립 진입점: `buildReportInput()` (Variant A), `buildEdaReportInput()` (Variant B 직접 실행), `attachEda()` (Variant B 캐시 결합).
  - 지표 정의 상수: `REPORT_DEFINITIONS`.
- **[dataset/tier2-period-engine.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier2-period-engine.ts)**:
  - 주간/기간 단위 핵심 집계 엔진: `buildPeriod()`, `buildEdaPeriod()`, `deriveEda()`.
  - EDA 정의 상수: `EDA_DEFINITIONS`.
- **[dataset/tier3-domain-logic.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier3-domain-logic.ts)**:
  - 세션 유효성 검증 및 서브루틴: `processReportSession()`, `allocateClippedIntervals()`, `collectEpisodeRunsAndReasons()`, `buildPeriodOverview()`, `normalize()`, `splitInterval()`, `runs()`, `categoryChanges()`, `changeDecomposition()`.
- **[dataset/tier4-utilities.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier4-utilities.ts)**:
  - 순수 수학/시간 변환 헬퍼: `localDate()`, `reportPeriod()`, `slotOf()`, `quantile()`, `median()`, `ratio()`, `share()`, `distribution()`, `concentration()`, `bucket()`, `describe()`, `uniquePush()`.
- **[report-dataset.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-dataset.ts) & [report-dataset.types.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-dataset.types.ts)**:
  - 기존 외부 import 경로와의 100% 하위 호환성을 보장하는 Re-export 배럴 파일.

---

### 2) [report-experiment.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-experiment.ts) : $X_2, X_3, X_4$ Prompt Lever & Runner 전담
LLM의 **"사고방식, 어휘, 가드레일, 실행"**을 통제하는 중앙 통제실입니다.

- **`#region [Independent Variables] 1. Cognitive & Prompt Levers (A안 vs B안)`**:
  - A안과 B안의 레버를 위아래로 나란히 배치하여 한눈에 대조할 수 있습니다.
  - **Variant A**:
    - `FREE_PROMPT_ROLE` ($X_3$): 일반 전문 분석관.
    - `FREE_PROMPT_STRATEGY` ($X_2$): 자유 서술형(Free Markdown), 자율적 목차 선택.
    - `FREE_PROMPT_FORMATTING` & `CAVEATS` ($X_4$): 짧은 소제목, 결측치 주의.
  - **Variant B**:
    - `EDA_PROMPT_ROLE` ($X_3$): 데이터 사이언티스트 관점의 생산성 분석관.
    - `EDA_PROMPT_STRATEGY` ($X_2$): **Top-Down CoT (거시 이상치 포착 → 미시 세션 인과 규명 → 행동 실험)**.
    - `EDA_PROMPT_FORMATTING` & `CAVEATS` ($X_4$): LaTeX 수식 문법 금지(유니코드 `→` 사용 강제), 환각 방지.
- **`#region [Dependent Variable Schema] 2. Experiment Record & Verification (Zod)`**:
  - `ExperimentRecordSchema`: 모델이 생성한 리포트 본문, 토큰 소모량, 실패 여부 등 종속변수($Y$)의 무결성을 검증.
- **`#region [Independent Variable] 3. Data Storyline Formatter`**:
  - `formatReportLlmPayload()`: 원시 JSON을 LLM이 읽기 쉬운 세션 라이프사이클 및 EDA 요약 스토리라인으로 변환.
- **`#region [Execution & Sampling] 4. LLM Experiment Runner`**:
  - `writeExperimentReport()`: `temperature: 0.4` 하에서 Gemini API를 호출하고 종속변수 로그 수집.

---

### 3) [ai-report.service.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/ai-report.service.ts) : 오케스트레이터
두 파일에서 각각 데이터 레버와 프롬프트 레버를 가져와 A안과 B안을 동시에 병렬 실행합니다:

```typescript
// [축 1: Data Lever] A안 기본 데이터 & B안 EDA 증강 데이터
import { buildReportInput, attachEda, RawSession, DAY } from './report-dataset';

// [축 2: Prompt Lever & Execution] A/B 프롬프트 레버 및 Gemini 실행기
import {
  EXPERIMENT_PROMPTS,
  EXPERIMENT_VERSION,
  A_PROMPT_VERSION,
  B_PROMPT_VERSION,
  ExperimentRecord,
  ExperimentRecordSchema,
  writeExperimentReport,
} from './report-experiment';
```

---

## 4. 실전 트러블슈팅: "리포트에 문제가 있을 때 어떤 레버를 만져야 하는가?"

리포트 생성 결과를 보고 품질을 수정하고 싶을 때 참조하는 빠른 조작 매뉴얼입니다.

| 증상 / 불만 사항 | 조작해야 할 독립변수 레버 | 수정 위치 | 조작 방법 |
| :--- | :--- | :--- | :--- |
| **"말투가 너무 건조하거나, 반대로 너무 장황하다"** | **$X_3$. Role Lever** | `report-experiment.ts` (Region 1) | `*_PROMPT_ROLE` 문자열에서 페르소나 정의 수정 (예: "냉철한 분석관" ↔ "따뜻한 러닝메이트") |
| **"리포트가 뻔한 요약만 하고 인과관계를 못 짚는다"** | **$X_2$. Strategy Lever** | `report-experiment.ts` (Region 1) | `*_PROMPT_STRATEGY`에서 1단계/2단계/3단계 CoT 추론 강제 순서를 더 구체화 |
| **"통계 지표(예: 특정 카테고리 연속 몰입 등)를 아예 모른다"** | **$X_1$. Data Lever** | `report-dataset.ts` (Region 1-B) | `attachEda()`에 새로운 파생 통계 지표(Feature)를 추가 계산하여 주입 |
| **"수식이 `$\rightarrow$` 처럼 깨지거나, 거짓말(환각)을 한다"** | **$X_4$. Caveats Lever** | `report-experiment.ts` (Region 1) | `*_PROMPT_CAVEATS`에 명시적인 금지 규칙(Negative Constraint) 추가 |
| **"결과가 매번 너무 들쭉날쭉하게 나온다"** | **$X_5$. Sampling Lever** | `ai-report.service.ts` / `report-experiment.ts` | `temperature`를 0.4에서 0.2~0.3 수준으로 낮춤 |

---

## 5. 디렉토리 구조 및 클린코드 원칙

```
nest-server/src/ai-report/
  ├── __tests__/                 📁 단위 테스트(.spec.ts) 격리 보관소
  ├── legacy/                    📁 안 쓰는 과거 파일 및 DTO 격리 보관소
  ├── README/                    📁 아키텍처 및 프롬프트 가이드 문서
  │
  ├── dataset/                   📁 Data Lever $X_1$ 계층별 모듈 (Tier 1 ~ 4)
  │     ├── index.ts             [Dataset Public API Re-export]
  │     ├── types.ts             [Core Constants & Explicit Interfaces]
  │     ├── tier1-entrypoints.ts [Top-Level Data Context Builders]
  │     ├── tier2-period-engine.ts [Period Aggregation & EDA Engine]
  │     ├── tier3-domain-logic.ts [Session Normalization & Bucket Allocation]
  │     └── tier4-utilities.ts   [Pure Math & Time Utilities]
  │
  ├── ai-report.module.ts        [NestJS Module]
  ├── ai-report.controller.ts    [HTTP Routing]
  ├── ai-report.service.ts       [Experiment Orchestration]
  ├── report-dataset.ts          [Data Lever $X_1$ Re-export Barrel]
  ├── report-dataset.types.ts    [Types Re-export Barrel]
  └── report-experiment.ts       [Prompt Levers $X_2, X_3, X_4, X_5$]
```

- **핵심 파일 5개 집중**: 프로덕션 코드는 오직 이 5개 파일로만 구성되어 있어, 코드베이스의 인지적 부하(Cognitive Load)를 최소화합니다.
- **Region 기반 탐색**: 파일을 열었을 때 `#region`을 접어두면 자신이 다루고자 하는 레버만 펼쳐서 빠르게 작업할 수 있습니다.
