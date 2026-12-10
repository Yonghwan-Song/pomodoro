# 참고 메모 — AI 리포트 기능에서 RAG / Tool Calling 적용 가능성

> **성격**: 당장 구현할 계획이 아니라, "이 기능에서 RAG나 tool calling을 쓸 수 있나?"라는 궁금증에 대한 답을 알아두기 위한 참고 메모.
>
> **관련 문서**:
> - [지표2_설계_QnA_및_상세설명.md](./지표2_설계_QnA_및_상세설명.md) (QQQ2: 계산은 코드, 해석은 LLM 원칙)
> - [적절한_집중시간_제안_및_예측.md](./적절한_집중시간_제안_및_예측.md) (Closed-loop 추천)

---

## 한 줄 결론

- 둘 다 **쓸 수는 있다.**
- 현재 구조(`session-analysis/` 추출기·분석기)에는 **tool calling이 자연스럽게 맞고**, **RAG는 데이터가 몇 달 이상 쌓여야 의미가 생긴다.**
- **지금 단계(고정 주간 리포트)에서는 둘 다 필요 없다.** 미리 계산한 결과를 LLM에 넘기는 현재 방식이 맞다.

---

## 1. Tool Calling — 잘 맞음

### 이미 준비된 것

- `nest-server/package.json`에 `ai`(Vercel AI SDK)와 `@ai-sdk/google`이 이미 설치되어 있고, 이 SDK가 tool calling을 지원한다.

### 적용 방식

`session-analysis/`에 만든 함수들을 LLM이 호출할 수 있는 도구로 감싼다.

| 도구 이름 (예시) | 내부에서 실행되는 함수 | 돌려주는 값 |
|---|---|---|
| `getFocusAnalysis({ range, groupBy: 'timePeriod' })` | `extractPomoSlicesInRange` → `groupPomoSlicesByTimePeriod` → `analyzeGroupedPomoSlices` | 시간대별 집중 시간·효율 |
| `getFocusAnalysis({ range, groupBy: 'dayOfWeek' })` | `groupPomoSlicesByDayOfWeek` → `analyzeGroupedPomoSlices` | 요일별 집중 시간·효율 |
| `getPauseReasons({ range })` | `analyzePomoPauses` (지표 2A, 구현 예정) | pause 빈도·길이·사유 분포 |
| `getCompletionAnalysis({ range })` | `analyzePomoCompletions` (지표 2B, 구현 예정) | 계획 대비 4-상태 분류·조기종료 사유 |

### 왜 잘 맞는가

- QQQ2에서 정한 원칙 **"계산은 코드가, 해석은 LLM이"**와 정확히 같은 방향이다.
- LLM이 raw 데이터를 받아 직접 숫자를 더하는 대신, 1ms 오차 없이 계산된 값을 돌려주는 함수를 호출만 한다.

### 언제 쓰면 좋은가

- **고정 주간 리포트**: 필요 없음. 정해진 지표를 미리 계산해 한 번에 넘기는 편이 더 싸고 단순하다.
- **자유 질의 채팅 기능** (예: *"지난 3주 동안 목요일 오후에 왜 집중이 안 됐어?"*): 여기서 진가가 나온다. LLM이 질문을 보고 필요한 도구와 범위를 직접 골라 호출한다.
- *(참고: `nest-server/src/postgresql/llm-text-to-sql-views.sql`처럼 LLM이 SQL을 직접 짜는 text-to-SQL 방식도 있지만, 정해진 도구를 노출하는 방식이 결과가 더 안정적이고 안전하다.)*

---

## 2. RAG — 지금은 과하고, 나중에 쓸 곳은 있음

### 지금 과한 이유

1. **핵심 통계는 정형 데이터다.** 시간·비율·횟수는 벡터 검색보다 SQL이나 함수가 정확하다.
2. **데이터 양이 작다.** 일주일치 pause/조기종료 사유는 고유값 5~20개 수준이라 프롬프트에 그대로 넣으면 충분하다.

### 나중에 쓸 만한 곳 3가지

1. **지난 리포트를 기억으로 활용 (Closed-loop와 가장 잘 이어짐)**
   - 몇 달치 주간 리포트와 그때 했던 제안을 임베딩해 저장해 둔다.
   - 예: *"3주 전에 집중시간을 40분으로 줄이라고 제안했는데, 실제로 그 뒤 완주율이 올랐나?"*를 검색·확인하는 데 쓴다.
2. **자유 텍스트 의미 검색**
   - 몇 달치 `reason`(pause 사유), `earlyEndReason`, `taskContent`가 쌓이면 *"전화·메신저 같은 이유로 끊긴 날들"*처럼 단어가 아니라 **뜻으로** 찾을 수 있다.
3. **조언의 근거 문서**
   - 생산성·휴식·집중 관련 연구나 가이드를 넣어 두고, 추천할 때 근거로 함께 제시한다.

### 인프라 부담

- 이미 Neon Postgres를 사용 중이므로 `pgvector` 확장만 켜면 된다. 별도 벡터 DB(Pinecone, Qdrant 등)를 추가할 필요가 없다.

---

## 3. 도입 시점 정리

| 단계 | 필요한 것 | 비고 |
|---|---|---|
| **지금** (고정 주간 리포트) | 둘 다 불필요 | 계산된 지표를 프롬프트에 넘기는 현재 방식 유지 |
| **채팅형 질의 기능 추가 시** | **Tool calling** 먼저 | `session-analysis/` 함수를 도구로 노출 |
| **몇 달치 리포트·사유 축적 후** | **`pgvector` 기반 RAG** 검토 | 지난 리포트 기억 → 제안 효과 검증 |

---

## 4. 참고: 포트폴리오 관점

- 채용 공고에서 자주 보이는 항목(RAG 구조 이해, Vector DB(`pgvector`) 활용, LLM API 활용)과 **"tool calling + 지난 리포트 RAG"** 조합이 꽤 잘 겹친다.
- 기능적으로도 억지스럽지 않은 확장이라, 나중에 포트폴리오용으로 붙이기에 자연스럽다.
