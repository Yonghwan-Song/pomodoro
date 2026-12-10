import React from 'react';
import {
  getISOWeeksInYear,
  setISOWeek,
  setISOWeekYear,
  startOfISOWeek,
  endOfISOWeek,
  format,
} from 'date-fns';
import styles from './WeekSelector.module.css';

export interface SelectedWeekInfo {
  year: number;
  weekNumber: number;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  formattedRange: string; // MM.dd - MM.dd
}

/**
 * 특정 연도와 주차(ISO Week)로부터 시작일/종료일 및 정보를 계산합니다.
 */
export function calculateWeekInfo(
  year: number,
  weekNumber: number,
): SelectedWeekInfo {
  const baseDate = new Date(year, 0, 4);
  const weekDate = setISOWeek(setISOWeekYear(baseDate, year), weekNumber);
  const start = startOfISOWeek(weekDate);
  const end = endOfISOWeek(weekDate);

  const startDate = format(start, 'yyyy-MM-dd');
  const endDate = format(end, 'yyyy-MM-dd');
  const formattedRange = `${format(start, 'MM.dd')} - ${format(end, 'MM.dd')}`;

  return {
    year,
    weekNumber,
    startDate,
    endDate,
    formattedRange,
  };
}

interface WeekSelectorProps {
  selectedWeek: SelectedWeekInfo;
  onChangeWeek: (info: SelectedWeekInfo) => void;
  currentYear: number;
  currentWeekNumber: number;
  minYear?: number;
}

export function WeekSelector({
  selectedWeek,
  onChangeWeek,
  currentYear,
  currentWeekNumber,
  minYear = 2022,
}: WeekSelectorProps) {
  const years: number[] = [];
  for (let y = currentYear; y >= minYear; y--) {
    years.push(y);
  }

  const maxWeeksInSelectedYear = getISOWeeksInYear(
    new Date(selectedWeek.year, 0, 4),
  );

  const availableMaxWeek =
    selectedWeek.year === currentYear
      ? currentWeekNumber
      : maxWeeksInSelectedYear;

  const weeks: number[] = [];
  for (let w = availableMaxWeek; w >= 1; w--) {
    weeks.push(w);
  }

  const handleYearChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextYear = Number(e.target.value);
    const maxWeeksInNextYear = getISOWeeksInYear(new Date(nextYear, 0, 4));
    let nextWeekNumber = selectedWeek.weekNumber;

    if (nextYear === currentYear && nextWeekNumber > currentWeekNumber) {
      nextWeekNumber = currentWeekNumber;
    } else if (nextWeekNumber > maxWeeksInNextYear) {
      nextWeekNumber = maxWeeksInNextYear;
    }

    onChangeWeek(calculateWeekInfo(nextYear, nextWeekNumber));
  };

  const handleWeekChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextWeekNumber = Number(e.target.value);
    onChangeWeek(calculateWeekInfo(selectedWeek.year, nextWeekNumber));
  };

  return (
    <div className={styles.container}>
      <label className={styles.label}>직접 주차 선택:</label>

      {/* 연도 드롭다운 */}
      <select
        value={selectedWeek.year}
        onChange={handleYearChange}
        className={styles.select}
      >
        {years.map((y) => (
          <option key={y} value={y}>
            {y}년
          </option>
        ))}
      </select>

      {/* 주차 드롭다운 */}
      <select
        value={selectedWeek.weekNumber}
        onChange={handleWeekChange}
        className={styles.select}
      >
        {weeks.map((w) => {
          const info = calculateWeekInfo(selectedWeek.year, w);
          return (
            <option key={w} value={w}>
              Week {w} ({info.formattedRange})
            </option>
          );
        })}
      </select>
    </div>
  );
}
