import {it} from "vitest";
import assert from "node:assert/strict";
import {calculate} from "../src/engine/engine";
import {calculateTax,emptyFacts,parseFacts,prepareTaxInput,fingerprint,FACTS_KEY} from "../src/tax-facts";
import {emptyConfig,parseConfig,CONFIG_KEY} from "../src/config";
import {changeSettings,checkSettings,recoverSettings,restoreSettings,parseSettingsBackup} from "../src/settings-store";
import {t1135} from "../src/engine/t1135";
import {amountOf} from "../src/pages/format";
import {similarKeys,trySale} from "../src/engine/presale";
import {table} from "../src/engine/csv";
import {loadData,engineInput} from "../src/data";
import type {EngineInput,Txn} from "../src/engine/types";
let seq=0;
const account=(id:string)=>({id,name:id,owner:"Alex",treatment:"taxable" as const,hasTransactions:true});
const txn=(date:string,type:string,quantity:number|null,amount:number|null,extra:Partial<Txn>={}):Txn=>({
 id:"synthetic-"+(++seq),accountId:"A",date,timestamp:date+"T00:00:00Z",type,subtype:null,posted:true,
 assetId:"XYZ",symbol:"XYZ",name:"Synthetic security",quantity:quantity===null?null:String(quantity),
 unitPrice:null,amount:amount===null?null:String(amount),fee:null,tax:null,currency:"CAD",...extra
});
const input=(txns:Txn[],accounts=[account("A")]):EngineInput=>({accounts,txns,spouses:[],sameSecurity:[],today:"2027-02-01",rate:(currency,date)=>currency==="CAD"?{rate:1,date,source:"cad"}:null});
const facts=()=>({...emptyFacts(),dateConventions:{A:"settlement" as const,B:"settlement" as const}});
const opening=(extra:any={})=>({id:"synthetic-opening",accountId:"A",assetId:"XYZ",symbol:"XYZ",name:"Synthetic security",throughDate:"2025-12-31",units:"200",acbCad:"2000",yearAcquired:2020,historyCompleteFrom:"2025-11-01",evidence:"Synthetic evidence only",...extra});
const codes=(r:any)=>r.warnings.map((w:any)=>w.code);
function probe(id:string,title:string,fn:()=>any|Promise<any>){it(id+" "+title,async()=>{await fn();});}
probe("M03","blocks an unknown trade quantity",()=>{
 const r=calculateTax(input([txn("2026-01-01","BUY",10,100),txn("2026-06-01","SELL",null,200)]),facts());
 assert.equal(r.dispositions.length,0);assert.equal(r.positions[0].units.toString(),"10");
 assert.equal(r.positions[0].incomplete,true);assert.ok(r.warnings.some(w=>w.code==="missing-quantity"&&w.level==="error"));
});
probe("M04","marks unknown ROC and notional amounts incomplete",()=>{
 for(const subtype of ["RETURN_OF_CAPITAL","NOTIONAL_DISTRIBUTION"]){
  const r=calculateTax(input([txn("2026-01-01","BUY",10,100),txn("2026-03-01","ADJUSTMENT",null,null,{subtype}),txn("2026-06-01","SELL",10,200)]),facts());
  assert.equal(r.dispositions[0].incomplete,true);assert.ok(r.warnings.some(w=>w.code==="missing-distribution-amount"&&w.level==="error"));
 }
});
probe("M05","preserves exact-hour transaction ordering",()=>{
 const r=calculateTax(input([txn("2026-01-01","BUY",10,100),txn("2026-06-01","SELL",10,200,{timestamp:"2026-06-01T15:00:00Z"}),txn("2026-06-01","BUY",10,300,{timestamp:"2026-06-01T16:02:00Z"})]),facts());
 assert.equal(r.dispositions[0].gainBeforeRules.toString(),"100");
 return {expectedGainWithKnownChronology:"100",actualGain:r.dispositions[0].gainBeforeRules.toString(),history:r.history.map(h=>h.action)};
});
probe("M06","qualifies unknown foreign income",()=>{
 const i=input([txn("2026-01-01","BUY",10,100),txn("2026-06-01","DIVIDEND",null,null)]),r=calculateTax(i,facts());
 const report=t1135(i,r,()=>"USA",[],"Alex",2026);
 assert.equal(report.income.toString(),"0");assert.equal(report.incomplete,true);
 return {income:report.income.toString(),incomplete:report.incomplete,warnings:codes(r)};
});
probe("M07","qualifies untimed DRIP chronology",()=>{
 const i=input([txn("2025-01-01","BUY",10,90000),txn("2026-06-01","SELL",10,90000),txn("2026-06-01","DIVIDEND",10,90000,{subtype:"DRIP",assetId:"OTHER",symbol:"OTHER"})]);
 const r=calculateTax(i,facts()),report=t1135(i,r,()=>"USA",[],"Alex",2026);
 assert.equal(report.approximate,true);
 return {maxCost:report.maxCost.toString(),approximate:report.approximate,status:report.status};
});
probe("M08","qualifies midyear annual coverage",()=>{
 const i=input([txn("2026-03-01","BUY",10,150000),txn("2026-06-01","SELL",10,150000)]),f=facts();
 f.openings=[opening({throughDate:"2026-08-01",units:"1",acbCad:"1000"})];
 const p=prepareTaxInput(i,f),r=calculateTax(i,f),report=t1135(p.input,r,()=>"USA",[],"Alex",2026);
 assert.equal(report.maxCost.toString(),"1000");assert.equal(report.incomplete,true);
 return {documentedPriorPeak:"150000",reportedMax:report.maxCost.toString(),incomplete:report.incomplete,status:report.status};
});
probe("M11","retains a posted record when its duplicate target is a draft",()=>{
 const draft=txn("2026-01-01","BUY",10,100,{posted:false}),posted=txn("2026-01-01","BUY",10,100),f=facts();
 f.transactions[posted.id]={fingerprint:fingerprint(posted),duplicateOf:draft.id,evidence:"Synthetic duplicate test"};
 const r=calculateTax(input([draft,posted]),f);
 assert.equal(r.positions.length,1);assert.ok(r.warnings.some(w=>w.code==="invalid-duplicate"&&w.level==="error"));
 return {positions:r.positions.length,warnings:r.warnings.map(w=>({code:w.code,level:w.level}))};
});
probe("M12","retains pending source review on excluded duplicates",()=>{
 const original=txn("2026-01-01","BUY",10,100),dupe=txn("2026-01-01","BUY",10,100),f=facts();
 f.transactions[dupe.id]={fingerprint:fingerprint(dupe),duplicateOf:original.id,pendingReview:"Synthetic unresolved classification",evidence:"Synthetic"};
 const r=calculateTax(input([original,dupe]),f);
 assert.equal(r.warnings.filter(w=>w.code==="source-review").length,1);
 return {warnings:codes(r),units:r.positions[0].units.toString()};
});
probe("M13","retains a pre-opening DRIP in the loss window",()=>{
 const i=input([txn("2020-01-01","BUY",100,1000),txn("2025-12-20","DIVIDEND",100,1000,{subtype:"DRIP"}),txn("2026-01-05","SELL",100,500)]),f=facts();f.openings=[opening()];
 const p=prepareTaxInput(i,f),r=calculateTax(i,f);
 assert.equal(p.input.priorAcquisitions?.length,1);assert.equal(r.dispositions[0].denied.toString(),"500");assert.equal(r.dispositions[0].incomplete,false);
 return {expectedDeniedWithKnownAcquisition:"500",actualDenied:r.dispositions[0].denied.toString(),incomplete:r.dispositions[0].incomplete,warnings:codes(r)};
});
probe("M14","normalizes pre-opening acquisitions for covered splits",()=>{
 const i=input([txn("2020-01-01","BUY",50,1000),txn("2025-12-20","BUY",50,1000),txn("2025-12-25","SPLIT",null,2),txn("2026-01-05","SELL",100,500)]),f=facts();f.openings=[opening()];
 const r=calculateTax(i,f);
 assert.equal(r.dispositions[0].denied.toString(),"500");
 return {expectedDeniedAfterSplit:"500",actualDenied:r.dispositions[0].denied.toString(),warnings:codes(r)};
});
probe("N01","keeps an unknown opening year independent of order",()=>{
 const f=facts();f.openings=[opening({id:"a",accountId:"A",units:"10",acbCad:"100",yearAcquired:null}),opening({id:"b",accountId:"B",units:"10",acbCad:"100",yearAcquired:2020})];
 const i=input([txn("2026-06-01","SELL",10,200)],[account("A"),account("B")]);
 const first=calculateTax(i,f).dispositions[0].yearAcquired;
 const second=calculateTax(i,{...f,openings:[...f.openings].reverse()}).dispositions[0].yearAcquired;
 assert.equal(first,null);assert.equal(second,null);return {unknownThenKnown:first,knownThenUnknown:second};
});
probe("N02","reports an intraday account deficit",()=>{
 const i=input([txn("2025-01-01","BUY",10,100,{accountId:"B"}),txn("2026-06-01","SELL",10,200,{timestamp:"2026-06-01T15:31:00Z"}),txn("2026-06-01","BUY",10,300,{timestamp:"2026-06-01T16:02:11Z"})],[account("A"),account("B")]);
 const r=calculateTax(i,facts());assert.equal(r.warnings.some(w=>w.code==="negative-units"&&w.level==="error"),true);
 return {sourceAccountAIntradayLow:"-10",warnings:codes(r)};
});
probe("N03","captures intervening cost between grouped fills",()=>{
 const i=input([txn("2025-01-01","BUY",10,90000),txn("2026-06-01","SELL",5,45000,{timestamp:"2026-06-01T12:01:01Z"}),txn("2026-06-01","BUY",10,90000,{assetId:"OTHER",symbol:"OTHER",timestamp:"2026-06-01T13:02:01Z"}),txn("2026-06-01","SELL",5,45000,{timestamp:"2026-06-01T14:03:01Z"})]);
 const r=calculateTax(i,facts()),report=t1135(i,r,()=>"USA",[],"Alex",2026);assert.equal(report.maxCost.toString(),"135000");
 return {expectedPeak:"135000",actualPeak:report.maxCost.toString(),status:report.status,approximate:report.approximate};
});
probe("N04","rejects primitive evidence maps",()=>{
 for(const value of [1,true,"bad",[],null])for(const key of ["transactions","dateConventions"]){
  assert.throws(()=>parseFacts(JSON.stringify({...emptyFacts(),[key]:value})));
 }
});
probe("N06","follows transitive same-index groups",()=>{
 const i={...input([]),sameIndex:[["A","B"],["B","C"]]};const x=[...similarKeys(i,"A")];
 assert.deepEqual(x,["B","C"]);return {actual:x,expected:["B","C"]};
});
probe("N14","keeps negative exponent numbers numeric",()=>{
 const x=table([["-1e-7","1e-7"]]);assert.ok(!x.includes("'-1e-7"));assert.ok(x.includes("-1e-7"));return {csv:x};
});
probe("M10","keeps mixed rollback blocked and recoverable",async()=>{
 const oldC=JSON.stringify(emptyConfig()),oldF=JSON.stringify(emptyFacts()),values=new Map([[CONFIG_KEY,oldC],[FACTS_KEY,oldF]]);
 let finalCleared=false,readFailed=false,rollbackFailed=false;
 const s={get:async(k:string)=>{if(k==="settings-change-pending"&&finalCleared&&!readFailed){readFailed=true;throw Error("Synthetic final-marker read failure");}return values.get(k)??null;},
 set:async(k:string,v:string)=>{if(k===FACTS_KEY&&readFailed&&!rollbackFailed&&v===oldF){rollbackFailed=true;throw Error("Synthetic rollback fact write failure");}values.set(k,v);if(k==="settings-change-pending"&&v==="0")finalCleared=true;}};
 await assert.rejects(changeSettings(s as any,{config:{...emptyConfig(),confirmed:true},facts:facts()}),/recovery did not finish/);
 assert.equal(values.get("settings-change-pending"),"1");
 await assert.rejects(checkSettings(s as any),/interrupted/);
 await recoverSettings(s as any);
 assert.equal(values.get(CONFIG_KEY),oldC);assert.equal(values.get(FACTS_KEY),oldF);assert.equal(values.get("settings-change-pending"),"0");
});
probe("M17","rejects a queued stale snapshot and permits a refreshed edit",async()=>{
 const base=emptyFacts(),values=new Map([[CONFIG_KEY,JSON.stringify(emptyConfig())],[FACTS_KEY,JSON.stringify(base)]]);
 const s={get:async(k:string)=>values.get(k)??null,set:async(k:string,v:string)=>{values.set(k,v);}};
 const results=await Promise.allSettled([
  changeSettings(s as any,{facts:{...base,dateConventions:{A:"settlement"}}},{facts:base}),
  changeSettings(s as any,{facts:{...base,dateConventions:{B:"trade"}}},{facts:base})
 ]);
 assert.deepEqual(results.map(r=>r.status),["fulfilled","rejected"]);
 const current=parseFacts(values.get(FACTS_KEY)!);
 assert.deepEqual(current.dateConventions,{A:"settlement" as const});
 await changeSettings(s as any,{facts:{...current,dateConventions:{...current.dateConventions,B:"trade"}}},{facts:current});
 assert.deepEqual(parseFacts(values.get(FACTS_KEY)!).dateConventions,{A:"settlement",B:"trade"});
});
probe("M09","restores a complete backup over damaged settings while retaining original bytes",async()=>{
 const values=new Map([[CONFIG_KEY,"{broken"],[FACTS_KEY,JSON.stringify(emptyFacts())]]),s={get:async(k:string)=>values.get(k)??null,set:async(k:string,v:string)=>{values.set(k,v);}};
 await assert.rejects(changeSettings(s as any,{config:emptyConfig(),facts:emptyFacts()}),/Invalid account settings/);
 await restoreSettings(s as any,{config:emptyConfig(),facts:facts()});
 assert.equal(JSON.parse(values.get("settings-before-change")!).config,"{broken");
 assert.equal(JSON.parse(values.get("settings-before-change")!).rawRecovery,true);
 assert.deepEqual(parseConfig(values.get(CONFIG_KEY)!),emptyConfig());
 assert.deepEqual(parseFacts(values.get(FACTS_KEY)!),facts());
});
probe("M16","requires both backup documents and accepts explicitly empty facts",()=>{
 for(const missing of [undefined,null])assert.throws(()=>parseSettingsBackup(JSON.stringify({format:"canadian-acb-settings",version:1,config:emptyConfig(),facts:missing})),/complete/);
 const b=parseSettingsBackup(JSON.stringify({format:"canadian-acb-settings",version:1,config:emptyConfig(),facts:emptyFacts()}));
 assert.deepEqual(b.facts,emptyFacts());
});
const activity=(symbol:string,currency="CAD",settlementDate?:string)=>({
 id:"synthetic-activity",accountId:"A",accountName:"Synthetic account",accountCurrency:"CAD",date:"2026-05-01T12:30:00Z",activityType:"BUY",status:"POSTED",assetId:"synthetic-etf",assetSymbol:symbol,assetName:"Synthetic ETF",
 quantity:"10",unitPrice:"10",amount:"100",fee:"0",tax:null,currency,settlementDate
});
async function mockLoad(activities:any[],config=emptyConfig(),f=emptyFacts()){
 const requests:any[]=[];const api:any={
 accounts:{getAll:async()=>[{id:"A",name:"Synthetic account",currency:"CAD",accountType:"SECURITIES",trackingMode:"TRANSACTIONS"}]},
 activities:{getAll:async()=>activities,getTransferPair:async()=>null},settings:{get:async()=>({timezone:"UTC"})},
 assets:{getProfile:async()=>({instrumentType:"ETF"})},network:{request:async()=>({status:404,body:"{}"})},
 exchangeRates:{getRatesForDates:async(xs:any[])=>{requests.push(...xs);return xs.map(x=>({...x,rate:1.3}));}}
 };
 return {loaded:await loadData(api,config,f),requests};
}
probe("M01","retains valid CASH-like securities",async()=>{
 const r=await mockLoad([activity("CASH.TO")]);assert.equal(r.loaded.txns.length,1);
 return {inputActivities:1,outputTransactions:r.loaded.txns.length};
});
probe("M02a","requests FX for the evidenced settlement date",async()=>{
 const x=await mockLoad([activity("SYNTH","USD","2026-05-04T12:30:00Z")]),i=engineInput(x.loaded,emptyConfig()),f=facts(),p=prepareTaxInput(i,f);
 assert.deepEqual(x.requests.map(x=>x.date),["2026-05-04"]);assert.equal(p.input.rate("USD","2026-05-04")?.rate,1.3);
 return {requestedDates:x.requests.map(x=>x.date),taxDate:p.input.txns[0].date,rateForTaxDate:p.input.rate("USD","2026-05-04")};
});
probe("M02b","loads a foreign slip currency absent from host trades",async()=>{
 const c=emptyConfig();c.slips=[{id:"synthetic-slip",assetId:"synthetic-etf",symbol:"SYNTH",date:"2026-06-30",basis:"unit",owner:"",currency:"USD",roc:"1",reinvested:"0",evidence:"Synthetic"}];
 const x=await mockLoad([activity("SYNTH")],c),i=engineInput(x.loaded,c);
 assert.deepEqual(x.requests.map(x=>x.date),["2026-06-30"]);assert.equal(i.rate("USD","2026-06-30")?.rate,1.3);
});

probe("M18","blocks owner changes that orphan linked records",()=>{
 const c=emptyConfig();c.accounts={A:{owner:"Alex Smith",treatment:"taxable"}};
 c.foreign=[{id:"synthetic-external",owner:"Alex",year:2026,description:"Synthetic foreign property",country:"USA",maxCost:"120000",income:"10",gain:"0"}];
 c.slips=[{id:"synthetic-owner-slip",assetId:"XYZ",symbol:"XYZ",date:"2026-06-30",basis:"total",owner:"Alex",currency:"CAD",roc:"50",reinvested:"0",evidence:"Synthetic"}];
 assert.throws(()=>parseConfig(JSON.stringify(c)),/owner is still referenced/);
 const i={...input([txn("2026-01-01","BUY",10,100)]),accounts:[{...account("A"),owner:"Alex Smith"}],slips:c.slips},r=calculateTax(i,facts());
 assert.ok(r.warnings.some(w=>w.code==="slip-owner"&&w.level==="error"));
 assert.equal(t1135(i,r,()=>"USA",c.foreign,"Alex Smith",2026).incomplete,true);
 c.foreign[0].owner="Alex Smith";c.slips[0].owner="Alex Smith";
 assert.doesNotThrow(()=>parseConfig(JSON.stringify(c)));
 assert.equal(calculateTax({...i,slips:c.slips},facts()).positions[0].acb.toString(),"50");
});
probe("N05","compares proposed sale using one FX baseline",()=>{
 const i={...input([txn("2026-01-01","BUY",20,200),txn("2026-05-31","BUY",20,200,{accountId:"R"}),txn("2026-06-01","SELL",10,60,{currency:"USD"})]),accounts:[account("A"),{...account("R"),treatment:"registered" as const}],today:"2026-06-01",rate:(currency:string,date:string)=>({rate:currency==="CAD"?1:1.3,date,source:currency==="CAD"?"cad" as const:"wealthfolio" as const})};
 const r=calculate(i),quotes=new Map([["XYZ",{price:"6",currency:"USD",rate:{rate:1.4,date:i.today,source:"bank-of-canada" as const}}]]);
 const simulated=trySale(i,r.held,"Alex","XYZ",null,quotes)!;
 const changed=simulated.changed.map(x=>({before:x.before.toString(),after:x.after.toString()}));
 assert.deepEqual(changed,[]);
 return {changed,expectedAfterUsingOneFXBaseline:"No changed prior loss",differenceFromRepricing:"6"};
});
probe("N09","normalizes valid decimal input for storage",()=>{
 for(const [raw,expected] of [[".50","0.5"],["1.","1"],["(0.50)","-0.50"]]){
  assert.equal(amountOf(raw),expected);
 }
 const c=emptyConfig();c.accounts={A:{owner:"Alex",treatment:"taxable"}};
 c.foreign=[{id:"synthetic",owner:"Alex",year:2026,description:"Synthetic",country:"USA",maxCost:amountOf(".50")!,income:amountOf("1.")!,gain:""}];
 assert.doesNotThrow(()=>parseConfig(JSON.stringify(c)));
});


it("groups partial-fill losses while preserving intervening other-security events",()=>{
 const i={...input([
 txn("2026-01-01","BUY",10,100),
 txn("2026-05-31","BUY",5,50,{accountId:"R"}),
 txn("2026-06-01","SELL",5,30,{timestamp:"2026-06-01T12:01:01Z"}),
 txn("2026-06-01","BUY",10,90,{assetId:"OTHER",symbol:"OTHER",timestamp:"2026-06-01T13:02:01Z"}),
 txn("2026-06-01","SELL",5,30,{timestamp:"2026-06-01T14:03:01Z"})
 ]),accounts:[account("A"),{...account("R"),treatment:"registered" as const}]};
 const r=calculate(i);
 assert.deepEqual(r.dispositions.map(d=>d.denied.toString()),["10","10"]);
 assert.deepEqual(r.history.filter(h=>h.date==="2026-06-01"&&!h.action.includes("adjustment")).map(h=>h.key),["XYZ","OTHER","XYZ"]);
});

it("blocks invalid and zero trade quantities, but accepts explicit zero distributions",()=>{
 for (const quantity of ["0","invalid","Infinity"]) {
  const r=calculateTax(input([txn("2026-01-01","BUY",10,100),txn("2026-06-01","SELL",null,100,{quantity})]),facts());
  assert.ok(r.warnings.some(w=>w.code==="missing-quantity" && w.level==="error"));
 }
 const r=calculateTax(input([txn("2026-01-01","BUY",10,100),txn("2026-03-01","ADJUSTMENT",null,0,{subtype:"RETURN_OF_CAPITAL"}),txn("2026-06-01","SELL",10,200)]),facts());
 assert.equal(r.dispositions[0].gainBeforeRules.toString(),"100");
 assert.equal(r.dispositions[0].incomplete,false);
});

it("retains all supported covered acquisitions and applies reverse splits once",()=>{
 for(const subtype of ["DRIP","DIVIDEND_IN_KIND","STAKING_REWARD"]) {
  const f=facts();f.openings=[opening({units:"100"})];
  const p=prepareTaxInput(input([txn("2025-12-20","DIVIDEND",100,1000,{subtype}),txn("2025-12-25","SPLIT",null,.5)]),f);
  assert.equal(p.input.priorAcquisitions?.[0].quantity,"50");
  assert.equal(p.input.txns.filter(t=>t.type==="OPENING").length,1);
  assert.equal(p.input.txns.filter(t=>t.subtype===subtype).length,0);
 }
});

it("rejects a duplicate target excluded as a balance seed or after the source cutoff",()=>{
 for(const mode of ["seed","future"]) {
  const original=txn("2026-01-01","BUY",10,100),copy=txn("2026-01-01","BUY",10,100),f=facts();
  f.transactions[copy.id]={fingerprint:fingerprint(copy),duplicateOf:original.id,evidence:"Synthetic"};
  f.transactions[original.id]={fingerprint:fingerprint(original),evidence:"Synthetic",
   ...(mode==="seed"?{openingSeed:true}:{settlementDate:"2027-03-01"})};
  f.openings=[opening()];
  const r=calculateTax(input([original,copy]),f);
  assert.ok(r.warnings.some(w=>w.code==="invalid-duplicate"));
 }
});

it("distinguishes unknown foreign income from confirmed zero and Canadian income",()=>{
 const txns=[txn("2026-01-01","BUY",10,100),txn("2026-06-01","DIVIDEND",null,0)];
 const i=input(txns),r=calculateTax(i,facts());
 assert.equal(t1135(i,r,()=>"USA",[],"Alex",2026).incomplete,false);
 txns[1].amount="not-a-number";
 assert.equal(t1135(i,r,()=>"USA",[],"Alex",2026).incomplete,true);
 assert.equal(t1135(i,r,()=>"CAN",[],"Alex",2026).incomplete,false);
});

it("excludes explicit cash identities and profiles without dropping cash-named ETFs",async()=>{
 const rows=[activity("CASH.TO"),{...activity("cash"),id:"cash-placeholder",assetId:"$CASH-CAD"}];
 const x=await mockLoad(rows);assert.deepEqual(x.loaded.txns.map(t=>t.symbol),["CASH.TO"]);
});

probe("C01","keeps a source-redated fractional sale after its timed return of capital",()=>{
 const split=txn("2026-05-04","SPLIT",null,.95,{timestamp:"2026-05-04T15:00:00Z"});
 const roc=txn("2026-05-04","DIVIDEND",null,50,{subtype:"RETURN_OF_CAPITAL",timestamp:"2026-05-04T15:00:01Z"});
 const sale=txn("2026-05-19","SELL",.5,40,{timestamp:"2026-05-19T15:00:02Z"});
 const f=facts();f.transactions[sale.id]={fingerprint:fingerprint(sale),settlementDate:"2026-05-04",evidence:"Synthetic corporate-action statement"};
 const r=calculateTax(input([txn("2025-01-01","BUY",10,1000),split,roc,sale]),f);
 assert.equal(r.dispositions[0].date,"2026-05-04");assert.equal(r.dispositions[0].acb.toString(),"50");
 assert.equal(r.dispositions[0].gainBeforeRules.toString(),"-10");assert.equal(r.positions[0].acb.toString(),"900");
});
probe("C02","keeps a date-only return of capital before a lone timed sale",()=>{
 const r=calculateTax(input([txn("2025-01-01","BUY",10,1000),txn("2026-06-01","DIVIDEND",null,100,{subtype:"RETURN_OF_CAPITAL"}),txn("2026-06-01","SELL",1,150,{timestamp:"2026-06-01T15:00:00Z"})]),facts());
 assert.equal(r.dispositions[0].acb.toString(),"90");assert.equal(r.dispositions[0].gainBeforeRules.toString(),"60");
});
probe("C03","includes a timed return of capital in mixed purchase and sale chronology",()=>{
 const r=calculateTax(input([txn("2025-01-01","BUY",100,1000),txn("2026-06-01","DIVIDEND",null,200,{subtype:"RETURN_OF_CAPITAL",timestamp:"2026-06-01T08:00:00Z"}),txn("2026-06-01","SELL",50,1000,{timestamp:"2026-06-01T10:00:00Z"}),txn("2026-06-01","BUY",50,1000,{timestamp:"2026-06-01T12:00:00Z"})]),facts());
 assert.equal(r.dispositions[0].acb.toString(),"400");assert.equal(r.dispositions[0].gainBeforeRules.toString(),"600");
 assert.equal(r.positions[0].acb.toString(),"1400");
});
probe("C04","respects an explicitly later timed return of capital",()=>{
 const r=calculateTax(input([txn("2025-01-01","BUY",100,1000),txn("2026-06-01","SELL",50,1000,{timestamp:"2026-06-01T08:00:00Z"}),txn("2026-06-01","DIVIDEND",null,200,{subtype:"RETURN_OF_CAPITAL",timestamp:"2026-06-01T10:00:00Z"}),txn("2026-06-01","BUY",50,1000,{timestamp:"2026-06-01T12:00:00Z"})]),facts());
 assert.equal(r.dispositions[0].acb.toString(),"500");assert.equal(r.positions[0].acb.toString(),"1300");
});
probe("C05","applies an untimed notional distribution before a timed sale",()=>{
 const r=calculateTax(input([txn("2025-01-01","BUY",10,1000),txn("2026-06-01","ADJUSTMENT",null,200,{subtype:"NOTIONAL_DISTRIBUTION"}),txn("2026-06-01","SELL",1,150,{timestamp:"2026-06-01T15:00:00Z"})]),facts());
 assert.equal(r.dispositions[0].acb.toString(),"120");assert.equal(r.dispositions[0].gainBeforeRules.toString(),"30");
});

probe("C06","blocks unresolved distribution order on a mixed purchase and sale day",()=>{
 const r=calculateTax(input([txn("2025-01-01","BUY",100,1000),txn("2026-06-01","DIVIDEND",null,200,{subtype:"RETURN_OF_CAPITAL"}),txn("2026-06-01","SELL",50,1000,{timestamp:"2026-06-01T08:00:00Z"}),txn("2026-06-01","BUY",50,1000,{timestamp:"2026-06-01T12:00:00Z"})]),facts());
 assert.ok(r.warnings.some(w=>w.code==="distribution-order" && w.level==="error"));
 assert.equal(r.dispositions[0].incomplete,true);
});
