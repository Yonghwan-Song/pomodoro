# [분석 & 참고 TODO] 카테고리 삭제 시 `session_segments` 기반 AI Report 집계 동작 및 엣지 케이스

이 문서는 사용자가 카테고리를 삭제했을 때 PostgreSQL `session_segments` 테이블의 데이터 변화와, 이후 AI Report 데이터셋 엔진(`tier2-period-engine.ts`, `tier3-domain-logic.ts`)이 과거 작업 기록을 어떻게 합산/분리하는지 정리한 참고 문서입니다.

---

## 1. DB 스키마 및 삭제 시 동작 ([`schema.ts L452-L455`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/postgresql/schema.ts#L452-L455))

```typescript
categoryName: varchar({ length: 255 }),
categoryId: uuid().references(() => categories.id, {
  onDelete: 'set null',
}),
```

- [`categories.service.ts L206`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/categories/categories.service.ts#L206)에서 카테고리를 물리적으로 `DELETE`하면:
  1. `session_segments.categoryId`: 외래키 제약(`onDelete: 'set null'`)에 의해 **`null`로 일괄 변경**됩니다.
  2. `session_segments.categoryName`: 외래키가 아닌 **스냅샷 문자열 컬럼**이므로 삭제되지 않고 **기존 이름(예: `'개발'`)이 그대로 보존**됩니다.

---

## 2. AI Report 생성 시 케이스별 집계 동작

현재 [`tier3-domain-logic.ts L336`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier3-domain-logic.ts#L336)의 카테고리 집계 키는 다음과 같습니다:
```typescript
const key = JSON.stringify([a.categoryId, a.categoryName]);
```

### 케이스 A: 카테고리를 삭제만 하고, 과거 기록을 포함해 리포트 생성 → ✅ 정상 병합
- 삭제된 과거 '개발' 세그먼트들은 모두 `{ categoryId: null, categoryName: '개발' }` 상태가 됩니다.
- 집계 키가 **`'[null,"개발"]'`**로 통일되므로, 해당 작업들끼리 **하나의 통계 버킷으로 정상 합산**됩니다.
- 카테고리가 아예 없던 미지정 작업(`'[null,null]'`)과도 섞이지 않습니다.

### 케이스 B: '개발' 삭제 후, 동일한 이름 `'개발'`로 새 카테고리를 다시 만든 경우 → ⚠️ 2개로 분리됨
한 주(또는 비교 기간) 내에 **삭제 전 기록**과 **재생성 후 기록**이 섞여 있는 경우:
- 삭제 전 기록: `{ categoryId: null, categoryName: '개발' }` → Key: **`'[null,"개발"]'`**
- 재생성 후 기록: `{ categoryId: 'new-uuid', categoryName: '개발' }` → Key: **`'["new-uuid","개발"]'`**
- **영향**:
  1. **`tier2` (`categoryStats`)**: 키가 달라서 `categoryStats` 배열에 `'개발'` 항목이 **2개로 따로 들어갑니다.**
  2. **`tier3` ([`categoryChanges`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/dataset/tier3-domain-logic.ts#L643-L644))**: `categoryId`가 없는 것은 `'["name","개발"]'`, 있는 것은 `'["id","new-uuid"]'`로 키가 잡혀 **서로 다른 카테고리로 비교**됩니다.
  3. **LLM 프롬프트 ([`report-experiment.ts L268-L272`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/report-experiment.ts#L268-L272))**: `categoryStats`를 그대로 변환하므로 `categoryBreakdown`에 `'개발'`이 2줄로 전달됩니다.
  *(참고: 구버전 변환기 [`legacyDataset`](file:///home/yhs/repos/workspace_pomodoro_and_documentation/pomodoro-ai-report/nest-server/src/ai-report/legacy/report-compatibility.ts#L11-L17)은 이름만으로 재합산하므로 1개로 합쳐집니다.)*

### 케이스 C: 이름 변경 이력(`'개발'` → `'구현'`)이 있던 카테고리를 삭제한 경우 → ⚠️ 과거/변경 이름이 영구 분리됨
- 카테고리가 살아있을 때는 두 스냅샷 이름이 같은 `categoryId`를 공유하여 주차 간 비교 시 하나로 추적됩니다.
- 하지만 삭제되어 `categoryId`가 `null`이 되면 연결고리가 끊어져 `'개발'`(`[null,"개발"]`)과 `'구현'`(`[null,"구현"]`)이 별개 카테고리로 집계됩니다.

---

## 3. 추후 필요 시 개선 방향 (TODO)

당장 문제 되지 않는 엣지 케이스이나, 추후 카테고리 관리 기능을 고도화할 때 아래 중 하나를 선택해 개선할 수 있습니다:

- [ ] **Soft Delete 도입 검토**: `categories` 테이블에 `deletedAt` 컬럼을 추가하고 물리 삭제 대신 논리 삭제를 수행하면, 삭제된 과거 카테고리의 `categoryId` 연결고리가 영구적으로 보존되어 케이스 C 문제가 완전히 해결됨.
- [ ] **동명 카테고리 병합 정책 결정**: "삭제 후 같은 이름으로 다시 만든 카테고리"를 동일 카테고리로 취급하고 싶다면 `report-experiment.ts`의 `categoryBreakdown` 생성 단계에서 이름 기준으로 한 번 더 합산하거나 `categoryChanges` 매칭 규칙을 조정.
