/**
 * Cross-checks against the published examples and test cases of tsiemens/acb
 * (MIT, https://github.com/tsiemens/acb), an independent Canadian ACB
 * calculator. The inputs are restated here; the expected values are theirs.
 */
import { describe, expect, it } from "vitest";
import { addDays } from "../src/engine/dates";
import type { Txn } from "../src/engine/types";
import { account, codes, money, run, txn } from "./helpers";

const day = (n: number) => addDays("2017-01-01", n);
const buy = (who: string, n: number, units: number, price: number) => txn(who, day(n), "BUY", units, units * price);
const sell = (who: string, n: number, units: number, price: number) => txn(who, day(n), "SELL", units, units * price);
// "B" is the spouse, "R" a registered account of the seller.
const accounts = [account("A"), account("B", "Sam"), account("R", "Alex", "registered")];
const go = (txns: Txn[]) => {
  const r = run(accounts, txns, { spouses: [["Alex", "Sam"]] });
  const acb = Object.fromEntries(r.positions.map((p) => [p.owner, Number(p.acb.toFixed(4))]));
  return { sales: r.dispositions.map((d) => [money(d.gain), money(d.denied)]), acb, first: r.dispositions[0]! };
};

describe("tsiemens/acb", () => {
  it("README example", () => {
    const rates: Record<string, number> = { "2016-01-05": 1.3993, "2017-01-05": 1.2, "2017-12-06": 1.2757, "2018-02-05": 1.2, "2018-02-06": 1.2 };
    const usd = { assetId: "FOO", currency: "USD" };
    const r = run([account("A")], [
      txn("A", "2016-01-05", "BUY", 20, 31, { ...usd, fee: "1" }),
      txn("A", "2017-01-05", "SELL", 5, 7, usd),
      txn("A", "2017-12-06", "SELL", 15, 30, usd),
      txn("A", "2018-02-05", "BUY", 20, 31, { ...usd, fee: "1" }),
      txn("A", "2018-02-06", "SELL", 10, 14.9, usd),
      txn("A", "2017-01-04", "BUY", 5, 252, { assetId: "BAR", fee: "2" }),
      txn("A", "2017-01-06", "SELL", 1, 60, { assetId: "BAR" }),
    ], { rate: (c, date) => ({ rate: c === "USD" ? rates[date]! : 1, date, source: "bank-of-canada" }) });
    const gains = (symbol: string) => r.dispositions.filter((d) => d.symbol === symbol).map((d) => [money(d.gain), money(d.denied)]);
    expect(gains("FOO")).toEqual([[-2.44, 0], [5.74, 0], [0, 0.72]]);
    expect(gains("BAR")).toEqual([[9.6, 0]]);
    expect(r.positions.map((p) => money(p.acb))).toEqual([201.6, 19.32]);
  });

  it("all buys by the spouse", () => {
    const r = go([buy("A", 1, 10, 1), buy("B", 1, 5, 1), sell("A", 40, 2, 0.5), buy("B", 41, 2, 1)]);
    expect(r.sales).toEqual([[0, 1]]);
    expect(r.acb).toEqual({ Alex: 8, Sam: 8 });
  });

  it("all buys in a registered account", () => {
    const r = go([buy("A", 1, 10, 1), buy("R", 1, 5, 1), sell("A", 40, 2, 0.5), buy("R", 41, 2, 1)]);
    expect(r.sales).toEqual([[0, 1]]);
    expect(r.acb).toEqual({ Alex: 8 });
    expect(money(r.first.lost)).toBe(1);
  });

  it("buys in a registered account and by the spouse", () => {
    const r = go([buy("A", 1, 10, 1), buy("R", 1, 5, 1), buy("B", 1, 7, 1), sell("A", 40, 2, 0.5), buy("R", 41, 2, 1), buy("B", 41, 2, 1)]);
    expect(r.sales).toEqual([[0, 1]]);
    expect(r.acb).toEqual({ Alex: 8, Sam: 9.5625 });
    expect(codes(r.first.notes)).toContain("superficial-split-holders");
  });

  it("the buyer holds fewer units than were denied", () => {
    const r = go([buy("A", 1, 5, 1), sell("A", 40, 4, 0.5), buy("B", 41, 2, 1), sell("B", 42, 1, 2)]);
    expect(r.sales).toEqual([[-1, 1], [0.5, 0]]);
    expect(r.acb).toEqual({ Alex: 1, Sam: 1.5 });
    expect(codes(r.first.notes)).toContain("superficial-other-holder");
  });

  it("buys by both the seller and the spouse", () => {
    const r = go([buy("A", 1, 5, 1), sell("A", 40, 4, 0.5), buy("B", 41, 2, 1), buy("A", 42, 1, 2)]);
    expect(r.sales).toEqual([[-0.5, 1.5]]);
    expect(r.acb).toEqual({ Alex: 3.75, Sam: 2.75 });
  });

  it("one registered buyer, with and without a later sale there", () => {
    const start = () => [buy("A", 1, 5, 1), sell("A", 40, 4, 0.5), buy("R", 41, 2, 1)];
    for (const txns of [start(), [...start(), sell("R", 42, 1, 2)]]) {
      const r = go(txns);
      expect(r.sales).toEqual([[-1, 1]]);
      expect(r.acb).toEqual({ Alex: 1 });
    }
  });

  it("the only buyer sold out while someone else still holds: denied, added nowhere", () => {
    // Theirs uses a separate cost pool; here the spouse is the long-standing holder.
    const r = go([buy("B", 1, 100, 1), buy("A", 31, 10, 2), sell("A", 32, 10, 1)]);
    expect(r.sales).toEqual([[0, 10]]);
    expect(r.acb).toEqual({ Sam: 100 });
  });

  it("everything sold inside the window: the loss stands", () => {
    const r = go([buy("A", 31, 10, 2), buy("B", 31, 10, 2), sell("A", 32, 10, 1), sell("B", 32, 10, 3)]);
    expect(r.sales).toEqual([[-10, 0], [10, 0]]);
  });
});
