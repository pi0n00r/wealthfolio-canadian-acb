import { describe, expect, it } from "vitest";
import { account, codes, money, run, txn } from "./helpers";

describe("pooling", () => {
  it("averages across one person's accounts and leaves out the TFSA (wealthfolio#862)", () => {
    const r = run(
      [account("A"), account("B"), account("TFSA", "Alex", "registered")],
      [
        txn("A", "2025-01-10", "BUY", 100, 1000),
        txn("TFSA", "2025-01-15", "BUY", 100, 5000),
        txn("B", "2025-02-10", "BUY", 100, 1400),
        txn("B", "2025-06-10", "SELL", 50, 745, { fee: "5" }),
      ],
    );
    const s = r.dispositions[0]!;
    expect([money(s.proceeds), money(s.outlays), money(s.acb), money(s.gain)]).toEqual([750, 5, 600, 145]);
    expect(r.positions).toHaveLength(1);
    expect([money(r.positions[0]!.units), money(r.positions[0]!.acb)]).toEqual([150, 1800]);
    expect(s.yearAcquired).toBe(2025);
  });

  it("keeps spouses apart", () => {
    const r = run(
      [account("A"), account("B", "Sam")],
      [
        txn("A", "2025-01-10", "BUY", 10, 100),
        txn("B", "2025-01-10", "BUY", 10, 300),
        txn("A", "2025-06-10", "SELL", 10, 200),
      ],
      { spouses: [["Alex", "Sam"]] },
    );
    expect(money(r.dispositions[0]!.gain)).toBe(100);
    expect(r.positions.map((p) => p.owner)).toEqual(["Sam"]);
  });

  it("converts each side at its own day's rate", () => {
    const rates: Record<string, number> = { "2025-01-10": 1.4, "2025-06-10": 1.3 };
    const r = run(
      [account("A")],
      [
        txn("A", "2025-01-10", "BUY", 10, 1000, { currency: "USD" }),
        txn("A", "2025-06-10", "SELL", 10, 1090, { currency: "USD", fee: "10" }),
      ],
      { rate: (_c, date) => ({ rate: rates[date]!, date, source: "bank-of-canada" }) },
    );
    const s = r.dispositions[0]!;
    expect([money(s.proceeds), money(s.outlays), money(s.acb), money(s.gain)]).toEqual([1430, 13, 1400, 17]);
  });

  it("starts again at zero after everything is sold", () => {
    const r = run([account("A")], [
      txn("A", "2020-01-10", "BUY", 3, 10),
      txn("A", "2020-06-10", "SELL", 3, 20),
      txn("A", "2024-01-10", "BUY", 10, 500),
      txn("A", "2025-06-10", "SELL", 10, 600),
    ]);
    expect(r.dispositions.map((d) => [money(d.gain), d.yearAcquired])).toEqual([[10, 2020], [100, 2024]]);
  });

  it("derives a missing amount from price and fee", () => {
    const r = run([account("A")], [
      txn("A", "2025-01-10", "BUY", 10, null, { unitPrice: "10", fee: "5" }),
      txn("A", "2025-06-10", "SELL", 10, null, { unitPrice: "20", fee: "5" }),
    ]);
    const s = r.dispositions[0]!;
    expect([money(s.proceeds), money(s.outlays), money(s.acb), money(s.gain)]).toEqual([200, 5, 105, 90]);
  });
});

describe("distributions, splits and conversions", () => {
  it("handles return of capital, reinvested distributions and DRIPs", () => {
    const r = run([account("A")], [
      txn("A", "2025-01-10", "BUY", 100, 1000),
      txn("A", "2025-03-10", "DIVIDEND", null, 45, { subtype: "RETURN_OF_CAPITAL", tax: "5" }),
      txn("A", "2025-12-31", "ADJUSTMENT", null, 20, { subtype: "RETURN_OF_CAPITAL" }),
      txn("A", "2025-12-31", "ADJUSTMENT", null, 70, { subtype: "NOTIONAL_DISTRIBUTION" }),
      txn("A", "2026-01-05", "DIVIDEND", 2, 25, { subtype: "DRIP", unitPrice: "12" }),
    ]);
    expect([money(r.positions[0]!.units), money(r.positions[0]!.acb)]).toEqual([102, 1024]);
  });

  it("costs a DRIP at the amount reinvested, not at a rounded price", () => {
    const drip = (amount: number) =>
      run([account("A")], [txn("A", "2026-01-05", "DIVIDEND", 3, amount, { subtype: "DRIP", unitPrice: "33.37" })]).positions[0]!.acb;
    expect(money(drip(100))).toBe(100);
    expect(money(drip(60))).toBe(100.11);
  });

  it("turns return of capital beyond the cost into a gain", () => {
    const r = run([account("A")], [
      txn("A", "2025-01-10", "BUY", 10, 100),
      txn("A", "2025-12-31", "ADJUSTMENT", null, 130, { subtype: "RETURN_OF_CAPITAL" }),
    ]);
    expect(r.dispositions.map((d) => [d.kind, money(d.gain)])).toEqual([["roc", 30]]);
    expect(money(r.positions[0]!.acb)).toBe(0);
  });

  it("applies a split once per account, not once per row to the whole pool", () => {
    const r = run([account("A"), account("B")], [
      txn("A", "2025-01-10", "BUY", 10, 1000),
      txn("B", "2025-01-10", "BUY", 30, 3400),
      txn("A", "2025-02-10", "SPLIT", null, 4),
      txn("B", "2025-02-11", "SPLIT", null, 4),
      txn("A", "2025-06-10", "SELL", 40, 1200),
    ]);
    expect([
      money(r.dispositions[0]!.acb),
      money(r.positions[0]!.units),
      money(r.positions[0]!.acb),
    ]).toEqual([1100, 120, 3300]);
    expect(codes(r.warnings)).toContain("split-dates");
  });

  it("reports a split that one account forgot", () => {
    const r = run([account("A"), account("B")], [
      txn("A", "2025-01-10", "BUY", 10, 1000),
      txn("B", "2025-01-10", "BUY", 10, 1000),
      txn("A", "2025-02-10", "SPLIT", null, 2),
    ]);
    expect(codes(r.warnings)).toContain("split-missing");
  });

  it("carries cost through a conversion and asks for a check", () => {
    const r = run([account("A")], [
      txn("A", "2025-01-10", "BUY", 10, 1000),
      txn("A", "2025-02-10", "ADJUSTMENT", 5, null, { id: "o", subtype: "CONVERSION_OUT", pairId: "i" }),
      txn("A", "2025-02-10", "ADJUSTMENT", 20, null, { id: "i", subtype: "CONVERSION_IN", assetId: "NEW", pairId: "o" }),
    ]);
    expect(r.positions.map((p) => [p.key, money(p.units), money(p.acb)])).toEqual([["NEW", 20, 500], ["XYZ", 5, 500]]);
    expect(codes(r.warnings)).toContain("conversion");
  });
});

describe("transfers", () => {
  it("ignores moves between one person's accounts, even while in transit", () => {
    const r = run([account("A"), account("B")], [
      txn("A", "2025-01-10", "BUY", 100, 1000),
      txn("A", "2025-02-10", "TRANSFER_OUT", 60, null),
      txn("B", "2025-02-14", "TRANSFER_IN", 60, null, { unitPrice: "99" }),
      txn("A", "2025-02-12", "SELL", 10, 150),
    ]);
    expect(money(r.dispositions[0]!.acb)).toBe(100);
    expect([money(r.positions[0]!.units), money(r.positions[0]!.acb)]).toEqual([90, 900]);
    expect(r.warnings).toEqual([]);
  });

  it("treats a journal between two listings of the same security as nothing", () => {
    const r = run(
      [account("A")],
      [
        txn("A", "2025-01-10", "BUY", 100, 1450, { assetId: "DLR" }),
        txn("A", "2025-01-12", "TRANSFER_OUT", 100, null, { assetId: "DLR", unitPrice: "14.5" }),
        txn("A", "2025-01-12", "TRANSFER_IN", 100, null, { assetId: "DLR.U", unitPrice: "10", currency: "USD" }),
        txn("A", "2025-01-13", "SELL", 100, 990, { assetId: "DLR.U", currency: "USD" }),
      ],
      {
        sameSecurity: [["DLR", "DLR.U"]],
        rate: (c, date) => ({ rate: c === "USD" ? 1.45 : 1, date, source: "bank-of-canada" }),
      },
    );
    expect(money(r.dispositions[0]!.gain)).toBe(-14.5);
    expect(r.positions).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it("carries cost to a spouse, and flags moves to registered accounts and other people", () => {
    const accounts = [account("A"), account("S", "Sam"), account("TFSA", "Alex", "registered"), account("K", "Kid")];
    const r = run(
      accounts,
      [
        txn("A", "2025-01-10", "BUY", 100, 1000),
        txn("A", "2025-02-10", "TRANSFER_OUT", 10, null),
        txn("S", "2025-02-10", "TRANSFER_IN", 10, null, { unitPrice: "50" }),
        txn("A", "2025-03-10", "TRANSFER_OUT", 20, null),
        txn("TFSA", "2025-03-10", "TRANSFER_IN", 20, null, { unitPrice: "50" }),
        txn("A", "2025-04-10", "TRANSFER_OUT", 30, null),
        txn("K", "2025-04-10", "TRANSFER_IN", 30, null, { unitPrice: "50" }),
      ],
      { spouses: [["Alex", "Sam"]] },
    );
    expect(r.positions.map((p) => [p.owner, money(p.units), money(p.acb)])).toEqual([
      ["Alex", 40, 400],
      ["Kid", 30, 1500],
      ["Sam", 10, 100],
    ]);
    expect(codes(r.warnings).sort()).toEqual(["spouse-transfer", "transfer-in", "transfer-out", "transfer-out"]);
  });
});

describe("superficial losses", () => {
  const base = [txn("A", "2025-01-10", "BUY", 100, 1000), txn("A", "2025-06-10", "SELL", 100, 700)];

  it("denies the loss and adds it to the shares bought back", () => {
    const r = run([account("A")], [...base, txn("A", "2025-06-20", "BUY", 100, 650)]);
    const s = r.dispositions[0]!;
    expect([money(s.gainBeforeRules), money(s.denied), money(s.gain)]).toEqual([-300, 300, 0]);
    expect(money(r.positions[0]!.acb)).toBe(950);
    expect(codes(s.notes)).toEqual(["superficial"]);
  });

  it("denies only part when fewer are bought back", () => {
    const r = run([account("A")], [...base, txn("A", "2025-06-20", "BUY", 25, 150)]);
    expect([money(r.dispositions[0]!.gain), money(r.positions[0]!.acb)]).toEqual([-225, 225]);
  });

  it("counts day 30 but not day 31, and says so", () => {
    const on = run([account("A")], [...base, txn("A", "2025-07-10", "BUY", 100, 650)]);
    const after = run([account("A")], [...base, txn("A", "2025-07-11", "BUY", 100, 650)]);
    expect(money(on.dispositions[0]!.denied)).toBe(300);
    expect(money(after.dispositions[0]!.denied)).toBe(0);
    expect(codes(after.dispositions[0]!.notes)).toEqual(["near-window"]);
  });

  it("allows the loss when nothing is held after 30 days", () => {
    const r = run([account("A")], [
      ...base,
      txn("A", "2025-06-20", "BUY", 100, 650),
      txn("A", "2025-07-01", "SELL", 100, 640),
    ]);
    expect(r.dispositions.map((d) => money(d.denied))).toEqual([0, 0]);
  });

  it("loses the denied part for good when a TFSA buys back", () => {
    const r = run(
      [account("A"), account("TFSA", "Alex", "registered")],
      [...base, txn("TFSA", "2025-06-20", "BUY", 100, 650)],
    );
    const s = r.dispositions[0]!;
    expect([money(s.gain), money(s.denied), money(s.lost)]).toEqual([0, 300, 300]);
    expect(r.positions).toEqual([]);
  });

  it("gives the denied loss to the spouse who bought, and ignores other people", () => {
    const accounts = [account("A"), account("S", "Sam"), account("K", "Kid")];
    const spouses: [string, string][] = [["Alex", "Sam"]];
    const spouse = run(accounts, [...base, txn("S", "2025-05-20", "BUY", 100, 650)], { spouses });
    expect([money(spouse.dispositions[0]!.gain), money(spouse.positions[0]!.acb)]).toEqual([0, 950]);
    const kid = run(accounts, [...base, txn("K", "2025-06-20", "BUY", 100, 650)], { spouses });
    expect(money(kid.dispositions[0]!.gain)).toBe(-300);
  });

  it("compares units across a split inside the window", () => {
    const r = run([account("A")], [
      txn("A", "2025-01-10", "BUY", 100, 1000),
      txn("A", "2025-06-10", "SELL", 50, 350),
      txn("A", "2025-06-15", "SPLIT", null, 2),
      txn("A", "2025-06-20", "BUY", 40, 130),
    ]);
    // 40 new units equal 20 of the units sold, so 20/50 of the 150 loss is denied.
    expect([
      money(r.dispositions[0]!.denied),
      money(r.positions[0]!.units),
      money(r.positions[0]!.acb),
    ]).toEqual([60, 140, 690]);
  });

  it("says when the 30 days are not over", () => {
    const r = run([account("A")], base, { today: "2025-06-15" });
    expect(codes(r.dispositions[0]!.notes)).toEqual(["window-open"]);
  });

  it("judges one order filled in parts like a single sale", () => {
    const outcome = (...sales: [number, number][]) => {
      const r = run([account("A")], [
        txn("A", "2025-01-10", "BUY", 150, 1500),
        ...sales.map(([units, amount]) => txn("A", "2025-06-10", "SELL", units, amount)),
        txn("A", "2025-06-20", "BUY", 50, 300),
      ]);
      const total = (pick: "gain" | "denied") => money(r.dispositions.reduce((sum, d) => sum.plus(d[pick]), r.dispositions[0]!.gain.times(0)));
      return { gain: total("gain"), denied: total("denied"), acb: money(r.positions[0]!.acb), shared: codes(r.dispositions.flatMap((d) => d.notes)).includes("superficial-shared") };
    };
    const single = outcome([100, 700]);
    expect(single).toEqual({ gain: -150, denied: 150, acb: 950, shared: false });
    expect(outcome([50, 350], [50, 350])).toEqual(single);
    expect(outcome([30, 200], [70, 500])).toEqual(single);
    // A part sold at a gain is not a loss, so only the other 50 count.
    expect(outcome([50, 600], [50, 350])).toMatchObject({ gain: 100, denied: 150 });
  });

  it("denies but does not assign the loss when only a non-buyer still holds", () => {
    const r = run([account("A"), account("TFSA", "Alex", "registered")], [
      txn("TFSA", "2020-01-10", "BUY", 100, 1000),
      txn("A", "2025-06-01", "BUY", 10, 200),
      txn("A", "2025-06-10", "SELL", 10, 100),
    ]);
    const s = r.dispositions[0]!;
    expect([money(s.gain), money(s.denied), money(s.lost)]).toEqual([0, 100, 0]);
    expect(codes(s.notes)).toEqual(["superficial", "superficial-other-holder"]);
    expect(codes(r.warnings)).toEqual(["superficial-unallocated"]);
  });

  it("flags two losses that lean on the same purchase", () => {
    const r = run([account("A")], [
      txn("A", "2025-01-10", "BUY", 100, 1000),
      txn("A", "2025-06-10", "SELL", 50, 350),
      txn("A", "2025-06-12", "SELL", 50, 350),
      txn("A", "2025-06-20", "BUY", 50, 300),
    ]);
    expect(codes(r.dispositions[1]!.notes)).toContain("superficial-shared");
  });
});

describe("problems are reported, never hidden", () => {
  it("warns about missing purchases, rates, options, drafts and holdings-only accounts", () => {
    const r = run([account("A"), { ...account("H"), hasTransactions: false }], [
      txn("A", "2025-01-10", "SELL", 10, 100),
      txn("A", "2025-01-10", "BUY", 1, 100, { assetId: "EUR1", currency: "EUR" }),
      txn("A", "2025-01-10", "BUY", 1, 100, { assetId: "AAPL251219C00200000" }),
      txn("A", "2025-01-10", "BUY", 1, 100, { assetId: "DRAFT", posted: false }),
    ]);
    expect(new Set(codes(r.warnings))).toEqual(
      new Set(["no-transactions", "negative-units", "oversold", "no-rate", "option", "drafts"]),
    );
    expect(r.dispositions[0]!.incomplete).toBe(true);
    expect(r.positions[0]!.incomplete).toBe(true);
  });

  it("warns when the cash of a purchase does not fit its price", () => {
    const r = run([account("A")], [txn("A", "2025-01-10", "BUY", 10, 1000, { unitPrice: "10" })]);
    expect(codes(r.warnings)).toEqual(["amount-mismatch"]);
  });

  it("points out trades that settle in the next year", () => {
    const r = run([account("A")], [
      txn("A", "2025-01-10", "BUY", 1, 1),
      txn("A", "2025-12-31", "SELL", 1, 2),
    ]);
    expect(codes(r.dispositions[0]!.notes)).toEqual(["year-end"]);
  });

  it("uses clock times when it has them, else puts purchases first", () => {
    const first = txn("A", "2024-01-10", "BUY", 10, 100);
    const day = (type: string, amount: number, timestamp: string) =>
      txn("A", "2025-01-10", type, 10, amount, { timestamp });
    const timed = run([account("A")], [
      first,
      day("SELL", 200, "2025-01-10T15:31:00Z"),
      day("BUY", 300, "2025-01-10T16:02:11Z"),
    ]);
    expect(money(timed.dispositions[0]!.gain)).toBe(100);
    const untimed = run([account("A")], [
      first,
      day("SELL", 200, "2025-01-10T00:00:00Z"),
      day("BUY", 300, "2025-01-10T00:00:00Z"),
    ]);
    expect(money(untimed.dispositions[0]!.gain)).toBe(0);
  });
});
