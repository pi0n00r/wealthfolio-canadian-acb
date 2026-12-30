import Decimal from "decimal.js";
import { isAcquisition } from "./activity";
import type { EngineInput, EngineResult, Txn } from "./types";

const D = Decimal.clone({ precision: 40 });
const ZERO: Decimal = new D(0);
export const FILE_ABOVE = 100_000;
export const DETAILED_FROM = 250_000;
const CLOSE_TO = 90_000;

/** Foreign property that is not in Wealthfolio, such as a bank account abroad. In CAD. */
export interface ForeignExtra {
  id: string;
  owner: string;
  year: number;
  description: string;
  /** Three-letter country code. */
  country: string;
  maxCost: string;
  income: string;
  gain: string;
}

/** `none`: under the limit, for what is recorded. `close`: near it. */
export type FilingStatus = "none" | "close" | "simplified" | "detailed";

export interface ForeignHolding {
  key: string;
  symbols: string[];
  name: string;
  country: string;
  maxCost: Decimal;
  endCost: Decimal;
  income: Decimal;
  gain: Decimal;
}

export interface T1135 {
  status: FilingStatus;
  /** Highest total cost across recorded atomic events in the year. */
  maxCost: Decimal;
  maxDate: string | null;
  income: Decimal;
  gain: Decimal;
  countries: { country: string; maxCost: Decimal }[];
  holdings: ForeignHolding[];
  extras: ForeignExtra[];
  /** Held in the year without saying where the company or fund is resident. */
  unknown: { key: string; symbols: string[]; name: string }[];
  incomplete: boolean;
  approximate: boolean;
  rulesQualified: boolean;
}

const value = (text: string | null): Decimal => {
  try {
    const parsed = new D(text || 0);
    return parsed.isFinite() ? parsed : ZERO;
  } catch {
    return ZERO;
  }
};
const tag = (text: string | null) => (text ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");

/** Income before foreign tax was withheld, reinvested dividends included. */
function incomeOf(t: Txn): Decimal | null | undefined {
  const type = tag(t.type);
  const subtype = tag(t.subtype);
  if (!t.posted || !["DIVIDEND", "INTEREST"].includes(type) || subtype === "RETURN_OF_CAPITAL") return undefined;
  const number = (text: string | null): Decimal | null => {
    if (text === null || !text.trim()) return null;
    try { const n = new D(text); return n.isFinite() ? n : null; } catch { return null; }
  };
  let net = number(t.amount);
  if (net === null) {
    if (t.amount !== null && t.amount.trim()) return null;
    const units = number(t.quantity), price = number(t.unitPrice);
    if (units === null || price === null) return null;
    net = units.times(price);
  }
  const fee = t.fee === null || !t.fee.trim() ? ZERO : number(t.fee);
  const tax = t.tax === null || !t.tax.trim() ? ZERO : number(t.tax);
  if (fee === null || tax === null) return null;
  return net.plus(fee.abs()).plus(tax.abs());
}

/** `country` gives "CAN", another code, or null when nobody has said. */
export function t1135(
  input: EngineInput, result: EngineResult, country: (key: string) => string | null, extras: ForeignExtra[], owner: string, year: number,
): T1135 {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const toKey = (id: string) => input.sameSecurity.find((g) => g.includes(id))?.[0] ?? id;
  const named = new Map<string, { symbols: Set<string>; name: string }>();
  for (const t of input.txns) {
    const key = toKey(t.assetId);
    const entry = named.get(key) ?? { symbols: new Set<string>(), name: t.name || t.symbol };
    entry.symbols.add(t.symbol);
    named.set(key, entry);
  }
  const label = (key: string) => ({ key, symbols: [...(named.get(key)?.symbols ?? [key])].sort(), name: named.get(key)?.name ?? key });

  // The pooled engine buys before selling on untimed days. That exposes a
  // conservative intraday peak, but cannot establish the real transaction order.
  const relevant = input.txns.filter(t=>t.posted && t.date >= from && t.date <= to && t.date <= input.today && input.accounts.some(a=>a.id === t.accountId && a.owner === owner && a.treatment === "taxable") && country(toKey(t.assetId)) !== "CAN");
  const mixedDay = relevant.some(t=>isAcquisition(t) && relevant.some(s=>s.date === t.date && s.type === "SELL"));
  const mine = result.costs.filter((c) => c.owner === owner && c.date <= to && c.date <= input.today);
  const start = new Map<string, Decimal>();
  const days = new Map<string, typeof mine>();
  const used = new Set<string>();
  let incomplete = result.warnings.some(w=>w.level === "error" && (!w.owner || w.owner === owner))
    || relevant.some(t=>t.type === "OPENING");
  // A midyear balance cannot prove maxima or income earlier in that year.
  const taxableOwners = new Set(input.accounts.filter(a=>a.treatment==="taxable").map(a=>a.owner));
  if (extras.some(e=>e.year===year && !taxableOwners.has(e.owner))) incomplete = true;
  const flagged = new Map<string, boolean>();
  for (const c of mine) {
    if (c.date < from) {
      start.set(c.key, c.cost);
      flagged.set(c.key, c.incomplete);
    } else {
      const event = c.date + "|" + String(c.sequence ?? 0).padStart(12,"0");
      days.set(event, [...(days.get(event) ?? []), c]);
      used.add(c.key);
    }
  }
  for (const [key, cost] of start) if (cost.gt(0) || flagged.get(key)) used.add(key);
  // Bought and sold within one day, it leaves no end-of-day cost but still counts as held.
  const sold = result.dispositions.filter((d) => d.owner === owner && d.year === year && d.date <= input.today);
  for (const d of sold) used.add(d.key);

  const unknown = [...used].filter((k) => country(k) === null).map(label);
  const foreign = new Map<string, ForeignHolding>();
  for (const key of used) {
    const code = country(key);
    if (code === null || code === "CAN") continue;
    const cost = start.get(key) ?? ZERO;
    if (flagged.get(key)) incomplete = true;
    foreign.set(key, { ...label(key), country: code, maxCost: cost, endCost: cost, income: ZERO, gain: ZERO });
  }

  const ownExtras = extras.filter((e) => e.owner === owner && e.year === year);
  const fixed = ownExtras.reduce((sum, e) => sum.plus(value(e.maxCost)), ZERO);
  const perCountry = new Map<string, Decimal>();
  let maxCost: Decimal = ZERO;
  let maxDate: string | null = null;
  const measure = (date: string) => {
    let total = ZERO;
    const now = new Map<string, Decimal>();
    for (const h of foreign.values()) {
      total = total.plus(h.endCost);
      now.set(h.country, (now.get(h.country) ?? ZERO).plus(h.endCost));
    }
    for (const [code, cost] of now) perCountry.set(code, D.max(perCountry.get(code) ?? ZERO, cost));
    if (total.gt(maxCost)) {
      maxCost = total;
      maxDate = date;
    }
  };
  measure(from);
  for (const date of [...days.keys()].sort()) {
    for (const c of days.get(date)!) {
      const h = foreign.get(c.key);
      if (!h) continue;
      h.endCost = c.cost;
      h.maxCost = D.max(h.maxCost, c.cost);
      if (c.incomplete) incomplete = true;
    }
    measure(date.slice(0,10));
  }

  const taxable = new Set(input.accounts.filter((a) => a.treatment === "taxable" && a.owner === owner).map((a) => a.id));
  for (const t of input.txns) {
    if (!taxable.has(t.accountId) || t.date < from || t.date > to || t.date > input.today) continue;
    const key = toKey(t.assetId);
    if (country(key) === "CAN") continue;
    const amount = incomeOf(t);
    if (amount === undefined) continue;
    if (amount === null) { incomplete = true; continue; }
    let h = foreign.get(key);
    if (!h) {
      // A dividend can arrive after the last share was sold.
      const code = country(key);
      if (code === "CAN" || used.has(key)) continue;
      if (code === null) {
        used.add(key);
        unknown.push(label(key));
        continue;
      }
      h = { ...label(key), country: code, maxCost: ZERO, endCost: ZERO, income: ZERO, gain: ZERO };
      foreign.set(key, h);
    }
    const rate = input.rate(t.currency, t.date);
    if (rate) h.income = h.income.plus(amount.times(rate.rate));
    else incomplete = true;
  }
  for (const d of sold) {
    const h = foreign.get(d.key);
    if (!h) continue;
    h.gain = h.gain.plus(d.gain);
    if (d.incomplete) incomplete = true;
  }

  for (const e of ownExtras) perCountry.set(e.country, (perCountry.get(e.country) ?? ZERO).plus(value(e.maxCost)));
  maxCost = maxCost.plus(fixed);
  const holdings = [...foreign.values()].sort((a, b) => b.maxCost.cmp(a.maxCost));
  const sum = (pick: "income" | "gain") =>
    holdings.reduce((total, h) => total.plus(h[pick]), ownExtras.reduce((total, e) => total.plus(value(e[pick])), ZERO));
  return {
    status: maxCost.gte(DETAILED_FROM) ? "detailed" : maxCost.gt(FILE_ABOVE) ? "simplified" : maxCost.gte(CLOSE_TO) ? "close" : "none",
    maxCost, maxDate, income: sum("income"), gain: sum("gain"),
    countries: [...perCountry].map(([code, cost]) => ({ country: code, maxCost: cost })).filter((c) => c.maxCost.gt(0)).sort((a, b) => b.maxCost.cmp(a.maxCost)),
    holdings, extras: ownExtras, unknown, incomplete, approximate: ownExtras.length > 0 || mixedDay, rulesQualified: year >= 2015 && year <= 2026,
  };
}
