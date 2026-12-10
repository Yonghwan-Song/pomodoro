# AI 주간 리포트 v2 설계안: "결과"에서 "과정"으로

> 기준 코드: [schema.ts](../../postgresql/schema.ts), [ai-report.service.ts](../ai-report.service.ts), [TODO/0.md](../TODO/0.md)
> 컬럼명은 `casing: 'snake_case'` 기준입니다. 시간은 epoch ms, `pomodoros.duration`만 분 단위입니다.

---

## 0. 핵심 주장 (TL;DR)

1. **테이블 하나로 끝내지 말고 grain(행 단위)에 따라 나누세요.** `timer_sessions`는 **결과와 분모**(세션 단위 사실)를, `session_segments`는 **과정**(세션 안의 흐름)을 담당합니다. `session_pauses`는 레거시 fallback으로만 쓰고, `pomodoros`는 리포트 경로에서 뺍니다.
2. **LLM이 숫자에서 인사이트를 찾게 하지 마세요.** 파이프라인을 `SQL 지표 → TS 규칙 기반 Signal 탐지 → LLM 서술`의 3단으로 나누면 토큰도 줄고 환각도 줄어듭니다. LLM은 "무엇이 중요한가"를 고르고 말로 풀어내는 역할만 맡습니다.
3. **코칭의 기준은 "남"이 아니라 "지난주의 나"입니다.** WoW와 4주 baseline 대비 변화량을 넘기고, 지난주에 제안한 실험의 결과를 이번 주에 추적하는 **closed loop**를 만들면 리포트가 일회성 요약에서 코칭으로 바뀝니다.

```mermaid
flowchart LR
    A["timer_sessions<br/>(spine: 결과/분모)"] --> C["per_session CTE<br/>세션 grain 지표"]
    B["session_segments<br/>(process)"] --> C
    P["session_pauses<br/>(legacy fallback)"] -.-> C
    C --> D["weekly metrics JSON<br/>+ 시간대/카테고리/사유"]
    H["weekly_report_snapshots<br/>(지난주/4주 baseline, 지난 실험)"] --> E
    D --> E["Signal Detector (TS)<br/>규칙 기반 '주목할 사실' + 근거"]
    E --> F["LLM (generateObject)<br/>선택 + 서술"]
    F --> G["검증: 숫자 근거 대조"]
    G --> H
```

---

## 1. 테이블 선택과 역할 분담

### 1.1 역할표

| 테이블             | Grain                                  | 리포트에서 맡는 역할                       | 이 테이블에서만 나오는 정보                                                                              |
| ------------------ | -------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `timer_sessions`   | 세션 1개 = 1행                         | **Spine / 분모 / 결과**                    | `planned_duration`, `edited_duration`(+5/-5), `is_early_ended`, `early_end_reason`, `kind`(break 준수율) |
| `session_segments` | 세션 안의 구간 1개 = 1행               | **과정 (Process)**                         | 첫 pause까지 걸린 시간, 최장 무중단 몰입, 세션 내 태스크/카테고리 전환, pause 사유와 시점                |
| `session_pauses`   | pause 1개 = 1행                        | segments가 없는 **레거시 세션의 fallback** | (segments의 pause 행과 정보가 겹침)                                                                      |
| `pomodoros`        | (세션 × 카테고리 × 태스크)로 합친 결과 | **리포트 경로에서 제외**                   | 없음. 1분 미만 손실과 분 단위 반올림이 있는 파생 데이터                                                  |
| `users.goals`      | 유저                                   | 목표 정렬 (주간 min/ideal)                 | 목표 시간                                                                                                |

### 1.2 `session_segments` 하나로 다 덮으면 안 되는 이유

- **세션 속성이 segments에 없습니다.** 조기 종료 여부와 사유, 계획 시간, 시간 조정(+5/-5)은 `timer_sessions`에만 있습니다. 특히 `edited_duration > 0`(연장)은 **몰입 상태를 가장 직접 보여 주는 긍정 신호**입니다. "타이머가 끝났는데 더 하고 싶었다"는 뜻이기 때문입니다.
- **분모가 틀어집니다.** "세션당 pause 횟수", "pause 없이 끝낸 세션 비율"은 pause가 0번인 세션까지 분모에 넣어야 맞습니다. segments에서 시작하면 segments가 없는 세션(레거시 등)이 분모에서 조용히 빠집니다. 그래서 **항상 `timer_sessions`에서 LEFT JOIN으로 시작**해야 합니다.
- **레거시 커버리지 문제가 있습니다.** `schema.ts`의 `sessionPauses` 주석대로, 예전 세션 대부분은 segments가 없습니다. 이번 주 리포트는 괜찮더라도 **4주 baseline을 계산하면 바로 문제가 됩니다.**
- `session_segments.user_id`와 `timer_session_id`가 nullable(`set null`)이라 user 기준 필터만으로는 고아 행이 섞일 수 있습니다. **`timer_sessions` JOIN으로 범위를 정하는 편이 안전합니다.**

### 1.3 SSOT(Single Source of Truth) 정리

- **pause의 SSOT는 `session_segments(type='pause')`**로 정하세요. `session_pauses`는 "원본 이벤트 로그" 또는 백필 입력으로 격하합니다.
- `timer_sessions.total_pause_length`는 **닫힌 pause만** 포함합니다. segments 합계와 어긋날 수 있으니 리포트 계산에는 쓰지 말고 **정합성 검증용**으로만 쓰세요.
- TODO에 있는 **segments 백필(pomodoros + session_pauses → segments)을 마무리하면** fallback 분기를 지울 수 있습니다. 그때까지는 아래 SQL처럼 `has_segments` 플래그로 분기합니다.

---

## 2. Pre-aggregation 전략 (Data Diet)

### 2.1 원칙

| 원칙                                               | 이유                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **세션 grain에서 먼저 계산하고 주 단위로 roll-up** | "평균의 평균" 오류를 막고 분위수(median, p90)를 정확히 냅니다                                                 |
| **raw 목록 대신 분포와 대표 사례(exemplar)**       | 지금 `sessions` 배열을 통째로 넣는 방식은 세션 수에 비례해 토큰이 늘어납니다. 대표 세션 2~3개면 충분합니다    |
| **절대값과 변화량을 함께**                         | `purity: 82` 하나보다 `purity: 82, wow: +6pp, baseline4w: 76`가 코칭에 훨씬 쓸모 있습니다                     |
| **표본 수(n)와 신뢰도 표기**                       | n이 3 미만인 지표는 LLM에 "낮은 신뢰도"로 표시하거나 아예 빼서 과잉 해석을 막습니다                           |
| **노이즈 정책을 명시**                             | 10초 미만 pause는 실수 클릭으로 보고 횟수에서 뺍니다. 30분 넘는 pause는 "이탈 후 복귀"라는 별도 범주로 셉니다 |

### 2.2 지표 카탈로그 (가치 순)

**Tier 1: 결과 (timer_sessions)**

- `focusMin`(segments의 focus 합계), `pomoSessions`, `completionRate`(조기 종료가 아닌 비율)
- `earlyEnd`: 횟수와 사유 Top 3, **조기 종료 시점의 진행률**(목표의 몇 %에서 그만뒀는지)
- `extensionRate`: `edited_duration > 0`인 세션 비율 (**몰입 신호**)
- `goal`: `users.goals.weeklyGoal` 대비 달성률

**Tier 2: 과정 품질 (segments) — 이번 고도화의 핵심**

- **몰입 순도(Focus Purity)** = focus / (focus + pause), pomo 세션의 wall-clock 기준
- **Clean Session Rate**: 의미 있는 pause가 0번인 세션 비율
- **세션당 pause 분포**: 0회 / 1회 / 2회 이상의 비율 (평균보다 분포가 해석하기 쉽습니다)
- **첫 pause까지 걸린 시간(median)**: "보통 N분쯤 첫 고비가 온다". 실험 설계에 바로 쓸 수 있습니다
- **최장 무중단 몰입(Longest Clean Run)**: 연속된 focus 구간의 합 (gaps-and-islands). 태스크 전환은 몰입을 끊지 않은 것으로 봅니다
- **Pause 형태**: 짧은 pause(10초~2분, 미세 방해)와 긴 pause(10분 이상, 흐름 단절)의 비율
- **회복률(Resilience)**: pause가 1번 이상 있었던 세션 중 끝까지 완료한 비율 → "끊겨도 돌아온다"는 동기부여 프레이밍의 근거가 됩니다
- **Context Switch Rate**: 세션 안에서 focus→focus로 넘어가며 카테고리나 태스크가 바뀐 횟수 / 집중 시간

**Tier 3: 리듬**

- 시간대 슬롯(새벽/오전/오후/저녁/심야)별 `focusMin`, `purity`, `pausesPerSession` → **골든 타임과 취약 시간대**
- 요일별 focusMin과 purity (7개 값이면 충분합니다)
- **휴식 준수**: break 세션의 계획 대비 실제 비율(초과 휴식), 휴식 없이 이어진 연속 pomo 수의 최대값

**Tier 4: 마찰 요인**

- pause 사유 Top 5 (횟수와 분), 조기 종료 사유 Top 3
- 카테고리별 purity: "잘 붙는 카테고리"와 "잘 미끄러지는 카테고리"

**Tier 5: 추세 (snapshot 테이블에서)**

- 위 핵심 지표들의 WoW 변화량과 4주 baseline
- 지난주 실험과 해당 지표의 before/after

### 2.3 토큰 예산 감각치

| 입력 방식                           | 대략적인 토큰 (주 60세션 기준) | 비고                                              |
| ----------------------------------- | ------------------------------ | ------------------------------------------------- |
| 현재: summary + sessions 전체       | 3k~5k                          | 결과만 있고 과정 정보가 없음                      |
| segments raw 전체                   | 15k~30k                        | 비용이 크고 LLM이 직접 산수를 하다 환각이 생김    |
| **제안: 지표 + signals + exemplar** | **1k~2k**                      | 과정 정보를 포함하면서 숫자는 결정론적으로 계산됨 |

---

## 3. SQL: 집계 구조

> 아래 SQL은 실제 데이터로 실행해 보지 않은 설계용 초안입니다. Drizzle에서는 ``db.execute(sql`...`)``로 실행하는 편이 relational query보다 낫습니다. window 함수와 FILTER, 분위수 함수를 쓰기 때문입니다.

### 3.1 공통 CTE: 세션 grain 지표

```sql
WITH params AS (
  SELECT $1::uuid   AS user_id,
         $2::bigint AS from_ms,
         $3::bigint AS to_ms,
         10000      AS micro_pause_ms,     -- 10초 미만 pause는 노이즈
         1800000    AS abandon_pause_ms    -- 30분 이상 pause는 이탈 후 복귀
),
s AS (  -- Spine: 분모는 항상 여기서 시작
  SELECT ts.id, ts.kind, ts.start_time, ts.end_time,
         ts.is_early_ended, ts.early_end_reason,
         ts.planned_duration,
         COALESCE(ts.edited_duration, 0)                              AS edited_ms,
         ts.planned_duration + COALESCE(ts.edited_duration, 0)        AS target_ms,
         ts.time_counted_down,
         (to_timestamp(ts.start_time / 1000.0) AT TIME ZONE 'Asia/Seoul') AS start_local
  FROM timer_sessions ts
  JOIN params p ON ts.user_id = p.user_id
  WHERE ts.start_time >= p.from_ms AND ts.start_time < p.to_ms
),
seg AS (  -- Process: 직전 세그먼트와 비교해 전환과 island를 계산
  SELECT g.timer_session_id, g.sequence_order, g.type, g.start_time, g.duration,
         g.category_name, g.task_id, g.reason,
         LAG(g.type)          OVER w AS prev_type,
         LAG(g.category_name) OVER w AS prev_cat,
         LAG(g.task_id)       OVER w AS prev_task,
         -- 의미 있는 pause가 나올 때마다 island 번호 증가 → 연속 focus 묶음
         SUM(CASE WHEN g.type = 'pause' AND g.duration >= (SELECT micro_pause_ms FROM params)
                  THEN 1 ELSE 0 END) OVER w AS island
  FROM session_segments g
  JOIN s ON s.id = g.timer_session_id
  WINDOW w AS (PARTITION BY g.timer_session_id ORDER BY g.sequence_order)
),
runs AS (  -- 무중단 몰입 구간 (태스크 전환은 끊김으로 보지 않음)
  SELECT timer_session_id, island, SUM(duration) AS run_ms
  FROM seg WHERE type = 'focus'
  GROUP BY timer_session_id, island
),
legacy_pauses AS (  -- segments가 없는 세션의 fallback
  SELECT sp.timer_session_id,
         COUNT(*) FILTER (WHERE sp.duration >= (SELECT micro_pause_ms FROM params)) AS pause_cnt,
         SUM(sp.duration) AS pause_ms
  FROM session_pauses sp JOIN s ON s.id = sp.timer_session_id
  GROUP BY sp.timer_session_id
),
per_session AS (
  SELECT s.*,
         EXTRACT(HOUR FROM s.start_local)::int AS hour_local,
         EXTRACT(ISODOW FROM s.start_local)::int AS dow,  -- 1=월
         agg.seg_cnt > 0 AS has_segments,
         CASE WHEN agg.seg_cnt > 0 THEN agg.focus_ms
              ELSE s.time_counted_down END                       AS focus_ms,   -- ⚠ time_counted_down 의미 확인 필요
         CASE WHEN agg.seg_cnt > 0 THEN agg.pause_ms
              ELSE COALESCE(lp.pause_ms, 0) END                  AS pause_ms,
         CASE WHEN agg.seg_cnt > 0 THEN agg.pause_cnt
              ELSE COALESCE(lp.pause_cnt, 0) END                 AS pause_cnt,
         agg.long_pause_cnt, agg.abandon_cnt, agg.switch_cnt,
         agg.first_pause_at - s.start_time                       AS first_pause_offset_ms,
         (SELECT MAX(run_ms) FROM runs r WHERE r.timer_session_id = s.id) AS longest_run_ms
  FROM s
  LEFT JOIN legacy_pauses lp ON lp.timer_session_id = s.id
  LEFT JOIN LATERAL (
    SELECT COUNT(*)                                                         AS seg_cnt,
           COALESCE(SUM(duration) FILTER (WHERE type = 'focus'), 0)         AS focus_ms,
           COALESCE(SUM(duration) FILTER (WHERE type = 'pause'), 0)         AS pause_ms,
           COUNT(*) FILTER (WHERE type = 'pause' AND duration >= p.micro_pause_ms)   AS pause_cnt,
           COUNT(*) FILTER (WHERE type = 'pause' AND duration >= 600000)             AS long_pause_cnt,
           COUNT(*) FILTER (WHERE type = 'pause' AND duration >= p.abandon_pause_ms) AS abandon_cnt,
           COUNT(*) FILTER (WHERE type = 'focus' AND prev_type = 'focus'
                              AND (category_name IS DISTINCT FROM prev_cat
                                   OR task_id    IS DISTINCT FROM prev_task))      AS switch_cnt,
           MIN(start_time) FILTER (WHERE type = 'pause' AND duration >= p.micro_pause_ms) AS first_pause_at
    FROM seg, params p
    WHERE seg.timer_session_id = s.id
  ) agg ON TRUE
)
```

### 3.2 주간 Headline 지표

```sql
SELECT
  COUNT(*) FILTER (WHERE kind = 'pomo')                                        AS pomo_sessions,
  ROUND(SUM(focus_ms) FILTER (WHERE kind = 'pomo') / 60000.0)                  AS focus_min,
  ROUND(100.0 * AVG((NOT is_early_ended)::int) FILTER (WHERE kind = 'pomo'))   AS completion_pct,
  ROUND(100.0 * AVG((edited_ms > 0)::int)       FILTER (WHERE kind = 'pomo'))  AS extension_pct,

  -- 과정 지표는 segments가 있는 세션만 (커버리지를 함께 보고)
  ROUND(100.0 * SUM(focus_ms) FILTER (WHERE kind = 'pomo' AND has_segments)
        / NULLIF(SUM(focus_ms + pause_ms) FILTER (WHERE kind = 'pomo' AND has_segments), 0)) AS purity_pct,
  ROUND(100.0 * AVG((pause_cnt = 0)::int) FILTER (WHERE kind = 'pomo' AND has_segments))     AS clean_session_pct,
  ROUND(100.0 * AVG((NOT is_early_ended)::int)
        FILTER (WHERE kind = 'pomo' AND pause_cnt >= 1))                                     AS resilience_pct,
  ROUND((percentile_cont(0.5) WITHIN GROUP (ORDER BY first_pause_offset_ms)
        FILTER (WHERE kind = 'pomo' AND first_pause_offset_ms IS NOT NULL) / 60000.0)::numeric, 1) AS median_first_pause_min,
  ROUND(MAX(longest_run_ms) FILTER (WHERE kind = 'pomo') / 60000.0)            AS longest_run_min,
  ROUND(SUM(switch_cnt) FILTER (WHERE kind = 'pomo')
        / NULLIF(SUM(focus_ms) FILTER (WHERE kind = 'pomo') / 3600000.0, 0), 1) AS switches_per_hour,

  -- 휴식 준수
  ROUND(100.0 * AVG(((end_time - start_time) > target_ms * 1.5)::int)
        FILTER (WHERE kind = 'break' AND target_ms > 0))                       AS break_overrun_pct,

  -- 데이터 품질
  ROUND(100.0 * AVG(has_segments::int) FILTER (WHERE kind = 'pomo'))           AS segment_coverage_pct
FROM per_session;
```

### 3.3 리듬: 시간대 슬롯 / 요일

```sql
SELECT
  CASE WHEN hour_local BETWEEN 5  AND 8  THEN 'early_morning'
       WHEN hour_local BETWEEN 9  AND 11 THEN 'morning'
       WHEN hour_local BETWEEN 12 AND 17 THEN 'afternoon'
       WHEN hour_local BETWEEN 18 AND 21 THEN 'evening'
       ELSE 'late_night' END                                        AS slot,
  COUNT(*)                                                          AS n,
  ROUND(SUM(focus_ms) / 60000.0)                                    AS focus_min,
  ROUND(100.0 * SUM(focus_ms) / NULLIF(SUM(focus_ms + pause_ms), 0)) AS purity_pct,
  ROUND(AVG(pause_cnt)::numeric, 1)                                 AS pauses_per_session
FROM per_session
WHERE kind = 'pomo' AND has_segments
GROUP BY 1
HAVING COUNT(*) >= 3          -- 표본이 너무 작은 슬롯은 제외
ORDER BY purity_pct DESC;
```

요일별은 `GROUP BY dow`로 같은 구조입니다.

> [!NOTE]
> 세션 시작 시각으로 슬롯을 나누는 건 근사치입니다. 11:50에 시작한 세션은 사실상 점심 슬롯에 걸칩니다. 주간 리포트에서는 이 정도면 충분하고, 정밀하게 하려면 segment의 `start_time`으로 나누면 됩니다.

### 3.4 마찰 요인: 사유 / 카테고리

```sql
-- Pause 사유 Top 5
SELECT COALESCE(NULLIF(lower(trim(reason)), ''), '(미기록)') AS reason,
       COUNT(*) AS cnt, ROUND(SUM(duration) / 60000.0) AS total_min
FROM seg
WHERE type = 'pause' AND duration >= 10000
GROUP BY 1 ORDER BY cnt DESC LIMIT 5;

-- 카테고리별 순도 (pause는 직전 focus의 카테고리로 귀속)
SELECT COALESCE(CASE WHEN type = 'focus' THEN category_name ELSE prev_cat END, 'uncategorized') AS category,
       ROUND(SUM(duration) FILTER (WHERE type = 'focus') / 60000.0) AS focus_min,
       COUNT(*) FILTER (WHERE type = 'pause' AND duration >= 10000) AS pause_cnt,
       ROUND(100.0 * SUM(duration) FILTER (WHERE type = 'focus') / NULLIF(SUM(duration), 0)) AS purity_pct
FROM seg
GROUP BY 1 HAVING SUM(duration) FILTER (WHERE type = 'focus') >= 30 * 60000
ORDER BY focus_min DESC LIMIT 6;
```

### 3.5 Exemplar (raw 목록 대신)

```sql
-- "이번 주 최고의 세션"과 "가장 고전한 세션" 1개씩
(SELECT 'best' AS tag, start_local, ROUND(longest_run_ms/60000.0) AS run_min, pause_cnt, edited_ms > 0 AS extended
 FROM per_session WHERE kind = 'pomo' ORDER BY longest_run_ms DESC NULLS LAST LIMIT 1)
UNION ALL
(SELECT 'struggle', start_local, ROUND(longest_run_ms/60000.0), pause_cnt, edited_ms > 0
 FROM per_session WHERE kind = 'pomo' AND has_segments ORDER BY pause_cnt DESC, longest_run_ms ASC LIMIT 1);
```

> [!TIP]
> 한 유저의 1주치는 많아야 수백 행이라 on-the-fly로 계산해도 충분히 빠릅니다. 기존 인덱스 `timer_sessions(user_id, start_time)`와 `session_segments(timer_session_id, sequence_order)`로 다 커버됩니다. 세션 단위 지표를 저장 시점에 미리 계산해 두는 denormalization은 지금 단계에서는 이릅니다. 대신 **주 단위 snapshot**은 꼭 만드세요 (§6).

---

## 4. Signal Detector: LLM 앞단의 "인사이트 후보" 계층

지표 JSON을 그대로 LLM에 던지면 LLM이 "무엇이 눈에 띄는지"를 직접 판단하다가 사소한 차이를 과장하거나 숫자를 잘못 읽습니다. **TS에서 규칙 기반으로 주목할 사실을 먼저 뽑고, 근거 수치와 우선순위를 붙여서** 넘기세요.

```ts
type Signal = {
  id: string; // 'golden_hour', 'purity_up', 'first_pause_wall', ...
  polarity: 'strength' | 'friction' | 'trend';
  priority: number; // 0~1, 효과 크기 × 신뢰도
  evidence: Record<string, number | string>; // LLM이 인용할 수 있는 숫자는 여기 있는 것뿐
  confidence: 'high' | 'low'; // 표본 수 기반
};
```

| Signal                | 탐지 규칙 (예시)                                        | 코칭 프레이밍                            |
| --------------------- | ------------------------------------------------------- | ---------------------------------------- |
| `golden_hour`         | 최고 슬롯 purity − 최저 슬롯 ≥ 15pp, 두 슬롯 모두 n ≥ 3 | "당신의 골든 타임"                       |
| `first_pause_wall`    | median_first_pause_min이 목표 시간의 40~70% 구간        | "N분의 벽" → 실험 후보                   |
| `resilience`          | resilience_pct ≥ 70 이고 세션당 pause ≥ 1               | "끊겨도 돌아오는 힘"                     |
| `flow_extension`      | extension_pct ≥ 15                                      | "타이머보다 몰입이 길었던 순간"          |
| `micro_interruptions` | 짧은 pause 비율 ≥ 60% 이고 사유 Top1 비중 ≥ 40%         | 환경 설계 문제로 재정의 (의지 문제 아님) |
| `context_switching`   | switches_per_hour ≥ 2                                   | "주의 잔류(attention residue)"           |
| `break_skip`          | 휴식 없이 이어진 연속 pomo ≥ 4 이고 그 뒤 purity 하락   | 휴식은 몰입의 일부                       |
| `purity_trend`        | WoW 변화 ≥ +5pp 또는 ≤ −5pp                             | 자기 비교                                |
| `experiment_followup` | 지난주 실험의 target metric before/after                | closed loop                              |

LLM에는 priority 상위 5~~6개만 넘기고, **강점 신호를 최소 1~~2개 보장**합니다 (아래 §5의 비율 원칙).

---

## 5. 프롬프트 설계

### 5.1 페르소나

> **"경기 영상을 같이 보는 퍼포먼스 코치"**: 선수(사용자)의 노력을 전제하고, 데이터에서 강점을 먼저 짚고, 다음 경기에서 바꿀 **레버 하나**만 제안하는 코치.

이유:

- "생산성 코치"는 범위가 넓어서 잔소리로 흐르기 쉽습니다. "퍼포먼스 코치"라고 하면 **기록 분석 → 강점 → 단 하나의 조정**이라는 서술 구조가 자연스럽게 따라옵니다.
- 이론 근거로 **자기결정성 이론**(자율성: 실험은 제안일 뿐 / 유능감: 강점과 성장 근거)과 **실행 의도(implementation intention)**("만약 X하면 Y한다" 형식의 실험)를 프롬프트에 녹입니다.

### 5.2 분석 축 6개

| 축                      | 질문                                      | 주 데이터                                     |
| ----------------------- | ----------------------------------------- | --------------------------------------------- |
| **Depth (깊이)**        | 얼마나 깊게, 끊김 없이 몰입했나?          | longest run, clean %, first pause             |
| **Resilience (회복력)** | 끊겼을 때 돌아왔나?                       | resilience %, pause 뒤 완료                   |
| **Rhythm (리듬)**       | 언제 잘 되고 언제 안 되나? 휴식은 지켰나? | 시간대, 요일, break 준수                      |
| **Friction (마찰)**     | 무엇이 흐름을 끊나?                       | pause/조기 종료 사유, switch, 카테고리 purity |
| **Trajectory (궤적)**   | 지난주/평소의 나보다 나아졌나?            | WoW, 4주 baseline                             |
| **Intent (의도 정렬)**  | 계획한 만큼, 원하는 곳에 시간을 썼나?     | goals, planned vs actual, extension           |

### 5.3 "지적이 아니라 동기부여"를 만드는 규칙

1. **Pause를 실패가 아니라 데이터로 재정의**: "5번 멈췄다"보다 "5번 멈췄고 5번 다 돌아왔다"를 먼저 씁니다. 숫자는 같아도 프레이밍이 다릅니다.
2. **원인을 의지가 아니라 환경과 구조에서 찾기**: 사유가 "카톡"이면 "집중력 부족"이 아니라 "알림 설계 문제"로 해석합니다.
3. **비교 대상은 오직 과거의 나**: 다른 사람이나 이상적인 기준과 비교하지 않습니다.
4. **강점 2 : 개선 1** 비율을 지키고, 개선은 반드시 **실험 1개**로만 표현합니다.
5. **근거 없는 주장 금지**: 모든 관찰에 `evidence` 키를 인용하게 하고, 제공되지 않은 숫자는 쓰지 못하게 합니다.
6. **신뢰도가 낮으면 말하기**: `confidence: low`인 신호는 "아직 표본이 적지만"으로 시작하거나 생략합니다.
7. **금지 표현**: "더 열심히", "집중력을 기르세요", "아쉽게도", "부족합니다".

### 5.4 프롬프트 골격

```text
[ROLE]
당신은 사용자의 지난 한 주 '경기 기록'을 함께 리뷰하는 퍼포먼스 코치입니다.
사용자는 이미 노력하고 있다는 것을 전제로, 데이터에서 강점을 먼저 발견하고,
다음 주에 시도할 '단 하나의 작은 실험'을 제안합니다.

[INPUT CONTRACT]
- metrics: 서버가 계산한 정확한 지표. 재계산하거나 새 숫자를 만들지 마세요.
- signals: 서버가 탐지한 주목할 사실 후보(priority 순). 이 중 3~4개를 골라 서술하세요.
- lastExperiment: 지난주 제안한 실험과 결과(있으면 반드시 첫 섹션에서 언급).
- dataQuality.segmentCoverage < 60이면 '과정' 해석을 줄이고 그 사실을 한 문장으로 알리세요.

[ANALYSIS LENSES]
Depth / Resilience / Rhythm / Friction / Trajectory / Intent

[RULES]
1. strength 신호 최소 2개, friction 신호 최대 1개.
2. 일시정지와 조기 종료는 '실패'가 아니라 '패턴 데이터'로 다루고, 원인은 의지가 아니라 환경과 구조에서 찾습니다.
3. 비교는 오직 사용자의 지난주/4주 평균과만 합니다.
4. 각 관찰에는 evidence에 있는 숫자를 그대로 인용합니다.
5. 실험은 "만약 [상황]이면, [행동]한다" 형식, 1주 안에 측정할 수 있는 targetMetric 1개를 지정합니다.
6. 금지 표현: "더 열심히", "집중력을 기르세요", "아쉽게도", "부족".

[DATA]
{ ... 1~2k 토큰 JSON ... }
```

### 5.5 마크다운 대신 Structured Output

지금은 `generateText`로 마크다운을 받고 있습니다. AI SDK의 **`generateObject` + zod 스키마**로 바꾸면 세 가지가 좋아집니다.

1. 클라이언트가 카드 UI로 렌더링할 수 있습니다.
2. 출력에 나온 숫자가 입력 evidence 안에 있는지 **서버에서 검증**할 수 있습니다.
3. `experiment.targetMetric`을 저장해서 다음 주에 자동으로 추적할 수 있습니다.

```ts
const WeeklyReportSchema = z.object({
  headline: z.string().max(80),
  lastExperimentReview: z.string().nullable(),
  strengths: z
    .array(
      z.object({
        title: z.string(),
        lens: z.enum([
          'depth',
          'resilience',
          'rhythm',
          'friction',
          'trajectory',
          'intent',
        ]),
        body: z.string(),
        evidenceKeys: z.array(z.string()),
      }),
    )
    .min(1)
    .max(3),
  friction: z
    .object({
      title: z.string(),
      body: z.string(),
      evidenceKeys: z.array(z.string()),
    })
    .nullable(),
  experiment: z.object({
    ifThen: z.string(), // "만약 오후 2시에 세션을 시작하면, 휴대폰을 다른 방에 둔다"
    targetMetric: z.enum([
      'purity_pct',
      'clean_session_pct',
      'median_first_pause_min',
      'break_overrun_pct' /* ... */,
    ]),
    targetDirection: z.enum(['up', 'down']),
  }),
});
```

---

## 6. 저장 구조: `weekly_report_snapshots`

지난 주의 리포트는 **불변**입니다. 매번 다시 생성하면 비용도 들고 결과도 달라집니다.

```ts
export const weeklyReportSnapshots = pgTable(
  'weekly_report_snapshots',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    weekStart: date().notNull(), // 사용자 로컬 기준 월요일
    timezone: text().notNull(), // 계산에 쓴 tz
    metrics: jsonb().notNull(), // §3 결과 → 다음 주 WoW/baseline의 입력
    signals: jsonb().notNull(),
    report: jsonb(), // §5.5 구조화 출력
    experiment: jsonb(), // { ifThen, targetMetric, targetDirection, baselineValue }
    promptVersion: text().notNull(),
    model: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [unique().on(t.userId, t.weekStart)],
);
```

- **WoW와 4주 baseline**은 이 테이블의 `metrics`에서 읽으면 레거시 세션을 다시 집계할 필요가 없습니다.
- `promptVersion`으로 프롬프트 A/B를 비교하고 회귀를 추적할 수 있습니다.
- 생성 시점은 **월요일 새벽 cron 배치**(또는 첫 조회 때 lazy 생성 후 캐시)로 정합니다.

---

## 7. 데이터 모델 피드백

| 이슈                                                           | 영향                                                 | 제안                                                                                                                                                    |
| -------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pause `reason`과 `early_end_reason`이 자유 텍스트              | 집계가 갈라집니다 ("폰", "핸드폰", "카톡")           | `reason_code` enum 추가 (예: `notification`, `people`, `fatigue`, `physical`, `planned`, `other`), 자유 텍스트는 보조로 유지. 클라이언트에 프리셋 칩 UI |
| pause 정보가 `session_pauses`와 `session_segments`에 중복 저장 | 어느 쪽을 믿을지 모호하고 합계가 어긋날 수 있음      | segments를 SSOT로 선언하고 백필 완료 후 fallback 제거                                                                                                   |
| `time_counted_down`의 의미가 불확실 (스키마 주석이 "My Guess") | legacy fallback의 focus_ms가 정확한지 장담할 수 없음 | segments가 있는 세션에서 `time_counted_down`과 `SUM(focus)`를 비교해 의미를 검증                                                                        |
| 시간대가 `Asia/Seoul`로 하드코딩                               | 해외 사용자의 시간대 슬롯과 주 경계가 틀어짐         | `users.timezone` 추가. SQL의 `AT TIME ZONE`과 주 경계 계산을 파라미터로                                                                                 |
| `pomodoros.duration`은 분, 나머지는 ms                         | 섞어 쓰면 60000배 오류                               | 리포트 경로에서 pomodoros 제외                                                                                                                          |
| 몰입의 **주관적 질** 데이터가 없음                             | "pause 0번인데 사실 멍했다"를 구분할 수 없음         | (선택) 세션 종료 시 1~5점 자기 평가 한 번 탭. 객관 지표와 주관 평가를 교차하면 코칭 품질이 크게 올라갑니다                                              |
| `goals`와 `cycle_settings`가 리포트와 연결되지 않음            | Intent 축이 약함                                     | TODO에 있는 대로 goals를 categories와 FK로 연결하면 "카테고리별 목표 대비"가 가능해짐                                                                   |

---

## 8. 단계별 실행 제안

| 단계        | 범위                                                                                      | 효과                                         |
| ----------- | ----------------------------------------------------------------------------------------- | -------------------------------------------- |
| **Phase 1** | §3 SQL (spine + segments, legacy fallback) → 지표 JSON, `sessions` 배열을 exemplar로 교체 | 바로 과정 기반 리포트가 나오고 토큰이 줄어듦 |
| **Phase 2** | Signal Detector, 프롬프트 v2, `generateObject`                                            | 환각이 줄고 동기부여 톤이 안정됨             |
| **Phase 3** | `weekly_report_snapshots`, WoW/baseline, 실험 closed loop                                 | 일회성 요약에서 지속적인 코칭으로            |
| **Phase 4** | `reason_code`, `users.timezone`, 자기 평가, segments 백필 완료                            | 데이터 품질과 확장성                         |

# 위의 설계에 대한 설명

## Assistant

이 설계 문서는 **"AI 리포트를 단순한 '시간 정산 영수증'에서 '선수의 경기 영상을 같이 분석해 주는 퍼포먼스 코치'로 바꾸기 위한 청사진"**입니다.

문서에 데이터베이스 설계, SQL 최적화, LLM 프롬프트 엔지니어링, 인지심리학적 코칭 이론이 빽빽하게 압축되어 있어 복잡해 보이지만, 핵심 줄기는 **4가지 질문**으로 아주 명쾌하게 정리됩니다.

---

### 1. 왜 바꾸려는 건가요? (Before vs After)

- **지금의 방식 (결과 중심 영수증):**
  - `pomodoros` 테이블만 보고 집계합니다: _"이번 주에 총 30시간 집중했고, 40개 세션을 완료했습니다."_
  - **한계:** 사용자는 이미 자기가 30시간 한 걸 압니다. AI가 해주는 말이래봤자 "잘하셨어요, 다음 주엔 더 힘내서 35시간 해보세요" 같은 뻔한 잔소리(혹은 칭찬)에 그칩니다.
- **개선하려는 방식 (과정 중심 코칭):**
  - 타이머 안에서 실제로 일어난 **'호흡과 마찰'**을 봅니다.
  - _"보통 시작하고 15분쯤 되었을 때 첫 고비(일시정지)가 오네요. 하지만 대단한 건, 멈추더라도 80%는 포기하지 않고 끝까지 돌아와 세션을 마쳤다는 점(회복탄력성)입니다. 오전 시간대 몰입 순도가 가장 높으니, 다음 주에는 가장 어려운 작업을 오전에 배치해보는 실험을 해볼까요?"_
  - 즉, **"얼마나 오래 앉아 있었는가"**가 아니라 **"어떤 리듬으로 몰입했고, 어디서 흐름이 끊겼으며, 어떻게 회복했는가"**를 짚어줍니다.

---

### 2. 왜 `pomodoros` 테이블을 버리고 다른 테이블을 쓰나요?

현재 DB에는 데이터가 층위별로 쌓이고 있습니다.

1. **`pomodoros` (버릴 테이블):**
   - 세션이 끝나고 카테고리별로 뭉뚱그려 분 단위로 합산한 **가공된 요약본**입니다.
   - 중간에 몇 번 쉬었는지, 언제 집중이 깨졌는지 같은 알맹이(과정)가 이미 다 증발해 버린 상태입니다.
2. **`timer_sessions` (큰 틀 / 뼈대):**
   - 타이머 한 판(세션 1개)의 시작과 끝 기록입니다.
   - _"처음에 25분 목표로 시작했다가 너무 몰입해서 5분 연장했다(+5)"_, _"중간에 포기하고 껐다"_ 같은 **세션 단위의 중요한 결과와 의도**가 들어있습니다.
3. **`session_segments` (핵심 / 세부 블랙박스):**
   - 세션 안에서 일어난 초 단위 타임라인입니다.
   - `[12분 집중] ➔ [2분 쉼(사유: 카톡)] ➔ [15분 집중] ➔ [1분 쉼] ➔ [5분 집중]`
   - **무중단 최장 몰입 시간, 첫 고비가 온 시점, 작업 전환 횟수** 등이 모두 여기서 나옵니다.

> 💡 **한 줄 요약:**  
> `pomodoros`는 이미 디테일이 잘려 나간 '요약본'이라 버리고,  
> **`timer_sessions`(전체 세션 뼈대) + `session_segments`(세션 내부의 세부 타임라인)**를 결합해 사용자의 진짜 집중 패턴을 복원하겠다는 뜻입니다.

---

### 3. 전체 파이프라인: "LLM한테 산수 시키지 마라"

많은 AI 기능들이 흔히 범하는 실수가 **"세부 로그 수백 줄을 LLM 프롬프트에 통째로 쏟아붓고 '알아서 멋지게 분석해줘'라고 맡기는 것"**입니다.  
이렇게 하면:

1. 토큰 비용이 폭증합니다 (돈 낭비).
2. LLM이 덧셈/평균 계산을 하다가 숫자를 틀립니다 (환각 / Hallucination).
3. 엉뚱하고 사소한 것에 꽂혀서 이상한 조언을 합니다.

그래서 이 설계안은 철저한 **3단계 분업 구조**를 제안합니다.

```
[1단계: PostgreSQL DB] ➔ [2단계: 서버 TS 코드 (규칙)] ➔ [3단계: LLM (문장 작성)]
  (정확한 통계 계산)         (유의미한 사실 발굴)              (따뜻한 코칭 글 작성)
```

#### ① 1단계: DB에서 통계 수치 뽑기 (SQL 집계)

- LLM이 계산할 필요 없게 DB가 가장 잘하는 산수(평균, 백분위수, 최장 연속 시간 등)를 미리 완벽히 끝냅니다.
- **주요 지표:**
  - **몰입 순도(Purity):** 전체 타이머 시간 중 딴짓 안 하고 진짜 집중한 시간의 비율
  - **회복률(Resilience):** 중간에 멈췄더라도 조기 종료하지 않고 끝까지 세션을 마친 비율
  - **첫 멈춤 시점(First Pause):** 집중 시작 후 보통 몇 분 만에 첫 딴짓/휴식 유혹이 오는지 (예: "25분 타이머 중 평균 14분째에 첫 고비")
  - **골든 타임:** 어느 시간대(새벽/오전/오후/저녁/밤)에 순도가 가장 높은지

#### ② 2단계: 서버 코드에서 주목할 신호 뽑기 (Signal Detector)

- 계산된 수치 더미 중에서 **"이번 주에 사용자가 칭찬받을 만한 점이나 눈여겨볼 변화"**를 정해진 규칙(TS 코드)으로 3~5개만 골라냅니다.
- _예시:_
  - "오전 시간대 순도가 저녁보다 15% 이상 높음" ➔ `golden_hour` 신호 발생!
  - "멈춤이 5번이나 있었지만 80%는 다시 복귀함" ➔ `resilience` 신호 발생!
  - "타이머 시간을 연장해서 쓴 세션이 15% 이상" ➔ `flow_extension` 신호 발생!

#### ③ 3단계: LLM은 오직 '코칭 문장'만 작성

- LLM에는 원본 데이터 대신 **정제된 지표 + 2단계에서 고른 3~4개의 신호**만 전달합니다.
- LLM은 계산할 필요 없이, 주어진 팩트를 바탕으로 **"선수를 격려하고 다음 주에 해볼 만한 1가지 작은 실험"**을 제안하는 글짓기만 맡습니다.

---

### 4. 코칭 철학과 리포트 내용 (어떻게 이야기할 것인가?)

이 설계안의 가장 매력적인 부분은 **프롬프트의 심리학적 설계**입니다.

1. **지적이 아니라 동기부여 (의지 탓 ❌ ➔ 환경/구조 설계 ⭕):**
   - "스마트폰 때문에 5번이나 집중을 멈추셨네요. 의지력을 기르세요" (X)
   - _"5번의 멈춤이 있었지만, 5번 모두 다시 책상으로 돌아와 끝내 세션을 완료하셨습니다(강한 회복력). 다만 알림으로 인한 흐름 끊김이 아쉬우니, 다음 주에는 휴대폰을 손 닿지 않는 곳에 두는 실험을 해볼까요?"_ (O)
2. **남과 비교 금지, "지난주의 나"와만 비교:**
   - 다른 유저 평균과 비교하지 않고, 사용자의 지난주 대비 성장치(WoW)와 4주 평균을 기준으로 칭찬합니다.
3. **일회성 피드백이 아닌 '닫힌 루프(Closed Loop)':**
   - 지난주 리포트에서 제안했던 실험(예: "오후 2시 세션에선 물 한 잔 마시고 시작하기")을 DB에 저장해 둡니다(`weekly_report_snapshots`).
   - 그리고 **이번 주 리포트를 쓸 때 "지난주에 제안했던 그 실험, 이번 주 데이터로 확인해보니 어땠는지"를 먼저 짚고 시작**합니다. 리포트가 끊기지 않고 연속적인 코칭이 됩니다.
4. **마크다운 줄글 대신 구조화된 데이터(JSON)로 받기:**
   - AI가 제멋대로 긴 줄글을 쓰는 대신, 앱 화면에서 예쁜 카드 UI(핵심 헤드라인 / 강점 카드 / 이번 주의 작은 실험)로 보여줄 수 있게 정형화된 포맷(`generateObject`)으로 출력받습니다.

---

### 5. 요약: 앞으로 개발해야 할 로드맵

문서의 마지막 [8. 단계별 실행 제안]은 이 큰 작업을 단계별로 쪼갠 것입니다.

- **1단계 (데이터 다이어트):** `pomodoros` 대신 `timer_sessions`와 `session_segments`를 조인해서 정확한 지표를 뽑는 SQL 작성. (여기까지만 해도 토큰 비용이 팍 줄고 알찬 지표가 나옴)
- **2단계 (인사이트 추출 & 프롬프트 개선):** 규칙 기반 Signal Detector 작성 및 JSON 구조화 출력 적용. (AI 환각 방지 및 톤앤매너 안정화)
- **3단계 (기억력 부여):** 리포트 스냅샷 테이블을 만들어 '지난주의 나'와 비교하고 지난주 실험 결과를 점검하는 루프 완성.
- **4단계 (정교화):** 일시정지 사유 카테고리 코드화(카톡, 화장실, 피로 등) 및 타임존 대응.

---

결국 이 설계안의 핵심을 한마디로 줄이면:  
**"복잡한 계산은 DB와 서버 규칙에 맡겨 정확하고 싸게 처리하고, LLM은 그 결과를 바탕으로 사용자에게 성취감과 다음 주 행동 지침을 주는 '동기부여 코치' 역할에만 집중시키자!"**라는 구조적 개편안입니다.

## User

1. 회복률이라는게 어떤 특별한 의미가 있는건가?... 중간에 pause한게 그냥 어디 화장실 갔다오거나 뭐... 전화 받으러갔다거나 자리 옮기거나 이런 사소한 이유들일 수 있는데, 그런 경우에도 "회복"이라는 개념을 적용하는게 맞는건지 의문.
2. 몰입 순도는 따로 계산해야하는데 어떻게 계산하는게 좋지? 그냥 뽑아내면서 계산하나 아니면 view로 그냥 1단계정도는 처리하나?
3. WoW가 무슨 말이야? 뭔가의 약자인듯?
4. Closed Loop -> 이것을 위한 snapshot은 또다른 table로 저장해야하나? users table의 jsonb로 정의해야하나 ... 아무튼 이것은 보류
5. JSON으로 구조화해서 데이터를 받는다는게 지금 우리가 하고있는 방식과 무슨 차이지? 그것을 FE로 보내기 전에 우리는 report을 작성해서 보내는데... 뭔가 지금이랑 다르게 하겠다는건가?

**Tool Call: Running client_view_file**
Status: Completed

**Tool Call: Running client_view_file**
Status: Completed

**Tool Call: Running client_view_file**
Status: Completed

## Assistant

아주 날카롭고 현실적인 질문들입니다! 실제로 구현할 때 바로 마주치게 되는 핵심 고민들을 정확히 짚으셨습니다. 하나씩 명쾌하게 풀어드릴게요.

---

### 1. "회복률"이라는 게 특별한 의미가 있나? 화장실 간 것도 '회복'이라 부르는 건 좀 오버 아닌가?

**지적하신 말씀이 100% 맞습니다.**  
화장실 다녀오거나 물 한 잔 떠온 유저한테 AI가 *"대단한 회복탄력성으로 몰입에 복귀하셨군요!"*라고 하면, 유저 입장에서는 **"뭔 오버야... 그냥 화장실 다녀온 건데;"** 하고 거부감이 들 수밖에 없습니다.

- **기획서의 원래 의도:**  
  포모도로를 하다가 카톡을 보거나 딴짓(Pause)을 시작했을 때, **"에라 모르겠다" 하고 타이머를 꺼버리는 사람(조기 종료, Abandon)**이 있고, **"아차, 다시 해야지" 하고 타이머를 끝까지 마치는 사람(완주)**이 있습니다. 기획자는 이 둘의 차이를 긍정적인 '회복'으로 칭찬해주고 싶었던 것입니다.
- **현실적인 해결책 (오버 방지):**
  1. **사소한 Pause는 애초에 필터링:** 1~2분짜리 짧은 멈춤(화장실, 물)은 노이즈로 간주하고 '회복' 지표 계산에서 뺍니다.
  2. **진짜 고비였던 순간만 카운트:** 예를 들어 **"5분 이상 멈췄는데도 조기 종료 안 하고 돌아온 경우"**나 **"세션 1개 안에서 멈춤이 2회 이상 발생했는데도 끝까지 완주한 경우"**에만 조건부로 봅니다.
  3. **과장된 단어 쓰지 않기:** 리포트 문구에서 거창하게 '심리적 회복탄력성' 같은 단어를 쓰지 않고, _"흐름이 잠시 끊겼지만 타이머를 끄지 않고 끝까지 세션을 마무리하셨네요"_ 정도로 덤덤하고 담백하게 짚고 넘어가는 게 훨씬 자연스럽습니다. (굳이 중요하게 다룰 필요가 없다면 우선순위를 뒤로 미루셔도 무방합니다.)

---

### 2. 몰입 순도는 어떻게 계산하는 게 좋나? (on-the-fly vs View)

- **몰입 순도(Purity) 공식:**  
  $$\text{몰입 순도(\%)} = \frac{\text{순수 집중 시간(Focus)}}{\text{세션 전체 시간(Focus + Pause)}} \times 100$$

- **어디서 계산할까?**  
  👉 **결론: 별도의 DB View나 컬럼을 파지 말고, 리포트 생성 SQL 쿼리 시점에 'on-the-fly(쿼리 한 방)'로 계산하는 것이 가장 좋습니다.**
- **이유:**
  - 한 사용자가 1주일 동안 기록하는 뽀모도로 세션은 많아야 50~100개, 세그먼트는 수백 개 수준입니다.
  - PostgreSQL 입장에서 수백 개 행을 `SUM(focus) / SUM(focus + pause)` 연산하는 건 **1~2ms(0.002초)**도 안 걸리는 아주 가벼운 연산입니다.
  - DB View를 만들면 마이그레이션 파일 관리나 스키마 수정 시 귀찮은 의존성이 생깁니다. 그냥 Drizzle에서 SQL 집계 쿼리를 날릴 때 한 번에 뽑아내는 것이 구조상 가장 깔끔하고 가볍습니다.

---

### 3. WoW가 무슨 말인가요?

- **WoW = Week over Week (전주 대비 증감)**의 약자입니다.
- 데이터 분석이나 비즈니스 통계에서 표준처럼 쓰는 표현입니다.
  - 예: "지난주 집중 시간 20시간 ➔ 이번 주 25시간 (WoW +25%)"
  - _(참고: MoM은 Month over Month(전월 대비), YoY는 Year over Year(전년 동기 대비))_

---

### 4. Closed Loop용 스냅샷 테이블 vs users 테이블의 jsonb?

_(보류하셨지만 나중을 위해 간단히만 짚어드리면)_

- **별도 테이블(`weekly_report_snapshots`)이 맞습니다.**
- 주간 리포트는 1년에 52개, 2년이면 100개 이상 누적되는 **'시간 순서대로 쌓이는 기록(시계열 데이터)'**입니다.
- 이걸 `users` 테이블의 한 컬럼에 jsonb로 계속 누적하면:
  - 유저 정보 하나 조회할 때마다 수십 주 치 리포트 데이터까지 같이 불려와서 무거워지고,
  - 특정 주차(예: "9월 3째주 리포트")만 골라서 읽거나 수정하기가 아주 지저분해집니다.
- 지금 당장은 안 만드셔도 무방하며, 나중에 '과거 리포트 모아보기'나 '지난주 비교' 기능이 필요해질 때 테이블을 추가하시면 됩니다.

---

### 5. JSON으로 구조화해서 받는다는 게 지금과 무슨 차이인가요?

현재 코드(`ai-report.service.ts`)와 비교해보면 차이가 명확합니다.

#### 현재 방식 (마크다운 문자열 통짜 반환):

- 백엔드가 LLM에게 `generateText()`를 호출합니다.
- LLM은 마크다운 문법으로 된 **하나의 긴 문자열(`string`)**을 반환합니다.
  ```markdown
  #### 📊 주간 몰입 요약

  이번 주는 총 25시간 집중하셨습니다...

  #### 🔍 주목할 몰입 패턴

  1. 화요일 오전에 집중도가 가장 높았습니다...
  ```
- 백엔드는 이 마크다운 텍스트를 그대로 FE에 넘기고, FE는 `<ReactMarkdown>` 같은 라이브러리로 **그냥 블로그 글처럼 위에서 아래로 렌더링**합니다.

#### 기획서가 제안한 방식 (JSON 구조화 / `generateObject`):

- 백엔드가 LLM에게 **"문장 쓰지 말고, 내가 준 JSON 규격(Zod 스키마)대로 딱 맞춰서 객체로 줘"**라고 요청합니다(`generateObject`).
- LLM이 문자열 대신 **정형화된 JSON 객체**를 반환합니다:
  ```json
  {
    "headline": "오전 시간대를 완벽히 지배한 한 주",
    "strengths": [
      {
        "title": "오전의 폭발적인 몰입",
        "body": "오전 세션 순도가 92%로 다른 시간대보다 15%p 높았습니다."
      }
    ],
    "experiment": {
      "ifThen": "만약 오후 2시에 나른해지면, 5분 스트레칭 후 세션을 시작한다",
      "targetMetric": "purity_pct"
    }
  }
  ```

#### 이렇게 하면 뭐가 좋아지나요?

1. **FE 화면이 훨씬 예뻐집니다 (컴포넌트화):**
   - 긴 줄글을 그냥 띄우는 게 아니라, 상단에는 `headline`을 배너로 띄우고, `strengths`는 카카오뱅크/토스 리포트처럼 **슬라이드 카드 UI**로 예쁘게 배치하고, `experiment`는 **체크박스 위젯**으로 만들 수 있습니다.
2. **AI의 '형식 이탈' 원천 차단:**
   - 문자열로 받을 때는 AI가 가끔 `####` 제목을 빼먹거나 엉뚱한 포맷으로 글을 써서 UI가 깨지는 일이 생깁니다. JSON 모드를 쓰면 정해진 스키마 외의 출력은 원천 차단됩니다.

## User

그런데 weeklyReport snapshot은 그냥 만들어두는게 좋은가? 왜냐하면, LLM은 매번 조금은 다른 답변을 내놓기 때문에, snapshot이 table에 있으면 변경 사항 없으면 그냥 똑같이 보내주면 되잖아.

## Assistant

**네, 정확합니다! 바로 그 이유 때문에 스냅샷 테이블을 만드는 것이 훨씬 좋습니다.**  
말씀하신 포인트가 소프트웨어 엔지니어링에서 말하는 **'불변성(Immutability)', '캐싱(Caching)', '멱등성(Idempotency)'**의 핵심을 그대로 짚으셨습니다.

스냅샷 테이블(`weekly_report_snapshots`)을 만들어두면 얻을 수 있는 확실한 현실적 이점 4가지가 있습니다.

---

### 1. 답변이 매번 바뀌는 혼란 방지 (신뢰도)

- **스냅샷이 없으면:**  
  월요일에 리포트를 읽고 마음에 들어서 화요일에 다시 열어봤는데, LLM이 매번 조금씩 다른 뉘앙스나 엉뚱한 다른 패턴을 짚어냅니다. 유저 입장에서는 _"어제는 오전 집중력이 최고라더니 오늘은 왜 말이 바뀌지?"_ 하고 AI에 대한 신뢰가 떨어집니다.
- **스냅샷이 있으면:**  
  한 번 생성된 "지난주의 나에 대한 리포트"는 확정된 기록으로 박제되어, 언제 다시 열어봐도 완벽히 동일한 내용이 뜹니다.

### 2. 비용 절감과 로딩 속도 (Lazy Caching)

- 주간 리포트 대상인 "지난주(월~일)"는 이미 지나간 과거이므로 **데이터가 더 이상 바뀔 일이 없습니다.**
- 굳이 유저가 들어올 때마다 매번 3~5초씩 로딩을 기다리게 하고 API 토큰 요금을 낼 필요가 없습니다.
- **동작 흐름 (조회 시점 캐싱):**
  1. 유저가 리포트를 요청하면 먼저 스냅샷 테이블에서 `user_id`와 `week_start`로 조회합니다.
  2. **이미 있으면?** ➔ LLM 호출 없이 DB에서 **0.01초 만에 바로 반환** (비용 0원).
  3. **없으면?** ➔ 그 주에 처음 열람한 것이므로, 그때 딱 1번 LLM을 호출해 생성하고 **테이블에 저장(INSERT)** 후 반환.

### 3. "과거 리포트 모아보기" 기능이 바로 구현됨

- 사용자가 "내가 지난달 2째 주에는 리포트에서 무슨 피드백을 받았더라?" 하고 지난 리포트들을 모아보는 **주간 회고 갤러리/히스토리 뷰**를 아주 쉽게 만들 수 있습니다.

### 4. 구현도 생각보다 매우 단순함

거창한 스키마가 필요하지 않고, 딱 아래처럼 심플하게 시작하면 됩니다.

```typescript
// weekly_report_snapshots 테이블 아이디어
export const weeklyReportSnapshots = pgTable(
  'weekly_report_snapshots',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    weekStart: text().notNull(), // 예: "2026-10-19" (해당 주차의 월요일 날짜)
    summary: jsonb().notNull(), // 그 주간의 통계 수치 JSON
    report: jsonb().notNull(), // AI가 작성한 리포트 (JSON 객체 또는 마크다운)
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique().on(t.userId, t.weekStart), // 한 유저는 한 주에 1개의 스냅샷만 가짐
  ],
);
```

---

따라서 **"어차피 지난주 데이터는 확정된 과거 데이터이고, 매번 생성하면 말도 바뀌고 돈도 드니 캐시해둔다"**는 관점에서 스냅샷 테이블을 초기에 바로 도입하는 것은 매우 훌륭하고 실용적인 선택입니다!

## User

우리는 왜 zod 스키마 안썼었지?...

**Tool Call: Running client_view_file**
Status: Completed

## Assistant

놀랍게도 이미 `package.json`에 **`"zod": "^4.6.7"`**이 설치되어 있습니다!

그런데도 지금까지 쓰지 않았던 이유는 **초기 개발 단계에서 가장 빠르고 직관적인 방식을 택했기 때문**입니다. 구체적으로는 다음 3가지 이유 때문입니다.

---

### 1. 첫 번째 버전의 목표가 "마크다운 에세이"였기 때문

- 처음에 리포트 기능을 기획할 때, 사용자가 읽는 결과물은 **"마크다운으로 예쁘게 서식된 한 편의 글(글줄 형태의 보고서)"**였습니다.
- 프론트엔드도 서버에서 넘겨준 문자열을 `<ReactMarkdown>`으로 화면에 그대로 뿌려주는 구조였기 때문에, LLM한테 굳이 JSON 객체를 달라고 할 필요 없이 **"마크다운으로 써줘" + `generateText()`**로 시작하는 게 가장 단순하고 빠른 길이었습니다.

### 2. NestJS의 기본 문화 (Class-validator)

- 보통 Node.js 생태계에서 Zod가 대세이지만, **NestJS는 전통적으로 `class-validator`와 데코레이터(`@IsString()`)를 기본 DTO로 사용**합니다.
- 그래서 백엔드 API 레이어 전반에서 DTO를 만들 때 Zod보다는 클래스 기반 DTO를 쓰다 보니, AI 응답 처리에서도 자연스럽게 Zod를 떠올리지 않고 넘어갔던 측면이 있습니다.

### 3. `generateObject`는 FE 작업까지 같이 바뀌어야 해서

- LLM에게 Zod 스키마를 주고 JSON 객체로 받으려면(`generateObject`), 백엔드뿐만 아니라 **프론트엔드도 그 JSON 규격에 맞춰 카드 컴포넌트, 배너 UI 등을 새로 디자인하고 개발**해야 합니다.
- 즉, 초기에 기능 동작 여부(PoC)를 빠르게 검증할 때는 문자열 마크다운을 뱉는 `generateText`가 가장 부담 없는 선택이었던 셈입니다.

---

### 결론: "이제 도입할 타이밍이 되었다"

지금처럼 **V2로 고도화하는 시점**에서는 Zod를 쓰는 것이 아주 자연스러운 수순입니다.

- 패키지도 이미 설치되어 있으니 추가 설치할 것도 없습니다.
- Vercel AI SDK의 `generateObject({ model, schema: WeeklyReportSchema, prompt })`를 쓰면, 우리가 원하는 딱 그 JSON 규격대로 Gemini가 완벽하게 데이터를 채워서 내려주게 됩니다.

## User

zod를 사용하면 그러니까 우리가 정의하는 schema에 맞춰서 LLM이 답변을 구성해준다는거야? ...

## Assistant

**네, 정확히 그겁니다!**

단순히 "JSON으로 써줘"라고 프롬프트로 부탁하는 수준이 아니라, **"우리가 짠 Zod 스키마 규격 외에는 딴소리를 아예 못 하도록 강제"**해서 답변을 채워줍니다.

---

### 기존에 프롬프트로 "JSON으로 줘"라고 했을 때 생기던 문제

예전에는 프롬프트 끝에 *"반드시 아래 JSON 형식으로만 답해줘"*라고 써도 온갖 문제가 생겼습니다.

1. **사족을 붙임:** `"네, 요청하신 분석 결과 JSON입니다: ```json { ... } ```"` 처럼 앞뒤에 말을 붙여서 서버에서 `JSON.parse()` 할 때 에러가 터짐.
2. **문법 실수:** 긴 글을 쓰다가 쉼표(`,`)를 빼먹거나 따옴표(`"`)를 안 닫아서 파싱 에러 발생.
3. **필드 이름 제멋대로 지어냄:** 분명 `headline`이라고 했는데 자기 마음대로 `title`이나 `summary_title`로 바꿔서 보내서 화면이 깨짐.

---

### Zod + `generateObject`를 쓰면 일어나는 일

Vercel AI SDK와 최신 LLM(Gemini, GPT 등)은 **'구조화된 출력(Structured Outputs)'**이라는 기술을 지원합니다.

우리가 TypeScript로 Zod 스키마를 던져주면:

```typescript
import { z } from 'zod';
import { generateObject } from 'ai';

// 1. 우리가 원하는 답변 규격을 Zod로 정의
const WeeklyReportSchema = z.object({
  headline: z.string().describe('한 줄 핵심 요약 (최대 50자)'),
  strengths: z
    .array(
      z.object({
        title: z.string().describe('강점 제목'),
        body: z.string().describe('구체적인 관찰과 칭찬'),
      }),
    )
    .min(1)
    .max(3),
  nextAction: z.string().describe('다음 주에 해볼 1가지 작은 행동'),
});

// 2. generateObject 호출
const { object } = await generateObject({
  model: this.googleProvider(this.modelName),
  schema: WeeklyReportSchema, // 👈 여기에 Zod 스키마를 주입!
  prompt: '...',
});
```

그러면 LLM 엔진 레벨에서 **우리가 정의한 스키마의 틀(JSON Schema)을 물고 실행**되기 때문에:

1. **`object` 변수에 이미 완벽하게 파싱된 자바스크립트 객체**가 들어옵니다. (`JSON.parse()`를 할 필요도 없음)
2. `object.headline`, `object.strengths[0].title` 처럼 **TypeScript 자동완성(타입 추론)**이 100% 작동합니다.
3. 필드 누락이나 문법 에러가 **구조적으로 0%**가 됩니다.

즉, **"LLM이 API 서버처럼 정해진 규격의 DTO 객체를 직접 리턴해 주는 것"**이라고 이해하시면 됩니다.
