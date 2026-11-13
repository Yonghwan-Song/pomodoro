# [분석 & 개선 TODO] 중단/종료 사유(reasons)의 어설픈 GROUP BY 문제점 및 개선 방향

이 문서는 `tier2-period-engine.ts`와 `tier3-domain-logic.ts`에 존재하는 `reasons` 맵의 문자열 기반 `GROUP BY`의 실체, 실제 소비처 전수 조사 결과, LLM 파이프라인에서 버려진 배경, 그리고 향후 아키텍처 개선 방안을 정리한 문서입니다.

---

## 1. 정확히 어디에서 이 GROUP BY를 하고, 뭐에 쓰며, 누가 소비하는가?

### (1) 코드 내 발생 위치 전수 추적

1. **임시 집계 맵 선언 & 복합 키 생성**:
   - 위치: [`tier2-period-engine.ts L109-L135`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier2-period-engine.ts#L109-L135)
   - 코드:
     ```typescript
     const reasons = new Map<string, ReasonStat>();
     const addReason = (type: ReasonType, reason: string | null, duration: number, ref: string) => {
       const key = JSON.stringify([type, reason]); // 문제의 복합 키 생성
       // ...
       const row = reasons.get(key)!;
       row.count++;
       row.durationSeconds += duration;
       uniquePush(row.sessionRefs, ref);
     };
     ```
2. **사유 누적 호출부**:
   - **조기 종료 시**: [`tier2-period-engine.ts L217`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier2-period-engine.ts#L217)
     `addReason('early-end', raw.earlyEndReason?.trim() || null, 0, session.ref)`
   - **일시정지 시**: [`tier3-domain-logic.ts L445`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier3-domain-logic.ts#L445)
     `ctx.addReason('pause', reason, amount, ref)`
3. **최종 데이터셋 적재**:
   - 위치: [`tier2-period-engine.ts L343`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier2-period-engine.ts#L343)
     `reasons: [...reasons.values()]` -> `PeriodDataset.reasons`에 배열로 저장.

---

### (2) 그 데이터로 무엇을 하고, 누가 쓰는가? (충격적인 전수 조사 결과)

**결론: 실제 서비스와 프론트엔드 UI 어디에서도 이 데이터를 렌더링하거나 유의미하게 소비하지 않는 "죽은 데이터(Dead Data / Zombie Property)"입니다.**

코드베이스 전체에서 `PeriodDataset.reasons`를 참조하는 곳은 단 **3군데**뿐입니다:

1. **과거 구버전 변환기 ([legacy/report-compatibility.ts L54](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/legacy/report-compatibility.ts#L54))**:
   - `c.reasons.filter(r => r.type === 'early-end').map(r => r.reason)` 으로 조기종료 사유 목록만 추출.
   - 하지만 이 레거시 데이터를 호출하는 `ai-report.service.ts`의 `processReport` 컨트롤러 응답 객체에서는 `summary`와 `sessions`만 프론트에 넘기고, `reasons`는 응답 필드에서 아예 누락되어 클라이언트에 전달되지도 않습니다.
2. **단위 테스트 ([report-dataset.spec.ts L104](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/__tests__/report-dataset.spec.ts#L104))**:
   - `expect(b.reasons[0].count).toBe(1)` 자기 자신이 잘 합쳐지는지 확인하는 테스트일 뿐, 외부 소비자가 아님.
3. **DB 스냅샷 테이블**:
   - `weeklyReportSnapshots` 테이블의 `report` JSON 컬럼에 백업용으로 묻혀 들어가는 것이 전부입니다.
   - 프론트엔드(`client/src/Pages/Statistics/`) 어디에도 사유별 통계 도넛 차트나 테이블 UI가 존재하지 않습니다.

---

## 2. 왜 실제 LLM에게는 그렇게 안 넘기고, 왜 이런 걸 만들어놓고 안 쓰는가?

### (1) 초기 설계자(AI)의 안일한 발상
- 처음에 이 데이터셋 엔진을 설계할 때(초기 V4 이전), SQL식 대시보드 관점에서:
  *"사용자가 일시정지나 조기종료를 할 때 사유를 통계 내서 '1위 화장실 5회, 2위 긴급회의 3회' 같은 순위를 뽑아서 LLM에게 주면 좋아하겠지?"*
  라는 단순한 생각으로 `GROUP BY type, reason` 로직을 집어넣었습니다.

### (2) 실제 LLM 적용 단계에서 버려진 치명적 결함 2가지

1. **Exact String Match의 한계 (통계 산산조각)**:
   - 사용자는 로봇이 아닙니다. 클라이언트 입력창([TimerController.tsx](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/client/src/Pages/Main/Timer-Related/TimerController/TimerController.tsx#L366))에서 키보드로 자유롭게 입력합니다:
     - 회차 1: `"화장실"`
     - 회차 2: `"배아파서 화장실 감"`
     - 회차 3: `"화장실 다녀옴"`
   - 백엔드는 AI가 아닌 순수 TS 코드라 `JSON.stringify([type, reason])`로 무식한 100% 글자 일치 비교만 합니다.
   - 결과적으로 사유들이 전부 `count: 1`짜리 수십 개의 파편으로 갈갈이 찢어져서, 통계로서의 가치가 0이 되었습니다.

2. **LLM은 통계 테이블보다 '타임라인 스토리'를 훨씬 잘 이해함**:
   - LLM 프롬프트 엔지니어링 단계([report-experiment.ts L183-L236](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-experiment.ts#L183-L236) `formatReportLlmPayload`)를 구현하면서 깨달은 것입니다:
     - LLM에게 `reasons: [{ reason: '화장실', count: 1 }, { reason: '배아파서 화장실', count: 1 }]` 같은 멍청하게 쪼개진 사전은 아무 도움도 안 됩니다.
     - 오히려 각 세션별 타임라인 원문:
       `"14:20 세션 (집중 15분, 일시정지 5분: '화장실', 조기종료: '배아파서 집중 불가')"`
       이라는 **시간 순서의 스토리 맥락(Storyboard Timeline)**을 던져주는 것이 LLM이 자연어 의미를 훨씬 정확히 파악하여 훌륭한 주간 코칭 리포트를 써낸다는 것을 확인했습니다.
   - **결과**: `formatReportLlmPayload`에서는 `input.current.reasons`를 완전히 무시하고 배제해 버렸고, 백엔드에는 과거에 짜둔 껍데기 로직만 유령처럼 남게 되었습니다.

---

## 3. 그래서 앞으로 어떻게 고치는 게 좋은가? (액션 플랜)

### [방안 1] 백엔드의 가짜 GROUP BY 완전 제거 (강력 추천)
- **개념**: 자연어 의미 분석은 자연어 전문가인 LLM에게 전적으로 맡기고, 백엔드는 본연의 임무(시간/숫자 구간 계산)에만 집중합니다.
- **작업 내용**:
  1. `tier2-period-engine.ts`에서 괴상한 `Map<string, ReasonStat>` 및 `JSON.stringify([type, reason])` 복합 키 로직 완전 삭제.
  2. `reasons` 대신 단순히 발생한 원문 이벤트 배열(`rawReasons: { type, reason, durationSeconds, sessionRef }[]`)만 수집하거나, 세션 타임라인 내부의 `reason`만 유지.
  3. `PeriodDataset.reasons` 인터페이스 정리.
- **효과**: 불필요한 인메모리 직렬화 오버헤드 제거, 코드 100여 줄 축소, 기괴한 복합 키 버그 원천 차단.

---

### [방안 2] 프론트엔드 통계 차트를 진짜 지원할 경우: UI 입력 표준화
- 만약 통계 탭에서 "사유별 원형 그래프"를 사용자에게 꼭 시각화해서 보여주고 싶다면:
  1. **UI 입력 변경 ([TimerController.tsx](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/client/src/Pages/Main/Timer-Related/TimerController/TimerController.tsx))**:
     - 자유 텍스트 Input 대신 **표준 태그 버튼** 제공:
       `[화장실/생리현상]`, `[전화/메신저]`, `[긴급 회의]`, `[피로/집중력 저하]`, `[식사/간식]`, `[기타 직접입력]`
  2. 사용자가 규격화된 태그를 선택하게 강제해야만 백엔드의 `GROUP BY`가 `화장실: 5회`, `전화: 3회`로 정상 작동합니다.

---

### [방안 3] LLM을 통한 사유 시맨틱 클러스터링 (Semantic Clustering)
- 사용자가 자유 텍스트를 적는 경험을 그대로 유지하고 싶다면:
  1. 백엔드에서 억지로 문자열 일치 그룹핑을 하지 않고 원문 그대로 LLM에 넘깁니다.
  2. LLM 시스템 프롬프트에 사유 분류 지시 추가:
     *"사용자가 입력한 일시정지/조기종료 사유들을 생리적 요인, 업무 방해, 컨디션 저하 등의 범주로 의미적으로 묶어서 주간 집중 방해 요인을 분석하라."*
  3. LLM이 알아서 "배아파서 화장실"과 "화장실"을 동일 범주로 인식하여 리포트에 자연스럽게 녹여내도록 합니다.

---

### 요약 결론
현재의 `reasons` Map 코드는 **초기 AI가 SQL 흉내를 내려고 무식하게 Exact Match로 구현했다가, LLM 실적용 단계에서 쓸모가 없어져서 버려진 레거시 부채**입니다. 
당장 시스템이 깨지지는 않으므로 현 상태를 유지하되, 추후 리팩토링 시 **[방안 1]처럼 백엔드의 불필요한 가짜 GROUP BY를 걷어내는 것**이 가장 깔끔한 방향입니다.
