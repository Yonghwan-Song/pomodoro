# session_pauses 분리와 조기 종료의 위치

## 판단

`session_pauses`는 한 세션 안에서 닫힌 일시정지 구간만 담는다. 그 세션이 pomo인지 break인지, 소유자가 누구인지, 조기 종료했는지, 목표 시간이 얼마인지는 `timer_sessions_new`에 둔다. 이 값들을 pause 행으로 옮기거나 복사하지 않는다.

`schema.ts`의 `sessionPauses` 주석과 같다. pause는 pause다. `kind`는 세션을 구분한다.

## 개수

한 `timer_sessions_new` 행은 pause를 0개 이상 가진다. 조기 종료는 0번 또는 1번이다.

```text
timer_sessions_new 1 ─── 0..N session_pauses
timer_sessions_new 1 ─── 0..1 early end    (세션 컬럼)
```

진행 중인 pause는 행이 아니다. `users.timersStates.pause`에 있고, 구간이 닫힌 뒤에 `session_pauses`로 저장한다.

## pause 행이 담는 것

| 컬럼                     | 의미                                                     |
| ------------------------ | -------------------------------------------------------- |
| `timer_session_id`       | 어느 세션의 구간인지. `NOT NULL`. 세션 삭제 시 cascade   |
| `start_time`, `end_time` | 그 구간의 시각. `end_time >= start_time`                 |
| `duration`               | `end_time - start_time`. 생성 컬럼이라 INSERT하지 않는다 |
| `reason`                 | 선택. 없으면 `NULL`. 빈 문자열은 저장하지 않는다         |

리포트가 집중을 끊은 pause만 필요하면 세션을 조인한다.

```sql
SELECT p.start_time, p.duration, p.reason, s.kind
FROM session_pauses AS p
JOIN timer_sessions_new AS s ON s.id = p.timer_session_id
WHERE s.user_id = $1
  AND s.kind = 'pomo'
  AND p.reason IS NOT NULL;
```

`kind`가 pause 행에 없어도 이 조회는 된다. break 중의 pause도 pause다. 집중 리포트에서 빼는 일은 `kind = 'pomo'` 조건이 한다.

## 세션에 남기는 것

| 컬럼                                 | 세션에 두는 이유                                                                             |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `kind`                               | 세션 전체의 종류다. 세션이 끝나기 전에 바뀌지 않는다. `timer_session_id`가 `kind`를 결정한다 |
| `user_id`                            | 소유자도 세션이 결정한다. pause는 세션 없이 존재하지 않는다                                  |
| `start_time`, `end_time`             | 세션의 구간이다. pause는 자신의 `start_time`, `end_time`을 따로 가진다                       |
| `planned_duration`                   | 시작 시점 설정의 ms 스냅샷                                                                   |
| `edited_duration`                    | 세션 중 +5/−5의 합. 음수일 수 있다. 목표는 두 값의 합                                        |
| `time_counted_down`                  | 카운트다운이 실제로 돈 시간                                                                  |
| `total_pause_length`                 | 닫힌 pause `duration`의 합을 세션에 적어 둔 캐시                                             |
| `is_early_ended`, `early_end_reason` | 세션당 최대 한 번인 조기 종료                                                                |

`pomodoros.user_id`는 이 판단의 선례가 아니다. `pomodoros.timer_session_id`는 세션을 찾지 못한 레거시 행 때문에 NULL일 수 있다. `session_pauses.timer_session_id`는 NULL이 아니다.

`kind`나 `user_id`를 pause에 복사하면 `timer_session_id → kind`, `timer_session_id → user_id`를 한 번 더 저장한다. 세션의 값과 pause의 값이 달라질 수 있다. pause 행이 더 완전해지지는 않는다.

`(user_id, start_time) WHERE reason IS NOT NULL` 부분 인덱스는 그 복사가 있어야 만들 수 있다. 집중 리포트는 `kind`가 필요해서 세션 조인을 한다. pause에 `user_id`가 있어도 그 조인은 남는다. 파티션 키나, 같은 행의 컬럼만 비교하는 RLS가 생기기 전에는 `user_id`를 추가하지 않는다. 그때 백필은 세션과의 조인 한 번이다.

## 조기 종료

`is_early_ended`는 사용자가 End로 세션을 끊었다는 기록이다. 카운트가 자동으로 끝난 세션은 `false`다. `time_counted_down`과 `planned_duration + edited_duration`을 나중에 비교해서 이 값을 만들지 않는다.

이유 규칙은 다음이다.

- `is_early_ended = true`: `early_end_reason`은 있어도 되고 없어도 된다.
- `is_early_ended = false`: `early_end_reason`은 `NULL`이다.

```sql
CHECK (is_early_ended OR early_end_reason IS NULL)
```

이 CHECK는 `''`를 통과시킨다. 저장 경로는 `''`를 `NULL`로 바꿔 넣는다.

일시정지 중에 End를 누르면 기록이 두 개 생긴다. 열려 있던 pause의 `end_time`이 그 시각으로 닫히고, 세션에는 조기 종료가 남는다. pause의 `reason`과 `early_end_reason`은 함께 있을 수 있다. 조기 종료 이유를 마지막 pause의 `reason`에 넣지 않는다.

조기 종료를 자식 테이블로 두면 세션당 한 행을 막기 위해 `UNIQUE (timer_session_id)`가 필요하다. 세션 컬럼은 그 한도를 별도 테이블 없이 만든다.

## 행 CHECK 밖

아래 셋은 `session_pauses`의 행 CHECK로 보장되지 않는다. 새 저장 경로의 트랜잭션이 검사한다.

- `total_pause_length = SUM(session_pauses.duration)`
- 각 pause 구간이 세션의 `start_time`과 `end_time` 안에 있음
- 같은 세션의 pause 구간이 서로 겹치지 않음

`total_pause_length`는 다른 테이블의 합이라 PostgreSQL generated column으로 만들 수 없다.

## 나중에 pause에 둘 수 있는 값

세션에서 옮기는 컬럼이 아니다. +5/−5 뒤에는 세션에 최종 `planned_duration`과 `edited_duration`만 남는다. pause가 열린 순간의 남은 시간은 그 두 값으로 다시 계산할 수 없다. 리포트가 그 시각의 남은 시간을 요구하면 pause의 새 컬럼으로 둔다. pause 시점의 category나 task도 같은 종류의 스냅샷이다. `timer_sessions_new`에는 그 컬럼이 없다.

## 적용 상태

`timer_sessions_new`와 `session_pauses`는 드래프트다. `POST /today-records`는 아직 `timer_sessions.pause` JSONB를 쓴다. 이 문서는 컬럼을 어디에 둘지의 판단이다.
