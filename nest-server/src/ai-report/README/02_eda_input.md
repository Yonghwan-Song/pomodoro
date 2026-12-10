# B용 EDA 계산 v1.0.0

## 호출

- 서비스: `calculateEdaReportInput(userId, startTimestamp, endTimestamp)` — 원본을 한 번 조회하고 계산한다. LLM 호출/캐시 저장은 하지 않는다.
- 순수 계산: `buildEdaReportInput(rawSessions, start, end)` — 기존 공통 입력에 `eda`를 추가한다.
- A 입력이 이미 있는 경우: `attachEda(commonInput, rawSessions)` — 원본 해시/계산 버전을 검증한 뒤 B 입력을 반환한다. A 입력이나 원본 배열을 변경하지 않는다.

현재 기본 리포트 생성은 기존 공통 입력을 계속 사용한다. EDA를 사용하는 별도 A/B 실행 API·비교 화면·B 프롬프트는 [A/B 실험 문서](03_ab_experiment.md)에 설명한다.

## 데이터 구조

```text
공통 입력 (A와 동일)
└─ eda
   ├─ version / sourceSnapshotHash / definitions
   ├─ current
   │  ├─ period / coverage / startedSessionWork
   │  ├─ distributions
   │  │  ├─ startedSessionWork
   │  │  ├─ completeFocusRuns
   │  │  ├─ completePauseEpisodes
   │  │  ├─ focusRunThresholds (10/25/50분 이상)
   │  │  └─ pauseDurationBands
   │  ├─ concentration (각 집합의 상위 1·3개 비중)
   │  ├─ episodeCoverage / episodes / categories
   │  └─ recordedPeriodFocusSeconds
   ├─ history (이전 완료된 달력 주 4개에 같은 계산)
   └─ comparisons (과거 각 주와 별도로 비교)
      ├─ durationComparable / currentCoverage / previousCoverage
      ├─ changeDecomposition
      └─ categoryChanges
```

## 계산 기준

모든 시간은 초, 비중은 0~1, 카테고리 비중 차이는 퍼센트포인트다. 반올림은 계산 단계에서 하지 않는다.

분위수는 정렬된 n개 값의 0-based 위치 `(n-1)*p`에서 선형 보간한다. 평균·중앙값·P25·P75·P90·IQR·최소·최대와 표본 수를 제공한다. 표본이 없으면 통계는 null이다. 시작 세션 분포는 공통 계산 기준을 따른다. 완전한 작업 시간을 알 수 없는 세션이 하나라도 있으면 통계와 편중 비율은 null이다. 알려진 값만으로 분모를 바꾸지 않고 sampleCount/unavailableCount/populationCount를 명시한다.

연속 진행과 정지 표본은 기간 안에 완전히 들어오는 관측 에피소드다. 인접한 같은 상태의 세그먼트는 작업/사유가 달라도 하나로 합친다. 기간 경계에 걸친 에피소드는 제외 건수를 표시한다. 누락/잘못된 타임라인을 추정하지 않는다. 한 세션에서 여러 에피소드가 나오므로 독립 표본이나 미래 확률로 해석하지 않는다.

정지 길이 구간은 `[0,10초)`, `[10,60초)`, `[1,5분)`, `[5,15분)`, `[15,60분)`, `[60분,∞)`이다. 각 구간의 횟수와 전체 완전 관측 정지 에피소드에 대한 횟수/시간 비중을 제공한다. 원본을 버리거나 상한을 적용하지 않는다.

정지 편중은 완전 관측 정지 에피소드의 시간 합계를 분모로 한다. 기간에 맞게 잘린 모든 정지 시간과 다를 수 있어 episodeCoverage에 둘의 관계를 명시한다. 세션 편중은 기간 안에 시작한 세션 전체 작업 시간을, 날짜 편중은 기간 안에 관측된 작업 시간을 분모로 한다. 후보가 3개 미만이면 있는 만큼 선택한다. 0인 분모는 null이다. 미관측 세션 때문에 rankingComplete=false이면 상위 후보는 알려진 기록 중 순위일 뿐 전체 순위를 보장하지 않는다.

## 변화 분해

같은 시작 세션 집합에서 `T = N * M` (총시간 = 수 * 평균)이다. 각 과거 주와 현재를 비교한다.

- 배율: `Nc/Np`, `Mc/Mp`, `Tc/Tp` (이전 분모가 0이면 null)
- 세션 수의 산술 기여: `(Nc-Np)*(Mc+Mp)/2`
- 평균 시간의 산술 기여: `(Mc-Mp)*(Nc+Np)/2`

두 기여의 합은 `Tc-Tp`와 같다. 음수도 보존한다. 빈 집합 또는 누락으로 평균이 null이면 기여를 계산하지 않는다. 이는 대칭적인 산술 분해이며 인과 추론이 아니다. 조회 기간 길이가 다르면 durationComparable=false로 표시한다.

카테고리는 ID가 있으면 ID로, 없으면 스냅샷 이름으로 대응시킨다. 동일 ID의 이름 변경은 합쳐 계산하되 당시 이름 목록을 보존한다. 미지정 분류도 포함한다. 기간에 없는 카테고리는 관측 시간 0이며 실제 미활동의 증거는 아니다. 절대 시간 증감과 비중의 퍼센트포인트 차이를 제공한다. 전체 증감이 0에 가깝거나 음수일 때 오해하기 쉬운 기여 백분율은 만들지 않는다.

모든 분석은 기록된 활동에 대한 기술통계다. 유의확률, 성과·집중력 점수, 인과관계는 계산하지 않는다. 과거 기록의 누락/제외 정도와 관측 일수를 함께 확인해야 한다.

## 검증

`npx jest --runInBand src/ai-report`로 분위수, 편중 분모, 정지 병합, 경계 제외, 시작 세션 기준, 누락, 0 분모, 변화 분해 합계, 카테고리 대응, A 입력 불변성, 원본 불일치 방지와 서비스 단일 조회를 검증한다.
