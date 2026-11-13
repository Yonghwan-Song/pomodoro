import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, and, gte, gt, lt, asc } from 'drizzle-orm';
import { generateText } from 'ai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { DrizzleDb, PG_DB_BY_DRIZZLE } from 'src/postgresql/pg-provider';
import * as schema from 'src/postgresql/schema';
import {
  WeeklyAiReportResponse,
  ProcessReportResult,
  PomodoroReportResult,
} from './legacy/dto/weekly-report-response.dto';
import { ProcessWeeklyReportDataset } from './legacy/dto/process-weekly-report-dataset.dto';
import {
  buildReportInput,
  attachEda,
  buildEdaReportInput,
  WeeklyReportInput,
  DAY,
  RawSession,
} from './report-dataset';
import { legacyDataset } from './legacy/report-compatibility';
import {
  EXPERIMENT_PROMPTS,
  EXPERIMENT_VERSION,
  A_PROMPT_VERSION,
  B_PROMPT_VERSION,
  ExperimentRecord,
  ExperimentRecordSchema,
  writeExperimentReport,
  FREE_REPORT_SYSTEM_PROMPT,
} from './report-experiment';
import { partitionInput } from './legacy/report-insights';
import { createHash, randomUUID, randomInt } from 'node:crypto';
import { z } from 'zod';

// pomodoros 전용 데이터셋 타입
export interface PomodoroWeeklyDataset {
  summary: {
    totalSessions: number;
    totalMinutes: number;
    totalHours: number;
  };
  dailyTotals: Record<string, number>;
  categoryTotals: Record<string, { minutes: number; count: number }>;
  timeSlotSummary: {
    earlyMorning: { minutes: number; count: number };
    morning: { minutes: number; count: number };
    afternoon: { minutes: number; count: number };
    evening: { minutes: number; count: number };
    night: { minutes: number; count: number };
  };
  sessions: {
    date: string;
    duration: number;
    category: string;
  }[];
}

@Injectable()
export class AiReportService {
  private readonly googleProvider: ReturnType<typeof createGoogleGenerativeAI>;
  private readonly modelName: string;
  private readonly promptVersion = A_PROMPT_VERSION;

  /**
   * ============================================================================
   * 🧪 주간 과정 기반 A/B 비교 리포트 생성 (createWeeklyExperiment)
   * ============================================================================
   *
   * [목적 및 수명 주기]
   * 사용자의 7일간의 집중 세션 데이터를 바탕으로:
   * 1) Gemini LLM을 통해 두 가지 관점의 리포트를 동시에 생성:
   *    - Variant A: 기본 과정 서술형 리포트
   *    - Variant B: EDA 통계 렌즈 및 CoT 분석형 리포트
   * 2) 두 리포트와 전체 실험 메타데이터를 데이터베이스에 영구 저장.
   *
   * @param userEmail 인증된 사용자의 이메일
   * @param startDate 분석 시작일 (YYYY-MM-DD)
   * @param endDate 분석 종료일 (YYYY-MM-DD)
   * @returns 리포트, 프롬프트, 입력 데이터, LLM 호출 로그가 포함된 전체 실험 번들 (ExperimentRecord)
   */
  async createWeeklyExperiment(
    userEmail: string,
    startDate?: string,
    endDate?: string,
  ): Promise<ExperimentRecord> {
    //#region [Step 1] 조회 기간 유효성 검증 (정확히 7일이어야 함)
    const range = this.resolveRange(startDate, endDate);
    if (range.endTimestamp - range.startTimestamp !== 7 * DAY)
      throw new BadRequestException('A/B 비교 기간은 7일이어야 합니다.');
    //#endregion

    //#region [Step 2] 사용자 UUID 조회
    const user = await this.db.query.users.findFirst({
      where: eq(schema.users.userEmail, userEmail),
      columns: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    //#endregion

    //#region [Step 3] 분석 대상 주차 + 직전 4주간의 기준 주차 세션 원본 조회 (총 5주치)
    // - 직전 주차 데이터는 4주간의 과거 기준선(baseline) 및 변화 요인 트렌드 분석을 위해 함께 로드합니다.
    const rawSessionsCombined = await this.loadReportSessions(
      user.id,
      range.startTimestamp,
      range.endTimestamp,
    );
    //#endregion

    //#region [Step 4] Variant A 및 Variant B용 LLM 입력 데이터셋 구성
    // - a (Variant A): 표준 정규화 데이터셋 (단순 합계, 세션 타임라인 스토리라인, 카테고리)
    // - b (Variant B): EDA 통계 지표가 부착된 확장 데이터셋 (분위수, 집중 유지율, 요인 분해)
    const a = buildReportInput(
      rawSessionsCombined,
      range.startTimestamp,
      range.endTimestamp,
    );
    const b = attachEda(a, rawSessionsCombined);
    const id = randomUUID(); // 이번 실험 실행의 고유 식별자 (UUID)

    // 각 변형(Variant)의 상태 초기화 및 입력 페이로드의 SHA-256 해시를 계산하는 헬퍼 함수
    const variant = (input: unknown, promptVersion: string) => ({
      status: 'failed' as 'success' | 'failed',
      report: '',
      error: null as string | null,
      promptVersion,
      inputHash: createHash('sha256')
        .update(JSON.stringify(input))
        .digest('hex'),
    });
    //#endregion

    //#region [Step 5] 실험 레코드(Experiment Record) 기본 골격 초기화
    // - displayOrder: 블라인드 평가를 위해 ['A', 'B']와 ['B', 'A'] 순서를 무작위로 섞음
    // - temperature: 0.4 (자연스러운 서술을 유지하면서 환각을 억제하도록 조율된 값)
    const record: ExperimentRecord = {
      kind: 'weekly-ab-experiment',
      result: {
        id,
        version: EXPERIMENT_VERSION,
        createdAt: new Date().toISOString(),
        period: {
          startDateKst: a.period.startDateKst,
          endDateInclusiveKst: a.period.endDateInclusiveKst,
          timezone: a.period.timezone,
        },
        model: this.modelName,
        temperature: 0.4,
        sourceSnapshotHash: a.sourceSnapshot.hash,
        calculationVersion: a.calculationVersion,
        edaVersion: b.eda.version,
        displayOrder: randomInt(2) ? ['A', 'B'] : ['B', 'A'],
        saved: false,
        variants: {
          A: variant(a, this.promptVersion),
          B: variant(b, B_PROMPT_VERSION),
        },
      },
      inputs: { A: a, B: b },
      prompts: { ...EXPERIMENT_PROMPTS }, // Variant A와 Variant B의 시스템 프롬프트
      calls: { A: [], B: [] }, // Gemini API 호출 감사 로그 및 토큰 사용량 기록
    };
    //#endregion

    //#region [Step 6] Gemini LLM 동시 호출 (Variant A & B 병렬 Promise.all 처리)
    await Promise.all(
      (['A', 'B'] as const).map(async (key) => {
        const target = record.result.variants[key];
        try {
          // 선택한 기간에 뽀모도로 세션이 하나라도 있는지 확인
          target.report = a.current.sessions.some((s) => s.kind === 'pomo')
            ? await writeExperimentReport(
                record.inputs[key],
                record.calls[key],
                async (prompt) => {
                  // Vercel AI SDK generateText를 통해 Google Gemini 모델 호출
                  const result = await generateText({
                    model: this.googleProvider(this.modelName),
                    system: record.prompts[key], // 해당 변형의 페르소나 시스템 프롬프트
                    prompt, // 직렬화된 세션 스토리라인 프롬프트
                    temperature: record.result.temperature, // 0.4
                    abortSignal: AbortSignal.timeout(180000), // 3분 타임아웃
                  });
                  return { text: result.text, usage: result.usage };
                },
                key === 'B', // Variant B에만 CoT 포맷팅 적용
              )
            : '선택한 기간에 기록된 작업 세션이 없어 분석할 수 없습니다.';
          target.status = 'success';
        } catch (error) {
          // 실패 격리: 한쪽 변형이 실패하더라도 다른 쪽 리포트를 취소하지 않고 실험 근거로 부분 실패 상태를 보존
          console.error(`[AiReportService] Experiment ${key} failed`, error);
          target.error =
            '리포트 생성에 실패했습니다. 새 비교를 실행할 수 있습니다.';
        }
      }),
    );
    //#endregion

    //#region [Step 7] PostgreSQL weekly_report_snapshots 테이블에 스냅샷 영구 저장
    // - 기존 스냅샷 테이블을 재사용하기 위해 weekStart 컬럼에 'ab:<experimentId>' 키 형식 사용
    // - report (JSONB) 컬럼 내에 전체 record 객체를 영구 보관
    try {
      record.result.saved = true;
      await this.db
        .insert(schema.weeklyReportSnapshots)
        .values({
          userId: user.id,
          weekStart: `ab:${id}`,
          timezone: 'Asia/Seoul',
          metrics: a.current.overview,
          signals: [],
          report: record, // 전체 WeeklyExperiment 객체를 JSONB 컬럼에 저장
          promptVersion: EXPERIMENT_VERSION,
          model: this.modelName,
        })
        .onConflictDoNothing();
    } catch (error) {
      // DB 저장에 실패하더라도 메모리에 생성된 결과는 saved = false 상태로 정상 반환
      record.result.saved = false;
      console.error('[AiReportService] Experiment save failed', error);
    }
    //#endregion

    // [Step 8] 완성된 실험 번들을 프론트엔드로 반환
    return record;
  }

  async getWeeklyExperiment(
    userEmail: string,
    id: string,
  ): Promise<ExperimentRecord> {
    if (!z.string().uuid().safeParse(id).success)
      throw new BadRequestException('유효하지 않은 실험 ID입니다.');
    const user = await this.db.query.users.findFirst({
      where: eq(schema.users.userEmail, userEmail),
      columns: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const row = await this.db.query.weeklyReportSnapshots.findFirst({
      where: and(
        eq(schema.weeklyReportSnapshots.userId, user.id),
        eq(schema.weeklyReportSnapshots.weekStart, `ab:${id}`),
      ),
    });
    const parsed = ExperimentRecordSchema.safeParse(row?.report);
    if (!parsed.success || parsed.data.result.id !== id)
      throw new NotFoundException('실험 기록을 찾을 수 없습니다.');
    return parsed.data as ExperimentRecord;
  }

  constructor(
    @Inject(PG_DB_BY_DRIZZLE)
    private readonly db: DrizzleDb,
    private readonly configService: ConfigService,
  ) {
    const apiKey = this.configService.get<string>(
      'GOOGLE_GENERATIVE_AI_API_KEY',
    );
    this.modelName =
      this.configService.get<string>('GEMINI_MODEL') || 'gemini-3.5-flash-lite';

    this.googleProvider = createGoogleGenerativeAI({
      apiKey: apiKey || '',
    });
  }

  /**
   * 주간 포모도로 데이터를 과정 기반으로 분석하고,
   * 1) 스냅샷 캐시 확인 (있으면 즉시 반환)
   * 2) 없으면 LLM 자율 마크다운 리포트 생성 후 캐싱
   */
  async getWeeklyReport(
    userEmail: string,
    startDate?: string,
    endDate?: string,
  ): Promise<WeeklyAiReportResponse> {
    // 1. 유저 조회
    const user = await this.db.query.users.findFirst({
      where: eq(schema.users.userEmail, userEmail),
      columns: { id: true },
    });

    if (!user) {
      throw new NotFoundException(`User not found: ${userEmail}`);
    }

    const range = this.resolveRange(startDate, endDate);
    const { startTimestamp, endTimestamp } = range;
    const [input, pomoDataset] = await Promise.all([
      this.calculateReportInput(user.id, startTimestamp, endTimestamp),
      this.calculatePomodorosOnlyDataset(user.id, startTimestamp, endTimestamp),
    ]);
    const processDataset = legacyDataset(input);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ input, pomoDataset, model: this.modelName }))
      .digest('hex');
    // The existing text key can identify an exact input/range/version without a schema migration.
    const cacheKey = `${range.startDateStr}:${endTimestamp}:${this.promptVersion}:${fingerprint}`;
    const closedPeriod = endTimestamp <= Date.now();
    const snapshot = closedPeriod
      ? await this.db.query.weeklyReportSnapshots.findFirst({
          where: and(
            eq(schema.weeklyReportSnapshots.userId, user.id),
            eq(schema.weeklyReportSnapshots.weekStart, cacheKey),
          ),
        })
      : undefined;
    const cached = z
      .object({ processText: z.string().min(1), pomodoroText: z.string() })
      .safeParse(snapshot?.report);
    let processText: string;
    let pomodoroText: string;
    let success = false;
    let processSuccess = true,
      pomodoroSuccess = true;
    if (cached.success) {
      processText = cached.data.processText;
      pomodoroText = cached.data.pomodoroText;
    } else {
      const [processResult, pomoResult] = await Promise.all([
        input.current.sessions.some((s) => s.kind === 'pomo')
          ? this.generateProcessAnalysis(input)
          : Promise.resolve({
              text: '해당 기간에 기록된 작업 세션이 없습니다.',
              isSuccess: true,
            }),
        pomoDataset.sessions.length
          ? this.generateMarkdownReportFromPomodorosOnly(pomoDataset)
          : Promise.resolve({
              text: '해당 기간에 기록된 포모도로가 없습니다.',
              isSuccess: true,
            }),
      ]);
      processText = processResult.text;
      pomodoroText = pomoResult.text;
      processSuccess = processResult.isSuccess;
      pomodoroSuccess = pomoResult.isSuccess;
      success = processSuccess && pomodoroSuccess;
      // Cache only complete successes. Failed branches must be retryable.
      if (closedPeriod && success) {
        try {
          await this.db
            .insert(schema.weeklyReportSnapshots)
            .values({
              userId: user.id,
              weekStart: cacheKey,
              timezone: 'Asia/Seoul',
              metrics: input.current.overview,
              signals: [],
              report: { processText, pomodoroText },
              promptVersion: this.promptVersion,
              model: this.modelName,
            })
            .onConflictDoNothing();
        } catch (error) {
          console.error('[AiReportService] Snapshot save failed', error);
        }
      }
    }
    const processReport: ProcessReportResult = {
      summary: processDataset.summary,
      sessions: processDataset.sessions.map((s) => ({
        time: `${s.date} ${s.time}`,
        duration: s.focusMinutes,
        category: s.categories.join(', ') || 'Uncategorized',
      })),
      report: processText,
    };
    const pomodoroReport: PomodoroReportResult = {
      summary: {
        ...pomoDataset.summary,
        dailyTotals: pomoDataset.dailyTotals,
        categoryTotals: Object.fromEntries(
          Object.entries(pomoDataset.categoryTotals).map(([name, stat]) => [
            name,
            stat.minutes,
          ]),
        ),
      },
      sessions: pomoDataset.sessions.map((s) => ({
        time: s.date,
        duration: s.duration,
        category: s.category,
      })),
      report: pomodoroText,
    };
    return {
      userEmail,
      timeRange: { startTimestamp, endTimestamp },
      summary: processReport.summary,
      sessions: processReport.sessions,
      report: processReport.report,
      processReport,
      pomodoroReport,
      dataset: input,
      generationStatus: { process: processSuccess, pomodoro: pomodoroSuccess },
    };
  }

  private resolveRange(startDate?: string, endDate?: string) {
    if (Boolean(startDate) !== Boolean(endDate))
      throw new BadRequestException('startDate와 endDate를 함께 입력하세요.');

    if (!startDate && !endDate) return this.getLastWeekKstRange();

    const parse = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        throw new BadRequestException('날짜 형식은 YYYY-MM-DD입니다.');
      const timestamp = Date.parse(`${value}T00:00:00+09:00`);
      if (
        !Number.isFinite(timestamp) ||
        new Date(timestamp + 9 * 3600000).toISOString().slice(0, 10) !== value
      )
        throw new BadRequestException('유효하지 않은 날짜입니다.');
      return timestamp;
    };

    const startTimestamp = parse(startDate!),
      endTimestamp = parse(endDate!) + DAY;
    if (
      endTimestamp <= startTimestamp ||
      endTimestamp - startTimestamp > 31 * DAY
    )
      throw new BadRequestException('조회 기간은 1~31일이어야 합니다.');
    return { startTimestamp, endTimestamp, startDateStr: startDate! };
  }

  async calculateReportInput(
    userId: string,
    startTimestamp: number,
    endTimestamp: number,
  ): Promise<WeeklyReportInput> {
    return buildReportInput(
      await this.loadReportSessions(userId, startTimestamp, endTimestamp),
      startTimestamp,
      endTimestamp,
    );
  }

  /** B-only preparation; no LLM call or cache write. */
  // WARNING: A/B 방식 비교하고있는 지금은 (단독)사용되고 있지는 않는 것 같음. Build
  async calculateEdaReportInput(
    userId: string,
    startTimestamp: number,
    endTimestamp: number,
  ) {
    return buildEdaReportInput(
      await this.loadReportSessions(userId, startTimestamp, endTimestamp),
      startTimestamp,
      endTimestamp,
    );
  }

  private async loadReportSessions(
    userId: string,
    startTimestamp: number,
    endTimestamp: number,
  ): Promise<RawSession[]> {
    return this.db.query.timerSessions.findMany({
      where: and(
        eq(schema.timerSessions.userId, userId),
        lt(schema.timerSessions.startTime, endTimestamp),
        gt(schema.timerSessions.endTime, startTimestamp - 35 * DAY), // 5주 전
      ),
      with: {
        segments: { orderBy: [asc(schema.sessionSegments.sequenceOrder)] },
      },
      orderBy: [asc(schema.timerSessions.startTime)],
    });
  }

  async calculateProcessWeeklyDataset(
    userId: string,
    startTimestamp: number,
    endTimestamp: number,
  ): Promise<ProcessWeeklyReportDataset> {
    return legacyDataset(
      await this.calculateReportInput(userId, startTimestamp, endTimestamp),
    );
  }

  private async generateProcessAnalysis(
    input: WeeklyReportInput,
  ): Promise<{ text: string; isSuccess: boolean }> {
    try {
      const analyze = async (data: unknown, context = '') => {
        const { text } = await generateText({
          model: this.googleProvider(this.modelName),
          system: FREE_REPORT_SYSTEM_PROMPT,
          prompt: `${context}\n${JSON.stringify(data)}`,
          temperature: 0.4,
        });
        if (!text.trim()) throw new Error('Empty process report');
        return text;
      };
      const chunks = partitionInput(input);
      let text: string;
      if (chunks.length === 1 && chunks[0] === input)
        text = await analyze(input);
      else {
        const observations: string[] = [];
        for (const chunk of chunks)
          observations.push(
            await analyze(
              chunk,
              '전체 기록의 일부입니다. 날짜와 작업명을 포함해 관찰을 작성하세요. 잘린 타임라인으로 전체 에피소드 길이나 빈도를 재계산하지 마세요.',
            ),
          );
        text = await analyze(
          {
            ...input,
            current: { ...input.current, sessions: [] },
            observations,
          },
          '부분 분석은 후보 관찰입니다. 전체 집계 및 과거 비교와 대조해 하나의 완결된 주간 리포트로 작성하세요.',
        );
      }
      return { text, isSuccess: true };
    } catch (error) {
      console.error('[AiReportService] Process analysis failed', error);
      return {
        text: `${input.current.overview.recordedFocusSeconds / 60}분의 작업 진행 시간이 기록되었습니다. AI 분석 생성에 실패했습니다.`,
        isSuccess: false,
      };
    }
  }

  //#region Pomodoro only
  // ===========================================================================
  // 🆕 [새로운 함수 1]: pomodoros 테이블만 단독 조회하는 집계 함수
  // ===========================================================================
  async calculatePomodorosOnlyDataset(
    userId: string,
    startTimestamp: number,
    endTimestamp: number,
  ): Promise<PomodoroWeeklyDataset> {
    const pomos = await this.db.query.pomodoros.findMany({
      where: and(
        eq(schema.pomodoros.userId, userId),
        gte(schema.pomodoros.startTime, startTimestamp),
        lt(schema.pomodoros.startTime, endTimestamp),
      ),
      with: {
        category: true,
      },
      orderBy: [asc(schema.pomodoros.startTime)],
    });

    let totalMinutes = 0;
    const dailyTotals: Record<string, number> = Object.create(null);
    const categoryTotals: Record<string, { minutes: number; count: number }> =
      Object.create(null);
    const timeSlotSummary = {
      earlyMorning: { minutes: 0, count: 0 },
      morning: { minutes: 0, count: 0 },
      afternoon: { minutes: 0, count: 0 },
      evening: { minutes: 0, count: 0 },
      night: { minutes: 0, count: 0 },
    };

    for (const p of pomos) {
      totalMinutes += p.duration;

      // dailyTotals 집계
      if (p.date) {
        dailyTotals[p.date] = (dailyTotals[p.date] || 0) + p.duration;
      }

      const catName = p.category?.name || 'Uncategorized';
      if (!categoryTotals[catName]) {
        categoryTotals[catName] = { minutes: 0, count: 0 };
      }
      categoryTotals[catName].minutes += p.duration;
      categoryTotals[catName].count += 1;

      const kstHour = (new Date(Number(p.startTime)).getUTCHours() + 9) % 24;
      let slot: keyof typeof timeSlotSummary = 'afternoon';
      if (kstHour >= 5 && kstHour < 9) slot = 'earlyMorning';
      else if (kstHour >= 9 && kstHour < 12) slot = 'morning';
      else if (kstHour >= 12 && kstHour < 18) slot = 'afternoon';
      else if (kstHour >= 18 && kstHour < 22) slot = 'evening';
      else slot = 'night';

      timeSlotSummary[slot].minutes += p.duration;
      timeSlotSummary[slot].count += 1;
    }

    return {
      summary: {
        totalSessions: pomos.length,
        totalMinutes,
        totalHours: Number((totalMinutes / 60).toFixed(1)),
      },
      dailyTotals,
      categoryTotals,
      timeSlotSummary,
      sessions: pomos.map((p) => ({
        date: p.date,
        duration: p.duration,
        category: p.category?.name || 'Uncategorized',
      })),
    };
  }

  // ===========================================================================
  // 🆕 [새로운 함수 2]: pomodoros 전용 데이터셋으로 LLM 마크다운 리포트 생성
  // ===========================================================================
  private async generateMarkdownReportFromPomodorosOnly(
    dataset: PomodoroWeeklyDataset,
  ): Promise<{ text: string; isSuccess: boolean }> {
    const systemPrompt = `
당신은 주간 집중 데이터를 분석하는 분석관입니다.
제공된 포모도로 집중 통계 데이터셋(총 집중 시간, 세션 수, 일별/시간대별/카테고리별 통계)을 면밀히 분석하여, 당신이 가장 적절하다고 생각하는 구성과 흐름으로 자유롭게 주간 분석 리포트(마크다운 형식)를 작성하세요.

[원칙]
- 사전에 고정된 목차나 섹션 템플릿은 없습니다. 데이터를 보고 가장 유의미한 패턴, 수치, 시사점을 자유롭게 도출하여 마크다운으로 구성하세요.
- 감정적인 과장, 치어리딩, 자기계발서식 훈계는 피하고 담백한 어조를 유지하세요.
- 데이터셋에 들어있는 구체적인 숫자와 비율을 충실히 활용하세요.
`.trim();

    const prompt = `
[주간 집중 데이터셋 (pomodoros 기준)]
- 총 포모도로 세션 수: ${dataset.summary.totalSessions}회
- 총 순수 집중 시간: ${dataset.summary.totalMinutes}분 (${dataset.summary.totalHours}시간)

[일별 집중 통계]
${JSON.stringify(dataset.dailyTotals, null, 2)}

[시간대별 집중 통계]
${JSON.stringify(dataset.timeSlotSummary, null, 2)}

[카테고리별 집중 통계]
${JSON.stringify(dataset.categoryTotals, null, 2)}

위 데이터를 바탕으로 당신이 판단하기에 가장 유의미하고 정돈된 형태의 마크다운 주간 리포트를 자유롭게 작성해 주세요.
`.trim();

    try {
      const { text } = await generateText({
        model: this.googleProvider(this.modelName),
        system: systemPrompt,
        prompt,
        temperature: 0.4,
      });

      return { text, isSuccess: true };
    } catch (error) {
      console.error(
        '[AiReportService.generateMarkdownReportFromPomodorosOnly] Error:',
        error,
      );
      return {
        text: `총 ${dataset.summary.totalSessions}회의 세션 동안 ${dataset.summary.totalMinutes}분의 집중을 기록하였습니다.`,
        isSuccess: false,
      };
    }
  }
  //#endregion

  /**
   * KST(한국 표준시) 기준 "지난주 월요일 00:00:00" ~ "일요일 24:00:00" 타임스탬프 계산
   */
  private getLastWeekKstRange() {
    const now = new Date();
    const kstNow = new Date(now.getTime() + 9 * 60 * 60 * 1000);

    const day = kstNow.getUTCDay();
    const diffToLastMonday = (day === 0 ? 6 : day - 1) + 7;

    const lastMondayYear = kstNow.getUTCFullYear();
    const lastMondayMonth = kstNow.getUTCMonth();
    const lastMondayDate = kstNow.getUTCDate() - diffToLastMonday;

    const startKst = new Date(
      Date.UTC(lastMondayYear, lastMondayMonth, lastMondayDate, 0, 0, 0, 0),
    );

    const startTimestamp = startKst.getTime() - 9 * 60 * 60 * 1000;
    const endTimestamp = startTimestamp + 7 * 24 * 60 * 60 * 1000;
    const startDateStr = startKst.toISOString().slice(0, 10);

    return { startTimestamp, endTimestamp, startDateStr };
  }
}
