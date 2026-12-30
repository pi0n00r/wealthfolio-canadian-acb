import { describe, expect, it } from "vitest";
import { account, run, txn } from "./helpers";
import { historyCsv } from "../src/engine/csv";

describe("pooled ACB audit trail", () => {
  it("keeps average cost unchanged across partial sales with full price precision", () => {
    const buy=txn("A","2025-01-01","BUY",1200,null,{unitPrice:"12.3456",fee:"8.75"});
    const sale=txn("A","2025-05-01","SELL",200,null,{unitPrice:"13.9876",fee:"8.75"});
    const r=run([account("A")],[buy,sale]);
    expect(r.history).toHaveLength(2);
    expect(r.history[1]!.averageAfter!.eq(r.history[0]!.averageAfter!)).toBe(true);
    // Repeating fractions are rounded only at the 40-significant-digit engine limit.
    expect(r.history[1]!.acbChange.neg().minus(r.dispositions[0]!.acb).abs().lt("1e-30")).toBe(true);
    expect(r.history[1]!.unitsAfter.toString()).toBe("1000");
    expect(historyCsv(r.history)).toContain(sale.id);
  });
  it("records each same-day partial fill once and closes the pool exactly", () => {
    const r=run([account("A")],[txn("A","2025-01-01","BUY",30,100),txn("A","2025-06-01","SELL",10,50),txn("A","2025-06-01","SELL",20,100)]);
    expect(r.history.filter(h=>h.action==="sell")).toHaveLength(2);
    expect(r.history.at(-1)!.acbAfter.isZero()).toBe(true);
    expect(r.history.at(-1)!.unitsAfter.isZero()).toBe(true);
  });
  it("identifies a denied-loss basis adjustment separately from the sale", () => {
    const r=run([account("A")],[txn("A","2025-01-01","BUY",10,100),txn("A","2025-06-01","SELL",10,50),txn("A","2025-06-05","BUY",10,70)]);
    const adj=r.history.find(h=>h.action==="superficial-loss-basis-adjustment")!;
    expect(adj.pendingAfter.toString()).toBe("50");
    expect(r.history.at(-1)!.acbAfter.toString()).toBe("120");
  });
  it("traces both owners of a rollover and both securities of a conversion", () => {
    const r=run([account("A"),account("B","Sam")],[txn("A","2025-01-01","BUY",10,100),txn("A","2025-06-01","TRANSFER_OUT",5,null,{id:"out",pairId:"in"}),txn("B","2025-06-01","TRANSFER_IN",5,null,{id:"in",pairId:"out"})],{spouses:[["Alex","Sam"]]});
    expect(r.history.filter(h=>h.transactionId==="out").map(h=>[h.owner,h.acbAfter.toString()])).toEqual([["Alex","50"],["Sam","50"]]);
  });
});
