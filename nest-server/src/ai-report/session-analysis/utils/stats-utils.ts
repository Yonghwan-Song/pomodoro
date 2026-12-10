/**
 * 유한한 숫자 배열의 중앙값(median)을 비파괴적으로 계산한다 (빈 배열이면 null).
 */
export function computeMedian(values: readonly number[]): number | null {
  return computeQuantile(values, 0.5);
}

/**
 * 유한한 숫자 배열의 산술 평균(mean)을 비파괴적으로 계산한다 (빈 배열이면 null).
 */
export function computeMean(values: readonly number[]): number | null {
  const finiteValues: number[] = values.filter((value: number): boolean =>
    Number.isFinite(value),
  );
  if (finiteValues.length === 0) {
    return null;
  }

  const total: number = finiteValues.reduce(
    (sum: number, value: number): number => sum + value,
    0,
  );
  return total / finiteValues.length;
}

/**
 * 유한한 숫자 배열의 분위수(quantile, 0~1)를 선형 보간(R-7 / Excel PERCENTILE.INC 기준)으로 계산한다.
 * - 빈 배열이거나 `quantile`이 `[0, 1]` 범위 밖이면 `null`을 반환한다.
 * - `quantile = 0.25` → Q1(1사분위), `0.5` → 중앙값(Q2), `0.75` → Q3(3사분위).
 */
export function computeQuantile(
  values: readonly number[],
  quantile: number,
): number | null {
  if (!Number.isFinite(quantile) || quantile < 0 || quantile > 1) {
    return null;
  }

  const finiteValues: number[] = values.filter((value: number): boolean =>
    Number.isFinite(value),
  );
  if (finiteValues.length === 0) {
    return null;
  }

  const sorted: number[] = [...finiteValues].sort(
    (a: number, b: number): number => a - b,
  );
  const index: number = (sorted.length - 1) * quantile;
  const lowerIndex: number = Math.floor(index);
  const upperIndex: number = Math.ceil(index);

  if (lowerIndex === upperIndex) {
    return sorted[lowerIndex];
  }

  const weight: number = index - lowerIndex;
  return sorted[lowerIndex] + (sorted[upperIndex] - sorted[lowerIndex]) * weight;
}
