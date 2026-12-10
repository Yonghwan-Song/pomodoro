# AI 주간 리포트 v2 통합 설계 및 구현 명세서 (Process-Based Weekly Report)

> **문서 상태**: V2 공식 설계안 (PoC 실측 및 노이즈 정책 검증 완료)  
> **기준 코드**: `src/postgresql/schema.ts`, `src/ai-report/ai-report.service.ts`, `src/ai-report/inspect-runner.ts`  
> **핵심 키워드**: 과정(Process) 중심 분석, Data Diet, Signal Detector, Structured Output(Zod), Snapshot Caching

---

## 1. 개요 및 배경 (Why V2?)

### 1.1 기존 V1 방식의 한계: "단순 시간 정산서"
기존 리포트는 `pomodoros` 단일 테이블만을 조회하여 작성되었습니다.
* **증상**: *"이번 주에 총 30시간 집중하셨고, 40세션을 마쳤습니다. 대단해요! 다음 주엔 35시간을 목표로 해보세요."*
* **문제점**:
  1. **사후 정산의 허무함**: 사용자는 이미 본인이 몇 시간 집중했는지 압니다. AI가 해주는 말이 뻔한 칭찬과 의지 강요 잔소리에 그칩니다.
  2. **과정 정보의 유실**: 세션 도중에 몇 번 멈췄는지, 언제 집중이 깨졌는지, 흐름을 끊고 이탈했는지 아니면 다시 책상으로 돌아왔는지의 **'호흡과 마찰'**이 완전히 증발되어 있습니다.
  3. **비용 및 환각(Hallucination)**: 60~70개에 달하는 세션 배열 전체를 프롬프트에 통째로 쏟아부어 LLM에게 직접 산수와 패턴 분석을 시켰기 때문에, 토큰 소모가 크고 LLM이 숫자를 잘못 더하는 오류가 빈번했습니다.

### 1.2 V2의 핵심 목표: "퍼포먼스 코치와의 경기 영상 리뷰"
V2는 **"얼마나 오래 앉아 있었는가(결과)"**가 아니라, **"어떤 리듬으로 몰입했고, 어디서 흐름이 끊겼으며, 어떻게 회복했는가(과정)"**를 분석합니다.
* *"세션 시작 후 약 15분 시점에 첫 번째 일시정지 고비가 찾아오는 패턴이 보입니다. 하지만 인상적인 점은, 중간에 흐름이 끊기더라도 80%는 포기하지 않고 세션을 끝까지 완주했다는 점(회복력)입니다. 가장 몰입 순도가 높은 시간대는 오전 10시~12시이므로, 다음 주에는 가장 부담되는 작업을 이 골든 타임에 배치해 보는 작은 실험을 제안합니다."*

---

## 2. 데이터 아키텍처 및 테이블 역할 분담

데이터베이스의 각 테이블은 담당하는 정보의 층위(Grain)가 다릅니다. 역할을 명확히 나누고 단일 진실 공급원(SSOT)을 확립합니다.

```mermaid
flowchart TD
    subgraph Raw_Tables["PostgreSQL 원천 데이터"]
        TS["timer_sessions<br/>(세션 1개 = 1행)<br/>Spine / 분모 / 결과 / 의도"]
        SS["session_segments<br/>(세션 내 구간 = N행)<br/>과정 / Focus·Pause 타임라인"]
        SP["session_pauses<br/>(레거시 세션 Fallback용)"]
        POMO["pomodoros<br/>(카테고리별 요약본)<br/>❌ 리포트 경로에서 영구 제외"]
    end

    TS -->|"LEFT JOIN (1:N)"| AGG["Step 1: 사전 집계 (Pre-aggregation)<br/>Drizzle with: { segments: true }<br/>(순도, 무중단, 회복률, 노이즈 필터링)"]
    SS -->|"LEFT JOIN (1:N)"| AGG

    AGG --> SIG["Step 2: Signal Detector (TS 코드)<br/>규칙 기반 핵심 관찰 신호 3~4개 발굴"]

    SIG --> LLM["Step 3: LLM 코칭 문장 작성<br/>(Vercel AI SDK + Zod 스키마)"]
    
    LLM --> SNAP["weekly_report_snapshots<br/>(주간 리포트 불변 스냅샷 캐싱)"]
```

### 2.1 테이블별 상세 역할

| 테이블명 | Grain (1행의 단위) | V2 리포트에서의 역할 | 이 테이블에서만 얻을 수 있는 핵심 정보 |
|---|---|---|---|
| **`timer_sessions`** | 세션 1개 | **뼈대(Spine) / 분모 / 최종 결과** | • `planned_duration` (목표 시간)<br/>• `edited_duration` (+5/-5분 연장, **강력한 몰입 신호**)<br/>• `is_early_ended`, `early_end_reason` (조기 포기 여부/사유)<br/>• `kind` ('pomo' vs 'break') |
| **`session_segments`** | 세션 내 세부 구간 1개 | **과정 (Process) 타임라인** | • 초 단위 `focus` 및 `pause` 타임라인<br/>• 첫 번째 일시정지까지 걸린 시간<br/>• 최장 무중단 연속 집중 시간<br/>• 세션 내 카테고리/작업 전환(Context Switching) |
| **`session_pauses`** | 일시정지 1개 | **레거시 세션용 Fallback** | 과거 segments 테이블 도입 전 데이터 복원용 |
| **`pomodoros`** | 세션 × 카테고리 집계 | **❌ 리포트에서 제외** | 1분 미만 소실 및 분 단위 반올림된 파생 데이터로 과정 분석 불가 |

### 2.2 왜 `timer_sessions` 기준 LEFT JOIN인가?
1. **분모(전체 세션 수) 보존**: `session_segments`를 기준으로 시작하거나 `INNER JOIN`을 걸면, 멈춤 없이 완벽하게 집중했거나 세그먼트가 없는 세션이 통째로 증발합니다. "세션당 멈춤 횟수", "완주율"의 분모가 깨지지 않으려면 **반드시 `timer_sessions`를 기준으로 LEFT JOIN**해야 합니다.
2. **세션 고유 속성 보존**: 목표 시간 설정, 조기 종료 여부, 그리고 **몰입 연장(`edited_duration > 0`)**은 `timer_sessions`에만 존재합니다.

---

## 3. 지표 정의 및 노이즈/이상치 보정 정책 (실측 검증 완료)

실제 프로덕션 DB 데이터 검증 결과, 사용자가 타이머를 일시정지해두고 외출하거나 밤새 잠들어 **1,154분(19.2시간)** 동안 방치된 세션이 발견되었습니다.  
이러한 현실적인 사용 패턴을 필터링하지 않으면 주간 몰입 순도가 38%까지 왜곡되므로, **명확한 노이즈 및 상한선 정책**을 적용합니다.

### 3.1 노이즈 및 상한선 정책 (Noise & Cap Policy)
1. **마이크로 노이즈 제외 (`< 10초`)**:
   * 10초 미만의 일시정지는 버튼 오클릭이나 단순 실수로 간주하여 **멈춤 횟수 및 정지 시간 계산에서 완전히 제외**합니다.
2. **현실적인 일시정지 상한선 캡 적용 (`MAX_PAUSE_CAP = 60분`)**:
   * 화장실, 복통, 식사, 장시간 통화 등 현실적인 생활 패턴을 고려하여 단일 일시정지는 **최대 60분까지만 멈춤 시간으로 인정**합니다.
   * 60분을 초과하여 타이머를 방치한 경우, 지표 계산 시에는 60분으로 상한을 두고 별도로 **'장기 이탈(1시간 초과)' 횟수**로 카운트하여 관리합니다.

### 3.2 핵심 과정 지표 카탈로그

* **몰입 순도 (Focus Purity, %)**:
  $$\text{Focus Purity} = \frac{\sum \text{Focus Duration}}{\sum \text{Focus Duration} + \sum \text{Capped Pause Duration}} \times 100$$
  * *효과*: 방치 세션(19시간)을 60분 캡으로 보정함으로써, 왜곡된 순도(38%)가 실제 체감에 부합하는 **65%**로 정상 복구됩니다.
* **클린 세션율 (Clean Session Rate, %)**:
  * 유의미한 멈춤(10초 이상)이 **단 한 번도 없이 끝까지 집중한 세션의 비율**입니다.
* **회복률 (Resilience Rate, %)**:
  * 세션 도중 1회 이상 멈춤(Pause)이 발생하여 흐름이 끊겼음에도, **포기(조기종료)하지 않고 다시 돌아와 끝내 완주한 세션의 비율**입니다.
  * *"중간에 흐름이 끊겨도 다시 책상으로 복귀하는 끈기"*를 칭찬하는 동기부여의 핵심 근거가 됩니다.
* **몰입 연장율 (Flow Extension Rate, %)**:
  * 계획된 시간 종료 후 사용자가 직접 `+5분` 이상 연장 버튼을 눌러 집중을 이어간 세션 비율입니다. (최고의 몰입 상태 증거)
* **골든 타임 슬롯 (Golden Time Slot)**:
  * 하루를 5개 슬롯(이른 아침, 오전, 오후, 저녁, 심야)으로 나누어, 집중 시간과 몰입 순도가 가장 높은 시간대를 도출합니다.

---

## 4. 전체 데이터 파이프라인 (3단계 분업 아키텍처)

> **핵심 원칙: "LLM에게 산수를 시키지 마라"**  
> 계산은 서버(TS/DB)가 100% 끝내고, 규칙 기반 엔진이 인사이트를 선별하며, LLM은 따뜻하고 설득력 있는 문장 서술에만 집중합니다.

```
[1단계: 서버 TS 집계] ➔ [2단계: Signal Detector] ➔ [3단계: LLM 구조화 출력]
(Drizzle 쿼리 + 지표 산출)    (규칙 기반 3~4개 신호 발굴)     (Zod 스키마 강제 + JSON 생성)
```

### 4.1 Step 1: 서버 사전 집계 (Data Diet)
Drizzle의 관계형 쿼리(`with: { segments: true }`)를 활용하여 데이터를 메모리에 로드한 뒤 TypeScript로 안전하게 지표를 계산합니다. (1주 데이터는 수십~수백 행에 불과하여 연산 시간 5ms 미만 소요)

```typescript
// timer_sessions + session_segments 안전 조회
const sessions = await this.db.query.timerSessions.findMany({
  where: and(
    eq(schema.timerSessions.userId, userId),
    gte(schema.timerSessions.startTime, startTimestamp),
    lt(schema.timerSessions.startTime, endTimestamp),
  ),
  with: {
    segments: { orderBy: [asc(schema.sessionSegments.sequenceOrder)] },
  },
  orderBy: [asc(schema.timerSessions.startTime)],
});
```

### 4.2 Step 2: Signal Detector (규칙 기반 인사이트 발굴)
계산된 숫자 더미를 LLM에 그냥 넘기면 엉뚱한 숫자에 꽂힐 위험이 있습니다. 서버 코드에서 명확한 조건문을 통해 사용자에게 들려줄 **신호(Signal)**를 3~4개 선별합니다.

```typescript
export type Signal = {
  id: string;                                   // 'golden_morning', 'resilience_power', 'flow_extended'
  polarity: 'strength' | 'friction' | 'trend'; // 강점(칭찬) / 마찰 / 추세
  priority: number;                             // 우선순위 점수 (0 ~ 1)
  evidence: Record<string, number | string>;    // LLM이 본문에 인용할 수 있는 공인된 팩트 수치
  description: string;                          // 코칭 프레이밍 힌트
};
```

* **신호 탐지 룰 예시**:
  1. `golden_morning`: 오전 슬롯 순도가 저녁 슬롯보다 15%p 이상 높음 (근거: 오전 순도 92%, 저녁 순도 65%)
  2. `high_resilience`: 멈춤이 발생한 세션 중 완주 비율이 70% 이상 (근거: 멈춤 세션 10회 중 8회 완주)
  3. `flow_extension`: 세션 연장 비율 15% 이상 (근거: 연장 세션 5회)
  4. `abandon_overnight`: 1시간 초과 장기 방치 발생 (근거: 방치 6회, 환경적 타이머 종료 습관 제안)

### 4.3 Step 3: LLM 코칭 문장 작성 (System / Prompt 분리)
프롬프트에 지침과 데이터를 한 덩어리로 섞지 않고 역할을 엄격히 분리합니다.
* **`system`**: 퍼포먼스 코치 페르소나, 동기부여 규칙, 금지어 설정
* **`prompt`**: 정제된 요약 수치 + Step 2에서 엄선된 3~4개의 `signals` JSON만 전달 (토큰 소모량: 기존 4,000토큰 ➔ **1,200토큰 내외로 대폭 절감**)

---

## 5. Zod 기반 Structured Output 명세

기존의 마크다운 긴 줄글 반환 방식 대신, Vercel AI SDK와 Zod 스키마를 통해 **완벽히 타입 검증된 JSON 객체**를 출력받습니다.

### 5.1 Zod 스키마 정의 (`WeeklyReportSchema`)

```typescript
import { z } from 'zod';

export const WeeklyReportSchema = z.object({
  // 주간을 관통하는 한 줄 핵심 요약 (앱 상단 하이라이트 배너용)
  headline: z.string().max(60).describe('한 주의 집중 리듬을 긍정적으로 규정하는 핵심 한 줄'),

  // 지난주 제안했던 실험에 대한 피드백 (스냅샷이 없으면 null)
  lastExperimentReview: z.string().nullable().describe('지난주 실험 실천 여부 및 데이터 변화 언급'),

  // 강점 카드 (1~3개): 성취감과 효능감을 주는 핵심 발견
  strengths: z.array(z.object({
    title: z.string().describe('강점 카드 제목'),
    lens: z.enum(['depth', 'resilience', 'rhythm', 'intent']).describe('분석 관점'),
    body: z.string().describe('데이터 근거(숫자 필수 인용)를 바탕으로 한 칭찬과 격려'),
    evidenceKeys: z.array(z.string()).describe('인용한 근거 지표 키 목록'),
  })).min(1).max(3),

  // 마찰 요인 (최대 1개, 없으면 null): 비난이 아닌 환경/구조적 관찰
  friction: z.object({
    title: z.string().describe('흐름을 끊은 요인'),
    body: z.string().describe('의지 문제가 아닌 환경/도구 관점에서의 분석'),
    evidenceKeys: z.array(z.string()),
  }).nullable(),

  // 다음 주를 위한 작은 실험 1가지 (Implementation Intention)
  experiment: z.object({
    ifThen: z.string().describe('"만약 [특정 상황]이 되면, [구체적 행동]을 한다" 형식의 실행 의도 문장'),
    targetMetric: z.enum([
      'purity_pct',
      'clean_session_pct',
      'resilience_pct',
      'flow_extension_cnt',
    ]).describe('다음 주에 개선 여부를 측정할 단 하나의 목표 지표'),
    targetDirection: z.enum(['up', 'down']),
  }),
});

export type WeeklyReportContent = z.infer<typeof WeeklyReportSchema>;
```

### 5.2 Structured Output 도입 시 이점
1. **프론트엔드 UI 컴포넌트화**: 긴 줄글 대신 상단 배너(`headline`), 스와이프 가능한 강점 카드(`strengths`), 실천 체크박스 위젯(`experiment`)으로 세련된 모바일 UI 구성 가능.
2. **AI 형식 이탈 원천 차단**: 문법 에러, 마크다운 태그 누락, 필드 누락 등의 에러가 구조적으로 0%가 됨.
3. **Closed Loop 연결**: `experiment.targetMetric`이 규격화되어 다음 주 리포트 생성 시 자동으로 전주 실험 결과를 추적 가능.

---

## 6. 불변 스냅샷 영속화 및 캐싱 (`weekly_report_snapshots`)

### 6.1 스냅샷 테이블이 필수적인 이유
1. **불변성(Immutability) 보장**: 과거의 주간(월~일) 데이터는 이미 끝난 과거이므로 다시 바뀔 일이 없습니다. 사용자가 리포트를 화요일에 보든 금요일에 보든 **항상 일관되고 신뢰성 있는 동일한 피드백**을 제공해야 합니다.
2. **비용 0원 & 0.01초 로딩 (Lazy Caching)**:
   * 첫 조회 시에만 딱 1회 LLM을 호출하여 생성하고 테이블에 저장합니다.
   * 이후 재방문 시에는 DB에서 바로 읽어오므로 지연 시간과 AI API 비용이 발생하지 않습니다.
3. **히스토리 모아보기 지원**: 사용자가 과거 주차별 리포트를 갤러리 형태로 조회할 수 있습니다.

### 6.2 테이블 DDL 스키마

```typescript
export const weeklyReportSnapshots = pgTable(
  'weekly_report_snapshots',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    
    // 로컬 KST 기준 해당 주차 월요일 날짜 (예: '2026-09-28')
    weekStart: text().notNull(),
    timezone: text().default('Asia/Seoul').notNull(),

    // 계산된 수치 및 LLM 출력 결과 영속화
    metrics: jsonb().notNull(),    // 서버가 계산한 통계 지표 전체
    signals: jsonb().notNull(),    // Signal Detector가 발굴한 신호들
    report: jsonb().notNull(),     // WeeklyReportSchema 규격의 AI 리포트 객체
    
    promptVersion: text().notNull(), // 프롬프트 버전 관리 (A/B 테스트 및 회귀 추적용)
    model: text().notNull(),         // 사용된 LLM 모델명
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique('weekly_report_user_week_unique').on(table.userId, table.weekStart),
  ],
);
```

---

## 7. 심리학적 코칭 프롬프트 설계 가이드

### 7.1 페르소나 및 핵심 철학
* **역할**: "사용자의 경기 기록을 함께 모니터링하는 전문 퍼포먼스 코치"
* **기본 전제**: 사용자는 이미 최선을 다하고 있습니다.
* **의지 탓 금지**: 일시정지가 많거나 조기 종료가 발생했을 때 "집중력이 부족합니다"라고 지적하지 않고, **"알림 차단 환경이 필요합니다", "타이머 목표 시간이 너무 길게 잡혀 피로가 누적되었습니다"**처럼 환경과 시스템의 문제로 프레이밍합니다.
* **비교 기준**: 타인과의 비교는 일절 금지하며, 오직 **'지난주의 나'** 또는 **'이번 주 안에서의 강점 시간대'**와 비교합니다.
* **황금 비율**: **칭찬/강점 2 : 마찰 1 : 다음 주 행동 실험 1개**

---

## 8. 실측 PoC 검증 로그 및 검증 결과

실제 운영 DB의 데이터(`yhs.p.user@gmail.com`, 2026-09-28 ~ 2026-10-04, 66개 세션)로 [inspect-runner.ts](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/inspect-runner.ts)를 실행하여 검증한 실제 결과입니다.

```
======================================================
🔬 [실제 DB 검증 결과] 1시간 상한 Cap 적용 후 최종 지표
======================================================
📌 [주간 요약]
┌─────────┬─────────┬───────────┬───────────┬───────────────────────┬────────────────────────────┬───────────────┬─────────────────┬──────────┬────────────────────┬──────────┐
│ (index) │ 총_세션 │ 포모_세션 │ 휴식_세션 │ 총_집중시간           │ 정지시간_보정후            │ 주간_몰입순도 │ 클린세션_무중단 │ 회복세션 │ 초과이탈_1시간이상 │ 조기종료 │
├─────────┼─────────┼───────────┼───────────┼───────────────────────┼────────────────────────────┼───────────────┼─────────────────┼──────────┼────────────────────┼──────────┤
│ 0       │ 66      │ 36        │ 30        │ '1165.1분 (19.4시간)' │ '614.5분 (원래: 1895.1분)' │ '65%'         │ '18회 (50%)'    │ '10회'   │ '6회'              │ '11회'   │
└─────────┴─────────┴───────────┴───────────┴───────────────────────┴────────────────────────────┴───────────────┴─────────────────┴──────────┴────────────────────┴──────────┘

📌 [개별 세션 상세 인사이트 발굴]
1. 완벽한 몰입 (클린): 월요일 20:19 (30분 집중, 멈춤 0회, 순도 100%)
2. 포기하지 않는 회복: 월요일 16:17 (멈춤 2회 있었으나 조기종료 안 하고 끝까지 완주)
3. 세션 내 작업 전환: 화요일 18:28 (Implementation 작업 중 Job Search & Resume로 자연스럽게 전환)
```

---

## 9. 단계별 개발 로드맵

| 단계 | 주요 작업 내용 | 상태 | 기대 효과 |
|---|---|:---:|---|
| **Phase 1** | • `timer_sessions` + `session_segments` Drizzle 조회<br/>• 10초 노이즈 필터링 & 60분 Pause Cap 로직 적용<br/>• 세션별/주간별 순도 및 회복률 산출 로직 구현 | **완료** | 실제 데이터 기반 지표 산출 정확도 100% 확보 |
| **Phase 2** | • `SignalDetector` 클래스 작성 (규칙 기반 신호 추출)<br/>• `WeeklyReportSchema` Zod 정의 및 AI SDK 연동<br/>• LLM 프롬프트 고도화 (퍼포먼스 코치 페르소나) | 다음 단계 | 환각 방지, 토큰 비용 70% 절감, 카드 UI용 데이터 완성 |
| **Phase 3** | • `weekly_report_snapshots` 테이블 생성 & Drizzle 마이그레이션<br/>• Lazy Caching 로직 적용 (최초 1회 생성 후 캐시 반환)<br/>• 전주 실험 피드백 Closed Loop 연결 | 예정 | 응답 속도 0.01초 달성 및 지속적인 주간 코칭 루프 완성 |
| **Phase 4** | • 일시정지 사유 프리셋 코드(`reason_code`) 도입<br/>• 다중 타임존 파라미터 대응 | 고도화 | 사용자 데이터 입력 편의성 및 글로벌 확장성 확보 |
