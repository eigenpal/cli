import { parseCron, type CronFields } from './cron';

const DAY_MS = 86_400_000;
/** The longest gap between two dates a schedule can name: a 29 February on one weekday, across a year such as 2100. */
const HORIZON_DAYS = 366 * 40;

function onDay({ days, months, weekdays, eitherDay }: CronFields, day: Date): boolean {
  if (!months.has(day.getUTCMonth() + 1)) return false;
  const byDate = days.has(day.getUTCDate());
  const byWeekday = weekdays.has(day.getUTCDay());
  return eitherDay ? byDate || byWeekday : byDate && byWeekday;
}

/** The first time after `at` (`direction` 1), or the last one at or before it (-1). */
function search(schedule: string, at: Date, direction: 1 | -1): number | null {
  const fields = parseCron(schedule);
  const inOrder = (values: ReadonlySet<number>) => [...values].sort((a, b) => direction * (a - b));
  const hours = inOrder(fields.hours);
  const minutes = inOrder(fields.minutes);
  const midnight = Math.floor(at.getTime() / DAY_MS) * DAY_MS;
  for (let offset = 0; offset <= HORIZON_DAYS; offset++) {
    const day = midnight + direction * offset * DAY_MS;
    if (!onDay(fields, new Date(day))) continue;
    for (const hour of hours)
      for (const minute of minutes) {
        const time = day + (hour * 60 + minute) * 60_000;
        if (direction === 1 ? time > at.getTime() : time <= at.getTime()) return time;
      }
  }
  return null;
}

const times = (schedules: readonly string[], at: Date, direction: 1 | -1) =>
  schedules.flatMap((schedule) => search(schedule, at, direction) ?? []);

/** The first time after `at` that one of `schedules` names. Null without schedules. */
export function nextCronTime(schedules: readonly string[], at: Date): Date | null {
  const found = times(schedules, at, 1);
  return found.length ? new Date(Math.min(...found)) : null;
}

/** The last time at or before `at` that one of `schedules` names. Null without schedules. */
export function lastCronTime(schedules: readonly string[], at: Date): Date | null {
  const found = times(schedules, at, -1);
  return found.length ? new Date(Math.max(...found)) : null;
}
