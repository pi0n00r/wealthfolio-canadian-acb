import Decimal from "decimal.js";
import { isAcquisition } from "./activity";
import { addDays, approximateSettlement, daysBetween, yearOf } from "./dates";
import type {
  AuditEntry,
  CostPoint,
  Disposition,
  EngineAccount,
  EngineInput,
  EngineResult,
  Held,
  Note,
  Position,
  Purchase,
  Txn,
  Warning,
} from "./types";

const D = Decimal.clone({ precision: 40 });
type Dec = Decimal;
const ZERO: Dec = new D(0);
/** Unit differences below this are rounding noise from broker exports. */
const EPS = new D("0.000001");
const WINDOW = 30;
/** Two halves of a transfer may be booked this many days apart. */
const TRANSFER_DAYS = 10;

const num = (value: string | null | undefined): Dec | null => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  try {
    const parsed = new D(value);
    return parsed.isFinite() ? parsed : null;
  } catch {
    return null;
  }
};
const abs = (value: string | null | undefined): Dec | null => num(value)?.abs() ?? null;
const min = (...values: Dec[]): Dec => values.reduce((a, b) => (b.lt(a) ? b : a));
const canon = (text: string | null) => (text ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");

/** OCC option symbols, e.g. AAPL251219C00200000. */
const isOption = (symbol: string) => /^[A-Z.]{1,6}\d{6}[CP]\d{8}$/.test(symbol.replace(/\s+/g, ""));

interface Base {
  txn: Txn;
  account: EngineAccount;
  key: string;
  date: string;
  /** Place within the day; see `ORDER`. */
  rank: number;
  seq: number;
}
type Ev = Base &
  (
    | { kind: "opening"; units: Dec; cost: Dec }
    | { kind: "split"; ratio: Dec }
    | { kind: "acquire"; units: Dec; cost: Dec | null; window: boolean }
    | { kind: "sell"; units: Dec; proceeds: Dec | null; outlays: Dec }
    | { kind: "roc" | "notional"; amount: Dec | null; slip?: "unit" | "total" }
    | { kind: "move"; units: Dec; to: EngineAccount; toAsset: string }
    | { kind: "spouse"; units: Dec; to: EngineAccount; toAsset: string }
    | { kind: "leave"; units: Dec }
    | { kind: "convert"; units: Dec; toKey: string; toAsset: string; toUnits: Dec }
  );

const ORDER = { opening: -1, split: 0, move: 1, spouse: 1, acquire: 2, convert: 3, notional: 4, roc: 4, sell: 5, leave: 6 };

type Sell = Extract<Ev, { kind: "sell" }>;

interface Pool {
  owner: string;
  key: string;
  units: Dec;
  cost: Dec;
  incomplete: boolean;
  yearAcquired: number | null;
  symbols: Set<string>;
  name: string;
  /** Denied losses waiting for the replacement shares to be bought. */
  pending: Dec;
}

export function calculate(input: EngineInput): EngineResult {
  const warnings: Warning[] = [];
  const dispositions: Disposition[] = [];
  const history: AuditEntry[] = [];
  const costs: CostPoint[] = [];
  const accounts = new Map(
    input.accounts.filter((a) => a.treatment !== "ignore").map((a) => [a.id, a]),
  );
  const keyOf = new Map<string, string>();
  for (const group of input.sameSecurity) for (const id of group) keyOf.set(id, group[0]!);
  const toKey = (assetId: string) => keyOf.get(assetId) ?? assetId;

  const spouseOf = new Map<string, string>();
  for (const [a, b] of input.spouses) {
    spouseOf.set(a, b);
    spouseOf.set(b, a);
  }
  /** The owner and their spouse: whose purchases can make a loss superficial. */
  const isAffiliated = (owner: string, other: string) =>
    owner === other || spouseOf.get(owner) === other;

  const warn = (level: Warning["level"], code: string, text: string, txn?: Txn) =>
    warnings.push({
      level,
      code,
      text,
      ...(txn && {
        symbol: txn.symbol,
        date: txn.date,
        owner: accounts.get(txn.accountId)?.owner,
      }),
    });

  for (const account of accounts.values()) {
    if (!account.hasTransactions) {
      warn(
        "error",
        "no-transactions",
        `${account.name} has no transaction history here (it is archived or tracks holdings only), so its purchases and sales are missing from these results. Unarchive it, or leave it out in Setup if it never held taxable shares.`,
      );
    }
  }

  let poolsRef = new Map<string, Pool>();
  const incompletePools = new Set<string>();
  const deniedSales: { key: string; owner: string; date: string; units: Dec }[] = [];
  const events = toEvents();
  const priorAcquisitions: Ev[] = (input.priorAcquisitions??[]).flatMap((txn,seq)=>{
    const account=accounts.get(txn.accountId), quantity=abs(txn.quantity);
    if(!account || !quantity || !txn.posted)return [];
    return [{txn,account,key:toKey(txn.assetId),date:txn.date,rank:ORDER.acquire,seq,kind:"acquire" as const,units:quantity,cost:null,window:true}];
  });
  const acquisitionEvents=[...priorAcquisitions,...events];
  const splits = collectSplits();
  const units = replayUnits();
  checkSlips();
  runPools();

  return {
    dispositions,
    history,
    costs,
    positions: positions(),
    held: held(),
    purchases: purchases(),
    warnings: dedupe(warnings),
  };

  // ---------------------------------------------------------------- reading

  function toEvents(): Ev[] {
    const out: Ev[] = [];
    const transfers: Txn[] = [];
    const conversions: Txn[] = [];
    let drafts = 0;

    const txns = input.txns
      .filter((t) => accounts.has(t.accountId) && t.assetId)
      .sort((a, b) => a.date.localeCompare(b.date) || a.timestamp.localeCompare(b.timestamp));

    txns.forEach((txn, seq) => {
      const type = canon(txn.type);
      const subtype = canon(txn.subtype);
      const moves =
        ["OPENING", "BUY", "SELL", "SPLIT", "TRANSFER_IN", "TRANSFER_OUT", "ADJUSTMENT"].includes(type) ||
        ["DRIP", "DIVIDEND_IN_KIND", "RETURN_OF_CAPITAL", "STAKING_REWARD"].includes(subtype);
      if (!moves) return;
      if (!txn.posted) {
        drafts++;
        return;
      }
      if (isOption(txn.symbol)) {
        warn("review", "option", `${txn.symbol}: options are not supported and were left out. Work out their gains separately.`, { ...txn, date: "" });
        return;
      }
      const account = accounts.get(txn.accountId)!;
      const base = { txn, account, key: toKey(txn.assetId), date: txn.date, seq };
      const parsedQuantity = abs(txn.quantity);
      if ((type === "SELL" || isAcquisition(txn)) && (!parsedQuantity || parsedQuantity.isZero())) {
        warn("error", "missing-quantity", txn.symbol + ": " + type + " on " + txn.date + " has no positive, valid quantity. Resolve the source before calculating tax.", txn);
        incompletePools.add(account.owner + "\u0000" + base.key);
        const spouse = spouseOf.get(account.owner);
        if (spouse) incompletePools.add(spouse + "\u0000" + base.key);
        return;
      }
      const quantity = parsedQuantity ?? ZERO;
      const price = abs(txn.unitPrice);
      const amount = abs(txn.amount);
      const charges = (abs(txn.fee) ?? ZERO).plus(abs(txn.tax) ?? ZERO);
      const gross = !/BOND|DEBT|FIXED_INCOME/.test(txn.instrumentType??"") && price && price.gt(0) ? price.times(quantity) : null;
      const push = (ev: DistributiveOmit<Ev, keyof Base>) =>
        out.push({ ...base, rank: ORDER[ev.kind], ...ev } as Ev);

      if (type === "OPENING") {
        push({ kind: "opening", units: quantity, cost: num(txn.taxCostCad) ?? ZERO });
      } else if (type === "BUY") {
        if (quantity.isZero()) return;
        const cost = amount && amount.gt(0) ? amount.minus(num(txn.accruedInterest) ?? ZERO) : (gross?.plus(charges) ?? null);
        const quoted = gross?.plus(charges);
        if (cost && quoted && cost.minus(quoted).abs().gt(D.max(1, quoted.times("0.01")))) {
          warn("review", "amount-mismatch", `Purchase of ${txn.symbol} on ${txn.date}: the cash paid differs from units × price plus fees by more than 1%. The cash paid was used.`, txn);
        }
        push({ kind: "acquire", units: quantity, cost, window: true });
      } else if (type === "SELL") {
        if (quantity.isZero()) return;
        const proceeds = amount ? amount.plus(charges).minus(num(txn.accruedInterest) ?? ZERO) : gross;
        if (proceeds && gross && proceeds.minus(gross).abs().gt(D.max(1, gross.times("0.01")))) {
          warn("review", "amount-mismatch", `Sale of ${txn.symbol} on ${txn.date}: the cash received differs from units × price by more than 1%. The cash received was used.`, txn);
        }
        push({ kind: "sell", units: quantity, proceeds, outlays: charges });
      } else if (type === "SPLIT") {
        const ratio = amount && amount.gt(0) ? amount : quantity;
        if (ratio.gt(0)) push({ kind: "split", ratio });
        else warn("error", "split-ratio", `Split of ${txn.symbol} on ${txn.date} has no ratio and was skipped.`, txn);
      } else if (subtype === "RETURN_OF_CAPITAL") {
        // A cash return of capital recovers its gross amount; an adjustment its amount.
        const value = num(txn.amount);
        push({ kind: "roc", amount: value && type === "DIVIDEND" ? value.plus(charges) : value });
      } else if (type === "ADJUSTMENT" && subtype === "NOTIONAL_DISTRIBUTION") {
        push({ kind: "notional", amount: num(txn.amount) });
      } else if (type === "ADJUSTMENT" && subtype.startsWith("CONVERSION_")) {
        conversions.push(txn);
      } else if (["DRIP", "DIVIDEND_IN_KIND", "STAKING_REWARD"].includes(subtype)) {
        // The amount reinvested is the cost; the price is often rounded. When the two
        // are far apart the amount is something else (tax withheld, cash in lieu).
        const reinvested = amount?.gt(0) && (!gross || amount.minus(gross).abs().lte(gross.times("0.01")));
        if (!quantity.isZero()) push({ kind: "acquire", units: quantity, cost: reinvested ? amount : gross, window: true });
      } else if (type.startsWith("TRANSFER_") && !quantity.isZero()) {
        transfers.push(txn);
      }
    });

    if (drafts > 0) {
      warn("review", "drafts", `${drafts} pending or draft transaction${drafts === 1 ? " was" : "s were"} left out.`);
    }
    const seqOf = new Map(txns.map((t, i) => [t.id, i]));
    pairTransfers(transfers, out, seqOf);
    pairConversions(conversions, out, seqOf);
    slipEvents(out);
    return sortEvents(out, ev => {
      warn("error", "distribution-order", `${ev.txn.symbol}: confirm the order of the return of capital or notional distribution and purchases/sales on ${ev.date} before using these gains.`, ev.txn);
      incompletePools.add(ev.account.owner + "\u0000" + ev.key);
    });
  }

  /** Slips act before that day's trades, and reinvested amounts before returns of capital. */
  function slipEvents(out: Ev[]) {
    const owners = new Map<string, EngineAccount>();
    for (const a of accounts.values()) if (a.treatment === "taxable" && !owners.has(a.owner)) owners.set(a.owner, a);
    for (const slip of input.slips ?? []) {
      if (slip.date > input.today) continue;
      for (const [owner, account] of owners) {
        if (slip.basis === "total" && slip.owner !== owner) continue;
        const txn: Txn = {
          id: `slip:${slip.id}:${owner}`, accountId: account.id, date: slip.date, timestamp: slip.date, type: "SLIP", subtype: null,
          posted: true, assetId: slip.assetId, symbol: slip.symbol, name: "", quantity: null, unitPrice: null, amount: null,
          fee: null, tax: null, currency: slip.currency, evidence: slip.evidence ? [slip.evidence] : [], dateSource: "issuer distribution date",
        };
        const base = { txn, account, key: toKey(slip.assetId), date: slip.date, seq: 0, slip: slip.basis };
        const reinvested = num(slip.reinvested);
        const roc = num(slip.roc);
        if (reinvested && !reinvested.isZero()) out.push({ ...base, kind: "notional", rank: -2, amount: reinvested });
        if (roc && !roc.isZero()) out.push({ ...base, kind: "roc", rank: -1, amount: roc });
      }
    }
  }

  /** Slips that repeat what is already recorded, or that come after a sale they should have changed. */
  function checkSlips() {
    const seen = new Set<string>();
    for (const slip of input.slips ?? []) {
      if (slip.date > input.today) continue;
      const key = toKey(slip.assetId);
      const year = slip.date.slice(0, 4);
      const about = { symbol: slip.symbol, date: slip.date };
      const add = (code: string, text: string) => warnings.push({ level: "error", code, text, ...about });
      if (slip.basis === "total" && ![...accounts.values()].some(a=>a.treatment==="taxable" && a.owner===slip.owner))
        add("slip-owner", "This person-total T3 entry references an owner without a taxable account. Resolve ownership before calculating tax.");
      // Brokers book a year's reinvested distribution as late as the next winter.
      const from = `${year}-04-01`;
      const to = `${Number(year) + 1}-03-31`;
      const recorded = events.filter((e) => (e.kind === "roc" || e.kind === "notional") && !e.slip && e.account.treatment === "taxable" &&
        e.key === key && (slip.basis === "unit" || e.account.owner === slip.owner) &&
        ((e.date >= from && e.date <= to) || Math.abs(daysBetween(slip.date, e.date)) <= 45));
      if (recorded.length > 0) {
        const list = recorded.map((e) => `${(e as { amount: Dec | null }).amount?.toFixed(2) ?? "?"} ${e.txn.currency} on ${e.date} in ${e.account.name}`).join(", ");
        add("slip-duplicate", `${slip.symbol}: Wealthfolio already records ${list}. If that is the same distribution as the T3 entry dated ${slip.date}, remove the entry. If another account held the fund and records nothing, enter only that account's part, as one person's total.`);
      }
      const id = [key, slip.date, slip.basis === "unit" ? "" : slip.owner].join("|");
      if (seen.has(id)) add("slip-duplicate", `${slip.symbol}: there are two T3 entries for ${slip.date}. Check that the same amount is not counted twice.`);
      seen.add(id);
      if (slip.basis !== "total") continue;
      if ((input.slips ?? []).some((s) => s.basis === "unit" && toKey(s.assetId) === key && s.date.startsWith(year))) {
        add("slip-duplicate", `${slip.symbol}: ${year} has both per-unit and total T3 entries. Check that the same amount is not counted twice.`);
      }
      const sale = events.find((e) => e.kind === "sell" && e.key === key && e.account.owner === slip.owner &&
        e.account.treatment === "taxable" && e.date.startsWith(year) && e.date < slip.date);
      if (sale) add("slip-after-sale", `${slip.symbol}: ${slip.owner} sold some on ${sale.date}, before the T3 total dated ${slip.date}, so that sale's gain does not include it. For an exact result, enter each distribution per unit on its own date.`);
    }
  }

  function pairTransfers(transfers: Txn[], out: Ev[], seqOf: Map<string, number>) {
    const ins = transfers.filter((t) => canon(t.type) === "TRANSFER_IN");
    const outs = transfers.filter((t) => canon(t.type) === "TRANSFER_OUT");
    const used = new Set<string>();
    const qty = (t: Txn) => abs(t.quantity)!;
    const base = (txn: Txn, account: EngineAccount, date: string) => ({
      txn, account, key: toKey(txn.assetId), date, seq: seqOf.get(txn.id) ?? 0,
    });

    const match = (o: Txn): Txn | undefined => {
      const linked = ins.find((i) => !used.has(i.id) && (i.id === o.pairId || i.pairId === o.id));
      if (linked) return linked;
      return ins
        .filter((i) =>
          !used.has(i.id) && !i.pairId && toKey(i.assetId) === toKey(o.assetId) &&
          qty(i).minus(qty(o)).abs().lte(EPS) &&
          Math.abs(daysBetween(o.date, i.date)) <= TRANSFER_DAYS)
        .sort((a, b) => Math.abs(daysBetween(o.date, a.date)) - Math.abs(daysBetween(o.date, b.date)))[0];
    };

    const leave = (o: Txn, reason: string) => {
      const account = accounts.get(o.accountId)!;
      out.push({ ...base(o, account, o.date), rank: ORDER.leave, kind: "leave", units: qty(o) });
      if (account.treatment === "taxable") warn("review", "transfer-out", `${o.symbol} left ${account.name} on ${o.date} ${reason}`, o);
    };
    const arrive = (i: Txn, reason: string) => {
      const account = accounts.get(i.accountId)!;
      const price = abs(i.unitPrice);
      const amount = abs(i.amount);
      const cost = price?.gt(0) ? price.times(qty(i)) : amount?.gt(0) ? amount : null;
      out.push({ ...base(i, account, i.date), rank: ORDER.acquire, kind: "acquire", units: qty(i), cost, window: false });
      if (account.treatment === "taxable") warn("review", "transfer-in", `${i.symbol} arrived in ${account.name} on ${i.date} ${reason}`, i);
    };

    for (const o of outs) {
      const i = match(o);
      if (!i || toKey(i.assetId) !== toKey(o.assetId) || !qty(i).minus(qty(o)).abs().lte(EPS)) {
        leave(o, "with no matching arrival. It was taken out at cost with no gain or loss. If it was a gift, a contribution to a registered account or a sale, work out the gain yourself.");
        continue;
      }
      used.add(i.id);
      const from = accounts.get(o.accountId)!;
      const to = accounts.get(i.accountId)!;
      // Units in transit still belong to the owner, so both halves act on the earlier day.
      const date = o.date < i.date ? o.date : i.date;
      if (from.treatment === to.treatment && from.owner === to.owner) {
        out.push({ ...base(o, from, date), rank: ORDER.move, kind: "move", units: qty(o), to, toAsset: i.assetId });
      } else if (from.treatment === "taxable" && to.treatment === "taxable" && spouseOf.get(from.owner) === to.owner) {
        out.push({ ...base(o, from, date), rank: ORDER.spouse, kind: "spouse", units: qty(o), to, toAsset: i.assetId });
        warn("review", "spouse-transfer", `${o.symbol} moved from ${from.owner} to ${to.owner} on ${date}. It was carried over at cost, the default between spouses. Later gains may still be taxed to ${from.owner} under the attribution rules.`, o);
      } else if (from.treatment === "registered" && to.treatment === "registered") {
        out.push({ ...base(o, from, date), rank: ORDER.move, kind: "move", units: qty(o), to, toAsset: i.assetId });
      } else if (to.treatment === "registered") {
        leave(o, `for ${to.name}, a registered account. That counts as a sale at market value: a gain is taxable and a loss is denied. It was taken out at cost here, so work out the gain yourself.`);
        arrive(i, "");
      } else {
        leave(o, `for ${to.name}. It was taken out at cost with no gain or loss. A transfer to another person usually counts as a sale at market value, so work out the gain yourself.`);
        arrive(i, `from ${from.name}. Its cost was taken from the price on the transfer, which should be the market value that day.`);
      }
    }
    for (const i of ins) {
      if (!used.has(i.id)) {
        arrive(i, "with no matching departure. Its cost was taken from the price on the transfer. Check that this is your real adjusted cost base.");
      }
    }
  }

  function pairConversions(rows: Txn[], out: Ev[], seqOf: Map<string, number>) {
    const ins = rows.filter((t) => canon(t.subtype) === "CONVERSION_IN");
    const used = new Set<string>();
    for (const o of rows.filter((t) => canon(t.subtype) === "CONVERSION_OUT")) {
      const i = ins.find((x) => !used.has(x.id) && x.accountId === o.accountId && (x.id === o.pairId || x.pairId === o.id));
      const outUnits = abs(o.quantity);
      const inUnits = i && abs(i.quantity);
      if (!i || !outUnits?.gt(0) || !inUnits?.gt(0)) {
        warn("error", "conversion", `Conversion of ${o.symbol} on ${o.date} has no matching second half and was skipped.`, o);
        continue;
      }
      used.add(i.id);
      const account = accounts.get(o.accountId)!;
      out.push({
        txn: o, account, key: toKey(o.assetId), date: o.date, seq: seqOf.get(o.id) ?? 0, rank: ORDER.convert,
        kind: "convert", units: outUnits, toKey: toKey(i.assetId), toAsset: i.assetId, toUnits: inUnits,
      });
      if (account.treatment === "taxable") {
        warn("review", "conversion", `${o.symbol} was converted to ${i.symbol} on ${o.date} at cost. Check that this exchange was tax-deferred: most switches between different funds are taxable sales.`, o);
      }
    }
    for (const i of ins) {
      if (!used.has(i.id)) warn("error", "conversion", `Conversion into ${i.symbol} on ${i.date} has no matching first half and was skipped.`, i);
    }
  }

  // -------------------------------------------------------- splits and units

  /** Split rows of one asset within a few days of each other are the same split. */
  function collectSplits(): Map<string, { date: string; ratio: Dec }[]> {
    const map = new Map<string, { date: string; ratio: Dec }[]>();
    for (const ev of events) {
      if (ev.kind !== "split") continue;
      const list = map.get(ev.txn.assetId) ?? [];
      const last = list.at(-1);
      if (last && daysBetween(last.date, ev.date) <= 5) {
        if (!last.ratio.eq(ev.ratio)) {
          warn("error", "split-mismatch", `${ev.txn.symbol}: accounts record different ratios for the split around ${ev.date}.`, ev.txn);
        } else if (last.date !== ev.date) {
          warn("review", "split-dates", `${ev.txn.symbol}: accounts record the split on different days (${last.date} and ${ev.date}). A sale between those days would use a wrong average.`, ev.txn);
        }
        continue;
      }
      list.push({ date: ev.date, ratio: ev.ratio });
      map.set(ev.txn.assetId, list);
    }
    return map;
  }

  /** Units of an asset per unit held before any split, as of the end of `date`. */
  function splitFactor(assetId: string, date: string): Dec {
    let factor: Dec = new D(1);
    for (const s of splits.get(assetId) ?? []) if (s.date <= date) factor = factor.times(s.ratio);
    return factor;
  }

  /** Follow units per account, and check that nothing goes below zero. */
  function replayUnits() {
    const held = new Map<string, Dec>();
    const id = (account: string, asset: string) => `${account}\u0000${asset}`;
    const history = new Map<string, { date: string; units: Dec }[]>();
    const negativeByKey = new Map<string, { date: string; units: Dec }>();
    const set = (account: string, asset: string, date: string, value: Dec) => {
      const key = id(account, asset);
      const snapped = value.abs().lt(EPS) ? ZERO : value;
      held.set(key, snapped);
      if (snapped.lt(EPS.neg()) && !negativeByKey.has(key)) negativeByKey.set(key, { date, units: snapped });
      const list = history.get(key) ?? [];
      const last = list.at(-1);
      if (last?.date === date) last.units = snapped;
      else list.push({ date, units: snapped });
      history.set(key, list);
    };
    const get = (account: string, asset: string) => held.get(id(account, asset)) ?? ZERO;
    const add = (account: string, asset: string, date: string, delta: Dec) =>
      set(account, asset, date, get(account, asset).plus(delta));
    const splitSeen = new Map<string, Set<string>>();

    for (const ev of events) {
      const { account, txn, date } = ev;
      switch (ev.kind) {
        case "split": {
          set(account.id, txn.assetId, date, get(account.id, txn.assetId).times(ev.ratio));
          const seen = splitSeen.get(txn.assetId) ?? new Set();
          seen.add(account.id);
          splitSeen.set(txn.assetId, seen);
          break;
        }
        case "opening":
        case "acquire":
          add(account.id, txn.assetId, date, ev.units);
          break;
        case "sell":
        case "leave":
          add(account.id, txn.assetId, date, ev.units.neg());
          break;
        case "move":
        case "spouse":
          add(account.id, txn.assetId, date, ev.units.neg());
          add(ev.to.id, ev.toAsset, date, ev.units);
          break;
        case "convert":
          add(account.id, txn.assetId, date, ev.units.neg());
          add(account.id, ev.toAsset, date, ev.toUnits);
          break;
      }
    }

    const at = (account: string, asset: string, date: string): Dec => {
      let value = ZERO;
      for (const row of history.get(id(account, asset)) ?? []) {
        if (row.date > date) break;
        value = row.units;
      }
      return value;
    };
    const symbolOf = new Map(events.map((e) => [e.txn.assetId, e.txn]));
    for (const key of history.keys()) {
      const [accountId, assetId] = key.split("\u0000") as [string, string];
      const account = accounts.get(accountId)!;
      const negative = negativeByKey.get(key);
      if (negative) {
        const symbol = symbolOf.get(assetId)?.symbol ?? assetId;
        warn(
          account.treatment === "taxable" ? "error" : "review",
          "negative-units",
          `${account.name}: more ${symbol} was sold or moved out by ${negative.date} than was ever bought there. A purchase or transfer is missing.`,
          { ...(symbolOf.get(assetId) as Txn), accountId, date: negative.date },
        );
      }
      // A split recorded in one account but not in another that holds the same asset.
      for (const split of splits.get(assetId) ?? []) {
        const before = at(accountId, assetId, addDays(split.date, -1));
        const recorded = events.some((e) =>
          e.kind === "split" && e.account.id === accountId && e.txn.assetId === assetId &&
          Math.abs(daysBetween(split.date, e.date)) <= 5);
        if (before.gt(EPS) && !recorded) {
          warn("error", "split-missing", `${account.name} held ${symbolOf.get(assetId)?.symbol} on the ${split.date} split but does not record it, so its units may be wrong.`, { ...(symbolOf.get(assetId) as Txn), accountId, date: split.date });
        }
      }
    }
    const assets = [...history.keys()].map((k) => k.split("\u0000") as [string, string]);
    return { at, assets };
  }

  // ----------------------------------------------------------- cost pools

  function runPools() {
    const pools = new Map<string, Pool>();
    const poolOf = (owner: string, key: string, txn: Txn): Pool => {
      const id = `${owner}\u0000${key}`;
      let pool = pools.get(id);
      if (!pool) {
        pool = { owner, key, units: ZERO, cost: ZERO, incomplete: incompletePools.has(id), yearAcquired: null, symbols: new Set(), name: txn.name || txn.symbol, pending: ZERO };
        pools.set(id, pool);
      }
      pool.symbols.add(txn.symbol);
      return pool;
    };
    poolsRef = pools;

    const toCad = (value: Dec | null, txn: Txn, date: string) => {
      if (!value) return null;
      const rate = input.rate(txn.currency, date);
      if (!rate) {
        warn("error", "no-rate", `No ${txn.currency}/CAD exchange rate for ${date}.`, txn);
        return null;
      }
      return { cad: value.times(rate.rate), rate: new D(rate.rate), info: rate };
    };
    const addUnits = (pool: Pool, added: Dec, cost: Dec, date: string) => {
      if (pool.units.lt(EPS)) pool.yearAcquired = yearOf(date);
      pool.units = pool.units.plus(added);
      pool.cost = pool.cost.plus(cost).plus(pool.pending);
      pool.pending = ZERO;
    };
    /** Take units out at average cost. */
    const relieve = (pool: Pool, removed: Dec): { cost: Dec; short: boolean } => {
      const short = removed.minus(pool.units).gt(EPS);
      const all = pool.units.minus(removed).lt(EPS);
      const cost = all ? pool.cost : pool.cost.times(removed).div(pool.units);
      pool.units = all ? ZERO : pool.units.minus(removed);
      pool.cost = pool.cost.minus(cost);
      return { cost, short };
    };
    const settle = (pool: Pool) => {
      if (pool.units.isZero()) pool.incomplete = false;
    };

    const snapshot = () => new Map([...pools].map(([id, p]) => [id, {
      units: p.units, cost: p.cost, pending: p.pending,
    }]));
    const record = (ev: Ev, before: ReturnType<typeof snapshot>, action: string = ev.kind) => {
      for (const [id, p] of pools) {
        const old = before.get(id) ?? { units: ZERO, cost: ZERO, pending: ZERO };
        const own = p.owner === ev.account.owner && p.key === ev.key;
        const changed = !p.units.eq(old.units) || !p.cost.eq(old.cost) || !p.pending.eq(old.pending);
        if (!changed && !own) continue;
        history.push({
          tradeDate: ev.txn.tradeDate, settlementDate: ev.txn.settlementDate,
          dateSource: ev.txn.dateSource, evidence: ev.txn.evidence,
          sequence: history.length + 1, transactionId: ev.txn.id, date: ev.date,
          owner: p.owner, key: p.key, symbol: [...p.symbols].sort().join(" / "),
          accountId: ev.account.id, action: own ? action : `${action}-related-pool`,
          unitsBefore: old.units, unitsChange: p.units.minus(old.units), unitsAfter: p.units,
          acbBefore: old.cost, acbChange: p.cost.minus(old.cost), acbAfter: p.cost,
          averageAfter: p.units.isZero() ? null : p.cost.div(p.units),
          pendingBefore: old.pending, pendingAfter: p.pending,
          feeNative: ev.txn.fee, currency: ev.txn.currency, incomplete: p.incomplete,
        });
      }
    };
    // Relieve each fill at its chronological point; judge the order's loss
    // together only when its final fill is reached.
    const saleGroups = new Map<Sell, { run: Sell[]; rows: ReturnType<typeof saleRow>[] }>();
    const known = new Map<Pool, string>();
    let costSequence = 0;
    /** Preserve each atomic event, so an intraday foreign-property peak is visible. */
    const closeDay = (day: string) => {
      const sequence = ++costSequence;
      for (const pool of pools.values()) {
        const now = `${pool.cost.toString()} ${pool.incomplete}`;
        if (known.get(pool) === now || (!known.has(pool) && pool.cost.isZero() && !pool.incomplete)) continue;
        known.set(pool, now);
        costs.push({ sequence, owner: pool.owner, key: pool.key, date: day, cost: pool.cost, incomplete: pool.incomplete });
      }
    };
    let day = events[0]?.date ?? "";
    events.forEach((ev, index) => {
      const { account, txn, date } = ev;
      if (date !== day) {
        closeDay(day);
        day = date;
      }
      const before = snapshot();
      try {
      if (ev.kind === "split") {
        // Units are pooled per person but splits are booked per account.
        if (account.treatment !== "taxable") return;
        const pool = poolOf(account.owner, ev.key, txn);
        const before = splitBase(index, account.id, txn.assetId);
        pool.units = pool.units.plus(before.times(ev.ratio.minus(1)));
        return;
      }
      if (account.treatment !== "taxable") return;
      if ((ev.kind === "roc" || ev.kind === "notional") && ev.slip) {
        const held = pools.get(`${account.owner}\u0000${ev.key}`);
        if (!held || held.units.lt(EPS)) {
          // Per-unit entries cover everyone, including those who held none that day.
          if (ev.slip === "total") warn("error", "slip-empty", `${txn.symbol}: the T3 entry dated ${date} was skipped because ${account.owner} held none just before that day. Use a date when it was still held.`, txn);
          return;
        }
        if (ev.slip === "unit") ev = { ...ev, amount: ev.amount!.times(held.units) };
      }
      const pool = poolOf(account.owner, ev.key, txn);
      pool.incomplete ||= Boolean(txn.taxIncomplete || txn.needsReview);

      switch (ev.kind) {
        case "opening": {
          const hadUnits = pool.units.gt(EPS);
          const previousYear = pool.yearAcquired;
          addUnits(pool, ev.units, ev.cost, date);
          pool.yearAcquired = txn.openingYear === undefined || (hadUnits && previousYear === null)
            ? null : hadUnits ? Math.min(previousYear!, txn.openingYear) : txn.openingYear;
          break;
        }
        case "acquire": {
          const verified = num(txn.taxCostCad);
          const cost = verified !== null
            ? { cad: verified, rate: new D(1), info: { source: "cad" as const } }
            : toCad(ev.cost, txn, date);
          if (!cost) {
            pool.incomplete = true;
            if (!ev.cost) warn("error", "no-cost", `${txn.symbol} acquired on ${date} has no price or amount, so its cost is unknown.`, txn);
          }
          if (cost?.info.source === "wealthfolio") fallbackRate(txn, date);
          addUnits(pool, ev.units, cost?.cad ?? ZERO, date);
          break;
        }
        case "notional": {
          const amount = toCad(ev.amount, txn, date);
          if (!amount) {
            pool.incomplete = true;
            if (ev.amount === null) warn("error", "missing-distribution-amount", txn.symbol + ": reinvested distribution on " + date + " has no valid amount.", txn);
          }
          if (pool.units.isZero()) {
            warn("review", "notional-empty", `Reinvested distribution of ${txn.symbol} on ${date} was skipped because none was held that day.`, txn);
          } else if (amount) pool.cost = pool.cost.plus(amount.cad);
          break;
        }
        case "roc": {
          const amount = toCad(ev.amount, txn, date);
          if (!amount) {
            pool.incomplete = true;
            if (ev.amount === null) warn("error", "missing-distribution-amount", txn.symbol + ": return of capital on " + date + " has no valid amount.", txn);
            break;
          }
          pool.cost = pool.cost.minus(amount.cad);
          if (pool.cost.lt(0)) {
            const excess = pool.cost.neg();
            pool.cost = ZERO;
            dispositions.push(row(ev, "roc", {
              units: ZERO, rate: amount.rate, proceeds: excess, outlays: ZERO, acb: ZERO, gainBeforeRules: excess,
              denied: ZERO, lost: ZERO, gain: excess, yearAcquired: pool.yearAcquired, incomplete: pool.incomplete, notes: [],
            }));
            warn("info", "roc-excess", `Returns of capital on ${txn.symbol} exceeded its cost on ${date}. The excess is a capital gain.`, txn);
          }
          break;
        }
        case "convert": {
          const { cost, short } = relieve(pool, ev.units);
          const targetAsset = ev.toAsset;
          const target = poolOf(account.owner, ev.toKey, input.txns.find((t) => t.assetId === targetAsset) ?? txn);
          target.incomplete ||= pool.incomplete || short;
          const acquired = pool.yearAcquired;
          const wasEmpty = target.units.isZero();
          addUnits(target, ev.toUnits, cost, date);
          if (wasEmpty) target.yearAcquired = acquired;
          settle(pool);
          break;
        }
        case "spouse": {
          const { cost, short } = relieve(pool, ev.units);
          const target = poolOf(ev.to.owner, ev.key, txn);
          target.incomplete ||= pool.incomplete || short;
          addUnits(target, ev.units, cost, date);
          settle(pool);
          break;
        }
        case "leave":
          relieve(pool, ev.units);
          settle(pool);
          break;
        case "sell": {
          let group = saleGroups.get(ev);
          if (!group) {
            group = { run: sellRun(ev, index), rows: [] };
            for (const fill of group.run) saleGroups.set(fill, group);
          }
          group.rows.push(saleRow(ev, pool));
          if (ev === group.run.at(-1)) finishSale(group.run, group.rows, index, pool);
          settle(pool);
          break;
        }
        case "move":
          break; // Same person, same pool.
      }
      } finally {
        if (account.treatment === "taxable" && ev.kind !== "sell") record(ev, before);
        closeDay(date);
      }
    });

    if (events.length > 0) closeDay(day);

    for (const pool of pools.values()) {
      if (pool.pending.gt(0)) {
        warnings.push({
          level: "review", code: "pending-denied", owner: pool.owner, symbol: [...pool.symbols].join(" / "),
          text: `A denied loss of ${pool.pending.toFixed(2)} CAD on ${[...pool.symbols].join(" / ")} could not be added to any purchase. Add it to the replacement shares yourself.`,
        });
      }
    }

    /**
     * One person's sales of one security on one day, up to the next purchase.
     * An order filled in parts must be judged like a single sale, or each part
     * would be matched against the same replacement shares.
     */
    function sellRun(first: Sell, index: number): Sell[] {
      const run: Sell[] = [first];
      for (let i = index + 1; i < events.length; i++) {
        const e = events[i]!;
        if (e.date !== first.date) break;
        // A cross-security conversion or spouse transfer can change this pool.
        if (e.kind === "convert" && e.toKey === first.key && e.account.owner === first.account.owner) break;
        if (e.kind === "spouse" && e.key === first.key && e.to.owner === first.account.owner) break;
        if (e.key !== first.key || e.account.owner !== first.account.owner || e.account.treatment !== "taxable") continue;
        if (e.kind !== "sell") break;
        run.push(e);
      }
      return run;
    }

    function saleRow(ev: Sell, pool: Pool) {
        const { txn, date } = ev;
        const notes: Note[] = [];
        const yearAcquired = pool.yearAcquired;
        const proceeds = toCad(ev.proceeds, txn, date);
        const beforeSale = snapshot();
        const { cost: acb, short } = relieve(pool, ev.units);
        record(ev, beforeSale);
        if (short) warn("error", "oversold", `${txn.symbol}: ${pool.owner} sold more units on ${date} than the purchases recorded. The missing cost makes this gain too high.`, txn);
        if (!ev.proceeds) warn("error", "no-proceeds", `Sale of ${txn.symbol} on ${date} has no price or amount.`, txn);
        if (proceeds?.info.source === "wealthfolio") {
          fallbackRate(txn, date);
          notes.push({ code: "fallback-rate", text: "Exchange rate from Wealthfolio, not the Bank of Canada." });
        }
        const gross = proceeds?.cad ?? ZERO;
        const outlays = proceeds ? ev.outlays.times(proceeds.rate) : ZERO;
        return {
          ev, notes, yearAcquired, acb, outlays, proceeds: gross, rate: proceeds?.rate ?? null,
          gainBeforeRules: gross.minus(outlays).minus(acb),
          incomplete: pool.incomplete || short || !proceeds,
          denied: ZERO, lost: ZERO,
        };
    }

    function finishSale(run: Sell[], rows: ReturnType<typeof saleRow>[], index: number, pool: Pool) {
      const losses = rows.filter((r) => r.gainBeforeRules.lt(0) && r.rate);
      if (losses.length > 0) {
        const sale = run[0]!;
        const sold = losses.reduce((sum, r) => sum.plus(r.ev.units), ZERO);
        const sl = superficial(sale, sold);
        const notes: Note[] = [];
        if (sl.fraction.gt(0)) {
          for (const r of losses) r.denied = r.gainBeforeRules.neg().times(sl.fraction);
          const denied = losses.reduce((sum, r) => sum.plus(r.denied), ZERO);
          const share = sl.fraction.eq(1) ? "The whole loss" : `${sl.fraction.times(100).toFixed(1)}% of the loss`;
          notes.push({
            code: "superficial",
            text: `${share} is superficial: ${fmt(sl.acquired)} units were acquired within 30 days (${sl.buyers.join(", ")}) and ${fmt(sl.held)} were held on ${sl.end}.`,
          });
          const beforeDenied = snapshot();
          const lost = allocate(denied, sl, sale, index, pool, notes);
          record(run.at(-1)!, beforeDenied, "superficial-loss-basis-adjustment");
          for (const r of losses) r.lost = lost.times(r.denied).div(denied);
          if (sl.outside && sl.holders.length > 0) notes.push({ code: "superficial-other-holder", text: "Some of the units still held belong to someone who bought none in the 30 days, so the denied amount may be too high. Check this one by hand." });
          if (sl.shared) notes.push({ code: "superficial-shared", text: "Another superficial sale counts the same purchases, so the denied amount may be too high. Check this one by hand." });
        }
        if (sl.end > input.today) {
          notes.push({ code: "window-open", text: `The 30 days after this sale end on ${sl.end}. Buying it back before then, in any account of yours or your spouse's, can deny the loss.` });
        }
        if (sl.near) notes.push({ code: "near-window", text: `A purchase on ${sl.near} is just outside the 30 days. Check the settlement dates.` });
        for (const r of losses) r.notes.unshift(...notes);
      }

      for (const r of rows) {
        const { date } = r.ev;
        if (!r.ev.txn.settlementDate && yearOf(approximateSettlement(date)) !== yearOf(date)) {
          r.notes.push({ code: "year-end", text: `If ${date} is the trade date, this sale settles in ${yearOf(date) + 1} and belongs on that year's return.` });
        }
        if (r.incomplete) r.notes.push({ code: "incomplete", text: "Some purchases or rates behind this sale are missing, so the figures are not reliable." });
        const { ev, ...values } = r;
        dispositions.push(row(ev, "sale", { ...values, units: ev.units, gain: r.gainBeforeRules.plus(r.denied) }));
      }
    }

    /** Add a denied loss to the replacement shares. Returns the part that is lost for good. */
    function allocate(denied: Dec, sl: Superficial, ev: Ev, index: number, seller: Pool, notes: Note[]): Dec {
      let lost = ZERO;
      if (sl.holders.length === 0) {
        const text = `${denied.toFixed(2)} CAD was denied because identical shares were still held, but whoever bought in the 30 days kept none of theirs. It was not added to any cost base, and the loss may be allowed. Check this one by hand.`;
        notes.push({ code: "superficial-other-holder", text });
        warn("review", "superficial-unallocated", `Sale of ${ev.txn.symbol} on ${ev.date}: ${text}`, ev.txn);
        return lost;
      }
      const total = sl.holders.reduce((sum, h) => sum.plus(h.held), ZERO);
      if (sl.holders.length > 1) {
        notes.push({ code: "superficial-split-holders", text: `The denied loss was shared between ${sl.holders.map((h) => (h.registered ? `${h.owner} (registered)` : h.owner)).join(" and ")} by units held. Other splits can be defended, so check this one.` });
      }
      for (const holder of sl.holders) {
        const part = denied.times(holder.held).div(total);
        if (holder.registered) {
          lost = lost.plus(part);
          continue;
        }
        const pool = holder.owner === seller.owner ? seller : poolOf(holder.owner, ev.key, ev.txn);
        const boughtAlready = priorAcquisitions.some(e=>isReplacement(e,ev,holder.owner,false)) || events.some((e, i) => i < index && isReplacement(e, ev, holder.owner, false));
        if (boughtAlready && pool.units.gt(0)) pool.cost = pool.cost.plus(part);
        else pool.pending = pool.pending.plus(part);
      }
      if (lost.gt(0)) notes.push({ code: "superficial-lost", text: `${lost.toFixed(2)} CAD of this loss is gone for good, because the replacement shares are in a registered account.` });
      return lost;
    }
  }

  /** Units of an asset an account held just before the event at `index`. */
  function splitBase(index: number, accountId: string, assetId: string): Dec {
    let value = ZERO;
    for (let i = 0; i < index; i++) {
      const e = events[i]!;
      const own = e.account.id === accountId && e.txn.assetId === assetId;
      if (e.kind === "split") { if (own) value = value.times(e.ratio); }
      else if (e.kind === "acquire" || e.kind === "opening") { if (own) value = value.plus(e.units); }
      else if (e.kind === "sell" || e.kind === "leave") { if (own) value = value.minus(e.units); }
      else if (e.kind === "move" || e.kind === "spouse") {
        if (own) value = value.minus(e.units);
        if (e.to.id === accountId && e.toAsset === assetId) value = value.plus(e.units);
      } else if (e.kind === "convert") {
        if (own) value = value.minus(e.units);
        if (e.account.id === accountId && e.toAsset === assetId) value = value.plus(e.toUnits);
      }
    }
    return value;
  }

  // ----------------------------------------------------- superficial losses

  interface Superficial {
    fraction: Dec;
    acquired: Dec;
    held: Dec;
    end: string;
    buyers: string[];
    /** Buyers who still hold shares at the end, in units of the sale day. Can be empty. */
    holders: { owner: string; registered: boolean; held: Dec }[];
    shared: boolean;
    /** The buyers hold fewer units than were denied; the rest sit with someone who did not buy. */
    outside: boolean;
    near: string | null;
  }

  function isReplacement(e: Ev, sale: Ev, owner: string | null, registered: boolean | null): boolean {
    return (
      e.kind === "acquire" && e.window && e.key === sale.key &&
      Math.abs(daysBetween(sale.date, e.date)) <= WINDOW &&
      (owner === null ? isAffiliated(sale.account.owner, e.account.owner) : e.account.owner === owner) &&
      (registered === null || (e.account.treatment === "registered") === registered)
    );
  }

  /**
   * The CRA's formula for a partial superficial loss: the least of units sold,
   * units acquired in the 61 days and units held at the end, over units sold.
   * It counts the owner, their spouse and both their registered accounts.
   */
  function superficial(sale: Ev, sold: Dec): Superficial {
    const end = addDays(sale.date, WINDOW);
    const saleFactor = (asset: string) => splitFactor(asset, sale.date);
    const holders = new Map<string, { owner: string; registered: boolean; bought: Dec; held: Dec }>();
    const holder = (account: EngineAccount) => {
      const registered = account.treatment === "registered";
      const id = `${account.owner}\u0000${registered}`;
      if (!holders.has(id)) holders.set(id, { owner: account.owner, registered, bought: ZERO, held: ZERO });
      return holders.get(id)!;
    };
    const buyers = new Set<string>();
    let acquired = ZERO;
    let near: string | null = null;
    for (const e of acquisitionEvents) {
      if (isReplacement(e, sale, null, null) && e.kind === "acquire") {
        const value = e.units.times(saleFactor(e.txn.assetId)).div(splitFactor(e.txn.assetId, e.date));
        acquired = acquired.plus(value);
        holder(e.account).bought = holder(e.account).bought.plus(value);
        buyers.add(e.account.name);
      } else if (e.kind === "acquire" && e.window && e.key === sale.key && isAffiliated(sale.account.owner, e.account.owner)) {
        const gap = Math.abs(daysBetween(sale.date, e.date));
        if (gap > WINDOW && gap <= WINDOW + 3) near = e.date;
      }
    }
    let held = ZERO;
    for (const [accountId, assetId] of units.assets) {
      const account = accounts.get(accountId)!;
      if (toKey(assetId) !== sale.key || !isAffiliated(sale.account.owner, account.owner)) continue;
      const value = D.max(0, units.at(accountId, assetId, end)).times(saleFactor(assetId)).div(splitFactor(assetId, end));
      held = held.plus(value);
      holder(account).held = holder(account).held.plus(value);
    }
    const deniedUnits = min(sold, acquired, held);
    const fraction = deniedUnits.gt(EPS) ? deniedUnits.div(sold) : ZERO;
    const buyersHolding = [...holders.values()].filter((h) => h.held.gt(EPS) && h.bought.gt(0));

    let shared = false;
    if (fraction.gt(0)) {
      const previous = deniedSales.filter((s) =>
        s.key === sale.key && isAffiliated(sale.account.owner, s.owner) && daysBetween(s.date, sale.date) <= WINDOW * 2);
      const before = previous.reduce((sum, s) => sum.plus(s.units), ZERO);
      shared = previous.length > 0 && before.plus(deniedUnits).gt(min(acquired, held).plus(EPS));
      deniedSales.push({ key: sale.key, owner: sale.account.owner, date: sale.date, units: deniedUnits });
    }
    const heldByBuyers = buyersHolding.reduce((sum, h) => sum.plus(h.held), ZERO);
    return {
      fraction, acquired, held, end, shared, near,
      buyers: [...buyers],
      holders: buyersHolding,
      outside: heldByBuyers.plus(EPS).lt(deniedUnits),
    };
  }

  // --------------------------------------------------------------- output

  function fallbackRate(txn: Txn, date: string) {
    warn("review", "fallback-rate", `${txn.currency}/CAD on ${date}: the Bank of Canada has no rate, so Wealthfolio's was used. It may come from another day.`, txn);
  }

  function row(ev: Ev, kind: Disposition["kind"], values: Pick<Disposition, "units" | "rate" | "proceeds" | "outlays" | "acb" | "gainBeforeRules" | "denied" | "lost" | "gain" | "yearAcquired" | "incomplete" | "notes">): Disposition {
    return {
      id: ev.txn.id, key: ev.key, kind, date: ev.date, year: yearOf(ev.date), owner: ev.account.owner,
      accountId: ev.account.id, accountName: ev.account.name, symbol: ev.txn.symbol,
      name: ev.txn.name || ev.txn.symbol, currency: ev.txn.currency,
      tradeDate: ev.txn.tradeDate, settlementDate: ev.txn.settlementDate,
      dateSource: ev.txn.dateSource, evidence: ev.txn.evidence, ...values,
    };
  }

  function place(account: EngineAccount, assetId: string) {
    return {
      key: toKey(assetId), assetId, accountId: account.id, accountName: account.name, owner: account.owner,
      registered: account.treatment === "registered",
    };
  }

  function held(): Held[] {
    return units.assets
      .map(([accountId, assetId]) => ({ ...place(accounts.get(accountId)!, assetId), units: units.at(accountId, assetId, input.today) }))
      .filter((h) => h.units.gt(EPS));
  }

  function purchases(): Purchase[] {
    return acquisitionEvents.flatMap((e) =>
      e.kind === "acquire" && e.window && e.date <= input.today
        ? [{
            ...place(e.account, e.txn.assetId), date: e.date,
            units: e.units.times(splitFactor(e.txn.assetId, input.today)).div(splitFactor(e.txn.assetId, e.date)),
          }]
        : []);
  }

  function positions(): Position[] {
    return [...poolsRef.values()]
      .filter((p) => p.units.gt(EPS))
      .map((p) => ({ owner: p.owner, key: p.key, symbols: [...p.symbols].sort(), name: p.name, units: p.units, acb: p.cost, incomplete: p.incomplete }))
      .sort((a, b) => a.owner.localeCompare(b.owner) || a.symbols[0]!.localeCompare(b.symbols[0]!));
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const fmt = (value: Dec) => value.toDecimalPlaces(4).toString();

/**
 * Within a day: splits, then transfers, purchases and distributions, then sales.
 * Use the clock only when every trade and cost distribution in that group has
 * its own clock time. Otherwise retain the date-only distribution-before-sale
 * convention; promoting a timed sale alone would skip a return of capital.
 */
function sortEvents(events: Ev[], uncertain: (ev: Ev) => void): Ev[] {
  const groups = new Map<string, Ev[]>();
  for (const ev of events) {
    if (ev.kind !== "acquire" && ev.kind !== "sell" && ev.kind !== "roc" && ev.kind !== "notional") continue;
    const id = `${ev.key}\u0000${ev.date}`;
    groups.set(id, [...(groups.get(id) ?? []), ev]);
  }
  for (const group of groups.values()) {
    const times = group.map((e) => e.txn.timestamp);
    const timed = times.every((t) => /T/.test(t) && !/T00:00:00(\.0+)?(Z|\+00:00)?$/.test(t));
    const ordered = timed && new Set(times).size === times.length;
    if (ordered) for (const e of group) e.rank = ORDER.acquire;
    else for (const owner of new Set(group.map(e => e.account.owner))) {
      const own = group.filter(e => e.account.owner === owner);
      const distribution = own.find(e => e.kind === "roc" || e.kind === "notional");
      if (distribution && own.some(e => e.kind === "acquire") && own.some(e => e.kind === "sell")) uncertain(distribution);
    }
  }
  // `seq` follows the timestamps.
  return events.sort((a, b) => a.date.localeCompare(b.date) || a.rank - b.rank || a.seq - b.seq);
}

function dedupe(list: Warning[]): Warning[] {
  const order = { error: 0, review: 1, info: 2 };
  const seen = new Set<string>();
  return list
    .filter((w) => !seen.has(w.text) && seen.add(w.text))
    .sort((a, b) => order[a.level] - order[b.level] || (b.date ?? "").localeCompare(a.date ?? ""));
}
