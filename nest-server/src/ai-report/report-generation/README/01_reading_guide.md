# `report-generation/` — 읽기 가이드 (Reading Guide)

> **이 모듈이 하는 일**: 1~3단계([`../report-formatting/`](../../report-formatting/))가 결정론적 코드로 계산·분류·포맷팅해 둔 `WeeklyReportPayload`(분, %, 카테고리화된 사유 + 원문, 5수 요약·평균·10분 분포·`p50/p65/p75` 추천 집중시간)를 받아, **4단계 최종 주간 AI 코칭 마크다운 리포트(`WeeklyAiReportResult`)**를 생성합니다.
>
> **핵심 원칙**: 계산·분위수·차트 렌더링·분석 프레임은 **100% 결정론적 코드**가 책임지고, LLM은 **이미 정리된 패턴을 사람 말로 해석하고 다음 주 실행 전략으로 풀어내는 역할**에만 집중합니다.
>
> **오늘 확장된 분포·분위수·Box Plot 변경 총정리**: [02_focus_run_distribution_and_quantiles.md](./02_focus_run_distribution_and_quantiles.md)

---

## 1. 진입점(Entry Point)과 호출 위치

외부 호출자가 사용하는 메인 함수는 [index.ts](../index.ts)에서 re-export하는 **`generateWeeklyReport()`**입니다.

- **메인 함수**: `generateWeeklyReport({ model, modelName, payload, temperature? })` in [generate-weekly-report.ts](../generate-weekly-report.ts)
- **실제 호출 위치**: [ai-report.service.ts](../../ai-report.service.ts)의 `AiReportService.getWeeklyReport()`
  - 3단계 `buildWeeklyReportPayload()`가 만든 `payload`와 서비스에 이미 준비된 `this.model`(`thinkingLevel: 'high'`)을 그대로 주입합니다.
  - 최종 `GET /ai-report/weekly` 응답으로 `{ payload, report }` (`WeeklyReportResponse`)를 반환합니다.

---

## 2. 추천 읽기 순서 (위에서 아래로, 5분 컷)

| 순서 | 파일 | 역할 | 무엇을 보면 되는가 |
| :---: | :--- | :--- | :--- |
| **1** | [types.ts](../types.ts) | **입·출력 계약** | `GenerateWeeklyReportParams`, `WeeklyAiReportResult`, `WeeklyReportResponse` 3개 인터페이스만 보면 API 모양이 끝납니다. |
| **2** | [generate-weekly-report.ts](../generate-weekly-report.ts) | **메인 진입점** | ① `hasData === false`면 LLM 호출 스킵(`skipped_no_data`), ② `hasData === true`면 `generateText` 호출 → 결정론적 Box Plot/히스토그램 삽입 → 반환(`generated`). |
| **3** | [weekly-report-prompt.ts](../weekly-report-prompt.ts) | **프롬프트 빌더** | 변하지 않는 브리핑 규칙(`system`)과 매주 바뀌는 JSON 데이터(`user`)가 어떻게 분리되어 있는지 확인하세요. |
| **4** | [focus-run-chart.ts](../focus-run-chart.ts) | **결정론적 차트 빌더** | LLM 대신 순수 TS로 ASCII **Box Plot(5수 요약 + 평균)**과 **10분 히스토그램**을 그려 본문에 삽입하는 로직입니다. |
| **5** | [generate-weekly-report.spec.ts](../__tests__/generate-weekly-report.spec.ts) & [focus-run-chart.spec.ts](../__tests__/focus-run-chart.spec.ts) | **단위 테스트** | `hasData: false` 스킵, 플레이스홀더 치환/fallback, 단일값(`min === max`) 방어 등 8개 케이스를 확인하세요. |

> [index.ts](../index.ts)는 외부 노출용 배럴(barrel) 파일이므로 읽을 때 건너뛰셔도 됩니다.

---

## 3. 실행 흐름 다이어그램

```text
GET /ai-report/weekly
  └─▶ AiReportService.getWeeklyReport()                            [ai-report.service.ts]
        ├─ 0~3단계: buildWeeklyReportPayload(...)                  [report-formatting/]
        │     └─▶ payload: WeeklyReportPayload
        │
        └─ 4단계  : generateWeeklyReport({ model, modelName, payload })
                                                                   [generate-weekly-report.ts]
              ├─ payload.hasData === false
              │     └─▶ LLM 호출 0회, 고정 안내 반환
              │         { status: 'skipped_no_data', markdown: NO_DATA_REPORT_MARKDOWN, modelName: null }
              │
              └─ payload.hasData === true
                    ├─▶ buildWeeklyReportSystemPrompt()            [weekly-report-prompt.ts]
                    ├─▶ buildWeeklyReportUserPrompt(payload)       [weekly-report-prompt.ts]
                    ├─▶ generateText({ model, system, prompt, temperature: 0.3 })
                    ├─▶ 빈 문자열 검증 (비어 있으면 Error throw)
                    ├─▶ buildFocusRunDistributionChartMarkdown()   [focus-run-chart.ts]
                    ├─▶ embedFocusRunDistributionChart()           [focus-run-chart.ts]
                    │     (본문의 {{FOCUS_RUN_DISTRIBUTION_CHART}} 치환, 누락 시 하단 자동 부착)
                    └─▶ { status: 'generated', markdown, modelName }
        │
        └─▶ 최종 반환: { payload, report } (WeeklyReportResponse)
```

---

## 4. 프롬프트 구도 (`system` vs `user`)

[weekly-report-prompt.ts](../weekly-report-prompt.ts)는 2단계(`reason-categorization/`)와 동일하게 **규칙(`system`)**과 **데이터(`user`)**를 엄격히 분리합니다.

### `system` 프롬프트 — 변하지 않는 헌법
1. **역할(Role)**: 평가·훈계하는 선생님이 아닌, 데이터의 결을 입체적으로 짚어주는 시니어 퍼포먼스 분석가·집중 코치.
2. **고정 4섹션 브리핑 프레임워크** (`약 1,600~2,600자`, 표·불릿 적극 활용):
   - **제목**: 입력 `period`의 정확한 날짜(`YYYY-MM-DD ~ YYYY-MM-DD`)를 그대로 사용 (임의의 "N주차" 생성 금지)
   - **`## [주간 요약] 한눈에 보는 이번 주 집중 성적표`**: 핵심 헤드라인 1~2문장 + 핵심 지표 요약 표
   - **`### 1. 주간 집중 리듬 심층 진단 (시간대 × 요일)`**: 골든타임 vs 취약 구간 대비 + 구조적 원인 연결
   - **`### 2. 마이너스 → 0: 실질 방해 요인 진단 (생활 루틴 분리)`**:
     - **필수 생활 루틴 예외 처리**: 점심·저녁·밥 등 정상적인 식사 시간은 방해 요인이 아닌 필수 생활 루틴으로 분리(타이머 미종료로 인한 지표 왜곡만 1~2문장 안내)
     - 식사를 제외한 **진짜 마찰 요인**(`좌석·환경`, `컨디션`, `귀가·마무리` 등)과 원문 사유를 직접 인용해 진단
   - **`### 3. 0 → 플러스: 집중 체력·분포 분석(Focus Run) & 다음 주 실행 플레이북`**:
     - 세션 누적 중앙값 vs 무중단 집중 구간(`Focus Run`) 5수 요약·평균·10분 분포(쌍봉/오른쪽 꼬리) 해석
     - 해석 직후 단독 줄 `{{FOCUS_RUN_DISTRIBUTION_CHART}}` 삽입 → 서버가 결정론적 Box Plot + 히스토그램 치환
     - 사전 계산된 `p50 / p65 / p75` 3단계 추천 시간(`conservative` / `recommended` / `challenge`)을 숫자 변경 없이 표로 제시
     - 다음 주 검증할 구체적 행동 실험 2개 (목표 / 데이터 근거 / 실행 기준)
3. **5대 가드레일**:
   - 코드가 계산한 분·비율 수치 재계산/추정 금지
   - `null` 또는 소표본 구간(`sessionCount === 0`, `validRunCount <= 2`) 억지 해석 금지
   - 통증·소화·식단·감정 메모에 의료/심리 과잉 진단 금지
   - **내부 코드/JSON 필드명(`focusEfficiency.byTimePeriod`, `pause.reasons` 등) 본문 노출 금지**
   - 전체를 ` ```markdown ` 코드 블록으로 감싸지 않고 순수 마크다운 본문만 출력

### `user` 프롬프트 — 매 요청마다 바뀌는 입력 데이터
- 조회 기간 (`period.startDate ~ period.endDate`, `Asia/Seoul`)
- `hasAnyReasonFallback === true`일 경우 `rawStats` 원문 기준 해석 안내 문구 자동 추가
- `WeeklyReportPayload` 전체 JSON (`JSON.stringify(payload, null, 2)`)

---

## 5. 핵심 타입 치트시트 ([types.ts](../types.ts))

| 타입명 | 핵심 필드 | 역할 |
| :--- | :--- | :--- |
| `WeeklyAiReportStatus` | `'generated' \| 'skipped_no_data'` | LLM 실제 호출 여부와 생성 상태 구분 |
| `GenerateWeeklyReportParams` | `model`, `modelName`, `payload`, `temperature?` | 4단계 함수 입력 계약 (`ai-report.service.ts`의 `this.model` 재사용) |
| `WeeklyAiReportResult` | `status`, `markdown`, `modelName` | 4단계가 반환하는 마크다운 리포트 결과 객체 |
| `WeeklyReportResponse` | `payload`, `report` | `GET /ai-report/weekly` 최종 응답 (정량 지표 + AI 마크다운 동시 제공) |

---

## 6. 현재 MVP 범위 및 테스트 실행

- **현재 MVP 범위**:
  - 출력 형식: 단일 Markdown 문자열 (`generateText` + 결정론적 Box Plot/히스토그램 자동 삽입)
  - 캐싱: 미포함 (프론트엔드 연동 및 품질 확정 이후 `hasAnyReasonFallback` 가드를 포함한 스냅샷 캐싱을 붙일 예정)
- **단위 테스트 실행** (`nest-server/` 기준):
  ```bash
  npx jest src/ai-report/report-generation
  ```
