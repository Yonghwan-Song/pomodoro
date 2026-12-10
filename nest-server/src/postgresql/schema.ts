import {
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
  uuid,
  doublePrecision,
  bigint,
  unique,
  AnyPgColumn,
  check,
  index,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { Task } from '@doist/todoist-sdk';

export interface GoalItem {
  minimum: number;
  ideal: number;
}

export interface Goals {
  weeklyGoal: GoalItem;
  dailyGoals: GoalItem[];
}

export interface PauseRecord {
  start: number;
  end?: number;
  reason?: string | null;
}

export interface TimersStates {
  duration: number;
  pause: {
    totalLength: number;
    record: PauseRecord[];
  };
  repetitionCount: number;
  running: boolean;
  startTime: number;
}

export interface TaskChangeInfo {
  id: string;
  taskChangeTimestamp: number;
}

export interface CategoryChangeInfo {
  categoryName: string;
  categoryChangeTimestamp: number;
  color: string;
  progress: number;
}

export interface CycleInfo {
  totalFocusDuration: number;
  cycleDuration: number;
  cycleStartTimestamp: number;
  veryFirstCycleStartTimestamp: number;
  totalDurationOfSetOfCycles: number;
}

export const sessionSegmentTypeEnum = pgEnum('session_segment_type', [
  'focus',
  'pause',
]);

export const timerSessionKindEnum = pgEnum('timer_session_kind', [
  'pomo',
  'break',
]);

export const users = pgTable('users', {
  id: uuid().defaultRandom().primaryKey(),
  firebaseUid: varchar({ length: 255 }).notNull().unique(),
  userEmail: varchar({ length: 255 }).notNull().unique(),
  userNickname: varchar({ length: 255 }),

  // Todoist
  todoistAccessToken: varchar({ length: 255 }),
  isTodoistIntegrationEnabled: boolean().default(false).notNull(),
  currentTaskId: varchar({ length: 255 }).default('').notNull(),

  // Category (대소문자 차이 처리)
  colorForUncategorized: varchar({ length: 7 }).default('#f04005').notNull(),
  isUncategorizedOnStat: boolean().default(true).notNull(),

  // JSONB fields
  timersStates: jsonb()
    .$type<TimersStates>()
    .default({
      duration: 25,
      pause: {
        totalLength: 0,
        record: [],
      },
      repetitionCount: 0,
      running: false,
      startTime: 0,
    })
    .notNull(),
  taskChangeInfoArray: jsonb().$type<TaskChangeInfo[]>().default([]).notNull(),
  categoryChangeInfoArray: jsonb()
    .$type<CategoryChangeInfo[]>()
    .default([])
    .notNull(),

  //#region Flattening cycleSettings
  // Reset when a cycle ends
  currentCycleInfo: jsonb()
    .$type<CycleInfo>()
    .default({
      totalFocusDuration: 100 * 60,
      cycleDuration: 130 * 60,
      cycleStartTimestamp: 0,
      veryFirstCycleStartTimestamp: 0,
      totalDurationOfSetOfCycles: 130 * 60,
    })
    .notNull(),
  //#endregion

  //#region Flattening autoStartSetting
  doesPomoStartAutomatically: boolean().default(false).notNull(),
  doesBreakStartAutomatically: boolean().default(false).notNull(),
  doesCycleStartAutomatically: boolean().default(false).notNull(),
  //#endregion

  //#region ETC
  goals: jsonb()
    .$type<Goals>()
    .default({
      weeklyGoal: { minimum: 30, ideal: 40 },
      dailyGoals: [
        { minimum: 4, ideal: 6 },
        { minimum: 4, ideal: 6 },
        { minimum: 4, ideal: 6 },
        { minimum: 4, ideal: 6 },
        { minimum: 4, ideal: 6 },
        { minimum: 4, ideal: 6 },
        { minimum: 4, ideal: 6 },
      ],
    })
    .notNull(),
  //#endregion

  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  categories: many(categories),
  cycleSettings: many(cycleSettings),
  todoistTasks: many(todoistTasks),
  timerSessions: many(timerSessions),
  pomodoros: many(pomodoros),
  sessionSegments: many(sessionSegments),
  weeklyReportSnapshots: many(weeklyReportSnapshots),
}));

export const categories = pgTable(
  'categories',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar({ length: 255 }).notNull(),
    color: varchar({ length: 7 }).notNull(),
    isCurrent: boolean().default(false).notNull(),
    isOnStat: boolean().default(false).notNull(),
  },
  (table) => [
    unique('categories_user_id_name_unique').on(table.userId, table.name),
    uniqueIndex('categories_user_id_is_current_unique')
      .on(table.userId)
      .where(sql`${table.isCurrent} = true`),
  ],
);
export const categoriesRelations = relations(categories, ({ one, many }) => ({
  user: one(users, {
    fields: [categories.userId],
    references: [users.id],
  }),
  pomodoros: many(pomodoros),
  sessionSegments: many(sessionSegments),
}));

export const cycleSettings = pgTable(
  'cycle_settings',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar({ length: 255 }).notNull(),
    isCurrent: boolean().default(false).notNull(),
    pomoDuration: integer().default(25).notNull(),
    shortBreakDuration: integer().default(5).notNull(),
    longBreakDuration: integer().default(15).notNull(),
    numOfPomo: integer().default(4).notNull(),
    numOfCycle: integer().default(1).notNull(),
    averageAdherenceRate: doublePrecision(),
  },
  (table) => [
    unique('cycle_settings_user_id_name_unique').on(table.userId, table.name),
    uniqueIndex('cycle_settings_user_id_is_current_unique')
      .on(table.userId)
      .where(sql`${table.isCurrent} = true`),
  ],
);
export const cycleSettingsRelations = relations(
  cycleSettings,
  ({ one, many }) => ({
    user: one(users, {
      fields: [cycleSettings.userId],
      references: [users.id],
    }),
    cycleRecords: many(cycleRecords),
  }),
);

export const cycleRecords = pgTable('cycle_records', {
  id: uuid().defaultRandom().primaryKey(),
  cycleSettingId: uuid()
    .notNull()
    .references(() => cycleSettings.id, { onDelete: 'cascade' }),
  ratio: doublePrecision().notNull(),
  cycleAdherenceRate: doublePrecision().notNull(),
  start: bigint({ mode: 'number' }).notNull(),
  end: bigint({ mode: 'number' }).notNull(),
});
export const cycleRecordsRelations = relations(cycleRecords, ({ one }) => ({
  cycleSetting: one(cycleSettings, {
    fields: [cycleRecords.cycleSettingId],
    references: [cycleSettings.id],
  }),
}));

export const rooms = pgTable('rooms', {
  id: uuid().defaultRandom().primaryKey(),
  name: varchar({ length: 255 }).notNull(),
  isPermanent: boolean().default(false).notNull(),
  maxPeers: integer().default(4).notNull(),
  createdAt: timestamp().defaultNow().notNull(),
  updatedAt: timestamp()
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const todoistTasks = pgTable(
  'todoist_tasks',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    todoistTaskId: text().notNull(),
    parentTaskId: uuid().references((): AnyPgColumn => todoistTasks.id, {
      onDelete: 'set null',
    }),
    taskData: jsonb().$type<Task>(),
    totalFocusDuration: integer().default(0).notNull(),
    isActive: boolean().default(true).notNull(),
    syncedAt: timestamp({ withTimezone: true }).defaultNow(),
  },
  (table) => [
    unique('todoist_tasks_user_id_todoist_task_id_unique').on(
      table.userId,
      table.todoistTaskId,
    ),
  ],
);
export const todoistTasksRelations = relations(
  todoistTasks,
  ({ one, many }) => ({
    user: one(users, {
      fields: [todoistTasks.userId],
      references: [users.id],
    }),
    pomodoros: many(pomodoros),
    children: many(todoistTasks, {
      relationName: 'todoistTasksParentChildren',
    }),
    parent: one(todoistTasks, {
      fields: [todoistTasks.parentTaskId],
      references: [todoistTasks.id],
      relationName: 'todoistTasksParentChildren',
    }),
    sessionSegments: many(sessionSegments),
  }),
);

// NOTE: if plannedDuration < timeCountedDown -> isEarlyEnded === true is not a problem.
export const timerSessions = pgTable(
  'timer_sessions',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: timerSessionKindEnum().notNull(),
    startTime: bigint({ mode: 'number' }).notNull(),
    endTime: bigint({ mode: 'number' }).notNull(),
    timeCountedDown: bigint({ mode: 'number' }).notNull(),
    plannedDuration: bigint({ mode: 'number' }),
    editedDuration: bigint({ mode: 'number' }).default(0),
    isEarlyEnded: boolean().default(false).notNull(),
    earlyEndReason: text(),
    totalPauseLength: bigint({ mode: 'number' }).default(0).notNull(),
  },
  (table) => [
    uniqueIndex('timer_sessions_user_id_start_time_index').on(
      table.userId,
      table.startTime.desc(),
    ),
    check(
      'timer_sessions_end_after_start',
      sql`${table.endTime} >= ${table.startTime}`,
    ),
    check(
      'timer_sessions_planned_duration_nonnegative',
      sql`${table.plannedDuration} >= 0`,
    ),
    check(
      'timer_sessions_target_duration_nonnegative',
      sql`${table.plannedDuration} + ${table.editedDuration} >= 0`,
    ),
    check(
      'timer_sessions_countdown_nonnegative',
      sql`${table.timeCountedDown} >= 0`,
    ),
    check(
      'timer_sessions_pause_length_nonnegative',
      sql`${table.totalPauseLength} >= 0`,
    ),
    check(
      'timer_sessions_early_end_reason_valid',
      sql`${table.isEarlyEnded} OR ${table.earlyEndReason} IS NULL`,
    ),
  ],
);
export const timerSessionsRelations = relations(
  timerSessions,
  ({ one, many }) => ({
    user: one(users, {
      fields: [timerSessions.userId],
      references: [users.id],
    }),
    pomodoros: many(pomodoros),
    segments: many(sessionSegments),
    pauses: many(sessionPauses),
  }),
);

export const sessionPauses = pgTable(
  'session_pauses',
  {
    id: uuid().defaultRandom().primaryKey(),
    timerSessionId: uuid()
      .notNull()
      .references(() => timerSessions.id, { onDelete: 'cascade' }),
    startTime: bigint({ mode: 'number' }).notNull(),
    endTime: bigint({ mode: 'number' }).notNull(),
    duration: bigint({ mode: 'number' })
      .generatedAlwaysAs(sql`end_time - start_time`)
      .notNull(),
    reason: text(),
  },
  (table) => [
    uniqueIndex('session_pauses_session_id_start_time_index').on(
      table.timerSessionId,
      table.startTime,
    ),
    check(
      'session_pauses_end_after_start',
      sql`${table.endTime} >= ${table.startTime}`,
    ),
  ],
);
export const sessionPausesRelations = relations(sessionPauses, ({ one }) => ({
  timerSession: one(timerSessions, {
    fields: [sessionPauses.timerSessionId],
    references: [timerSessions.id],
  }),
}));

export const pomodoros = pgTable(
  'pomodoros',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    duration: integer().notNull(),
    startTime: bigint({ mode: 'number' }).notNull(),
    date: text().notNull(),
    isDummy: boolean().default(false).notNull(),
    categoryId: uuid().references(() => categories.id, {
      onDelete: 'set null',
    }),
    todoistTaskId: uuid().references(() => todoistTasks.id),
    timerSessionId: uuid().references(() => timerSessions.id, {
      onDelete: 'set null',
    }),
  },
  (table) => [
    uniqueIndex('pomodoros_user_id_start_time_index').on(
      table.userId,
      table.startTime.desc(),
    ),
  ],
);
export const pomodorosRelations = relations(pomodoros, ({ one }) => ({
  user: one(users, {
    fields: [pomodoros.userId],
    references: [users.id],
  }),
  category: one(categories, {
    fields: [pomodoros.categoryId],
    references: [categories.id],
  }),
  todoistTask: one(todoistTasks, {
    fields: [pomodoros.todoistTaskId],
    references: [todoistTasks.id],
  }),
  timerSession: one(timerSessions, {
    fields: [pomodoros.timerSessionId],
    references: [timerSessions.id],
  }),
}));

export const sessionSegments = pgTable(
  'session_segments',
  {
    id: uuid().defaultRandom().primaryKey(),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    timerSessionId: uuid().references(() => timerSessions.id, {
      onDelete: 'set null',
    }),
    sequenceOrder: integer().notNull(),
    type: sessionSegmentTypeEnum().notNull(),
    startTime: bigint({ mode: 'number' }).notNull(),
    // DESIGN: sessionSegments.type === "focus" && parent인 timerSessions.kind === "pomo" 인 것들을 sort하면 view가 나오나? ...
    duration: bigint({ mode: 'number' }).notNull(),
    endTime: bigint({ mode: 'number' })
      .generatedAlwaysAs(sql`start_time + duration`)
      .notNull(),
    categoryName: varchar({ length: 255 }),
    categoryId: uuid().references(() => categories.id, {
      onDelete: 'set null',
    }),
    taskId: text(),
    taskContent: text(),
    todoistTaskId: uuid().references(() => todoistTasks.id, {
      onDelete: 'set null',
    }),
    reason: text(),
  },
  (table) => [
    uniqueIndex('session_segments_session_id_sequence_order_index').on(
      table.timerSessionId,
      table.sequenceOrder,
    ),
    index('session_segments_session_id_start_time_index').on(
      table.timerSessionId,
      table.startTime,
    ),
    index('session_segments_user_id_start_time_index').on(
      table.userId,
      table.startTime,
    ),
    check('session_segments_duration_nonnegative', sql`${table.duration} >= 0`),
  ],
);
export const sessionSegmentsRelations = relations(
  sessionSegments,
  ({ one }) => ({
    user: one(users, {
      fields: [sessionSegments.userId],
      references: [users.id],
    }),
    timerSession: one(timerSessions, {
      fields: [sessionSegments.timerSessionId],
      references: [timerSessions.id],
    }),
    category: one(categories, {
      fields: [sessionSegments.categoryId],
      references: [categories.id],
    }),
    todoistTask: one(todoistTasks, {
      fields: [sessionSegments.todoistTaskId],
      references: [todoistTasks.id],
    }),
  }),
);

/**
 * Immutable snapshot table for AI Weekly Reports and A/B Experiments (Lazy Caching & Experiment Archiving).
 *
 * [Core Purposes]
 * 1. Standard Weekly Report Caching: Persists computed statistical metrics and generated markdown to prevent costly repeated LLM calls.
 * 2. A/B Research Lab Archiving: Preserves complete experiment metadata (prompts, model configurations, token consumption, variants) for reproducibility.
 */
export const weeklyReportSnapshots = pgTable(
  'weekly_report_snapshots',
  {
    /**
     * Unique identifier for the snapshot record (UUID v4)
     */
    id: uuid().defaultRandom().primaryKey(),

    /**
     * Foreign key referencing the owning user (users.id, cascading on delete)
     */
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /**
     * Snapshot identifier and cache key (forms a composite unique index with userId)
     *
     * [Storage Formats & Use Cases]
     * 1) Standard Weekly Report:
     *    - Format: `${startDateStr}:${endTimestamp}:${promptVersion}:${fingerprint}` (e.g. '2026-10-26:1793545199999:v4.0.0:3a1b...')
     *    - Serves as a deterministic cache key across identical time ranges, prompt versions, and underlying session data.
     *    - (Legacy format: plain ISO week start date string '2026-09-28')
     * 2) A/B Comparison Experiment (Research Lab):
     *    - Format: `ab:${experimentId}` (e.g. 'ab:7a2e4b3c-...')
     *    - Used as a lookup identifier when reloading or sharing a specific experiment run via URL parameters or history selectors.
     */
    weekStart: text().notNull(),

    /**
     * Reference timezone applied during weekly session aggregation and calendar boundary calculations
     * (Defaults to 'Asia/Seoul' for KST Monday 00:00:00 - Sunday 23:59:59 boundary partitioning)
     */
    timezone: text().default('Asia/Seoul').notNull(),

    /**
     * Quantitative metrics precomputed before invoking the LLM (JSONB)
     * - Stored data: Total focus duration, session counts, category distributions, pause statistics, and time slot breakdowns (WeeklyReportInput.current.overview or ProcessWeeklySummary).
     * - Purpose: Restores UI dashboards and statistical charts instantly without re-calling the LLM.
     */
    metrics: jsonb().notNull(),

    /**
     * Productivity pattern signals discovered via heuristics/rule-based detectors (JSONB)
     * - Discovered anomalies or behavioral patterns from SignalDetector.
     * - (In current V4 and A/B experiment pipelines, the LLM extracts insights directly from session data, so this primarily stores an empty array [] for legacy compatibility)
     */
    signals: jsonb().notNull(),

    /**
     * Complete LLM report outputs and execution artifacts (JSONB, polymorphic storage)
     *
     * [Stored Payload Structures]
     * 1) Standard Weekly Report Mode:
     *    - `{ processText: string, pomodoroText: string }`
     *    - Process-based analysis markdown and pomodoro-only markdown report strings.
     * 2) A/B Experiment Mode (Full WeeklyExperiment / ExperimentRecord bundle):
     *    - `result`: Experiment metadata (Variant A/B markdown reports, temperature: 0.4, model, displayOrder, period, protocol version, etc.)
     *    - `inputs`: Normalized datasets fed into the LLM ({ A: WeeklyReportInput, B: WeeklyReportInput + EDA })
     *    - `prompts`: Verbatim system and user prompts used ({ A: string, B: string })
     *    - `calls`: Actual Gemini API invocation logs and token usage metrics ({ A: ExperimentCall[], B: ExperimentCall[] })
     * 3) Legacy Mode: Single AI report object adhering to WeeklyReportSchema.
     */
    report: jsonb().notNull(),

    /**
     * Version identifier of the prompt template used for report generation
     * - Standard Report: e.g. 'v4.0.0' (cache is invalidated and regenerated when the prompt version bumps)
     * - A/B Experiment: e.g. 'ab-1.1.0' (experiment protocol version)
     */
    promptVersion: text().notNull(),

    /**
     * Model identifier of the LLM used for text generation
     * - e.g. 'gemini-3.5-flash-lite', 'gemini-2.5-flash'
     * - Used for audit tracking, cost/token accounting, and post-hoc quality evaluations across models.
     */
    model: text().notNull(),

    /**
     * Timestamp when the snapshot was first created and persisted (UTC with timezone)
     * - Adheres to immutable record principles; has no updatedAt column.
     */
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique('weekly_report_user_week_unique').on(table.userId, table.weekStart),
  ],
);
export const weeklyReportSnapshotsRelations = relations(
  weeklyReportSnapshots,
  ({ one }) => ({
    user: one(users, {
      fields: [weeklyReportSnapshots.userId],
      references: [users.id],
    }),
  }),
);
