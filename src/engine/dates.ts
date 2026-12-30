const DAY = 86_400_000;

const toMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);

export const addDays = (date: string, days: number): string =>
  new Date(toMs(date) + days * DAY).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string): number =>
  Math.round((toMs(to) - toMs(from)) / DAY);

export const yearOf = (date: string): number => Number(date.slice(0, 4));

/** The calendar day of a UTC timestamp in the given time zone. */
export function localDay(timestamp: string, timeZone: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(timestamp)) return timestamp;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** North American settlement lag in business days for a trade date. */
const settlementLag = (date: string): number =>
  date >= "2024-05-27" ? 1 : date >= "2017-09-05" ? 2 : 3;

/** Settlement date, skipping weekends only. Good enough to spot year-end trades. */
export function approximateSettlement(date: string): string {
  let left = settlementLag(date);
  let day = date;
  while (left > 0) {
    day = addDays(day, 1);
    const weekday = new Date(toMs(day)).getUTCDay();
    const holiday = /-(12-25|12-26|01-01)$/.test(day);
    if (weekday !== 0 && weekday !== 6 && !holiday) left--;
  }
  return day;
}
