import { addDays } from "./dates";
import type { Rate } from "./types";

/** The Bank of Canada's daily average rates start here; the noon rate covers USD before. */
const DAILY_START = "2017-01-03";
const NOON_START = "2007-05-01";
const NOON_USD = "IEXE0101";
/** Weekends and holidays use the last published rate, but never one older than this. */
const MAX_GAP = 7;

export interface FetchText {
  (url: string): Promise<{ status: number; body: string }>;
}

export type RateTable = Map<string, number>;

/** The requests needed for a currency from its first transaction on. No other data is sent. */
export function bankOfCanadaUrls(currency: string, from: string): { url: string; series: string }[] {
  const base = "https://www.bankofcanada.ca/valet/observations";
  const start = addDays(from, -MAX_GAP);
  const out: { url: string; series: string }[] = [];
  if (currency === "USD" && start < DAILY_START) {
    const first = start < NOON_START ? NOON_START : start;
    out.push({ series: NOON_USD, url: `${base}/${NOON_USD}/json?start_date=${first}&end_date=2017-01-02` });
  }
  const series = `FX${currency}CAD`;
  out.push({ series, url: `${base}/${series}/json?start_date=${start < DAILY_START ? DAILY_START : start}` });
  return out;
}

export function parseBankOfCanada(body: string, series: string): RateTable {
  const table: RateTable = new Map();
  const data = JSON.parse(body) as { observations?: Record<string, unknown>[] };
  for (const row of data.observations ?? []) {
    const value = Number((row[series] as { v?: string } | undefined)?.v);
    if (typeof row.d === "string" && Number.isFinite(value) && value > 0) table.set(row.d, value);
  }
  return table;
}

export async function loadBankOfCanada(currency: string, from: string, fetchText: FetchText): Promise<RateTable> {
  const table: RateTable = new Map();
  const parts = await Promise.all(
    bankOfCanadaUrls(currency, from).map(async ({ url, series }) => {
      const response = await fetchText(url);
      // Unknown series (a currency the Bank does not publish) answers 404.
      return response.status === 200 ? parseBankOfCanada(response.body, series) : new Map<string, number>();
    }),
  );
  for (const part of parts) for (const [date, value] of part) table.set(date, value);
  return table;
}

/** The rate published that day, or on the last business day before it. */
export function rateOn(table: RateTable, date: string): Rate | null {
  for (let back = 0; back <= MAX_GAP; back++) {
    const day = addDays(date, -back);
    const rate = table.get(day);
    if (rate !== undefined) return { rate, date: day, source: "bank-of-canada" };
  }
  return null;
}
