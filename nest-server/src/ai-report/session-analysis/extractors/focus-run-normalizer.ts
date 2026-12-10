/**
 * [Level 1 — 정규화기(Normalizer)] 원천 DB 세션(DbTimerSession[]) → 무중단 집중 구간(PomoFocusRun[])
 *
 * 왜 파일명이 `normalizer`인가?
 * - 여기서 "정규화(Normalize)"란, DB에 저장된 날것의 불규칙한 레코드(카테고리/태스크 변경으로 쪼개진 세그먼트,
 *   < 1분 break 스킵으로 나뉜 연속 세션, 미정렬 입력, 0ms 세그먼트, break 세션 혼재)를
 *   하위 분석기가 바로 계산할 수 있는 "표준 도메인 단위(PomoFocusRun[])"로 정제·변환한다는 뜻이다.
 * - 조각 레인의 `slice-normalizer.ts`(DB 세션 → PomoTimeSlice[])와 대칭되는 Level 1 계층이다.
 *
 * 모듈 전체에서의 위치:
 *   DbTimerSession[]
 *     ──▶ [이 파일] focus-run-normalizer.ts  (Level 1: 날것의 DB 세션 → 표준 PomoFocusRun[] 복원)
 *     ──▶ focus-run-extractors.ts            (Level 2: 주간 범위·요일·시간대별 추출/그룹핑)
 *     ──▶ focus-run-analysis.ts              (Level 2: < 1분 제외 · 중앙값 · 3단계 추천 산출)
 *
 * 이 파일 내부의 논리적 구조 (Top-Down):
 *   1. `toPomoFocusRuns` (공개 진입점 · 2단계 세션 간 이어붙이기)
 *        ├── 필터/정렬: `isValidPomoSession`, `sortSessionsChronologically`
 *        ├── 1단계 호출: `extractIntraSessionFocusRuns` (세션 : Extraction = 1:1 매핑)
 *        └── 2단계 루프: `prevInfo.endsWithFocus && currInfo.startsWithFocus && isStitchableGap`
 *                        조건을 만족하는 인접 세션의 경계 Run을 이어붙임
 *   2. `extractIntraSessionFocusRuns` (1단계 세션 내부 병합)
 *        ├── 세그먼트 정제: `sortSegmentsByOrder`, `isPositiveSegment`
 *        └── 연속 focus 합산(pause에서 끊기) + 2단계 판단용 `startsWithFocus`/`endsWithFocus` 반환
 *   3. 하단 순수 헬퍼들: 정렬(`sort*`), 가드(`is*`)
 */

import type {
  DbSessionSegment,
  DbTimerSession,
} from '../../report-payload.types';
import type { PomoFocusRun } from '../types';

/** 세션 간 < 1분 break 스킵 이어붙이기 허용 최대 벽시계 간격 (ms) */
export const INTER_SESSION_STITCH_THRESHOLD_MS = 60_000;

/**
 * 1단계(세션 내부 병합) 추출 결과
 * - 2단계 세션 간 이어붙이기에서 "앞 세션이 pause로 끝났는지 / 뒤 세션이 pause로 시작했는지"를
 *   판별하기 위해 runs와 함께 startsWithFocus·endsWithFocus 플래그를 보관한다.
 */
interface SessionFocusRunExtraction {
  runs: PomoFocusRun[];
  startsWithFocus: boolean;
  endsWithFocus: boolean;
}

/**
 * 원천 DB 세션 배열에서 kind === 'pomo' 세션을 시간순 정렬한 뒤,
 * 1단계(세션 내부 연속 focus 병합) + 2단계(세션 간 < 1분 break 스킵 이어붙이기)를 적용해
 * 무중단 연속 집중 구간(PomoFocusRun[])을 복원한다.
 */
export function toPomoFocusRuns(sessions: DbTimerSession[]): PomoFocusRun[] {
  const sortedPomoSessions: DbTimerSession[] = sortSessionsChronologically(
    sessions.filter(isValidPomoSession),
  );
  if (sortedPomoSessions.length === 0) {
    return [];
  }

  const sessionInfos: SessionFocusRunExtraction[] = sortedPomoSessions.map(
    (session: DbTimerSession): SessionFocusRunExtraction =>
      extractIntraSessionFocusRuns(session),
  );

  const focusRunsAfterStitching: PomoFocusRun[] = []; // runs that include both stitched and not-stitched.

  for (let i: number = 0; i < sessionInfos.length; i += 1) {
    const currInfo: SessionFocusRunExtraction = sessionInfos[i];
    const prevInfo: SessionFocusRunExtraction | null =
      i > 0 ? sessionInfos[i - 1] : null;
    const prevLastRun: PomoFocusRun | undefined =
      focusRunsAfterStitching[focusRunsAfterStitching.length - 1];

    const canStitch: boolean =
      prevInfo !== null &&
      prevInfo.endsWithFocus &&
      currInfo.startsWithFocus &&
      prevInfo.runs.length > 0 &&
      currInfo.runs.length > 0 &&
      prevLastRun !== undefined &&
      isStitchableGap(currInfo.runs[0].startTime - prevLastRun.endTime);

    if (canStitch && prevLastRun !== undefined) {
      const firstNextRun: PomoFocusRun = currInfo.runs[0];
      prevLastRun.sessionIds.push(...firstNextRun.sessionIds);
      prevLastRun.endTime = firstNextRun.endTime;
      // QQQ: stitched된 gap은 durationMs에 더하지는 않는거네 맞지? 다만 endTime은 합치려고 하는 currInfo의 endTime으로 값을 설정하는 거고.
      // 진실을 위한 타협이겠지? 왜곡할 수는 없으니까...
      // ANSWER: 정확히 맞다. < 1분 break 스킵 간격은 실제 집중 시간이 아니므로 durationMs에는 절대 더하지 않고 순수 집중 시간만 합산한다.
      // 반면 endTime은 뒤 세션의 실제 종료 시각(firstNextRun.endTime)으로 갱신해 두어야,
      // 3번째 세션이 또 < 1분 뒤에 연쇄로 이어질 때 다음 간격(next.startTime - prevLastRun.endTime)을 정확히 계산할 수 있다.
      prevLastRun.durationMs += firstNextRun.durationMs;

      // currInfo.runs[0](j = 0)은 방금 위에서 prevLastRun에 이어붙여 합쳤으므로 건너뛰고,
      // 세션 내부 pause 이후에 남아 있는 Run들(j = 1부터)만 별도 항목으로 추가한다.
      for (let j: number = 1; j < currInfo.runs.length; j += 1) {
        focusRunsAfterStitching.push(currInfo.runs[j]);
      }
      continue;
    }

    for (const run of currInfo.runs) {
      // NOTE: When i is 0, currInfo's runs just go into stitchedRuns. :::...
      focusRunsAfterStitching.push(run);
    }
  }

  return focusRunsAfterStitching;
}

/**
 * [1단계 — 세션 내부 병합] 단일 pomo 세션 안에서 중간에 pause가 끼지 않고 연속된 focus 세그먼트들을 하나의 FocusRun으로 합친다.
 * - 카테고리/태스크 변경만으로 focus 세그먼트가 쪼개져 DB에 저장되기 때문에, 실제 끊김(pause)이 없는 연속 focus를 복원하기 위해 존재한다.
 * - pause 세그먼트를 만나면 현재 Run을 확정하고 끊으며, 2단계 세션 간 이어붙이기 판단을 위해 startsWithFocus·endsWithFocus도 함께 반환한다.
 */
function extractIntraSessionFocusRuns(
  session: DbTimerSession,
): SessionFocusRunExtraction {
  if (session.segments.length > 0) {
    const positiveSegments: DbSessionSegment[] = sortSegmentsByOrder(
      session.segments,
    ).filter(isPositiveSegment);

    if (positiveSegments.length === 0) {
      return {
        runs: [],
        startsWithFocus: false,
        endsWithFocus: false,
      };
    }

    const runs: PomoFocusRun[] = [];
    let currentRun: PomoFocusRun | null = null;

    for (const segment of positiveSegments) {
      if (segment.type === 'focus') {
        const segmentEndTime: number = segment.startTime + segment.duration;

        if (currentRun !== null) {
          // NOTE:
          // 백필 구간에는 연속 focus 세그먼트 사이 1~58.8초 내부 gap이 존재할 수 있으므로
          // endTime - startTime이 아니라 각 세그먼트 duration을 직접 합산해 지표 1과 1ms 오차 없이 맞춘다.
          currentRun.endTime = segmentEndTime; // QQQ: 왜 max함수를 쓰는거지? segmentEndTime이 항상 더 큰거 아니야?... 이거 몇가지 예시 segment를 사용해서 설명해줘.
          // ANSWER: 원래 Math.max는 세그먼트 겹침·sequenceOrder 역전 같은 이상 데이터를 막으려 습관적으로 넣었던 방어 코드였으나,
          // 실제 Neon DB 전수 조회(1,466쌍) 결과 겹침·역전 모두 0건이었고 타이머 세그먼트는 구조상 순차 생성되므로 단순 대입으로 정리했다.
          currentRun.durationMs += segment.duration;
        } else if (currentRun === null) {
          currentRun = {
            sessionIds: [session.id],
            startTime: segment.startTime,
            endTime: segmentEndTime,
            durationMs: segment.duration,
          };
        }
      }

      if (segment.type === 'pause') {
        if (currentRun !== null) {
          // segment.type === 'pause'를 만난 지점:
          // 지금까지 누적하던 연속 집중 구간(currentRun)은 이 pause 때문에 끊겼으므로 runs에 확정 저장하고,
          // currentRun을 null로 비워 다음 focus 세그먼트가 오면 새 덩어리로 시작하게 만든다.
          //
          // 예시: [Focus 10m, Focus 15m, Pause 5m, Focus 20m]
          //   1) Focus 10m -> currentRun = 10m 생성
          //   2) Focus 15m -> currentRun = 25m로 합산 (아직 runs에 안 넣음)
          //   3) Pause  5m -> 여기(currentRun !== null) 진입! runs.push(25m) 후 currentRun = null로 초기화
          //   4) Focus 20m -> currentRun이 null이므로 새 덩어리(20m) 생성 (앞의 25m와 섞이지 않음)
          //
          // 왜 `currentRun !== null`을 검사하는가?
          //   - 세션이 Pause로 시작하거나([Pause 2m, Focus 20m]), Pause가 연속 2번 나올 때([Focus 10m, Pause 1m, Pause 5m])
          //     아직 진행 중인 focus 덩어리가 없으므로(currentRun === null) 빈 값이나 중복 push를 막기 위함.
          runs.push(currentRun);
          currentRun = null;
        }
      }
    }

    // 루프가 focus 세그먼트로 끝난 경우(예시의 4번 Focus 20m), 뒤에 pause가 없어 아직 runs에 안 들어갔으므로 마지막 덩어리를 확정 저장한다.
    if (currentRun !== null) {
      runs.push(currentRun);
    }

    return {
      runs,
      // 정상 네이티브 타이머는 항상 focus로 시작하지만,
      // 1) 과거 백필 데이터 중 앞부분 기록 유실로 첫 세그먼트가 pause로 복원된 사례(실측 1건),
      // 2) 시작 직후 0ms 만에 pause를 눌러 첫 focus가 duration === 0으로 걸러지는 극단 케이스
      // 를 방어하기 위해 endsWithFocus와 대칭으로 startsWithFocus도 함께 검사한다.
      startsWithFocus: positiveSegments[0].type === 'focus',
      // pause 상태에서 재개하지 않고 그대로 조기종료하면 마지막 세그먼트가 pause가 된다(실측 120건).
      endsWithFocus:
        positiveSegments[positiveSegments.length - 1].type === 'focus',
    };
  }

  // 레거시 방어 경로: segments가 비어 있는 과거 pomo 세션 처리
  // TODO: session_segments는 pomodoros와 session_pauses 테이블을 이용해서 backfill 다 했으므로, 아래는 그냥 냅두고 당장 읽고 이해하지는 않겠음.
  if (Number.isFinite(session.timeCountedDown) && session.timeCountedDown > 0) {
    const hasLegacyPause: boolean =
      Number.isFinite(session.totalPauseLength) && session.totalPauseLength > 0;

    return {
      runs: [
        {
          sessionIds: [session.id],
          startTime: session.startTime,
          endTime: session.startTime + session.timeCountedDown,
          durationMs: session.timeCountedDown,
        },
      ],
      startsWithFocus: true,
      endsWithFocus: !hasLegacyPause,
    };
  }

  return {
    runs: [],
    startsWithFocus: false,
    endsWithFocus: false,
  };
}

/**
 * 원본 배열을 변경하지 않고 pomo 세션을 startTime 오름차순(동률 시 endTime → id 순)으로 정렬한다.
 * (2단계 세션 간 이어붙이기는 인접한 세션 쌍을 순서대로 비교하므로, 호출자가 미정렬 배열을 넘겨도 정확히 동작하게 보장한다.)
 */
function sortSessionsChronologically(
  sessions: DbTimerSession[],
): DbTimerSession[] {
  return [...sessions].sort((a: DbTimerSession, b: DbTimerSession): number => {
    if (a.startTime !== b.startTime) {
      return a.startTime - b.startTime;
    }
    const endDiff: number = a.endTime - b.endTime;
    if (Number.isFinite(endDiff) && endDiff !== 0) {
      return endDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

/**
 * 원본 배열을 변경하지 않고 세션 내 세그먼트를 sequenceOrder 오름차순(동률 시 startTime → id 순)으로 정렬한다.
 * (1단계 내부 병합 시 focus·pause 순서가 뒤바뀌어 잘못 병합/분할되는 것을 방지한다.)
 */
function sortSegmentsByOrder(segments: DbSessionSegment[]): DbSessionSegment[] {
  return [...segments].sort(
    (a: DbSessionSegment, b: DbSessionSegment): number => {
      const sequenceDiff: number = a.sequenceOrder - b.sequenceOrder;
      if (Number.isFinite(sequenceDiff) && sequenceDiff !== 0) {
        return sequenceDiff;
      }
      const startDiff: number = a.startTime - b.startTime;
      if (Number.isFinite(startDiff) && startDiff !== 0) {
        return startDiff;
      }
      return a.id.localeCompare(b.id);
    },
  );
}

/** break 세션과 startTime이 비정상(NaN/Infinity)인 세션을 제외해 유효한 pomo 세션만 거른다. */
function isValidPomoSession(session: DbTimerSession): boolean {
  return session.kind === 'pomo' && Number.isFinite(session.startTime);
}

/** duration이 0 이하이거나 시각이 비정상인 세그먼트를 제외해 실제 시간이 흐른 유효 세그먼트만 남긴다. */
function isPositiveSegment(segment: DbSessionSegment): boolean {
  return (
    Number.isFinite(segment.startTime) &&
    Number.isFinite(segment.duration) &&
    segment.duration > 0
  );
}

/**
 * 두 세션의 경계 Run 사이 간격이 이어붙이기 허용 범위 [0ms, 60_000ms)인지 판별한다.
 * (음수 간격은 시간 겹침 이상 데이터이므로 제외하고, 1분 미만 break 스킵만 연속 집중으로 간주한다.)
 */
function isStitchableGap(gapMs: number): boolean {
  return (
    Number.isFinite(gapMs) &&
    gapMs >= 0 &&
    gapMs < INTER_SESSION_STITCH_THRESHOLD_MS
  );
}
