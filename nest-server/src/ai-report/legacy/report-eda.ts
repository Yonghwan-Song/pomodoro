/**
 * [Re-export for Backward Compatibility]
 * ----------------------------------------------------------------------------
 * 데이터 독립변수($X_1$-A Baseline Context, $X_1$-B EDA Augmented Context)는
 * 단일 파일 응집도와 Region 폴딩을 위해 모두 report-dataset.ts로 통합되었습니다.
 * 기존 spec 테스트 및 외부 참조의 하위 호환성을 위해 re-export합니다.
 * ----------------------------------------------------------------------------
 */
export * from '../report-dataset';
