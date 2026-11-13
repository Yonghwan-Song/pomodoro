import { ReportAnalysis } from '../report-insights';
import { WeeklyReportInput } from '../../report-dataset';
import { ProcessWeeklySummary } from './process-weekly-report-dataset.dto';

export interface WeeklyReportSummary {
  totalSessions: number;
  totalMinutes: number;
  totalHours: number;
  categoryTotals: Record<string, number>;
  dailyTotals: Record<string, number>;
}

export interface WeeklyReportSessionItem {
  time: string; // 예: "09. 07. (월) 12:16"
  duration: number; // 분 단위
  category: string;
  task?: string;
}

export interface WeeklyReportTimeRange {
  startTimestamp: number;
  endTimestamp: number;
}

export interface ProcessReportResult {
  summary: ProcessWeeklySummary;
  sessions: WeeklyReportSessionItem[];
  report: string;
}

export interface PomodoroReportResult {
  summary: WeeklyReportSummary;
  sessions: WeeklyReportSessionItem[];
  report: string;
}

export interface WeeklyAiReportResponse {
  userEmail: string;
  timeRange: WeeklyReportTimeRange;
  summary: WeeklyReportSummary | ProcessWeeklySummary;
  sessions: WeeklyReportSessionItem[];
  report: string; // 마크다운 문자열 리포트
  processReport?: ProcessReportResult;
  pomodoroReport?: PomodoroReportResult;
  dataset?: WeeklyReportInput;
  analysis?: ReportAnalysis;
  generationStatus?: { process: boolean; pomodoro: boolean };
  reportV2?: any; // 레거시 하위 호환용
  signals?: any[]; // 레거시 하위 호환용
}
