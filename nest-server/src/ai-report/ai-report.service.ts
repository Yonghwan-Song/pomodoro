/**
 * [Role / Layer]
 * - NestJS application service orchestrating the weekly AI report pipeline and DB snapshot caching.
 * - Enforces completed-week range validation, resolves cache hits/misses against `weekly_report_snapshots`,
 *   executes Stages 0-4 on cache miss or explicit `refresh=true`, and applies the 3-way cacheability guard
 *   before upserting snapshots.
 *
 * [Call Flow]
 * AiReportController
 *   ├─▶ getWeeklyReportSnapshot({ userEmail, startDate?, endDate? })
 *   │     ├─▶ findUserIdOrThrow(userEmail)
 *   │     ├─▶ resolveRange(startDate, endDate) [blocks in-progress/future weeks]
 *   │     └─▶ findWeeklyReportSnapshot(...) → { snapshot: WeeklyReportResponse | null }
 *   └─▶ getWeeklyReport({ userEmail, startDate?, endDate?, refresh? })
 *         ├─▶ findUserIdOrThrow(userEmail) & resolveRange(startDate, endDate)
 *         ├─ !refresh → findWeeklyReportSnapshot(...) → [hit] return cached WeeklyReportResponse
 *         └─ [miss or refresh]
 *              ├─▶ timerSessions.findMany(...)
 *              ├─▶ buildWeeklyReportPayload(...)    [Stages 1-3]
 *              ├─▶ generateWeeklyReport(...)        [Stage 4]
 *              └─▶ persistSnapshotIfCacheable(...)  [3-way guard → upsertWeeklyReportSnapshot]
 */
import {
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, and, gt, lt, asc } from 'drizzle-orm';
import { createGoogle, GoogleLanguageModelOptions } from '@ai-sdk/google';
import { defaultSettingsMiddleware, wrapLanguageModel } from 'ai';
import { DrizzleDb, PG_DB_BY_DRIZZLE } from 'src/postgresql/pg-provider';
import * as schema from 'src/postgresql/schema';
import {
  createGeminiReasonClassifier,
  type ReasonClassificationExecutor,
} from './reason-categorization';
import { DbTimerSession } from './report-payload.types';
import {
  buildWeeklyReportPayload,
  type WeeklyReportPayload,
} from './report-formatting';
import {
  generateWeeklyReport,
  type WeeklyAiReportResult,
  type WeeklyReportCacheMetadata,
  type WeeklyReportResponse,
  type WeeklyReportSnapshotLookupResponse,
} from './report-generation';
import {
  WEEKLY_REPORT_PROMPT_VERSION,
  findWeeklyReportSnapshot,
  isWeeklyReportCacheable,
  upsertWeeklyReportSnapshot,
} from './report-snapshot';

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DEFAULT_REPORT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_FALLBACK_GEMINI_MODEL = 'gemini-3.1-flash-lite';

interface KstDateRange {
  startTimestamp: number; // inclusive epoch ms
  endTimestamp: number; // exclusive epoch ms
  startDate: string; // inclusive KST YYYY-MM-DD
  endDate: string; // inclusive KST YYYY-MM-DD
}

export interface GetWeeklyReportSnapshotParams {
  userEmail: string;
  startDate?: string;
  endDate?: string;
}

export interface GetWeeklyReportParams {
  userEmail: string;
  startDate?: string;
  endDate?: string;
  refresh?: boolean;
}

@Injectable()
export class AiReportService {
  private readonly logger = new Logger(AiReportService.name);
  private readonly googleProvider: ReturnType<typeof createGoogle>;
  private readonly modelName: string;
  private readonly model: ReturnType<typeof wrapLanguageModel>;
  private readonly fallbackModelName: string | undefined;
  private readonly fallbackModel: ReturnType<typeof wrapLanguageModel> | undefined;
  private readonly reasonClassifierExecutor: ReasonClassificationExecutor;

  constructor(
    @Inject(PG_DB_BY_DRIZZLE)
    private readonly db: DrizzleDb,
    private readonly configService: ConfigService,
  ) {
    const apiKey: string =
      this.configService.get<string>('GOOGLE_GENERATIVE_AI_API_KEY') || '';
    if (apiKey.length === 0) {
      this.logger.warn(
        'GOOGLE_GENERATIVE_AI_API_KEY is missing; LLM reason categorization will fall back to raw reasons.',
      );
    }
    this.modelName =
      this.configService.get<string>('GEMINI_MODEL') ||
      DEFAULT_REPORT_GEMINI_MODEL;

    this.googleProvider = createGoogle({
      apiKey,
    });

    this.model = this.createWrappedReportModel(this.modelName);

    const configuredFallbackModel: string =
      this.configService.get<string>('GEMINI_FALLBACK_MODEL')?.trim() ||
      DEFAULT_FALLBACK_GEMINI_MODEL;
    if (
      configuredFallbackModel.length > 0 &&
      configuredFallbackModel !== this.modelName
    ) {
      this.fallbackModelName = configuredFallbackModel;
      this.fallbackModel = this.createWrappedReportModel(
        configuredFallbackModel,
      );
    }

    this.reasonClassifierExecutor = createGeminiReasonClassifier({
      apiKey,
    });
  }

  /**
   * 캐시 전용 조회 (`GET /ai-report/weekly/snapshot`):
   * - LLM이나 `timer_sessions`를 전혀 호출하지 않고 `weekly_report_snapshots`만 단건 조회한다.
   * - 저장된 정상 스냅샷이 없으면 `{ snapshot: null }`을 반환한다.
   */
  async getWeeklyReportSnapshot({
    userEmail,
    startDate,
    endDate,
  }: GetWeeklyReportSnapshotParams): Promise<WeeklyReportSnapshotLookupResponse> {
    const userId: string = await this.findUserIdOrThrow(userEmail);
    const resolvedRange: KstDateRange = this.resolveRange(startDate, endDate);

    const snapshot: WeeklyReportResponse | null =
      await findWeeklyReportSnapshot({
        db: this.db,
        userId,
        startDate: resolvedRange.startDate,
        endDate: resolvedRange.endDate,
      });

    return { snapshot };
  }

  /**
   * 0단계 DB 조회 → 1단계 통계 분석(session-analysis) → 2단계 사유 카테고리화(reason-categorization)
   * → 3단계 단위 포맷팅(weekly-report-formatter) → 4단계 최종 AI 마크다운 리포트 생성(report-generation)을 거쳐
   * 주간 리포트 정량 페이로드와 AI 리포트 결과를 함께 반환한다.
   * - `refresh`가 `false`(기본값)이면 `weekly_report_snapshots` 캐시를 먼저 조회해 히트 시 LLM 호출 없이 반환한다.
   * - `refresh`가 `true`이면 새로 생성한 뒤 3중 가드 통과 시 기존 스냅샷을 `onConflictDoUpdate`로 갱신한다.
   */
  async getWeeklyReport({
    userEmail,
    startDate,
    endDate,
    refresh = false,
  }: GetWeeklyReportParams): Promise<WeeklyReportResponse> {
    const userId: string = await this.findUserIdOrThrow(userEmail);
    const resolvedRange: KstDateRange = this.resolveRange(startDate, endDate);

    if (!refresh) {
      const cachedSnapshot: WeeklyReportResponse | null =
        await findWeeklyReportSnapshot({
          db: this.db,
          userId,
          startDate: resolvedRange.startDate,
          endDate: resolvedRange.endDate,
        });
      if (cachedSnapshot !== null) {
        return cachedSnapshot;
      }
    }

    // Drizzle ORM의 Relational Queries
    const sessions: DbTimerSession[] =
      await this.db.query.timerSessions.findMany({
        where: and(
          eq(schema.timerSessions.userId, userId),
          eq(schema.timerSessions.kind, 'pomo'),
          lt(schema.timerSessions.startTime, resolvedRange.endTimestamp),
          gt(schema.timerSessions.endTime, resolvedRange.startTimestamp),
        ),
        with: {
          segments: { orderBy: [asc(schema.sessionSegments.sequenceOrder)] },
        },
        orderBy: [asc(schema.timerSessions.startTime)],
      });

    const payload: WeeklyReportPayload = await buildWeeklyReportPayload({
      startDate: resolvedRange.startDate,
      endDate: resolvedRange.endDate,
      range: {
        startMs: resolvedRange.startTimestamp,
        endMs: resolvedRange.endTimestamp,
      },
      sessions,
      reasonClassifierExecutor: this.reasonClassifierExecutor,
    });

    const report: WeeklyAiReportResult = await generateWeeklyReport({
      model: this.model,
      modelName: this.modelName,
      fallbackModel: this.fallbackModel,
      fallbackModelName: this.fallbackModelName,
      payload,
    });

    if (report.status === 'failed_llm') {
      this.logger.warn(
        `Weekly AI report LLM generation failed; returning quantitative fallback (${report.errorMessage ?? 'unknown error'}).`,
      );
    }

    const cache: WeeklyReportCacheMetadata =
      await this.persistSnapshotIfCacheable({
        userId,
        startDate: resolvedRange.startDate,
        endDate: resolvedRange.endDate,
        payload,
        report,
      });

    const response: WeeklyReportResponse = { payload, report, cache };
    return response;
  }

  /** 주간 리포트 생성용 Gemini 모델을 공통 thinking 설정으로 감싸 반환한다. */
  private createWrappedReportModel(
    modelName: string,
  ): ReturnType<typeof wrapLanguageModel> {
    return wrapLanguageModel({
      model: this.googleProvider(modelName),
      middleware: defaultSettingsMiddleware({
        settings: {
          providerOptions: {
            google: {
              thinkingConfig: {
                thinkingLevel: 'high',
              },
            } satisfies GoogleLanguageModelOptions,
          },
        },
      }),
    });
  }

  /** 인증 이메일로 `users.id`를 조회하고, 없으면 `NotFoundException`을 던진다. */
  private async findUserIdOrThrow(userEmail: string): Promise<string> {
    const user = await this.db.query.users.findFirst({
      where: eq(schema.users.userEmail, userEmail),
      columns: { id: true },
    });

    if (!user) {
      throw new NotFoundException(`User not found: ${userEmail}`);
    }

    return user.id;
  }

  /**
   * 3중 가드(`isWeeklyReportCacheable`)를 통과한 정상 결과만 DB 스냅샷으로 저장하고
   * 응답용 `WeeklyReportCacheMetadata`를 조립한다.
   * - DB 저장 중 예외가 발생해도 생성된 리포트 응답은 유실하지 않고 경고 로그 후 반환한다.
   */
  private async persistSnapshotIfCacheable({
    userId,
    startDate,
    endDate,
    payload,
    report,
  }: {
    userId: string;
    startDate: string;
    endDate: string;
    payload: WeeklyReportPayload;
    report: WeeklyAiReportResult;
  }): Promise<WeeklyReportCacheMetadata> {
    if (!isWeeklyReportCacheable({ payload, report })) {
      return {
        hit: false,
        saved: false,
        cachedAt: null,
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
      };
    }

    try {
      const savedAt: Date = await upsertWeeklyReportSnapshot({
        db: this.db,
        userId,
        startDate,
        endDate,
        payload,
        report,
        defaultModelName: this.modelName,
      });

      return {
        hit: false,
        saved: true,
        cachedAt: savedAt.toISOString(),
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
      };
    } catch (error: unknown) {
      const errorMessage: string =
        error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to persist weekly report snapshot (${startDate}..${endDate}); returning generated report without caching: ${errorMessage}`,
      );

      return {
        hit: false,
        saved: false,
        cachedAt: null,
        promptVersion: WEEKLY_REPORT_PROMPT_VERSION,
      };
    }
  }

  // getWeeklyReport()에서 사용된다.
  private resolveRange(startDate?: string, endDate?: string): KstDateRange {
    const hasStartDate: boolean = startDate !== undefined;
    const hasEndDate: boolean = endDate !== undefined;
    if (hasStartDate !== hasEndDate)
      throw new BadRequestException('startDate와 endDate를 함께 입력하세요.');

    // NOTE: undefined로 올 수 있음. optional이라.. 그래서 그런 경우는 그냥 자동으로 저번주 데이터를 대상으로 하게 하는 것임.
    if (!hasStartDate && !hasEndDate) return this.getLastWeekKstRange();

    const parse = (value: string): number => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        throw new BadRequestException('날짜 형식은 YYYY-MM-DD입니다.');
      const timestamp = Date.parse(`${value}T00:00:00+09:00`);
      if (
        !Number.isFinite(timestamp) ||
        new Date(timestamp + KST_OFFSET_MS).toISOString().slice(0, 10) !== value
      )
        throw new BadRequestException('유효하지 않은 날짜입니다.');
      return timestamp;
    };

    const startTimestamp = parse(startDate!),
      endTimestamp = parse(endDate!) + DAY_MS;
    if (
      endTimestamp <= startTimestamp ||
      endTimestamp - startTimestamp > 31 * DAY_MS
    )
      throw new BadRequestException('조회 기간은 1~31일이어야 합니다.');

    if (endTimestamp > Date.now()) {
      throw new BadRequestException(
        '완료된 과거 주차만 분석할 수 있습니다. 진행 중인 주는 종료 후 조회해 주세요.',
      );
    }

    return {
      startTimestamp,
      endTimestamp,
      startDate: startDate!,
      endDate: endDate!,
    };
  }

  /**
   * KST(한국 표준시) 기준 "지난주 월요일 00:00:00" ~ "일요일 24:00:00" 타임스탬프 계산
   * resolveRange()에서 사용된다.
   */
  private getLastWeekKstRange(): KstDateRange {
    const now = new Date();
    const kstNow = new Date(now.getTime() + KST_OFFSET_MS);

    const day = kstNow.getUTCDay();
    const diffToLastMonday = (day === 0 ? 6 : day - 1) + 7;

    const lastMondayYear = kstNow.getUTCFullYear();
    const lastMondayMonth = kstNow.getUTCMonth();
    const lastMondayDate = kstNow.getUTCDate() - diffToLastMonday;

    const startKst = new Date(
      Date.UTC(lastMondayYear, lastMondayMonth, lastMondayDate, 0, 0, 0, 0),
    );
    const endKstInclusive = new Date(startKst.getTime() + 6 * DAY_MS);

    const startTimestamp = startKst.getTime() - KST_OFFSET_MS;
    const endTimestamp = startTimestamp + 7 * DAY_MS;
    const startDate = startKst.toISOString().slice(0, 10);
    const endDate = endKstInclusive.toISOString().slice(0, 10);

    return { startTimestamp, endTimestamp, startDate, endDate };
  }
}
