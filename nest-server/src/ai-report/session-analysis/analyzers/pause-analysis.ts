import type {
  GroupedPomoPauseAnalysis,
  GroupedPomoSlices,
  PauseReasonStat,
  PomoPauseAnalysis,
  PomoSessionSlice,
} from '../types';
import * as reasonUtils from '../utils/reason-utils';
import * as statsUtils from '../utils/stats-utils';

/**
 * 시간 조각 배열(PomoTimeSlice[])에서 일시정지(pause)만 추출해
 * 스코프 내 segmentId별 재합산 후 빈도·총/평균/중위/최장 시간(ms) 및 사유별 분포를 계산한다.
 */
export function analyzePomoPauses(
  slices: PomoSessionSlice[],
): PomoPauseAnalysis {
  const pauseInfos: PauseInfo[] = mergePauseSlices(slices);
  if (pauseInfos.length === 0) {
    return {
      pauseCount: 0,
      totalPauseDurationMs: 0,
      avgPauseDurationMs: null,
      medianPauseDurationMs: null,
      maxPauseDurationMs: null,
      pauseReasonStats: [],
    };
  }

  const durations: number[] = pauseInfos.map(
    (pauseInfo: PauseInfo): number => pauseInfo.durationMs,
  );
  const totalPauseDurationMs: number = durations.reduce(
    (sum: number, durationMs: number): number => sum + durationMs,
    0,
  );
  const pauseCount: number = pauseInfos.length;
  const avgPauseDurationMs: number = totalPauseDurationMs / pauseCount;
  const medianPauseDurationMs: number | null =
    statsUtils.computeMedian(durations);
  const maxPauseDurationMs: number = durations.reduce(
    (maxMs: number, durationMs: number): number => Math.max(maxMs, durationMs),
    0,
  );
  const pauseReasonStats: PauseReasonStat[] = buildPauseReasonBreakdown(
    pauseInfos,
    totalPauseDurationMs,
  );

  return {
    pauseCount,
    totalPauseDurationMs,
    avgPauseDurationMs,
    medianPauseDurationMs,
    maxPauseDurationMs,
    pauseReasonStats,
  };
}

/**
 * 키별로 분할된 시간 조각 맵의 모든 키에 analyzePomoPauses를 일괄 적용한다.
 */
export function analyzeGroupedPomoPauses<TKey extends string>(
  grouped: GroupedPomoSlices<TKey>,
): GroupedPomoPauseAnalysis<TKey> {
  const keys: TKey[] = Object.keys(grouped) as TKey[];

  return keys.reduce(
    (
      acc: GroupedPomoPauseAnalysis<TKey>,
      key: TKey,
    ): GroupedPomoPauseAnalysis<TKey> => {
      acc[key] = analyzePomoPauses(grouped[key]);
      return acc;
    },
    {} as GroupedPomoPauseAnalysis<TKey>,
  );
}

interface PauseInfo {
  reason: string | null;
  durationMs: number;
}

interface ReasonDurationAccumulator {
  reason: string | null;
  count: number;
  totalDurationMs: number;
}

/**
 * 경계 분할로 여러 조각으로 나뉜 동일 segmentId pause를 스코프 내에서 재합산한다.
 * segmentId가 null인 레거시 fallback 조각은 개별 건으로 유지한다.
 *
 * 왜 입력 `slices: PomoTimeSlice[]`에 이미 같은 `segmentId` 조각이 둘 이상 들어 있을 수 있는가:
 * - 호출자가 `analyzePomoPauses(slices)`에 넘기는 `slices`는 보통 `extractPomoSlicesInRange`
 *   (또는 `groupPomoSlicesByDayOfWeek` 등)를 거쳐 생성된다.
 * - 이 추출 단계(`slice-normalizer.ts`의 `splitPomoSlicesByDayAndTimePeriod`)는 요일·시간대별 집계에서
 *   하나의 조각이 두 버킷에 걸치지 않도록, 요일/시간대 분석 여부와 무관하게 **사전에** 모든 조각을
 *   KST `00:00` / `12:00` / `18:00` 경계마다 잘라 `{ ...slice, startTime, endTime, durationMs }`로 복제한다.
 * - 이때 원본의 `segmentId`가 그대로 복사되므로, 경계를 넘은 pause 세그먼트 1건은
 *   `mergePauseSlices`의 인자 `slices`에 들어올 때부터 동일 `segmentId`를 가진 여러 조각으로 나뉘어 있게 된다.
 *   (예: 주간 `weeklySlices` 안에서 11:50~12:10이나 23:50~00:10에 걸친 pause, 또는 요일별 그룹의 특정 요일 안에서 12:00/18:00을 넘긴 pause)
 *
 * 예시:
 * - 오전(00:00~12:00)→오후(12:00~18:00) 경계에 걸친 11:50~12:10 20분 pause(`seg-1`)는
 *   경계 분할 단계에서 [11:50~12:00, 10분, `seg-1`]과 [12:00~12:10, 10분, `seg-1`] 두 조각으로 나뉜다.
 * - 오전 전용 분석(morning)이나 오후 전용 분석(afternoon)처럼 한쪽 조각만 들어온 스코프에서는
 *   각각 1건·10분으로 집계되지만, 일간/주간 분석처럼 두 조각이 같은 스코프로 함께 들어오면
 *   그대로 2건·평균 10분으로 부풀려지지 않도록 동일 `segmentId`(`seg-1`)끼리 합쳐 1건·20분으로 복원하여 왜곡을 없앤다.
 * [x] 20261125 Wed FROM HERE -> 11/26 Thu
 */
function mergePauseSlices(pomoSessionSlices: PomoSessionSlice[]): PauseInfo[] {
  const mergedPauseMapBySegmentId: Map<string, PauseInfo> = new Map<
    string,
    PauseInfo
  >();

  // IMPT: 결과적으로 이 result에는 실제로 우리가 merge한 pauseInfo도 있을테고, 그렇지 않은것도 있을텐데, 내 생각에는 당연히 분할되었던 것은 확률적으로 적은 갯수일 수 밖에 없음. 그런데 하필이면 이 타입 이름이 MergedPauseInfo라는게 이치에 맞는가 의문이야...
  // 이 함수에서 merge하는 과정에서 발생하는 pauseInfo의 이름에 merge했다는 정보를 주는식으로 변수명에 반영하는게 맞고,
  // interface 이름 자체는 그냥 PauseInfo라고 하는게 좋다고 생각함. 아니면 reason, duration pair라던지... 뭐 그런데 확장성을 위해 그냥 Info가 더 좋을지도... 어떻게 생각하냐?
  const pauseInfoArray: PauseInfo[] = [];

  pomoSessionSlices.forEach((pomoSessionSlice: PomoSessionSlice): void => {
    if (
      pomoSessionSlice.type !== 'pause' ||
      !Number.isFinite(pomoSessionSlice.durationMs) ||
      pomoSessionSlice.durationMs <= 0
    ) {
      return;
    }

    const normalizedReason: string | null = reasonUtils.normalizeReason(
      pomoSessionSlice.reason,
    );

    // QQQ: segmentId가 null이라는게 무엇을 의미하지?
    // ANSWER: `session_segments`가 비어 있는 레거시 `pomo` 세션에서 `totalPauseLength`로 만든 fallback 조각(원천 세그먼트 ID 없음)을 의미한다.
    // 서로 다른 레거시 세션의 pause들이 `null`이라는 같은 키로 뭉치지 않도록 `bySegmentId`로 병합하지 않고 각각 별도 건으로 유지한다.
    if (pomoSessionSlice.segmentId === null) {
      pauseInfoArray.push({
        reason: normalizedReason,
        durationMs: pomoSessionSlice.durationMs,
      });
      return;
    }

    const existingMergedPauseInfo: PauseInfo | undefined =
      mergedPauseMapBySegmentId.get(pomoSessionSlice.segmentId);
    if (existingMergedPauseInfo !== undefined) {
      existingMergedPauseInfo.durationMs += pomoSessionSlice.durationMs;
      // QQQ: 이게 무슨 상황이야... 복잡한데? reason은 null인데 normalizedReason은 null이 아니라는게?
      // ANSWER: 한 조각 내부 비교가 아니라 `existing.reason`(이전 순회 조각의 사유) vs `normalizedReason`(현재 순회 조각의 정규화된 사유)의 비교다.
      // 정상 파이프라인(`slice-normalizer`)에서는 분할 시 메타데이터가 그대로 복사되므로 항상 같지만,
      // 호출자/테스트가 동일 `segmentId`의 앞 조각에는 `reason: null`(또는 공백)을, 뒤 조각에는 유효 사유를 넣어 보낸 경우를 방어해 사유를 보완한다.
      // NOTE: 사실 아래와 같은 경우가 존재할지 의문이기는 해... 애초에 처음 나눠버릴 때, segment -> slice (지금 이 ai 분석 기능 때문에 나뉘어지는) 로 나눌 때,
      // 그것이 pause인 경우, 양쪽 slice 모두 reason값을 동일하게 할당해야하는데.. 그것을 지키지 못했을 때 여기에서 방어하고자 하는 것 같은데?.. 실제로 위에 ANSWER에 그렇게 써있네.
      if (
        existingMergedPauseInfo.reason === null &&
        normalizedReason !== null
      ) {
        existingMergedPauseInfo.reason = normalizedReason;
      }
      return;
    }

    const createdPauseInfo: PauseInfo = {
      reason: normalizedReason,
      durationMs: pomoSessionSlice.durationMs,
    };
    // NOTE: JS/TS에서 객체는 힙 인스턴스를 가리키는 참조(GC가 관리하는 포인터와 유사)로 전달된다.
    // 아래 Map과 Array는 복제본이 아니라 동일한 `createdPauseInfo` 참조값을 공유하므로,
    // 이후 같은 `segmentId`가 들어와 `existingMergedPauseInfo`의 필드를 직접 수정(in-place mutation)하면
    // `pauseInfoArray`에 별도로 다시 반영하지 않아도 같은 힙 인스턴스가 갱신되어 결과가 그대로 반영된다.
    // (반대로 새 객체 `{ ... }`로 만들어 Map에만 덮어쓰면 Array 쪽 참조와 갈라지므로 주의)
    mergedPauseMapBySegmentId.set(pomoSessionSlice.segmentId, createdPauseInfo);
    pauseInfoArray.push(createdPauseInfo);
  });

  return pauseInfoArray;
}

/**
 * 재합산된 pause 목록(`PauseInfo[]`)을 사유(`reason`, 미기입은 `null`)별로 묶어
 * 사유별 건수·총 시간·시간 비중(`durationRatio`) 분포를 생성한다.
 *
 * 정렬 기준(결정적 정렬):
 * 1) `totalDurationMs` 내림차순 (전체 일시정지 시간에서 차지하는 비중이 큰 사유 우선)
 * 2) `count` 내림차순 (총 시간이 같으면 더 자주 발생한 사유 우선)
 * 3) `reason` 문자열 오름차순 (`null` 미기입 사유는 마지막)
 * [x]
 */
function buildPauseReasonBreakdown( // breakdown: 명세
  pauseInfos: PauseInfo[],
  totalPauseDurationMs: number,
): PauseReasonStat[] {
  const byReason: Map<string | null, ReasonDurationAccumulator> = new Map<
    string | null,
    ReasonDurationAccumulator
  >();

  pauseInfos.forEach((pauseInfo: PauseInfo): void => {
    const existing: ReasonDurationAccumulator | undefined = byReason.get(
      pauseInfo.reason,
    );
    if (existing !== undefined) {
      existing.count += 1;
      existing.totalDurationMs += pauseInfo.durationMs;
      return;
    }

    byReason.set(pauseInfo.reason, {
      reason: pauseInfo.reason,
      count: 1,
      totalDurationMs: pauseInfo.durationMs,
    });
  });

  return Array.from(byReason.values())
    .map((acc: ReasonDurationAccumulator): PauseReasonStat => ({
      // QQQ: 아래 3개 항목은 object spread syntax로 하고, durationShare만 명시적으로 할당하는게 더 깔끔하지 않나?
      // ANSWER: `...acc`가 코드 길이는 더 간결합니다(현재 `ReasonDurationAccumulator` 3개 필드가 출력 타입과 1:1 일치).
      // 다만 `...acc`는 나중에 accumulator에 내부 계산용 임시 필드를 추가했을 때 타입 에러 없이 출력 객체로 새어 나갈 수 있어,
      // 지금처럼 출력 필드를 명시적으로 나열하면 스키마 누수 위험을 원천 차단할 수 있다는 장단점이 있습니다.
      ...acc,
      durationRatio:
        totalPauseDurationMs > 0
          ? acc.totalDurationMs / totalPauseDurationMs
          : 0, // QQQ: 0이라고?... 당연히 0이겠지 totalPauseDurationMs이 0인데 totalDurationMs도 0이고... 그냥 pause가 없는거나 마찬가지니까 그냥 이렇게 0으로 설정하는 건가?
      // ANSWER: 맞습니다. 정상 호출 경로(`analyzePomoPauses`)에서는 `durationMs <= 0`을 걸러내고 빈 배열이면 조기 반환하므로 항상 `totalPauseDurationMs > 0`입니다.
      // 다만 JS에서는 `0 / 0`이 `0`이 아니라 `NaN`이 되므로, 혹시라도 `totalPauseDurationMs === 0`이 들어왔을 때 `NaN` 오염을 막기 위한 0-나눗셈 방어입니다.
    }))
    .sort(
      (a: PauseReasonStat, b: PauseReasonStat): number => {
        // QQQ: 아래 비교하는 코드에 주석 달아줘. 이 문법 매번 헷갈려
        // ANSWER: JS `Array.prototype.sort((a, b) => n)` 규칙 — 반환값이 음수면 `a`가 앞, 양수면 `b`가 앞, `0`이면 동률(다음 조건으로).
        // - 내림차순(`b - a`): 예) `a=10, b=30` → `30 - 10 = +20`(양수) → 큰 값 `b(30)`가 앞으로 감.
        // - 오름차순(`a - b` 또는 `compareNullableReason(a, b)`): 작은 값 `a`가 음수를 만들어 앞으로 감.
        if (b.totalDurationMs !== a.totalDurationMs) {
          return b.totalDurationMs - a.totalDurationMs; // 1순위: 총 일시정지 시간 내림차순 (큰 값 우선)
        }
        if (b.count !== a.count) {
          return b.count - a.count; // 2순위: 시간 동률 시 발생 건수 내림차순 (많은 건수 우선)
        }
        return reasonUtils.compareNullableReason(a.reason, b.reason); // 3순위: 건수까지 동률 시 사유 문자열 오름차순 (`null`은 마지막)
      },
    );
}
