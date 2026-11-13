/** Adapter for the existing UI. Evaluative legacy names never enter the LLM input. */
import { ProcessWeeklyReportDataset } from './dto/process-weekly-report-dataset.dto';
import { WeeklyReportInput } from '../report-dataset';
export function legacyDataset(
  input: WeeklyReportInput,
): ProcessWeeklyReportDataset {
  const c = input.current,
    o = c.overview;
  const pct = (v: number | null) => (v === null ? null : Math.round(v * 100));
  const categoryTotals = Object.create(null);
  for (const stat of c.categoryStats) {
    const name =
      (stat as typeof stat & { name: string | null }).name ?? 'Uncategorized';
    const row = (categoryTotals[name] ??= { focusMinutes: 0, sessionCount: 0 });
    row.focusMinutes += stat.focusSeconds / 60;
    row.sessionCount += stat.observedSessions;
  }
  return {
    summary: {
      totalSessions: c.sessions.filter((s) => s.startedInPeriod).length,
      pomoSessions: o.startedSessions,
      breakSessions: c.sessions.filter(
        (s) => s.kind === 'break' && s.startedInPeriod,
      ).length,
      totalFocusMinutes: o.recordedFocusSeconds / 60,
      totalPauseMinutes: o.recordedPauseSeconds / 60,
      rawPauseMinutes: o.recordedPauseSeconds / 60,
      focusPurityPct:
        o.recordedFocusSeconds + o.recordedPauseSeconds
          ? Math.round(
              (o.recordedFocusSeconds /
                (o.recordedFocusSeconds + o.recordedPauseSeconds)) *
                100,
            )
          : null,
      cleanSessions: {
        count: o.uninterruptedNotEarlyEnded.numerator,
        pct: pct(o.uninterruptedNotEarlyEnded.value),
      },
      resilientSessions: {
        count: o.pausedNotEarlyEnded.numerator,
        pct: pct(o.pausedNotEarlyEnded.value),
      },
      extendedSessions: {
        count: c.sessions.filter(
          (s) =>
            s.kind === 'pomo' &&
            s.startedInPeriod &&
            s.netAdjustmentSeconds > 0,
        ).length,
      },
      earlyEndedSessions: {
        count: o.earlyEndRate.numerator,
        reasons: c.sessions
          .filter((s) => s.earlyEnded && s.earlyEndReason)
          .map((s) => s.earlyEndReason!),
      },
      longPauseCount: o.pauseEpisodesOver1h,
    },
    categoryTotals,
    timeSlotSummary: (() => {
      const stat = (name: string) => {
        const s = c.timeSlots.find((s) => s.slot === name)!;
        return {
          focusMin: s.focusSeconds / 60,
          purityPct:
            s.focusSeconds + s.pauseSeconds
              ? Math.round(
                  (s.focusSeconds / (s.focusSeconds + s.pauseSeconds)) * 100,
                )
              : null,
          sessions: s.observedSessions,
        };
      };
      return {
        earlyMorning: stat('earlyMorning'),
        morning: stat('morning'),
        afternoon: stat('afternoon'),
        evening: stat('evening'),
        night: stat('night'),
      };
    })(),
    sessions: c.sessions
      .filter((s) => s.kind === 'pomo')
      .map((s) => ({
        sessionId: s.ref,
        date: new Intl.DateTimeFormat('ko-KR', {
          timeZone: 'Asia/Seoul',
          month: '2-digit',
          day: '2-digit',
          weekday: 'short',
        }).format(new Date(s.startedAt)),
        time: new Intl.DateTimeFormat('ko-KR', {
          timeZone: 'Asia/Seoul',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(new Date(s.startedAt)),
        focusMinutes:
          s.recordedFocusSeconds === null ? null : s.recordedFocusSeconds / 60,
        pauseMinutes:
          s.recordedPauseSeconds === null ? null : s.recordedPauseSeconds / 60,
        pauseCount: null,
        purityPct: null,
        isClean: false,
        isResilient: false,
        isExtended: s.netAdjustmentSeconds > 0,
        isEarlyEnded: s.earlyEnded,
        earlyEndReason: s.earlyEndReason,
        categories: [
          ...new Set(
            s.timeline
              .filter((t) => t.state === 'focus')
              .map(
                (t) =>
                  c.activities[t.activityRef!]?.categoryName ?? 'Uncategorized',
              ),
          ),
        ],
      })),
  };
}
