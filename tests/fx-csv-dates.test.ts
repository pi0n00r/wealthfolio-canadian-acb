import { describe, expect, it } from "vitest";
import { detailCsv, schedule3Csv } from "../src/engine/csv";
import { approximateSettlement, localDay } from "../src/engine/dates";
import { bankOfCanadaUrls, loadBankOfCanada, parseBankOfCanada, rateOn } from "../src/engine/fx";
import { account, run, txn } from "./helpers";

describe("exchange rates", () => {
  const body = JSON.stringify({ observations: [{ d: "2026-07-03", FXUSDCAD: { v: "1.41" } }, { d: "2026-07-06", FXUSDCAD: { v: "" } }] });

  it("uses the last business day before a weekend, but not an old rate", () => {
    const table = parseBankOfCanada(body, "FXUSDCAD");
    expect(rateOn(table, "2026-07-05")).toEqual({ rate: 1.41, date: "2026-07-03", source: "bank-of-canada" });
    expect(rateOn(table, "2026-07-11")).toBeNull();
    expect(rateOn(table, "2026-07-02")).toBeNull();
  });

  it("asks for the noon rate before 2017, for USD only", () => {
    expect(bankOfCanadaUrls("USD", "2016-03-01").map((u) => u.series)).toEqual(["IEXE0101", "FXUSDCAD"]);
    expect(bankOfCanadaUrls("EUR", "2016-03-01").map((u) => u.series)).toEqual(["FXEURCAD"]);
    expect(bankOfCanadaUrls("USD", "2026-03-10")[0]!.url).toMatch(/start_date=2026-03-03$/);
  });

  it("copes with a currency the Bank does not publish", async () => {
    expect((await loadBankOfCanada("XXX", "2026-01-01", async () => ({ status: 404, body: "<html>" }))).size).toBe(0);
  });
});

describe("dates", () => {
  it("takes the day in the user's time zone", () => {
    expect(localDay("2026-07-01T03:30:00+00:00", "America/Toronto")).toBe("2026-06-30");
    expect(localDay("2026-07-01T07:00:00Z", "America/Vancouver")).toBe("2026-07-01");
    expect(localDay("2026-07-01", "America/Vancouver")).toBe("2026-07-01");
  });
  it("knows the settlement lag of the time", () => {
    expect(approximateSettlement("2025-12-30")).toBe("2025-12-31");
    expect(approximateSettlement("2025-12-31")).toBe("2026-01-02");
    expect(approximateSettlement("2023-12-28")).toBe("2024-01-02");
  });
});

describe("CSV", () => {
  const r = run([account("A")], [
    txn("A", "2025-01-10", "BUY", 3, 100, { name: '=Evil "Co", Inc' }),
    txn("A", "2025-06-10", "SELL", 2, 50, { name: '=Evil "Co", Inc' }),
    txn("A", "2025-06-12", "BUY", 2, 60),
  ]);

  it("preserves actual ACB and explicitly bridges the denied loss and rounding", () => {
    const [, line] = schedule3Csv(r.dispositions).trim().split("\r\n");
    expect(line).toContain(`2,"'=Evil ""Co"", Inc (XYZ)",2025,50.00,66.67,0.00,-16.67,16.67,0.00,0.00,`);
  });
  it("keeps the original figures in the detailed file", () => {
    const text = detailCsv(r.dispositions);
    expect(text).toContain("50.00,0.00,66.67,-16.67,16.67,0.00,0.00");
  });
});
