import { describe, expect, it } from "vitest";
import { type AssetInfo, emptyConfig, guessResidence, parseConfig, residenceOf } from "../src/config";
import { findIndexGroups, indexOf } from "../src/engine/index-funds";
import { candidates, type Quotes } from "../src/engine/presale";
import { type ForeignExtra, t1135 } from "../src/engine/t1135";
import type { EngineInput, Slip, Txn } from "../src/engine/types";
import { amountOf } from "../src/pages/format";
import { account, codes, money, run, txn } from "./helpers";

const slip = (extra: Partial<Slip>): Slip => ({
  id: "s", assetId: "XYZ", symbol: "XYZ", date: "2026-06-30", basis: "unit", owner: "", currency: "CAD", roc: "", reinvested: "", ...extra,
});
const buy = (acct: string, date: string, units: number, amount: number, extra: Partial<Txn> = {}) => txn(acct, date, "BUY", units, amount, extra);
const sell = (acct: string, date: string, units: number, amount: number, extra: Partial<Txn> = {}) => txn(acct, date, "SELL", units, amount, extra);
const acb = (r: ReturnType<typeof run>, owner = "Alex") => money(r.positions.find((p) => p.owner === owner)!.acb);

describe("T3 slips", () => {
  it("applies per-unit amounts to everyone, leaving out units bought that day", () => {
    const r = run([account("A"), account("B", "Sam"), account("C", "Kim")], [
      buy("A", "2026-01-05", 100, 1000), buy("A", "2026-06-30", 50, 500), buy("B", "2026-02-02", 10, 100), buy("C", "2026-08-01", 10, 100),
    ], { slips: [slip({ roc: "0.5", reinvested: "0.2" })] });
    expect(acb(r)).toBe(1470); // 1000 + 20 - 50 + 500
    expect(acb(r, "Sam")).toBe(97);
    expect(acb(r, "Kim")).toBe(100);
    expect(r.warnings).toEqual([]);
  });
  it("applies a total to one person, and a negative box 42 raises cost", () => {
    const r = run([account("A"), account("B", "Sam")], [buy("A", "2026-01-05", 100, 1000), buy("B", "2026-01-05", 100, 1000)],
      { slips: [slip({ basis: "total", owner: "Alex", roc: "-30" })] });
    expect(acb(r)).toBe(1030);
    expect(acb(r, "Sam")).toBe(1000);
  });
  it("never touches registered accounts", () => {
    const r = run([account("A"), account("T", "Alex", "registered")], [buy("A", "2026-01-05", 10, 100), buy("T", "2026-01-05", 90, 900)], { slips: [slip({ roc: "1" })] });
    expect(acb(r)).toBe(90);
  });
  it("adds the reinvested part before taking off capital, so no false gain appears", () => {
    const r = run([account("A")], [buy("A", "2026-01-05", 10, 100)], { slips: [slip({ roc: "11", reinvested: "2" })] });
    expect(acb(r)).toBe(10);
    expect(r.dispositions).toEqual([]);
  });
  it("turns capital returned beyond cost into a gain", () => {
    const r = run([account("A")], [buy("A", "2026-01-05", 10, 100)], { slips: [slip({ roc: "12" })] });
    expect(r.dispositions.map((d) => [d.kind, money(d.gain)])).toEqual([["roc", 20]]);
  });
  it("changes the gain of a later sale, and warns when a total comes after one", () => {
    const rows = [buy("A", "2026-01-05", 100, 1000), sell("A", "2026-09-01", 50, 600)];
    expect(money(run([account("A")], rows, { slips: [slip({ roc: "1" })] }).dispositions[0]!.gain)).toBe(150);
    const late = run([account("A")], rows, { slips: [slip({ basis: "total", owner: "Alex", roc: "50", date: "2026-12-31" })] });
    expect(money(late.dispositions[0]!.gain)).toBe(100);
    expect(codes(late.warnings)).toContain("slip-after-sale");
  });
  it("skips a total when nothing was held, instead of making a gain", () => {
    const r = run([account("A")], [buy("A", "2026-01-05", 10, 100), sell("A", "2026-02-05", 10, 100)], { slips: [slip({ basis: "total", owner: "Alex", roc: "5" })] });
    expect(r.dispositions).toHaveLength(1);
    expect(codes(r.warnings)).toContain("slip-empty");
  });
  it("warns when Wealthfolio already records the distribution, or it is entered twice", () => {
    const rows = [buy("A", "2026-01-05", 10, 100), txn("A", "2026-06-30", "ADJUSTMENT", null, 5, { subtype: "RETURN_OF_CAPITAL" })];
    expect(codes(run([account("A")], rows, { slips: [slip({ roc: "0.5" })] }).warnings)).toContain("slip-duplicate");
    expect(codes(run([account("A")], [rows[0]!], { slips: [slip({ roc: "1" }), slip({ id: "t", roc: "1" })] }).warnings)).toContain("slip-duplicate");
    expect(codes(run([account("A")], rows, { slips: [slip({ roc: "0.5", date: "2025-06-30" })] }).warnings)).not.toContain("slip-duplicate");
  });
  it("notices a distribution the broker booked the next January, but not an older one", () => {
    const rows = [buy("A", "2025-01-06", 10, 100), txn("A", "2026-01-05", "ADJUSTMENT", null, 6, { subtype: "NOTIONAL_DISTRIBUTION" })];
    const warned = (date: string) => run([account("A")], rows, { slips: [slip({ reinvested: "0.6", date })] }).warnings.find((w) => w.code === "slip-duplicate")?.text;
    expect(warned("2025-12-30")).toContain("6.00 CAD on 2026-01-05 in A");
    expect(warned("2026-12-30")).toBeUndefined();
  });
  it("follows splits", () => {
    const r = run([account("A")], [buy("A", "2026-01-05", 10, 100), txn("A", "2026-03-02", "SPLIT", null, 2)], { slips: [slip({ roc: "1" })] });
    expect(acb(r)).toBe(80);
  });
});

describe("T1135", () => {
  const usd = { currency: "USD" };
  const rate: EngineInput["rate"] = (currency, date) =>
    currency === "CAD" ? { rate: 1, date, source: "cad" } : currency === "USD" ? { rate: 1.5, date, source: "bank-of-canada" } : null;
  const report = (accounts: Parameters<typeof run>[0], txns: Txn[], where: Record<string, string>, options: { owner?: string; year?: number; extras?: ForeignExtra[]; more?: Partial<EngineInput> } = {}) => {
    const input: EngineInput = { accounts, txns, spouses: [], sameSecurity: [], today: "2030-01-01", rate, ...options.more };
    return t1135(input, run(accounts, txns, { rate, ...options.more }), (k) => where[k] ?? null, options.extras ?? [], options.owner ?? "Alex", options.year ?? 2026);
  };
  const F = { ...usd, assetId: "FOO" };
  const G = { ...usd, assetId: "BAR" };
  const US = { FOO: "USA", BAR: "USA", XYZ: "CAN" };

  it("labels an untimed same-day switch peak as a conservative estimate", () => {
    const r = report([account("A")], [buy("A", "2026-02-02", 10, 50_000, F), sell("A", "2026-05-01", 10, 50_000, F), buy("A", "2026-05-01", 10, 50_000, G)], US);
    expect(money(r.maxCost)).toBe(150_000);
    expect(r.approximate).toBe(true);
    expect(r.holdings).toHaveLength(2);
  });
  it("counts what was carried in from earlier years, even if sold in January", () => {
    const r = report([account("A")], [buy("A", "2024-02-02", 10, 80_000, F), sell("A", "2026-01-15", 10, 90_000, F)], US);
    expect(money(r.maxCost)).toBe(120_000);
    expect(r.maxDate).toBe("2026-01-01");
    expect(r.status).toBe("simplified");
    expect(money(r.gain)).toBe(15_000);
    expect(report([account("A")], [buy("A", "2024-02-02", 10, 80_000, F), sell("A", "2025-01-15", 10, 90_000, F)], US).holdings).toEqual([]);
  });
  it("files above 100,000, and needs the detailed form from 250,000", () => {
    const at = (cost: number) => report([account("A")], [buy("A", "2026-02-02", 1, cost, { assetId: "FOO" })], US).status;
    expect([89_999, 90_000, 100_000, 100_000.01, 249_999.99, 250_000].map(at)).toEqual(["none", "close", "close", "simplified", "simplified", "detailed"]);
  });
  it("leaves out Canadian and registered holdings and other people's", () => {
    const r = report([account("A"), account("B", "Sam"), account("T", "Alex", "registered")], [
      buy("A", "2026-02-02", 1, 500_000), buy("B", "2026-02-02", 1, 500_000, F), buy("T", "2026-02-02", 1, 500_000, F),
      txn("T", "2026-03-02", "DIVIDEND", null, 100, F),
    ], US);
    expect(money(r.maxCost)).toBe(0);
    expect(money(r.income)).toBe(0);
  });
  it("adds income before withholding, with reinvested dividends but not returned capital", () => {
    const r = report([account("A")], [
      buy("A", "2026-02-02", 10, 1000, F), txn("A", "2026-03-02", "DIVIDEND", null, 85, { ...F, tax: "15" }),
      txn("A", "2026-06-02", "DIVIDEND", 1, 20, { ...F, subtype: "DRIP" }), txn("A", "2026-07-02", "DIVIDEND", null, 40, { ...F, subtype: "RETURN_OF_CAPITAL" }),
      txn("A", "2025-03-02", "DIVIDEND", null, 999, F), txn("A", "2026-03-02", "DIVIDEND", null, 999),
    ], US);
    expect(money(r.income)).toBe(180);
  });
  it("shows holdings without a country instead of dropping them", () => {
    const r = report([account("A")], [buy("A", "2026-02-02", 1, 200_000, F)], {});
    expect(r.unknown.map((u) => u.key)).toEqual(["FOO"]);
    expect(money(r.maxCost)).toBe(0);
  });
  it("adds property held elsewhere, and ranks countries by highest cost", () => {
    const extra: ForeignExtra = { id: "e", owner: "Alex", year: 2026, description: "Savings", country: "HKG", maxCost: "60000", income: "100", gain: "" };
    const r = report([account("A")], [buy("A", "2026-02-02", 1, 30_000, F)], US, { extras: [extra, { ...extra, year: 2025 }, { ...extra, owner: "Sam" }] });
    expect(money(r.maxCost)).toBe(105_000);
    expect(r.countries.map((c) => c.country)).toEqual(["HKG", "USA"]);
    expect(money(r.income)).toBe(100);
    expect(r.status).toBe("simplified");
  });
  it("passes on missing rates and purchases", () => {
    expect(report([account("A")], [buy("A", "2026-02-02", 1, 100, { assetId: "FOO", currency: "GBP" })], US).incomplete).toBe(true);
    expect(report([account("A")], [sell("A", "2026-02-02", 1, 100, F)], US).incomplete).toBe(true);
  });
  it("counts two listings of one share once", () => {
    const r = report([account("A")], [buy("A", "2026-02-02", 1, 100, F), buy("A", "2026-02-03", 1, 100, G)], { FOO: "USA" }, { more: { sameSecurity: [["FOO", "BAR"]] } });
    expect(r.holdings).toHaveLength(1);
    expect(money(r.maxCost)).toBe(300);
  });
});

describe("funds on the same index", () => {
  const asset = (id: string, name: string, extra: Partial<AssetInfo> = {}): AssetInfo => ({ id, symbol: id, name, currency: "CAD", ...extra });
  it("reads the index from the name and leaves variants out", () => {
    expect(indexOf(asset("XSP", "iShares Core S&P 500 Index ETF (CAD-Hedged)"))).toBe("S&P 500");
    expect(indexOf(asset("RSP", "Invesco S&P 500 Equal Weight ETF"))).toBeNull();
    expect(indexOf(asset("XEI", "iShares S&P/TSX Composite High Dividend Index ETF"))).toBeNull();
    expect(indexOf(asset("IEMG", "iShares Core MSCI Emerging Markets ETF"))).toBe(indexOf(asset("XEC", "iShares Core MSCI Emerging Markets IMI Index ETF")));
    expect(indexOf(asset("ZEM", "BMO MSCI Emerging Markets Index ETF"))).toBeNull();
    expect(indexOf(asset("SPGI", "S&P 500 Global Inc."))).toBeNull();
    expect(findIndexGroups([asset("XUS", "iShares Core S&P 500 Index ETF"), asset("VFV", "Vanguard S&P 500 Index ETF"), asset("XIU", "iShares S&P/TSX 60 Index ETF")]))
      .toEqual([{ label: "S&P 500", ids: ["XUS", "VFV"] }]);
  });
  const accounts = [account("A"), account("T", "Alex", "registered"), account("B", "Sam")];
  const rows = [buy("A", "2026-01-05", 10, 1000, { assetId: "XUS" }), buy("T", "2026-06-20", 5, 500, { assetId: "VFV" })];
  const input: EngineInput = {
    accounts, txns: rows, spouses: [], sameSecurity: [], sameIndex: [["XUS", "VFV"]], today: "2026-07-01",
    rate: (_c, date) => ({ rate: 1, date, source: "cad" }),
  };
  const quotes: Quotes = new Map([["XUS", { price: 80, currency: "CAD", rate: { rate: 1, date: "", source: "cad" } }]]);
  it("flags a recent purchase of the other fund without denying the loss", () => {
    const [c] = candidates(input, run(accounts, rows, input), quotes).list;
    expect(c!.outlook).toBe("similar");
    expect(c!.similar.recent.map((p) => p.accountName)).toEqual(["T"]);
    expect(c!.similar.held).toHaveLength(1);
    expect(c!.safeToSell).toBe("2026-07-24");
    expect(money(c!.all!.denied)).toBe(0);
    expect(candidates(input, run(accounts, rows, input), new Map()).list).toHaveLength(1);
  });
  it("ignores purchases by someone outside the household and older ones", () => {
    const other = [rows[0]!, buy("B", "2026-06-20", 5, 500, { assetId: "VFV" }), buy("T", "2026-03-20", 5, 500, { assetId: "VFV" })];
    expect(candidates({ ...input, txns: other }, run(accounts, other, { ...input, txns: other }), quotes).list[0]!.outlook).toBe("clear");
  });
  it("never changes cost bases or past sales", () => {
    const more = [...rows, buy("A", "2026-02-02", 5, 450, { assetId: "VFV" }), sell("A", "2026-06-25", 5, 300, { assetId: "XUS" })];
    const strip = (r: ReturnType<typeof run>) => JSON.stringify([r.positions, r.dispositions]);
    expect(strip(run(accounts, more, { today: input.today, sameIndex: input.sameIndex }))).toBe(strip(run(accounts, more, { today: input.today })));
  });
});

describe("settings", () => {
  it("keeps a setup saved by an earlier version", () => {
    const old = { version: 1, confirmed: true, accounts: { a: { owner: "Alex", treatment: "taxable" } }, spouses: [["Alex", "Sam"]], sameSecurity: [["x", "y"]], dismissed: ["p|q"] };
    expect(parseConfig(JSON.stringify(old))).toEqual({ ...emptyConfig(), ...old });
  });
  it("guesses residence from the listing, and keeps the person's answer", () => {
    const a = (symbol: string, currency: string, extra: Partial<AssetInfo> = {}): AssetInfo => ({ id: symbol, symbol, name: "", currency, ...extra });
    expect(guessResidence([a("VFV", "CAD", { exchange: "XTSE" })])).toBe("CAN");
    expect(guessResidence([a("DLR.U", "USD")])).toBe("CAN");
    expect(guessResidence([a("SHOP", "USD", { exchange: "XNYS" })])).toBe("CAN");
    expect(guessResidence([a("MSFT", "USD", { exchange: "XNAS" })])).toBe("USA");
    expect(guessResidence([a("VTI", "CAD", { exchange: "ARCX" })])).toBeNull();
    expect(guessResidence([a("AAPL", "CAD", { name: "Apple CDR (CAD Hedged)", exchange: "NEOE" })])).toBeNull();
    expect(residenceOf("SPOT", [a("SPOT", "USD")], { ...emptyConfig(), residence: { SPOT: "SWE" } })).toEqual({ code: "SWE", confirmed: true });
  });
  it("reads amounts as typed", () => {
    expect(["1,234.50", "(12.5)", "$ -3", "", "abc", "1.2.3"].map(amountOf)).toEqual(["1234.50", "-12.5", "-3", "", null, null]);
  });
});
