import { useState } from 'react';
import { getISOWeek, getISOWeekYear, subWeeks } from 'date-fns';
import { BoxShadowWrapper } from '../../../ReusableComponents/Wrapper';
import { ExperimentComparison } from './ExperimentComparison';
import { calculateWeekInfo, WeekSelector } from './WeekSelector';
import styles from './AiReport.module.css';

export function AiReport() {
  const now = new Date();
  const previousWeek = (offset: number) => {
    const date = subWeeks(now, offset);
    return calculateWeekInfo(getISOWeekYear(date), getISOWeek(date));
  };
  const [selectedWeek, setSelectedWeek] = useState(() => previousWeek(1));

  return (
    <BoxShadowWrapper padding="1.2em">
      <div className={styles.container}>
        <header className={styles.header}>
          <div>
            <h3 className={styles.title}>과정 기반 리포트 A/B 비교</h3>
            <p className={styles.subtitle}>
              동일한 세션 기록으로 만든 두 과정 기반 리포트를 비교합니다. 한쪽은
              현재 방식, 다른 쪽은 EDA 통계와 개선 프롬프트를 사용합니다.
            </p>
          </div>
        </header>
        {/*여기에 해당하는 CSS 없는 것 같은데?*/}
        <div className={styles.controlPanel}>
          <div className={styles.quickSelectRow}>
            <button
              type="button"
              className={styles.quickButton}
              onClick={() => setSelectedWeek(previousWeek(1))}
            >
              지난주
            </button>
            <button
              type="button"
              className={styles.quickButton}
              onClick={() => setSelectedWeek(previousWeek(2))}
            >
              지지난주
            </button>
          </div>
          <WeekSelector
            selectedWeek={selectedWeek}
            onChangeWeek={setSelectedWeek}
            currentYear={getISOWeekYear(now)}
            currentWeekNumber={getISOWeek(now)}
          />
        </div>
        <div className={styles.periodNotice}>
          선택한 주:{' '}
          <strong>
            {selectedWeek.startDate} ~ {selectedWeek.endDate}
          </strong>
        </div>
        <ExperimentComparison
          startDate={selectedWeek.startDate}
          endDate={selectedWeek.endDate}
        />
      </div>
    </BoxShadowWrapper>
  );
}
