const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const validVolume = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function weekStart(day) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}

function validPrices(row) {
  if (!row || row.missingSession || row.complete === false) return false;
  const {open, high, low, close} = row;
  return [open, high, low, close].every(positive)
    && high >= Math.max(open, close, low) && low <= Math.min(open, close);
}

function periodsFor(days, periodKey) {
  const groups = new Map();
  for (const day of days) {
    const key = periodKey(day);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(day);
  }
  return groups;
}

// Session dates are Shanghai calendar dates. Calendar-only entries within the
// recorded history can identify gaps. Entries after its last completed session
// may only mark an unfinished bucket, and never enter its price or volume.
export function aggregateChartCandles(rows, period, sessions = []) {
  if (!Array.isArray(rows) || !['weekly','monthly'].includes(period)) return [];
  const recorded = rows.filter(row => validDay(row?.date)).sort((a, b) => a.date.localeCompare(b.date));
  const first = recorded.find(row => row.complete !== false || row.missingSession)?.date;
  const latest = recorded.findLast(row => row.complete !== false || row.missingSession)?.date;
  if (!first || !latest) return [];
  const periodKey = period === 'weekly' ? weekStart : day => day.slice(0, 7);
  const byDate = new Map();
  for (const row of recorded) {
    if (row.date >= first && row.date <= latest) {
      byDate.set(row.date, byDate.has(row.date) ? null : row);
    }
  }

  const calendar = Array.isArray(sessions) ? [...new Set(sessions.filter(validDay))].sort() : [];
  const calendarSet = new Set(calendar);
  const calendarGroups = periodsFor(calendar, periodKey);
  const withinHistory = calendar.filter(day => day >= first && day <= latest);
  const allDays = [...new Set([...byDate.keys(), ...withinHistory])].sort();
  const calendarStart = calendar[0], calendarEnd = calendar.at(-1);
  const firstCalendarPeriod = calendarStart && periodKey(calendarStart);
  const lastCalendarPeriod = calendarEnd && periodKey(calendarEnd);

  return [...periodsFor(allDays, periodKey)].map(([key, dates]) => {
    const periodFrom = dates[0], periodThrough = dates.at(-1);
    const expected = calendarGroups.get(key);
    const partialPeriod = !expected || key === firstCalendarPeriod || key === lastCalendarPeriod
      || expected[0] < periodFrom || expected.at(-1) > periodThrough;
    const actual = dates.map(day => byDate.get(day));
    const missingSession = actual.some((row, index) => {
      const day = dates[index];
      const offCalendar = day >= calendarStart && day <= calendarEnd && !calendarSet.has(day);
      return offCalendar || !validPrices(row);
    });
    const sum = !missingSession && actual.every(row => validVolume(row.volume))
      ? actual.reduce((total, row) => total + row.volume, 0) : null;
    return {
      date: periodThrough, periodFrom, periodThrough, partialPeriod, missingSession,
      complete: !missingSession && !partialPeriod,
      open: missingSession ? null : actual[0].open,
      high: missingSession ? null : Math.max(...actual.map(row => row.high)),
      low: missingSession ? null : Math.min(...actual.map(row => row.low)),
      close: missingSession ? null : actual.at(-1).close,
      volume: validVolume(sum) ? sum : null
    };
  });
}
