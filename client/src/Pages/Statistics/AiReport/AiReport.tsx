import { type JSX, useState } from 'react';
import { getISOWeek, getISOWeekYear, subWeeks } from 'date-fns';
import { BoxShadowWrapper } from '../../../ReusableComponents/Wrapper';
import {
  calculateWeekInfo,
  type SelectedWeekInfo,
  WeekSelector,
} from './WeekSelector';
import { WeeklyAiReportViewer } from './WeeklyAiReportViewer';
import styles from './AiReport.module.css';

export function AiReport(): JSX.Element {
  const now = new Date();
  const previousWeek = (offset: number): SelectedWeekInfo => {
    const date = subWeeks(now, offset);
    return calculateWeekInfo(getISOWeekYear(date), getISOWeek(date));
  };
  // 진행 중인 이번 주는 주간 리포트 분석 대상에서 제외하고, 가장 최근 완료된 주차(지난주)까지만 선택 가능하게 제한한다.
  const latestCompletedWeek: SelectedWeekInfo = previousWeek(1);
  const [selectedWeek, setSelectedWeek] = useState<SelectedWeekInfo>(
    (): SelectedWeekInfo => latestCompletedWeek,
  );

  return (
    <BoxShadowWrapper padding="1.2em">
      <div className={styles.container}>
        <header className={styles.header}>
          <div>
            <h3 className={styles.title}>주간 AI 집중 리포트</h3>
            <p className={styles.subtitle}>
              선택한 주차의 뽀모도로 기록을 정량 분석(집중 효율·방해 요인·무중단
              집중 구간 분포·추천 집중시간)하고 AI 코칭 브리핑을 제공합니다.
            </p>
          </div>
        </header>
        {/*여기에 해당하는 CSS 없는 것 같은데?*/}
        <div className={styles.controlPanel}>
          <div className={styles.quickSelectRow}>
            <button
              type="button"
              className={styles.quickButton}
              onClick={(): void => setSelectedWeek(previousWeek(1))}
            >
              지난주
            </button>
            <button
              type="button"
              className={styles.quickButton}
              onClick={(): void => setSelectedWeek(previousWeek(2))}
            >
              지지난주
            </button>
          </div>
          <WeekSelector
            selectedWeek={selectedWeek}
            onChangeWeek={setSelectedWeek}
            currentYear={latestCompletedWeek.year}
            currentWeekNumber={latestCompletedWeek.weekNumber}
          />
        </div>
        <div className={styles.periodNotice}>
          선택한 주:{' '}
          <strong>
            {selectedWeek.startDate} ~ {selectedWeek.endDate}
          </strong>
        </div>
        <WeeklyAiReportViewer
          key={`${selectedWeek.startDate}_${selectedWeek.endDate}`}
          startDate={selectedWeek.startDate}
          endDate={selectedWeek.endDate}
        />
      </div>
    </BoxShadowWrapper>
  );
}
