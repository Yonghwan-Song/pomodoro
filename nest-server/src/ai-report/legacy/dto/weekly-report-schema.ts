import { z } from 'zod';

/**
 * NOTE: AI 주간 리포트 V2 구조화 출력 스키마 (Zod)
 * LLM이 반드시 이 JSON 형식을 준수하여 응답하도록 강제합니다.
 */
export const WeeklyReportSchema = z.object({
  // 주간을 관통하는 한 줄 핵심 요약 (상단 하이라이트 배너용)
  headline: z
    .string()
    .max(60)
    .describe('한 주의 집중 리듬을 긍정적으로 규정하는 핵심 한 줄 요약'),

  // 지난주 제안했던 실험에 대한 피드백 (과거 스냅샷이 없으면 null)
  lastExperimentReview: z
    .string()
    .nullable()
    .describe(
      '지난주 제안했던 실험의 실천 여부 및 데이터 변화 언급 (없으면 null)',
    ),

  // 강점 카드 (1~3개): 성취감과 효능감을 주는 핵심 발견
  strengths: z
    .array(
      z.object({
        title: z
          .string()
          .describe('강점 카드 제목 (예: "포기를 모르는 강력한 회복력")'),
        lens: z
          .enum(['depth', 'resilience', 'rhythm', 'intent'])
          .describe('분석 관점'),
        body: z
          .string()
          .describe(
            '데이터 근거(숫자 필수 인용)를 바탕으로 한 칭찬과 격려 문장',
          ),
        evidenceKeys: z
          .array(z.string())
          .describe(
            '인용한 근거 지표 키 목록 (예: ["resilienceRatePct", "resilientCount"])',
          ),
      }),
    )
    .min(1)
    .max(3),

  // 마찰 요인 (최대 1개, 없으면 null): 비난이 아닌 환경/도구 관점의 관찰
  friction: z
    .object({
      title: z
        .string()
        .describe('흐름을 끊은 요인 제목 (예: "밤 시간대 타이머 미종료")'),
      body: z
        .string()
        .describe(
          '의지 문제가 아닌 환경/시스템 관점에서의 분석 및 완곡한 조언',
        ),
      evidenceKeys: z.array(z.string()).describe('인용한 마찰 근거 키 목록'),
    })
    .nullable(),

  // 다음 주를 위한 작은 행동 실험 1가지 (Implementation Intention)
  experiment: z.object({
    ifThen: z
      .string()
      .describe(
        '"만약 [특정 상황]이 되면, [구체적 행동]을 한다" 형식의 실행 의도 문장',
      ),
    targetMetric: z
      .enum([
        'purity_pct',
        'clean_session_pct',
        'resilience_pct',
        'flow_extension_cnt',
      ])
      .describe('다음 주에 개선 여부를 측정할 단 하나의 목표 지표 키'),
    targetDirection: z
      .enum(['up', 'down'])
      .describe('목표 지표가 상승해야 하는지 하락해야 하는지 방향'),
  }),
});

export type WeeklyReportContent = z.infer<typeof WeeklyReportSchema>;
