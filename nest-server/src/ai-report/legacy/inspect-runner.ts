import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as dotenv from 'dotenv';
import * as schema from '../../postgresql/schema';
import { eq, and, gte, lt, asc } from 'drizzle-orm';

dotenv.config();

const uri = process.env.NEON_POSTGRESQL_URL;
if (!uri) {
  console.error('NEON_POSTGRESQL_URL is missing!');
  process.exit(1);
}

const pool = new Pool({ connectionString: uri, max: 2 });
const db = drizzle({ client: pool, schema, casing: 'snake_case' });

// ⏱️ 노이즈 & 상한선 정책
const MICRO_PAUSE_MS = 10 * 1000; // 10초 미만은 실수 클릭으로 간주
const MAX_PAUSE_CAP_MS = 60 * 60 * 1000; // 1시간 초과 멈춤은 최대 1시간(60분)으로 Cap (배아픔/외출 등 현실 반영)

async function run() {
  console.log(
    '🔍 [테스트 스크립트] 실제 DB 데이터로 과정(Process) 지표 계산 시작 (1시간 Pause Cap 적용)...',
  );

  // 1. 유저 조회
  const targetEmail = process.argv[2] || 'yhs.p.user@gmail.com';
  const user = await db.query.users.findFirst({
    where: eq(schema.users.userEmail, targetEmail),
  });

  if (!user) {
    console.error(`사용자를 찾을 수 없습니다: ${targetEmail}`);
    process.exit(1);
  }
  console.log(`👤 대상 사용자: ${user.userEmail} (${user.id})`);

  // 2. 날짜 범위
  const startDate = process.argv[3] || '2026-09-28';
  const endDate = process.argv[4] || '2026-10-04';

  const startTimestamp = new Date(`${startDate}T00:00:00+09:00`).getTime();
  const endTimestamp = new Date(`${endDate}T23:59:59.999+09:00`).getTime() + 1;

  console.log(`📅 조회 기간: ${startDate} ~ ${endDate} (KST)`);

  // 3. Drizzle로 timer_sessions + session_segments 조회
  const sessions = await db.query.timerSessions.findMany({
    where: and(
      eq(schema.timerSessions.userId, user.id),
      gte(schema.timerSessions.startTime, startTimestamp),
      lt(schema.timerSessions.startTime, endTimestamp),
    ),
    with: {
      segments: {
        orderBy: [asc(schema.sessionSegments.sequenceOrder)],
      },
    },
    orderBy: [asc(schema.timerSessions.startTime)],
  });

  console.log(`📦 조회된 총 세션 수: ${sessions.length}`);

  const pomoSessions = sessions.filter((s) => s.kind === 'pomo');
  const breakSessions = sessions.filter((s) => s.kind === 'break');

  let totalFocusMs = 0;
  let totalPauseMs = 0;
  let totalRawPauseMs = 0;
  let cleanSessionsCount = 0;
  let resilientSessionsCount = 0;
  let extendedSessionsCount = 0;
  let earlyEndedCount = 0;
  let overOneHourPauseCount = 0;

  const analyzedSessions = pomoSessions.map((s, idx) => {
    const focusSegments = s.segments.filter((seg) => seg.type === 'focus');
    // 10초 이상 유의미한 pause만 추출
    const pauseSegments = s.segments.filter(
      (seg) => seg.type === 'pause' && seg.duration >= MICRO_PAUSE_MS,
    );

    const focusMs = focusSegments.reduce((sum, seg) => sum + seg.duration, 0);

    // pause 합산 (개별 pause마다 최대 60분으로 캡 적용)
    let sessionPauseMs = 0;
    let sessionRawPauseMs = 0;
    let hasOverOneHourPause = false;

    for (const p of pauseSegments) {
      sessionRawPauseMs += p.duration;
      if (p.duration > MAX_PAUSE_CAP_MS) {
        sessionPauseMs += MAX_PAUSE_CAP_MS;
        hasOverOneHourPause = true;
        overOneHourPauseCount++;
      } else {
        sessionPauseMs += p.duration;
      }
    }

    const sessionTotalMs = focusMs + sessionPauseMs;
    const purity =
      sessionTotalMs > 0 ? Math.round((focusMs / sessionTotalMs) * 100) : 100;

    const isClean = pauseSegments.length === 0;
    if (isClean) cleanSessionsCount++;

    const isResilient = pauseSegments.length >= 1 && !s.isEarlyEnded;
    if (isResilient) resilientSessionsCount++;

    if ((s.editedDuration ?? 0) > 0) extendedSessionsCount++;
    if (s.isEarlyEnded) earlyEndedCount++;

    totalFocusMs += focusMs;
    totalPauseMs += sessionPauseMs;
    totalRawPauseMs += sessionRawPauseMs;

    const categories = [
      ...new Set(s.segments.map((seg) => seg.categoryName).filter(Boolean)),
    ];

    const kstTime = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hour12: false,
    }).format(new Date(Number(s.startTime)));

    return {
      순번: idx + 1,
      시작시각: kstTime,
      집중분: Number((focusMs / 60000).toFixed(1)),
      정지분:
        Number((sessionPauseMs / 60000).toFixed(1)) +
        (hasOverOneHourPause ? ' (캡적용)' : ''),
      순도: `${purity}%`,
      멈춤수: pauseSegments.length,
      클린: isClean ? 'O' : 'X',
      회복: isResilient ? 'O' : '-',
      연장:
        (s.editedDuration ?? 0) > 0
          ? `+${Math.round(s.editedDuration! / 60000)}m`
          : '-',
      종료상태: s.isEarlyEnded
        ? `조기종료(${s.earlyEndReason || '사유미기재'})`
        : '정상완주',
      카테고리: categories.join(', ') || '(없음)',
    };
  });

  const weeklyTotalMs = totalFocusMs + totalPauseMs;
  const weeklyPurity =
    weeklyTotalMs > 0 ? Math.round((totalFocusMs / weeklyTotalMs) * 100) : 100;

  const summary = {
    총_세션: sessions.length,
    포모_세션: pomoSessions.length,
    휴식_세션: breakSessions.length,
    총_집중시간: `${(totalFocusMs / 60000).toFixed(1)}분 (${(totalFocusMs / 3600000).toFixed(1)}시간)`,
    정지시간_보정후: `${(totalPauseMs / 60000).toFixed(1)}분 (원래: ${(totalRawPauseMs / 60000).toFixed(1)}분)`,
    주간_몰입순도: `${weeklyPurity}%`,
    클린세션_무중단: `${cleanSessionsCount}회 (${pomoSessions.length > 0 ? Math.round((cleanSessionsCount / pomoSessions.length) * 100) : 0}%)`,
    회복세션: `${resilientSessionsCount}회`,
    초과이탈_1시간이상: `${overOneHourPauseCount}회`,
    조기종료: `${earlyEndedCount}회`,
  };

  console.log('\n======================================================');
  console.log('🔬 [테스트 실행 결과] 1시간 상한 Cap 적용 후 지표');
  console.log('======================================================');
  console.log('📌 [주간 요약]');
  console.table([summary]);
  if (analyzedSessions.length > 0) {
    console.log('\n📌 [개별 포모도로 세션 분석]');
    console.table(analyzedSessions);
  }
  console.log('======================================================\n');

  await pool.end();
}

run().catch((err) => {
  console.error('테스트 실행 에러:', err);
  pool.end();
});
