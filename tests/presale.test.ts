import { describe, expect, it } from "vitest";
import { addDays } from "../src/engine/dates";
import { calculate } from "../src/engine/engine";
import { type Quotes, candidates, trySale, waiting } from "../src/engine/presale";
import type { EngineAccount, EngineInput, Txn } from "../src/engine/types";
import { account, money, txn } from "./helpers";
import Decimal from "decimal.js";

const today = "2025-06-30";
const ago = (days: number) => addDays(today, -days);
const cad = { rate: 1, date: today, source: "cad" } as const;
const at = (price: number): Quotes => new Map([["XYZ", { price, currency: "CAD", rate: cad }]]);
const setup = (accounts: EngineAccount[], txns: Txn[], extra: Partial<EngineInput> = {}) => {
  const input: EngineInput = {
    accounts, txns, spouses: [], sameSecurity: [], today,
    rate: (c, date) => (c === "CAD" ? { ...cad, date } : null), ...extra,
  };
  const base = calculate(input);
  const sell = (units: number | null, quotes = at(6)) => {
    const o = trySale(input, base.held, "Alex", "XYZ", units === null ? null : new Decimal(units), quotes)!;
    return { loss: money(o.gainBeforeRules), denied: money(o.denied), lost: money(o.lost), gain: money(o.gain) };
  };
  return { input, base, sell, look: (quotes = at(6)) => candidates(input, base, quotes) };
};
const old = (id = "A", units = 100) => txn(id, "2024-01-10", "BUY", units, units * 10);

describe("before you sell", () => {
  it("counts a purchase in a TFSA, and says that part is gone for good", () => {
    const s = setup([account("A"), account("TFSA", "Alex", "registered")], [old(), txn("TFSA", ago(10), "BUY", 20, 200)]);
    expect(s.sell(null)).toEqual({ loss: -400, denied: 80, lost: 80, gain: -320 });
    expect(s.sell(10)).toEqual({ loss: -40, denied: 40, lost: 40, gain: 0 });
    const [c] = s.look().list;
    expect([c!.outlook, c!.safeToSell, c!.elsewhere.map((h) => h.accountName)]).toEqual(["risk", addDays(today, 24), ["TFSA"]]);
  });

  it("selling everything can be fine while selling part is not", () => {
    const s = setup([account("A")], [old(), txn("A", ago(10), "BUY", 20, 200)]);
    expect(s.sell(null)).toMatchObject({ loss: -480, denied: 0 });
    expect(s.sell(60)).toMatchObject({ loss: -240, denied: 80 });
    expect(s.look().list[0]!.outlook).toBe("all-or-wait");
  });

  it("sells from every taxable account when all of it goes", () => {
    const s = setup([account("A"), account("B")], [old(), txn("B", ago(5), "BUY", 50, 500)]);
    expect(s.sell(null)).toMatchObject({ loss: -600, denied: 0 });
  });

  it("counts the spouse, but not someone else", () => {
    const rows = [old(), txn("S", ago(3), "BUY", 100, 600)];
    const accounts = [account("A"), account("S", "Sam")];
    expect(setup(accounts, rows, { spouses: [["Alex", "Sam"]] }).sell(null)).toMatchObject({ denied: 400, lost: 0 });
    expect(setup(accounts, rows).sell(null)).toMatchObject({ denied: 0 });
  });

  it("knows the edge of the 30 days", () => {
    const outlook = (days: number) => setup([account("A"), account("T", "Alex", "registered")], [old(), txn("T", ago(days), "BUY", 5, 50)]).look().list[0]!;
    expect(outlook(30).outlook).toBe("risk");
    expect(outlook(31)).toMatchObject({ outlook: "clear", safeToSell: null });
  });

  it("shows when an earlier denied loss would change", () => {
    const s = setup([account("A")], [old(), txn("A", ago(20), "BUY", 20, 200), txn("A", ago(10), "SELL", 50, 300)]);
    expect(money(s.base.dispositions[0]!.denied)).toBe(80);
    const all = s.look().list[0]!.all!;
    expect(all.changed.map((c) => [money(c.before), money(c.after)])).toEqual([[80, 0]]);
    // The 80 moves from the shares' cost back to the first sale, so the total is the same.
    expect(money(all.gain.plus(s.base.dispositions[0]!.gain).minus(80))).toBe(-200 - 280);
    expect(waiting(s.base, today)).toHaveLength(1);
  });

  it("gives what the Sales tab shows once the sale is recorded", () => {
    const txns = [old(), txn("A", ago(20), "BUY", 40, 380), txn("B", ago(4), "BUY", 30, 260), txn("T", ago(2), "BUY", 7, 50)];
    const accounts = [account("A"), account("B"), account("T", "Alex", "registered")];
    const s = setup(accounts, txns);
    const real = calculate({ ...s.input, txns: [...txns, txn("A", today, "SELL", 90, 540)] }).dispositions[0]!;
    expect(s.sell(90)).toEqual({ loss: money(real.gainBeforeRules), denied: money(real.denied), lost: money(real.lost), gain: money(real.gain) });
  });

  it("handles two listings of one security in two currencies", () => {
    const usd = { rate: 1.4, date: today, source: "bank-of-canada" } as const;
    const s = setup([account("A")], [
      old(), txn("A", "2024-02-01", "BUY", 100, 1000, { assetId: "XYZ.U", currency: "USD" }),
    ], { sameSecurity: [["XYZ", "XYZ.U"]], rate: (c) => (c === "CAD" ? cad : usd) });
    const quotes: Quotes = new Map([...at(7), ["XYZ.U", { price: 5, currency: "USD", rate: usd }]]);
    expect(s.sell(null, quotes)).toMatchObject({ loss: 700 + 700 - 2400, denied: 0 });
  });

  it("ignores splits that happened in between", () => {
    const s = setup([account("A"), account("T", "Alex", "registered")], [
      old(), txn("T", ago(10), "BUY", 10, 100), txn("A", ago(5), "SPLIT", null, 2), txn("T", ago(5), "SPLIT", null, 2),
    ]);
    expect(money(s.look(at(3)).list[0]!.recent[0]!.units)).toBe(20);
    expect(s.sell(null, at(3))).toMatchObject({ loss: -400, denied: 40 });
  });

  it("leaves out gains, and still warns when there is no price", () => {
    const s = setup([account("A"), account("T", "Alex", "registered")], [old(), txn("T", ago(1), "BUY", 5, 50), txn("T", ago(8), "BUY", 5, 50)]);
    expect(s.look(at(11))).toEqual({ list: [], gains: 1, unpriced: 0 });
    const [c] = s.look(new Map()).list;
    expect(c).toMatchObject({ all: null, outlook: "risk", habits: [{ accountName: "T", times: 2 }] });
    expect(setup([account("A")], [old()]).look(new Map())).toEqual({ list: [], gains: 0, unpriced: 1 });
  });
});
