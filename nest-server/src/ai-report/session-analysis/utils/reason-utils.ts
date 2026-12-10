/**
 * 사유(reason / earlyEndReason) 문자열의 앞뒤 공백을 제거하고 빈 문자열은 null로 정규화한다.
 */
export function normalizeReason(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed: string = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * 사유 집계 정렬 시 동률 기준 결정적 순서 비교자 (일반 문자열 오름차순, null은 마지막).
 */
export function compareNullableReason(
  a: string | null,
  b: string | null,
): number {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  return a.localeCompare(b);
}
