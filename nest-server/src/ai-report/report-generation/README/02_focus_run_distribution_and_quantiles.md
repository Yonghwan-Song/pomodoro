# 02. Focus Run 분포(5수 요약·히스토그램·Box Plot) & 분위수(`p50/p65/p75`) 추천 업그레이드 정리

> **이 문서의 목적**: 1단계(`session-analysis/`) → 3단계(`report-formatting/`) → 4단계(`report-generation/`)에 걸쳐 **무중단 집중 구간(`Focus Run`)의 분포 분석, Box Plot 시각화, 분위수 기반 3단계 추천**을 도입한 배경과 코드 변경점을 코드를 열기 전에 한눈에 파악할 수 있도록 정리했습니다.

---

## 1. 왜 이렇게 바꿨는가? (11월 실데이터에서 발견한 2가지 문제)

### 문제 ①: 중앙값(`26.2분`) 하나만 보여주면 쌍봉 분포를 오해한다
실제 11월 4주차(`2026-11-23 ~ 2026-11-29`, 유효 `Focus Run` 61건)를 직접 까본 결과:
- **5수 요약 + 평균**: `Min 1.3분 | Q1(25%) 17.1분 | 중앙값 26.2분 | 평균 29.7분 | Q3(75%) 42.9분 | Max 77.3분`
- **10분 구간 분포**: `10~30분`대에 첫 번째 봉우리(33건, 54.1%), `30~40분`대가 푹 꺼진 골짜기(5건, 8.2%), `40분+` 구간에 두 번째 봉우리(18건, 29.5%)가 형성된 **쌍봉(Bimodal) / 우측 꼬리 분포**였습니다.
- 중앙값 `26.2분` 하나만 던져주면 *"내가 26분밖에 집중 못 한다고?"*라는 심리적 반발이 생기지만, **5수 요약 + 평균 + Box Plot + 10분 히스토그램**을 함께 보여주면 *"초반 끊김 구간이 중앙값을 끌어내렸을 뿐, 몰입이 붙으면 상위 25%(Q3)는 42.9분 이상 집중한다"*는 사실이 직관적으로 납득됩니다.

### 문제 ②: 고정 덧셈(`+5분 / +10분`) 추천은 개인 분포 폭(IQR)을 무시한다
기존 방식(`conservative = snap5(p50)`, `recommended = +5분`, `challenge = +10분`)을 11월 4주 전체 실데이터와 **분위수 기반(`p50 / p65 / p75`)**으로 비교한 결과:

| 주차 | 유효 Run 수 | `p50` (중앙) | `p65` | `p75` (Q3) | 기존 (`+0/+5/+10`) | 분위수 (`p50 / p65 / p75`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **11/02** | 43 | 30.2분 | 35.9분 | **42.5분** | 30 / 35 / 40분 | **30 / 35 / 45분** |
| **11/09** | 47 | 31.7분 | 35.5분 | **43.0분** | 30 / 35 / 40분 | **30 / 35 / 45분** |
| **11/16** | 41 | 26.5분 | 40.0분 | **45.0분** | 25 / 30 / 35분 | **25 / 40 / 45분** |
| **11/23** | 61 | 26.2분 | 34.1분 | **42.9분** | 25 / 30 / 35분 | **25 / 35 / 45분** |

- 4주 내내 `p75(Q3)`가 `42.5~45.0분(→ 45분)`으로 일관되는데, 기존 `+10분`은 11/16·11/23의 도전 목표를 `35분`으로 과소 산출했습니다.
- **분위수 기반(`p50 / p65 / p75`)**은 경험적 생존함수 `S(t) = P(T ≥ t)`에 그대로 대응됩니다:
  - **보수적 (`p50`)**: 이번 주 절반(50%) 이상의 구간에서 달성한 안정선
  - **권장 (`p65`)**: 이번 주 상위 35% 몰입선
  - **도전 (`p75`, Q3)**: 이번 주 상위 25% 몰입선
- **안전장치 (최소 5분 단계 간격 보장)**: 분포가 아주 좁거나 소표본(`n=1~2`)이라 스냅 후 값이 겹칠 때만 `recommended ≥ conservative + 5분`, `challenge ≥ recommended + 5분`을 강제해 세 선택지가 절대 충돌하지 않게 했습니다.

---

## 2. 계층별 변경 지도 (Stage 1 → Stage 3 → Stage 4)

```text
[1단계: session-analysis/ (순수 TS, ms & 0~1 비율)]
  ├─ utils/stats-utils.ts
  │    └─ computeMean(), computeQuantile(values, q) 추가 (선형 보간 R-7 / Excel PERCENTILE.INC)
  ├─ types.ts
  │    ├─ FocusRunDistributionBin 추가 (10분 구간 버킷: label, minInclusiveMs, maxExclusiveMs, count, ratio)
  │    └─ PomoFocusRunAnalysis 확장 (min, q1, median, mean, q3, max, iqr, distributionBins, sortedValidRunDurationsMs)
  └─ analyzers/focus-run-analysis.ts
       ├─ 5수 요약 + mean + iqr + 10분 구간 버킷(1-10m ~ 60m+) 계산
       └─ buildFocusDurationRecommendations({ conservativeRawMs, recommendedRawMs, challengeRawMs })
            → p50 / p65 / p75 스냅 + 최소 10분 하한 + 단계 간 최소 5분 간격 보장

[3단계: report-formatting/ (단위 변환: ms → 분, 0~1 → %, 소수점 1자리)]
  ├─ types.ts
  │    ├─ FormattedFocusRunDistributionBin 추가 ({ label, count, sharePercent })
  │    ├─ FormattedFocusRunMetrics 확장 (min/q1/median/mean/q3/max/iqr 분 단위)
  │    └─ WeeklyReportPayload.focusRun에 total 전용 distributionBins + sortedRunMinutes[] 추가
  │         (※ sortedRunMinutes[]는 프론트엔드 Box+Dot / Violin 차트 렌더링 재료)
  └─ format-weekly-report.ts
       └─ formatFocusRunMetrics(), formatFocusRunDistributionBin(), sortedRunMinutes 매핑

[4단계: report-generation/ (결정론적 시각화 + 프롬프트 정교화)]
  ├─ focus-run-chart.ts (신규)
  │    ├─ buildFocusRunDistributionChartMarkdown(payload.focusRun)
  │    │    → 순수 TS로 고정 폭(44칸) 스케일 ASCII Box Plot + 10분 히스토그램 생성 (LLM 환각 0%)
  │    └─ embedFocusRunDistributionChart({ markdown, chartMarkdown })
  │         → 본문의 {{FOCUS_RUN_DISTRIBUTION_CHART}} 자리에 치환 (누락 시 하단 자동 부착)
  ├─ weekly-report-prompt.ts
  │    ├─ 4섹션 프로페셔널 브리핑 포맷 + 정확한 날짜 제목(YYYY-MM-DD ~ YYYY-MM-DD)
  │    ├─ 식사·필수 생활 루틴을 방해 요인에서 분리하는 도메인 규칙
  │    ├─ 5수 요약·평균·쌍봉 분포 해석 및 p50/p65/p75 추천값 원문 그대로 표기 지시
  │    └─ 내부 JSON/코드 필드명 본문 노출 금지 가드레일
  └─ generate-weekly-report.ts
       └─ LLM 마크다운 생성 직후 결정론적 Box Plot + 히스토그램 자동 삽입
```

---

## 3. 코드 읽을 때 추천 순서 (5곳만 훑으면 끝)

코드를 직접 읽으실 때는 아래 순서대로 각 파일의 핵심 함수 1~2개씩만 보시면 전체가 한 번에 연결됩니다.

1. **[stats-utils.ts](../../session-analysis/utils/stats-utils.ts)** (56줄)
   - `computeQuantile()`의 선형 보간 공식(`index = (sorted.length - 1) * quantile`)만 확인하세요. `computeMedian()`도 내부적으로 `computeQuantile(values, 0.5)`를 호출하도록 통일했습니다.
2. **[focus-run-analysis.ts](../../session-analysis/analyzers/focus-run-analysis.ts)**
   - 상단 상수(`p50 = 0.5`, `p65 = 0.65`, `p75 = 0.75`, `MIN_RECOMMENDATION_TIER_GAP_MS = 5분`, 10분 구간 정의 `FOCUS_RUN_DISTRIBUTION_BIN_SPECS`)
   - `buildFocusDurationRecommendations()` (스냅 + 하한 10분 + 최소 5분 간격 보장)
   - `analyzePomoFocusRuns()` + 하단 `buildFocusRunDistributionBins()`
3. **[report-formatting/types.ts](../../report-formatting/types.ts)** & **[format-weekly-report.ts](../../report-formatting/format-weekly-report.ts)**
   - `WeeklyReportPayload['focusRun']`에 `distributionBins`와 `sortedRunMinutes`가 `total` 레벨로 붙은 구조(`pause.reasons` / `completion.earlyEndReasons`와 동일한 패턴)만 확인하세요.
4. **[focus-run-chart.ts](../focus-run-chart.ts)**
   - `buildFocusRunDistributionChartMarkdown()`과 `renderBoxPlotTrack()`(0~43칸 비례 좌표 매핑, `min === max` 단일값 방어), `embedFocusRunDistributionChart()`를 확인하세요.
5. **[weekly-report-prompt.ts](../weekly-report-prompt.ts)**
   - `buildWeeklyReportSystemPrompt()`의 4개 섹션 지시와 식사 예외 규칙, `{{FOCUS_RUN_DISTRIBUTION_CHART}}` 플레이스홀더 위치를 확인하세요.

---

## 4. 실제 출력 예시 (결정론적 Box Plot & 히스토그램)

```text
[무중단 집중 구간 박스플롯 (Box Plot, n=61, IQR=25.8분)]
1.3분 ├────────[════│═◇═══════]──────────────────┤ 77.3분
범례: [═══] Q1~Q3(가운데 50%)  │ 중앙값(50%)  ◇ 평균(Mean)  ◈ 중앙값=평균
Min 1.3분 | Q1(25%) 17.1분 | 중앙값 26.2분 | 평균 29.7분 | Q3(75%) 42.9분 | Max 77.3분

[10분 구간별 무중단 집중 분포]
 1-10m │ ██████               (  5건,  8.2%)
10-20m │ ████████████████████ ( 18건, 29.5%)
20-30m │ █████████████████    ( 15건, 24.6%)
30-40m │ ██████               (  5건,  8.2%)
40-50m │ █████████            (  8건, 13.1%)
50-60m │ ███████              (  6건,  9.8%)
  60m+ │ ████                 (  4건,  6.6%)
```

> **프론트엔드 확장 포인트**: `WeeklyReportPayload.focusRun.sortedRunMinutes` 배열과 `focusRun.total`의 5수 요약(`min / q1 / median / mean / q3 / max`)이 이미 API 응답에 포함되어 있으므로, 추후 `client/src/Pages/Statistics/AiReport/`에서 SVG **Box Plot + Strip/Dot Plot**으로 바로 시각화할 수 있습니다.
