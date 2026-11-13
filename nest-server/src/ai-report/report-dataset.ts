/**
 * ============================================================================
 * [Independent Variable X_1: Data Context Builder (Report Dataset Engine)]
 *
 * 이 파일은 하위 호환성을 위한 Re-export 배럴 파일입니다.
 * 실제 구현체는 도메인 계층별로 ./dataset/ 디렉토리에 분리되어 있습니다:
 * - ./dataset/types.ts: 도메인 상수, 인터페이스 및 반환 모델
 * - ./dataset/tier1-entrypoints.ts: 최상위 진입점 (buildReportInput, buildEdaReportInput, attachEda)
 * - ./dataset/tier2-period-engine.ts: 핵심 기간 집계 엔진 (buildPeriodDataset, buildEdaPeriod, deriveEda)
 * - ./dataset/tier3-domain-logic.ts: 세션 정규화, 구간 분할, 버킷 배분 도메인 로직
 * - ./dataset/tier4-utilities.ts: 기초 수학, 시간 변환 및 집계 유틸리티
 * ============================================================================
 */

export * from './dataset';
