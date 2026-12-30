import { describe, expect, it } from "vitest";
import { calculateTax, emptyFacts, fingerprint, parseFacts, prepareTaxInput, type TaxFacts } from "../src/tax-facts";
import { account, txn } from "./helpers";
import type { EngineInput, Txn } from "../src/engine/types";
const input=(txns:Txn[]):EngineInput=>({accounts:[account("A")],txns,spouses:[],sameSecurity:[],today:"2027-02-01",rate:(_c,date)=>({rate:1,date,source:"cad"})});
const facts=():TaxFacts=>({...emptyFacts(),dateConventions:{A:"settlement"}});
const opening=()=>({id:"year-end",accountId:"A",assetId:"XYZ",symbol:"XYZ",name:"Synthetic",throughDate:"2025-12-31",units:"100",acbCad:"1234.56789",yearAcquired:2020,evidence:"synthetic opening evidence"});

describe("source-bound tax facts",()=>{
 it("seeds an exact opening without a purchase or cash and excludes covered history",()=>{
  const ts=[txn("A","2020-01-01","BUY",100,1200),txn("A","2026-06-01","SELL",25,400)];
  const f=facts();f.openings=[opening()];const i=input(ts);const original=JSON.stringify(i.txns);
  const r=calculateTax(i,f);
  expect(r.positions[0]!.units.toString()).toBe("75");
  expect(r.dispositions[0]!.acb.toString()).toBe("308.6419725");
  expect(r.history[0]!.action).toBe("opening");
  expect(r.purchases).toHaveLength(0);
  expect(JSON.stringify(i.txns)).toBe(original);
  expect(prepareTaxInput(i,f).covered).toEqual([ts[0]!.id]);
 });
 it("uses evidenced settlement for the tax year while retaining the host date",()=>{
  const sale=txn("A","2026-12-31","SELL",10,200);const f=facts();f.dateConventions.A="trade";
  f.transactions[sale.id]={fingerprint:fingerprint(sale),settlementDate:"2027-01-04",evidence:"synthetic confirmation"};
  const r=calculateTax(input([txn("A","2026-01-01","BUY",10,100),sale]),f);
  expect(r.dispositions[0]!.year).toBe(2027);expect(r.dispositions[0]!.tradeDate).toBe("2026-12-31");
  expect(sale.date).toBe("2026-12-31");
 });
 it("stops trusting supplemental evidence when the host transaction changes",()=>{
  const t=txn("A","2026-05-01","BUY",10,100);const f=facts();f.transactions[t.id]={fingerprint:fingerprint(t),taxCostCad:"110",evidence:"synthetic"};
  t.amount="200";const r=calculateTax(input([t]),f);
  expect(r.warnings.some(w=>w.code==="stale-evidence")).toBe(true);expect(r.positions[0]!.acb.toString()).toBe("200");
 });
 it("counts identical source IDs once but refuses conflicting records",()=>{
  const t=txn("A","2026-05-01","BUY",10,100);
  expect(calculateTax(input([t,{...t}]),facts()).positions[0]!.units.toString()).toBe("10");
  expect(()=>calculateTax(input([t,{...t,amount:"101"}]),facts())).toThrow("Conflicting");
 });
 it("separates bond capital from accrued interest and fees without changing cash",()=>{
  const buy=txn("A","2026-01-01","BUY",10000,9830,{fee:"10",instrumentType:"BOND"});
  const sale=txn("A","2026-06-01","SELL",10000,10190,{fee:"10",instrumentType:"BOND"});
  const f=facts();f.transactions[buy.id]={fingerprint:fingerprint(buy),accruedInterest:"20",evidence:"synthetic purchase"};
  f.transactions[sale.id]={fingerprint:fingerprint(sale),accruedInterest:"200",evidence:"synthetic redemption"};
  const r=calculateTax(input([buy,sale]),f);const d=r.dispositions[0]!;
  expect([d.acb.toString(),d.proceeds.toString(),d.outlays.toString(),d.gain.toString()]).toEqual(["9810","10000","10","180"]);
  expect(sale.amount).toBe("10190");expect(r.positions).toHaveLength(0);
 });
 it("does not treat an opening as a replacement acquisition or silently clear a near-opening loss",()=>{
  const f=facts();f.openings=[opening()];const r=calculateTax(input([txn("A","2026-01-05","SELL",100,500)]),f);
  expect(r.warnings.some(w=>w.code==="opening-loss-window")).toBe(true);expect(r.dispositions[0]!.incomplete).toBe(true);
 });
 it("keeps acquisitions before an opening in the loss window without double counting units or cost",()=>{
  const buy=txn("A","2025-12-20","BUY",100,1234.56789),sale=txn("A","2026-01-05","SELL",50,500);
  const f=facts();f.openings=[{...opening(),historyCompleteFrom:"2025-12-01"}];
  const r=calculateTax(input([buy,sale]),f);
  expect(r.positions[0]!.units.toString()).toBe("50");expect(r.dispositions[0]!.denied.toString()).toBe("117.283945");
  expect(r.positions[0]!.acb.toString()).toBe("734.56789");expect(r.warnings.some(w=>w.code==="opening-loss-window")).toBe(false);
 });
 it("does not block a profitable sale for an irrelevant pre-opening loss window",()=>{
  const f=facts();f.openings=[opening()];const r=calculateTax(input([txn("A","2026-01-05","SELL",100,1500)]),f);
  expect(r.warnings.some(w=>w.code==="opening-loss-window")).toBe(false);
 });
 it("rejects invalid dates, duplicate openings and a basis with zero units",()=>{
  const f=facts();f.openings=[opening(),opening()];expect(()=>parseFacts(JSON.stringify(f))).toThrow();
  f.openings=[{...opening(),throughDate:"2025-02-30"}];expect(()=>parseFacts(JSON.stringify(f))).toThrow();
  f.openings=[{...opening(),units:"0"}];expect(()=>parseFacts(JSON.stringify(f))).toThrow();
 });
});


describe("evidence boundaries",()=>{
 it("does not relabel an unknown recorded date as a confirmed trade date",()=>{
  const b=txn("A","2026-05-01","BUY",10,100),s=txn("A","2026-06-01","SELL",10,200),f=emptyFacts();
  for(const t of [b,s])f.transactions[t.id]={fingerprint:fingerprint(t),settlementDate:t.date,evidence:"synthetic settlement only"};
  const r=calculateTax(input([b,s]),f);expect(r.dispositions[0]!.tradeDate).toBeUndefined();expect(r.dispositions[0]!.settlementDate).toBe(s.date);
 });
 it("keeps an evidenced host opening seed out of purchases and loss windows",()=>{
  const b=txn("A","2025-12-31","BUY",100,1200,{instrumentType:"BOND"}),f=emptyFacts();f.openings=[opening()];
  f.transactions[b.id]={fingerprint:fingerprint(b),openingSeed:true,evidence:"synthetic seed evidence"};
  const r=calculateTax(input([b]),f);expect(r.purchases).toHaveLength(0);expect(r.positions[0]!.acb.toString()).toBe("1234.56789");expect(r.warnings).toHaveLength(0);
 });
 it("blocks export for unresolved classification on a non-trade source record",()=>{
  const b=txn("A","2026-01-01","BUY",10,100),s=txn("A","2026-06-01","SELL",10,200),div=txn("A","2026-02-01","DIVIDEND",0,5),f=facts();
  f.transactions[div.id]={fingerprint:fingerprint(div),pendingReview:"Distribution classification needs original slip",evidence:"synthetic corporate action"};
  const r=calculateTax(input([b,div,s]),f);expect(r.warnings.some(w=>w.code==="source-review")).toBe(true);expect(r.dispositions[0]!.incomplete).toBe(true);
 });
 it("rejects different carryforward cutoffs inside one owner's pooled security",()=>{
  const f=facts();f.openings=[opening(),{...opening(),id:"second",accountId:"B",throughDate:"2026-01-01"}];
  const i=input([]);i.accounts.push(account("B"));
  expect(calculateTax(i,f).warnings.some(w=>w.code==="opening-pool-cutoff")).toBe(true);
 });
});


it("keeps a source exception local to its security while retaining the export error",()=>{
 const b=txn("A","2026-01-01","BUY",10,100),s=txn("A","2026-06-01","SELL",10,200),other=txn("A","2026-05-01","BUY",3,40,{assetId:"OTHER",symbol:"OTHER"}),f=facts();
 f.transactions[other.id]={fingerprint:fingerprint(other),pendingReview:"Synthetic unresolved source",evidence:"synthetic"};
 const r=calculateTax(input([b,s,other]),f);expect(r.dispositions[0]!.incomplete).toBe(false);expect(r.warnings.some(w=>w.level==="error")).toBe(true);
});
