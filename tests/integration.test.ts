import {describe,it,expect} from "vitest";
import type {AddonContext} from "@wealthfolio/addon-sdk";
import {emptyConfig,parseConfig,CONFIG_KEY} from "../src/config";
import {calculateTax,emptyFacts,fingerprint,prepareTaxInput,FACTS_KEY} from "../src/tax-facts";
import {changeSettings,recoverSettings} from "../src/settings-store";
import {t1135} from "../src/engine/t1135";
import {account,txn} from "./helpers";
import type {EngineInput,Slip,Txn} from "../src/engine/types";
const slip=(more:Partial<Slip>={}):Slip=>({id:"source-slip",assetId:"XYZ",symbol:"XYZ",date:"2026-06-30",basis:"unit",owner:"",currency:"CAD",roc:"0.2",reinvested:"0.1",evidence:"synthetic issuer statement",...more});
const input=(txns:Txn[],slips:Slip[]=[]):EngineInput=>({accounts:[account("A")],txns,slips,spouses:[],sameSecurity:[],today:"2026-12-30",rate:(_c,date)=>({rate:1,date,source:"cad"})});
const facts=()=>({...emptyFacts(),dateConventions:{A:"settlement" as const}});
const opening=()=>({id:"opening",accountId:"A",assetId:"XYZ",symbol:"XYZ",name:"Synthetic",throughDate:"2025-12-31",units:"100",acbCad:"1234.56789",yearAcquired:2020,evidence:"synthetic opening",historyCompleteFrom:"2025-01-01"});
const fullConfig=()=>({...emptyConfig(),confirmed:true,accounts:{A:{owner:"Alex",treatment:"taxable" as const}},slips:[slip()],residence:{XYZ:"USA"},sameIndex:[["XYZ","OTHER"]],indexIgnored:["synthetic"],foreign:[{id:"outside",owner:"Alex",year:2026,description:"Synthetic foreign property",country:"GBR",maxCost:"100.12",income:"2.34",gain:"-5.6"}]});
function store(){const values=new Map<string,string>();return {values,api:{get:async(k:string)=>values.get(k)??null,set:async(k:string,v:string)=>{values.set(k,v);}} as AddonContext["api"]["storage"]};}
describe("combined toolkit settings",()=>{
 it("migrates the old settings shape without losing ownership or tax facts",async()=>{
  const s=store(),c={version:1,confirmed:true,accounts:{A:{owner:"Alex",treatment:"taxable"}},spouses:[],sameSecurity:[],dismissed:[]};
  const f=facts();f.openings=[opening()];s.values.set(CONFIG_KEY,JSON.stringify(c));s.values.set(FACTS_KEY,JSON.stringify(f));
  const migrated=parseConfig(s.values.get(CONFIG_KEY)!);expect(migrated.slips).toEqual([]);expect(migrated.accounts).toEqual(c.accounts);
  await changeSettings(s.api,{config:migrated});expect(JSON.parse(s.values.get(FACTS_KEY)!)).toEqual(f);
 });
 it("restores T3, foreign property, index mappings and evidence after an interrupted change",async()=>{
  const s=store(),c=JSON.stringify(fullConfig()),f=JSON.stringify(facts());
  s.values.set("settings-before-change",JSON.stringify({version:1,config:c,facts:f}));s.values.set("settings-change-pending","1");
  s.values.set(CONFIG_KEY,JSON.stringify(emptyConfig()));await recoverSettings(s.api);
  expect(s.values.get(CONFIG_KEY)).toBe(c);expect(s.values.get(FACTS_KEY)).toBe(f);
  await changeSettings(s.api,{config:fullConfig()});expect(parseConfig(s.values.get(CONFIG_KEY)!)).toEqual(fullConfig());
 });
 it.each(["null","[]","3",JSON.stringify({...fullConfig(),accounts:"bad"}),JSON.stringify({...fullConfig(),slips:[slip({date:"2026-02-30"})]}),JSON.stringify({...fullConfig(),slips:[slip({reinvested:"NaN"})]}),JSON.stringify({...fullConfig(),foreign:[{...fullConfig().foreign[0],maxCost:"-1"}]}),JSON.stringify({...fullConfig(),residence:{XYZ:"us"}}),JSON.stringify({...fullConfig(),slips:[slip(),slip()]})])("rejects malformed restored settings before any write: %s",async raw=>{
  const s=store();await expect(changeSettings(s.api,{config:JSON.parse(raw)})).rejects.toThrow();expect(s.values.size).toBe(0);
 });
});
describe("source-bound upstream integration",()=>{
 it("combines an exact noncash opening, evidenced T3 and partial sale in both history and cost views",()=>{
  const i=input([txn("A","2020-01-01","BUY",100,1200),txn("A","2026-09-01","SELL",25,400)],[slip()]);const f=facts();f.openings=[opening()];
  const before=JSON.stringify(i);const r=calculateTax(i,f);
  expect(r.dispositions[0]!.acb.toString()).toBe("306.1419725");expect(r.positions[0]!.acb.toString()).toBe("918.4259175");
  expect(r.history.filter(h=>h.transactionId.startsWith("slip:"))).toHaveLength(2);
  expect(r.history.filter(h=>h.transactionId.startsWith("slip:")).every(h=>h.evidence?.includes("synthetic issuer statement"))).toBe(true);
  expect(r.costs.at(-1)!.cost.toString()).toBe("918.4259175");expect(r.warnings).toEqual([]);expect(JSON.stringify(i)).toBe(before);
 });
 it("keeps foreign opening cost visible even with no current-year activity",()=>{
  const i=input([]),f=facts();f.openings=[opening()];const r=calculateTax(i,f);
  const report=t1135(prepareTaxInput(i,f).input,r,()=>"USA",[],"Alex",2026);
  expect(report.maxCost.toString()).toBe("1234.56789");expect(report.maxDate).toBe("2026-01-01");expect(report.incomplete).toBe(false);
 });
 it("captures an intraday position that is closed before day end and labels uncertain chronology",()=>{
  const i=input([txn("A","2026-02-02","BUY",10,110000),txn("A","2026-02-02","SELL",10,110100)]),r=calculateTax(i,facts());
  const report=t1135(i,r,()=>"USA",[],"Alex",2026);expect(report.maxCost.toString()).toBe("110000");expect(report.holdings[0]!.endCost.toString()).toBe("0");expect(report.approximate).toBe(true);
 });
 it("does not clear source errors when the last foreign position is sold",()=>{
  const b=txn("A","2026-01-01","BUY",1,100),s=txn("A","2026-07-01","SELL",1,110),f=facts();f.transactions[b.id]={fingerprint:fingerprint(b),evidence:"synthetic",pendingReview:"Cost needs source"};
  const i=input([b,s]),r=calculateTax(i,f);expect(t1135(i,r,()=>"USA",[],"Alex",2026).incomplete).toBe(true);
 });
 it("makes duplicate T3 and missing original sources export-blocking without changing the host",()=>{
  const i=input([txn("A","2026-01-01","BUY",100,1000),txn("A","2026-06-30","ADJUSTMENT",null,20,{subtype:"RETURN_OF_CAPITAL"})],[slip({evidence:undefined})]);const before=JSON.stringify(i.txns);
  const r=calculateTax(i,facts());expect(r.warnings.filter(w=>w.level==="error").map(w=>w.code)).toEqual(expect.arrayContaining(["slip-source","slip-duplicate"]));expect(JSON.stringify(i.txns)).toBe(before);
 });
 it("keeps a future T3 adjustment outside the current calculation cutoff",()=>{
  const i=input([txn("A","2026-01-01","BUY",100,1000)],[slip({date:"2027-01-15"})]);const r=calculateTax(i,facts());
  expect(r.positions[0]!.acb.toString()).toBe("1000");expect(r.history.some(h=>h.transactionId.startsWith("slip:"))).toBe(false);
 });
 it("requires entitlement evidence where trade and settlement straddle a distribution",()=>{
  const b=txn("A","2026-01-01","BUY",100,1000),s=txn("A","2026-07-02","SELL",10,120),f=facts();
  f.transactions[s.id]={fingerprint:fingerprint(s),tradeDate:"2026-06-29",settlementDate:"2026-07-02",evidence:"synthetic confirmation"};
  expect(calculateTax(input([b,s],[slip()]),f).warnings.some(w=>w.code==="slip-entitlement-review"&&w.level==="error")).toBe(true);
 });
 it("does not apply current T1135 thresholds to an unqualified later year",()=>{
  const i=input([]),r=calculateTax(i,facts());expect(t1135(i,r,()=>"USA",[],"Alex",2027).rulesQualified).toBe(false);
 });
});
