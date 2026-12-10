/**
 * [Role / Layer]
 * - Stage 4 (`report-generation/`) entry point.
 * - Converts a Stage 3 `WeeklyReportPayload` into a coaching Markdown report (`WeeklyAiReportResult`)
 *   via Vercel AI SDK `generateText`, with automatic fallback-model switching and a final
 *   quantitative-only fallback (`status: 'failed_llm'`) so API callers still receive exact charts.
 *
 * [Call Flow & Execution Hierarchy]
 * AiReportService.getWeeklyReport()  (ai-report.service.ts)
 *   └─▶ generateWeeklyReport({ model, modelName, fallbackModel?, fallbackModelName?, payload, temperature? })
 *         ├─ payload.hasData === false → skip LLM, return NO_DATA_REPORT_MARKDOWN (`skipped_no_data`)
 *         └─ payload.hasData === true
 *              ├─▶ buildModelCandidates(...) [primary → optional fallbackModel]
 *              ├─▶ for each candidate: generateText(...) → embed both deterministic ASCII charts
 *              │     └─ success → return { status: 'generated', markdown, modelName, errorMessage: null }
 *              └─▶ all candidates failed → buildFallbackQuantitativeMarkdown(payload)
 *                    └─ return { status: 'failed_llm', markdown, modelName: null, errorMessage }
 */
import { generateText, type LanguageModel } from 'ai';
import * as distractionChart from './distraction-chart';
import * as focusRunChart from './focus-run-chart';
import * as weeklyReportPrompt from './weekly-report-prompt';
import type {
  GenerateWeeklyReportParams,
  WeeklyAiReportResult,
} from './types';
import type { WeeklyReportPayload } from '../report-formatting/types';

/** 주간 리포트 문장 생성 기본 temperature (사실 기반 + 자연스러운 문장 균형) */
export const DEFAULT_WEEKLY_REPORT_TEMPERATURE = 0.3;

/** 주간 pomo 세션이 0건(`hasData === false`)일 때 LLM 호출 없이 반환하는 고정 안내 마크다운 */
export const NO_DATA_REPORT_MARKDOWN = [
  '## 이번 주 집중 기록이 아직 없습니다',
  '',
  '선택한 기간에 기록된 뽀모도로 집중 세션이 없어 주간 분석 리포트를 생성하지 않았습니다.',
  '집중 세션이 1건 이상 쌓이면 리듬 진단, 방해 요인 분석, 다음 주 목표 집중시간 제안을 받아보실 수 있습니다.',
].join('\n');

interface ModelCandidate {
  model: LanguageModel;
  modelName: string;
}

/**
 * 3단계 `WeeklyReportPayload`를 받아 4단계 최종 주간 AI 마크다운 리포트(`WeeklyAiReportResult`)를 생성한다.
 * - `payload.hasData === false`이면 LLM을 호출하지 않고 `status: 'skipped_no_data'`를 반환한다.
 * - 주 모델 실패 시 `fallbackModel`이 주입되어 있으면 보조 모델로 자동 전환한다.
 * - 모든 모델이 실패해도 예외로 요청을 중단하지 않고 `status: 'failed_llm'`과 정량 차트 마크다운을 반환한다.
 */
export async function generateWeeklyReport({
  model,
  modelName,
  fallbackModel,
  fallbackModelName,
  payload,
  temperature,
}: GenerateWeeklyReportParams): Promise<WeeklyAiReportResult> {
  if (!payload.hasData) {
    const skippedResult: WeeklyAiReportResult = {
      status: 'skipped_no_data',
      markdown: NO_DATA_REPORT_MARKDOWN,
      modelName: null,
      errorMessage: null,
    };
    return skippedResult;
  }

  const system: string = weeklyReportPrompt.buildWeeklyReportSystemPrompt();
  const prompt: string =
    weeklyReportPrompt.buildWeeklyReportUserPrompt(payload);
  const resolvedTemperature: number =
    temperature ?? DEFAULT_WEEKLY_REPORT_TEMPERATURE;

  const candidates: ModelCandidate[] = buildModelCandidates({
    model,
    modelName,
    fallbackModel,
    fallbackModelName,
  });

  const distractionChartMarkdown: string | null =
    distractionChart.buildDistractionChartMarkdown({
      pause: payload.pause,
      completion: payload.completion,
    });
  const focusRunChartMarkdown: string | null =
    focusRunChart.buildFocusRunDistributionChartMarkdown(payload.focusRun);

  const attemptErrors: string[] = [];

  for (const candidate of candidates) {
    try {
      const result = await generateText({
        model: candidate.model,
        system,
        prompt,
        temperature: resolvedTemperature,
      });

      const rawMarkdown: string = result.text.trim();
      if (rawMarkdown.length === 0) {
        throw new Error(
          'Weekly AI report generation returned empty markdown text.',
        );
      }

      const markdownWithDistractionChart: string =
        distractionChart.embedDistractionChart({
          markdown: rawMarkdown,
          chartMarkdown: distractionChartMarkdown,
        });
      const markdown: string = focusRunChart.embedFocusRunDistributionChart({
        markdown: markdownWithDistractionChart,
        chartMarkdown: focusRunChartMarkdown,
      });

      const generatedResult: WeeklyAiReportResult = {
        status: 'generated',
        markdown,
        modelName: candidate.modelName,
        errorMessage: null,
      };
      return generatedResult;
    } catch (error: unknown) {
      attemptErrors.push(`[${candidate.modelName}] ${formatErrorMessage(error)}`);
    }
  }

  const fallbackMarkdown: string = buildFallbackQuantitativeMarkdown({
    payload,
    distractionChartMarkdown,
    focusRunChartMarkdown,
  });

  const failedResult: WeeklyAiReportResult = {
    status: 'failed_llm',
    markdown: fallbackMarkdown,
    modelName: null,
    errorMessage:
      attemptErrors.length > 0
        ? attemptErrors.join(' | ')
        : 'Unknown weekly report generation error',
  };
  return failedResult;
}

/** 주 모델 + 선택적 보조 모델(이름 중복 제외) 후보 목록을 순서대로 조립한다. */
function buildModelCandidates({
  model,
  modelName,
  fallbackModel,
  fallbackModelName,
}: {
  model: LanguageModel;
  modelName: string;
  fallbackModel?: LanguageModel;
  fallbackModelName?: string;
}): ModelCandidate[] {
  const candidates: ModelCandidate[] = [{ model, modelName }];

  if (
    fallbackModel !== undefined &&
    fallbackModelName !== undefined &&
    fallbackModelName.trim().length > 0 &&
    fallbackModelName.trim() !== modelName.trim()
  ) {
    candidates.push({
      model: fallbackModel,
      modelName: fallbackModelName.trim(),
    });
  }

  return candidates;
}

/**
 * 모든 LLM 후보가 실패했을 때 1~3단계 정량 차트를 보존해 내려주는 폴백 마크다운을 생성한다.
 */
function buildFallbackQuantitativeMarkdown({
  payload,
  distractionChartMarkdown,
  focusRunChartMarkdown,
}: {
  payload: WeeklyReportPayload;
  distractionChartMarkdown: string | null;
  focusRunChartMarkdown: string | null;
}): string {
  const sections: string[] = [
    `# [정량 요약] ${payload.period.startDate} ~ ${payload.period.endDate} 주간 집중 데이터`,
    '',
    '> AI 코칭 서버가 일시적으로 혼잡하여 서술형 브리핑을 생성하지 못했습니다. 아래 정량 지표와 분포 차트는 100% 정상 계산되었으며, 잠시 후 다시 생성해 보세요.',
  ];

  if (distractionChartMarkdown !== null) {
    sections.push('', '### 2. 실질 방해 요인 분포', '', distractionChartMarkdown);
  }

  if (focusRunChartMarkdown !== null) {
    sections.push(
      '',
      '### 3. 무중단 집중 구간(Focus Run) 분포',
      '',
      focusRunChartMarkdown,
    );
  }

  return sections.join('\n').trim();
}

/** 알 수 없는 예외 객체를 로깅/진단용 단일 문자열 메시지로 정규화한다. */
function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return 'Unknown weekly report generation error';
}
