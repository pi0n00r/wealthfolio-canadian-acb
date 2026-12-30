import Decimal from "decimal.js";
import { addDays } from "./dates";
import { calculate } from "./engine";
import type { Disposition, EngineInput, EngineResult, Held, Note, Position, Purchase, Rate, Txn } from "./types";

const D = Decimal.clone({ precision: 40 });
const ZERO = new D(0);
const WINDOW = 30;
/** First day that is clear of the 30 days even if the settlement dates differ a little from the recorded ones. */
const SAFE = WINDOW + 4;
const MARK = "presale:";

export interface Quote {
  price: Decimal.Value;
  currency: string;
  rate: Rate;
}
export type Quotes = Map<string, Quote>;

export interface Outcome {
  units: Decimal;
  /** Loss (or gain) before the rule, in CAD. */
  gainBeforeRules: Decimal;
  denied: Decimal;
  /** The part of `denied` that is gone for good. */
  lost: Decimal;
  gain: Decimal;
  /** The part of the units whose loss is denied, 0 to 1. */
  fraction: Decimal;
  notes: Note[];
  /** Earlier sales whose denied loss would change. */
  changed: { sale: Disposition; before: Decimal; after: Decimal }[];
}

/** `clear`: no recent purchase. `similar`: only a fund on the same index was bought. `all-or-wait`: only selling part of it is denied. `risk`: selling all is denied too. */
export type Outlook = "clear" | "similar" | "all-or-wait" | "risk";

export interface Candidate {
  position: Position;
  /** Null when Wealthfolio has no price. */
  all: Outcome | null;
  outlook: Outlook;
  /** Purchases in the last 30 days by the owner or their spouse, newest first. */
  recent: Purchase[];
  /** Everywhere else the owner or their spouse holds it. */
  elsewhere: Held[];
  /** Accounts that bought it more than once in the last 90 days. */
  habits: { accountName: string; times: number }[];
  /** Other funds on the same index, which the CRA may treat as the same property. */
  similar: { recent: Purchase[]; held: Held[] };
  /** From this day any amount can be sold, if nobody buys before then. Null when that is already so. */
  safeToSell: string | null;
}

export const safeToBuyBack = (sold: string) => addDays(sold, SAFE);

/** Securities that follow the same index as `key`, without `key` itself. */
export function similarKeys(input: EngineInput, key: string): Set<string> {
  const toKey = (id: string) => input.sameSecurity.find((g) => g.includes(id))?.[0] ?? id;
  const groups = (input.sameIndex ?? []).map(g=>g.map(toKey));
  const keys = new Set([toKey(key)]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of groups) if (group.some(k=>keys.has(k))) for (const k of group) {
      if (!keys.has(k)) { keys.add(k); changed = true; }
    }
  }
  keys.delete(toKey(key));
  return keys;
}

const household = (input: EngineInput, owner: string) =>
  new Set([owner, ...input.spouses.filter((p) => p.includes(owner)).flat()]);

/** Only the transactions that can affect one security, so a sale can be tried out quickly. */
function narrow(input: EngineInput, key: string): EngineInput {
  const group = new Set([key, ...input.sameSecurity.filter((g) => g.includes(key)).flat()]);
  const moves = (t: Txn) => /TRANSFER|CONVERSION/i.test(`${t.type} ${t.subtype ?? ""}`);
  if (input.txns.some((t) => group.has(t.assetId) && moves(t))) {
    // Shares may have come from another security, whose cost they carry.
    for (const t of input.txns) if (moves(t)) group.add(t.assetId);
    for (const g of input.sameSecurity) if (g.some((id) => group.has(id))) for (const id of g) group.add(id);
  }
  return { ...input, txns: input.txns.filter((t) => group.has(t.assetId)) };
}

/**
 * Try out a sale today by adding it to the real transactions and running the
 * same calculation as the Sales tab. `units` of null sells everything taxable.
 * Assumes nobody in the household buys in the next 30 days.
 */
export function trySale(input: EngineInput, held: Held[], owner: string, key: string, units: Decimal | null, quotes: Quotes): Outcome | null {
  // Taken from each account in turn: one large sale in a single account would leave the others looking unsold.
  const places = held
    .filter((h) => h.key === key && h.owner === owner && !h.registered)
    .sort((a, b) => b.units.cmp(a.units));
  let left: Decimal = units ?? places.reduce((sum, h) => sum.plus(h.units), ZERO);
  const sales: Txn[] = [];
  const rates = new Map<string, Rate>();
  for (const h of places) {
    const take = D.min(left, h.units);
    if (take.lte(0)) continue;
    const quote = quotes.get(h.assetId);
    if (!quote) return null;
    rates.set(quote.currency, quote.rate);
    const amount = take.times(quote.price).toString();
    sales.push({
      id: `${MARK}${sales.length}`, accountId: h.accountId, date: input.today, timestamp: `${input.today}T99`,
      type: "SELL", subtype: null, posted: true, assetId: h.assetId, symbol: h.assetId, name: "",
      quantity: take.toString(), unitPrice: null, amount, fee: null, tax: null, currency: quote.currency,
    });
    left = left.minus(take);
  }
  if (sales.length === 0) return null;

  const near = narrow(input, key);
  const rate: EngineInput["rate"] = (currency, date) =>
    (date === input.today ? rates.get(currency) : undefined) ?? input.rate(currency, date);
  const before = calculate({ ...near, rate });
  const after = calculate({ ...near, rate, txns: [...near.txns, ...sales] });

  const mine = after.dispositions.filter((d) => d.id.startsWith(MARK));
  const sum = (pick: "units" | "gainBeforeRules" | "denied" | "lost" | "gain") => mine.reduce((total, d) => total.plus(d[pick]), ZERO as Decimal);
  const loss = mine.reduce((total, d) => total.plus(D.min(d.gainBeforeRules, 0).neg()), ZERO as Decimal);
  const denied = sum("denied");
  const old = new Map(before.dispositions.map((d) => [d.id, d]));
  const notes = new Map(mine.flatMap((d) => d.notes).map((n) => [n.code, n]));
  return {
    units: sum("units"), gainBeforeRules: sum("gainBeforeRules"), denied, lost: sum("lost"), gain: sum("gain"),
    fraction: loss.gt(0) ? denied.div(loss) : ZERO,
    notes: [...notes.values()],
    changed: after.dispositions.flatMap((d) => {
      const was = old.get(d.id);
      return was && was.denied.minus(d.denied).abs().gte("0.01") ? [{ sale: d, before: was.denied, after: d.denied }] : [];
    }),
  };
}

const PENNY: Quote = { price: "0.0001", currency: "CAD", rate: { rate: 1, date: "", source: "cad" } };

/** Taxable holdings that would be sold at a loss today, and what stands in the way. */
export function candidates(input: EngineInput, base: EngineResult, quotes: Quotes): { list: Candidate[]; gains: number; unpriced: number } {
  const list: Candidate[] = [];
  let gains = 0;
  let unpriced = 0;
  for (const position of base.positions) {
    const { owner, key } = position;
    const own = base.held.filter((h) => h.key === key && h.owner === owner && !h.registered);
    const priced = own.length > 0 && own.every((h) => quotes.has(h.assetId));
    if (priced) {
      const value = own.reduce((sum, h) => {
        const q = quotes.get(h.assetId)!;
        return sum.plus(h.units.times(q.price).times(q.rate.rate));
      }, ZERO as Decimal);
      if (value.gte(position.acb)) {
        gains++;
        continue;
      }
    }
    const people = household(input, owner);
    const buys = base.purchases.filter((p) => p.key === key && people.has(p.owner)).sort((a, b) => b.date.localeCompare(a.date));
    const recent = buys.filter((p) => p.date >= addDays(input.today, -WINDOW));
    const alike = similarKeys(input, key);
    const similar = {
      recent: base.purchases
        .filter((p) => alike.has(p.key) && people.has(p.owner) && p.date >= addDays(input.today, -WINDOW))
        .sort((a, b) => b.date.localeCompare(a.date)),
      held: base.held.filter((h) => alike.has(h.key) && people.has(h.owner)),
    };
    if (!priced && recent.length === 0 && similar.recent.length === 0) {
      unpriced++;
      continue;
    }
    const all = priced ? trySale(input, base.held, owner, key, null, quotes) : null;
    // Without a price, a sale for almost nothing still shows which share of a loss would be denied.
    const test = all ?? trySale(input, base.held, owner, key, null, new Map(own.map((h) => [h.assetId, PENNY])));
    const times = new Map<string, number>();
    for (const p of buys) if (p.date >= addDays(input.today, -90)) times.set(p.accountName, (times.get(p.accountName) ?? 0) + 1);
    const last = [buys[0]?.date, similar.recent[0]?.date].filter((d) => d !== undefined).sort().at(-1);
    const safe = last ? addDays(last, SAFE) : null;
    list.push({
      position, all, recent, similar,
      outlook: recent.length === 0 ? (similar.recent.length > 0 ? "similar" : "clear") : test?.denied.gt(0) ? "risk" : "all-or-wait",
      elsewhere: base.held.filter((h) => h.key === key && people.has(h.owner) && (h.registered || h.owner !== owner)),
      habits: [...times].filter(([, n]) => n > 1).map(([accountName, n]) => ({ accountName, times: n })),
      safeToSell: recent.length + similar.recent.length > 0 && safe && safe > input.today ? safe : null,
    });
  }
  const size = (c: Candidate) => c.all?.gainBeforeRules.toNumber() ?? 0;
  return { list: list.sort((a, b) => size(a) - size(b)), gains, unpriced };
}

/** Recent sales at a loss that a purchase in the next days could still turn superficial. */
export const waiting = (base: EngineResult, today: string): Disposition[] =>
  base.dispositions.filter((d) => d.kind === "sale" && d.gainBeforeRules.isNegative() && d.date <= today && safeToBuyBack(d.date) > today);
