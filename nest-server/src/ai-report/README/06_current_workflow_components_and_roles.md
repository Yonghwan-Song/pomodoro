# 현재 A/B 실험 리포트 워크플로우 구성요소 및 역할 맵 (Active Workflow & Roles Map)

이 문서는 사용자가 주간 리포트 화면에서 **과정 기반 A/B 비교 리포트를 실행하고 화면에 렌더링하기까지의 End-to-End 워크플로우**에서 실제로 실행되는 파일, 함수, 데이터 파이프라인의 역할을 총정리한 맵입니다.

나중에 코드베이스를 정리하거나 수정할 때 "어떤 코드가 핵심이고, 어떤 코드가 레거시인지" 판단하는 기준점으로 활용할 수 있습니다.

---

## 1. 전체 워크플로우 아키텍처 다이어그램

```mermaid
flowchart TD
  subgraph Frontend ["Frontend (Client)"]
    UI_Page["AiReport.tsx<br/>(주차 선택 UI)"] --> UI_Exp["ExperimentComparison.tsx<br/>(A/B 비교 패널)"]
    UI_Exp --> API_Client["aiReportApi.ts<br/>(create / loadWeeklyExperiment)"]
  end

  subgraph Backend_Entry ["Backend Entry & Orchestration"]
    API_Client -->|"POST /ai-report/weekly/experiments"| Ctrl_Create["AiReportController<br/>.createWeeklyExperiment()"]
    API_Client -->|"GET /ai-report/weekly/experiments/:id"| Ctrl_Get["AiReportController<br/>.getWeeklyExperiment()"]
    Ctrl_Create --> Svc_Create["AiReportService<br/>.createWeeklyExperiment()"]
    Ctrl_Get --> Svc_Get["AiReportService<br/>.getWeeklyExperiment()"]
  end

  subgraph Core_Pipeline ["Core Data & Prompt Pipeline"]
    Svc_Create -->|"1. 원본 세션 조회"| DB_Load["loadReportSessions()<br/>(timerSessions + segments)"]
    DB_Load -->|"2. 표준 주간 데이터셋 가공"| Pipe_A["report-dataset.ts<br/>buildReportInput() → Variant A"]
    Pipe_A -->|"3. EDA 통계 지표 결합"| Pipe_B["report-eda.ts<br/>attachEda() → Variant B"]
    
    Pipe_A & Pipe_B -->|"4. 스토리라인 포맷팅 & 프롬프트 조립"| Runner["report-experiment.ts<br/>writeExperimentReport()"]
    Runner -->|"5. Google Gemini API 호출"| LLM["generateText<br/>(gemini-3.5-flash-lite)"]
  end

  subgraph Persistence ["Persistence (Database)"]
    LLM -->|"6. 실험 스냅샷 저장"| DB_Save["weeklyReportSnapshots<br/>(weekStart = 'ab:uuid')"]
    Svc_Get -->|"ID로 스냅샷 복원"| DB_Save
  end

  DB_Save -->|"WeeklyExperiment 응답 반환"| UI_Exp
  UI_Exp -->|"7. A/B 마크다운 Side-by-Side 렌더링"| Screen["사용자 화면 표시"]
```

---

## 2. 프론트엔드 (Client) 활성 구성요소

### 1) [AiReport.tsx](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/client/src/Pages/Statistics/AiReport/AiReport.tsx)
- **역할**: 주간 리포트 탭의 최상위 뷰 컨테이너.
- **핵심 로직**:
  - `selectedWeek`: 사용자가 선택한 주차 상태 관리 (기본값: 직전 주 `previousWeek(1)`).
  - `previousWeek(offset)`: `date-fns`를 통해 ISO 연도/주차를 계산하여 월요일~일요일 날짜 산출.
  - `<WeekSelector>` 및 `<ExperimentComparison>`에 시작일(`startDate`), 종료일(`endDate`) 전달.

### 2) [WeekSelector.tsx](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/client/src/Pages/Statistics/AiReport/WeekSelector.tsx)
- **역할**: 연도 및 ISO 주차를 선택할 수 있는 드롭다운 UI 컴포넌트.
- **핵심 함수**:
  - `calculateWeekInfo(year, weekNumber)`: 연도와 주차를 기반으로 KST 기준 `startDate`(월), `endDate`(일), `formattedRange` 문자열 계산.

### 3) [ExperimentComparison.tsx](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/client/src/Pages/Statistics/AiReport/ExperimentComparison.tsx)
- **역할**: A/B 비교 실행 버튼, 로딩/에러 처리, 두 리포트(A/B)를 2열 그리드로 비교 렌더링, 딥링크(공유) 처리.
- **핵심 상태 및 함수**:
  - `record`: 현재 화면에 띄워진 `WeeklyExperiment` 데이터.
  - `useEffect`: 마운트 시 URL searchParams(`?experiment=<id>`)를 감지해 저장된 실험을 자동 로드.
  - `execute(id?)`: "비교 실행" 클릭 시 `createWeeklyExperiment`를 호출하고 새 결과를 받아서 화면에 세팅.
  - `cleanMarkdown(text)`: LLM 응답에 섞인 수식 기호(`$\rightarrow$` 등)를 깨끗한 유니코드 기호(`→` 등)로 치환.
  - `copyLink()`: 특정 실험 결과를 공유할 수 있는 URL(`?experiment=<id>`)을 생성해 클립보드에 복사.
  - `download()`: 실험 전체 스냅샷을 JSON 파일로 로컬 다운로드.
  - `<ReactMarkdown>`: `variant.report` 마크다운을 GFM 스타일로 렌더링.

### 4) [aiReportApi.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/client/src/api/aiReportApi.ts)
- **역할**: 백엔드 A/B 실험 API와 통신하는 Axios 클라이언트 모듈.
- **핵심 함수 및 타입**:
  - `createWeeklyExperiment(startDate, endDate, signal)`: `POST /ai-report/weekly/experiments` 호출.
  - `loadWeeklyExperiment(id, signal)`: `GET /ai-report/weekly/experiments/:id` 호출.
  - `WeeklyExperiment`, `ExperimentVariant`: 실험 결과와 각 변형(A/B)의 상태를 정의하는 TypeScript 인터페이스.

---

## 3. 백엔드 (Server) 활성 구성요소

### 1) [ai-report.controller.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/ai-report.controller.ts)
- **역할**: 클라이언트 HTTP 요청을 수신하여 인증된 유저 이메일과 함께 서비스로 라우팅.
- **활성 엔드포인트**:
  - `@Post('weekly/experiments')`: 주간 A/B 리포트 즉시 생성 요청.
  - `@Get('weekly/experiments/:id')`: 저장된 A/B 리포트 스냅샷 조회 요청.

### 2) [ai-report.service.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/ai-report.service.ts)
- **역할**: A/B 실험 생성, 검증, LLM 호출, DB 저장/조회 전 과정을 총괄 오케스트레이션.
- **핵심 함수**:
  - `createWeeklyExperiment(userEmail, startDate?, endDate?)`:
    1. `resolveRange()`로 날짜 검증 및 7일 기간 확인.
    2. 유저 ID 확인 후 `loadReportSessions()`로 대상 원본 세션 조회.
    3. `buildReportInput()`으로 A안 데이터셋(`a`) 생성.
    4. `attachEda()`로 B안 데이터셋(`b`) 생성.
    5. A/B 실행 순서를 랜덤(`displayOrder`)으로 섞은 `record` 초기화.
    6. `Promise.all`로 A와 B의 `writeExperimentReport()`를 병렬 실행 (Gemini 호출).
    7. 생성된 결과를 `weeklyReportSnapshots` 테이블에 `weekStart: "ab:<uuid>"` 형태로 영구 저장.
  - `getWeeklyExperiment(userEmail, id)`:
    - ID UUID 유효성 검사 `→` DB 스냅샷 조회 `→` `ExperimentRecordSchema.safeParse`로 검증 후 반환.
  - `loadReportSessions(userId, startTimestamp, endTimestamp)`:
    - Drizzle ORM을 통해 `timerSessions`와 연관된 `sessionSegments`를 시간순으로 가져옴.
  - `resolveRange(startDate, endDate)`:
    - YYYY-MM-DD 문자열 파싱 및 KST 타임스탬프 계산 (조회 기간 유효성 검사).

### 3) [report-dataset.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-dataset.ts)
- **역할**: 원본 DB 세션(`timerSessions`, `sessionSegments`)을 주간 보고서용 정규화 데이터 구조로 변환하는 핵심 엔진.
- **핵심 함수 및 타입**:
  - `buildReportInput(raw, start, end)`:
    - 당월 주차(`current`) 및 직전 4주간(`historical`)의 세션들을 분석하여 타임라인, 카테고리별 누적, 시간대별 분포, 일시정지 통계, 세션 완료 상태 등을 구조화한 `WeeklyReportInput` 객체 생성.
  - `buildPeriod(...)`: 특정 기간(7일)의 세그먼트들을 순회하며 실제 집중 시간, 일시정지 시간, 세션 진행 패턴을 산출.
  - `localDate()`, `reportPeriod()`, `slotOf()`, `ratio()`: 타임스탬프를 KST 날짜/시간대/비율로 매핑하는 순수 유틸리티 함수.

### 4) [report-eda.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-eda.ts)
- **역할**: B안(EDA 통계 렌즈)을 위한 심층 통계 분석 지표 계산 및 부착.
- **핵심 함수**:
  - `attachEda(common, raw)`:
    - 기본 `WeeklyReportInput`에 `eda` 속성을 덧붙인 B안 전용 입력 데이터셋 생성.
  - `quantile(values, p)`:
    - 정렬된 세션 지속시간 배열로부터 분위수(P25, Median/P50, P75, P90)를 선형 보간하여 계산.
  - 집중 유지율, 일시정지 분포, 상위 집중 세션 집중도, 2요인 변화 분해(Factor Decomposition) 통계 산출.

### 5) [report-experiment.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-experiment.ts)
- **역할**: LLM 호출용 페이로드 포맷팅, 프롬프트 주입, LLM 실행 및 Zod 스키마 검증.
- **핵심 함수, 상수, 스키마**:
  - `writeExperimentReport(input, calls, generate, isEdaVariant)`:
    - `formatReportLlmPayload()`로 데이터를 변환한 뒤, Gemini LLM을 호출하고 토큰 사용량 및 응답 텍스트를 기록.
  - `formatReportLlmPayload(input, isEdaVariant)`:
    - 복잡한 내부 JSON 객체를 LLM이 직관적으로 해석할 수 있도록 개별 세션의 타임라인 스토리라인과 EDA 통계 요약 문자열로 재구성.
  - `EDA_REPORT_SYSTEM_PROMPT`:
    - B안 전용 Top-Down CoT 분석관 시스템 프롬프트 (`EDA_PROMPT_ROLE`, `EDA_PROMPT_STRATEGY`, `EDA_PROMPT_FORMATTING`, `EDA_PROMPT_CAVEATS`).
  - `EXPERIMENT_PROMPTS`:
    - A안 프롬프트와 B안 프롬프트를 묶어놓은 객체.
  - `ExperimentRecordSchema`, `ExperimentRecord`:
    - 실험 전체 결과(입력, 프롬프트, 모델 설정, A/B 응답)를 런타임에 엄격히 검증하는 Zod 스키마 및 타입.

### 6) [report-insights.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-insights.ts)
- **현재 워크플로우에서 활성 상태인 부분**:
  - `FREE_REPORT_SYSTEM_PROMPT` (및 `FREE_PROMPT_ROLE`, `FREE_PROMPT_STRATEGY`, `FREE_PROMPT_FORMATTING`, `FREE_PROMPT_CAVEATS`):
    - A안(기본 서술형)에서 사용하는 시스템 프롬프트. `report-experiment.ts`와 `ai-report.service.ts`에서 import하여 사용합니다.

### 7) DB 저장소 ([schema.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/postgresql/schema.ts))
- `timerSessions` & `sessionSegments`: 주간 세션 원본 데이터 소스.
- `weeklyReportSnapshots`:
  - A/B 실험 결과를 보관하는 테이블.
  - `weekStart` 컬럼에 `ab:<experiment-uuid>` 형식의 키로 저장되어, 동일한 링크를 열었을 때 재생성 없이 즉시 복원할 수 있게 합니다.

---

## 4. 데이터 흐름 세부 단계 요약

| 단계 | 실행 위치 | 수행 작업 | 입/출력 데이터 |
| :---: | :--- | :--- | :--- |
| **Step 1** | Client UI | 사용자가 날짜를 고르고 "비교 실행" 클릭 | `startDate`, `endDate` (예: "2026-10-26", "2026-11-01") |
| **Step 2** | Service | DB에서 7일간의 세션 및 세그먼트 데이터 인출 | `loadReportSessions()` → `timerSessions` + `sessionSegments` |
| **Step 3** | Dataset Engine | 기본 정규화 데이터(A) 및 EDA 통계 부착(B) | `buildReportInput()` (A) → `attachEda()` (B) |
| **Step 4** | Prompt & LLM | 스토리라인 포맷팅 후 Gemini 모델로 A/B 동시 호출 | `writeExperimentReport()` → 마크다운 리포트 2건 수신 |
| **Step 5** | Database | 실험 메타데이터와 두 리포트를 스냅샷 테이블에 저장 | `weeklyReportSnapshots` 에 `ab:<uuid>` 로 insert |
| **Step 6** | Client Render | 클라이언트에 `WeeklyExperiment` 응답 반환 및 렌더링 | A/B 리포트 Side-by-Side 마크다운 표시 + 링크 복사 제공 |

---

## 5. [참고] 현재 워크플로우에서 호출되지 않는 레거시 영역 요약 (현재 legacy/ 폴더로 격리됨)

코드베이스의 가독성과 유지보수를 위해, **현재 A/B 비교 화면에서 쓰이지 않는 과거 파일 및 DTO들은 모두 [`nest-server/src/ai-report/legacy/`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/legacy) 디렉토리로 격리 보관**되었습니다.

### 1) `legacy/` 디렉토리로 격리된 파일 및 DTO
- **`legacy/report-compatibility.ts`**: 예전 레거시 리포트 포맷 변환기 (`legacyDataset`).
- **`legacy/report-eda.ts`**: `report-dataset.ts`로 통폐합 후 re-export만 남겨둔 파일.
- **`legacy/report-insights.ts`**: 프롬프트는 `report-experiment.ts`로 이사 후 잔여 레거시 로직만 남은 파일.
- **`legacy/inspect-runner.ts`**: 로컬 CLI 단독 디버깅용 러너 스크립트.
- **`legacy/dto/` 디렉토리 전체**:
  - `process-weekly-report-dataset.dto.ts` (구 과정 기반 DTO)
  - `weekly-report-response.dto.ts` (구 `GET /ai-report/weekly` 응답 DTO)
  - `weekly-report-schema.ts` (구 구조화 리포트용 Zod 스키마)
- **`legacy/TODO/`**: 과거 메모 및 설계 노트.

### 2) `ai-report.service.ts` 내부의 미사용 메서드
- `getWeeklyReport()`: 구 `GET /ai-report/weekly` 엔드포인트 본체.
- `calculateReportInput()`, `calculateEdaReportInput()`: 구 엔드포인트 또는 단위 테스트 전용 래퍼.
- `calculateProcessWeeklyDataset()`, `generateProcessAnalysis()`: 구 과정 기반 텍스트 생성기.
- `#region Pomodoro only` 영역:
  - `calculatePomodorosOnlyDataset()`: `pomodoros` 단독 테이블 집계 함수.
  - `generateMarkdownReportFromPomodorosOnly()`: `pomodoros` 단독 마크다운 생성기.

### 3) `report-insights.ts` 내부의 미사용 로직
- `partitionInput()`: 토큰 제한 대응용 청크 분할기 (현재는 쓰지 않음).
- `validateEvidence()`, `sessionRefs()`, `renderAnalysis()`: 구 구조화(JSON) 리포트 검증기.
- `InsightSchema`, `ReportAnalysisSchema`, `ReportAnalysis`: 구 JSON 리포트 스키마.
