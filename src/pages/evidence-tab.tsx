import { useBalancePrivacy } from "./privacy";
import { useState } from "react";
import type { AddonContext } from "@wealthfolio/addon-sdk";
import { Button, Input } from "@wealthfolio/ui";
import { type Config } from "../config";
import type { Loaded } from "../data";
import { fingerprint, parseFacts, type Opening, type TaxFacts } from "../tax-facts";
import { Picker } from "./format";
import { parseSettingsBackup } from "../settings-store";

export function EvidenceTab({ctx,data,config,facts,onSave,onRestore}: {
  ctx:AddonContext;data:Loaded;config:Config;facts:TaxFacts;
  onSave:(facts:TaxFacts)=>Promise<void>;
  onRestore:(config:Config,facts:TaxFacts)=>Promise<void>;
}) {
  const {isBalanceHidden:hidden}=useBalancePrivacy();
  const [message,setMessage]=useState("");const [busy,setBusy]=useState(false);
  const [historyFrom,setHistoryFrom]=useState("");
  const [account,setAccount]=useState(data.accounts[0]?.id??"");
  const [asset,setAsset]=useState(data.assets[0]?.id??"");
  const [through,setThrough]=useState("");const [units,setUnits]=useState("");const [basis,setBasis]=useState("");const [year,setYear]=useState("");const [source,setSource]=useState("");
  const trades=data.txns;
  const [chosen,setChosen]=useState(trades[0]?.id??"");
  const current=trades.find(t=>t.id===chosen);
  const [tradeDate,setTradeDate]=useState(facts.transactions[chosen]?.tradeDate??"");
  const [review,setReview]=useState(facts.transactions[chosen]?.pendingReview??"");
  const [openingSeed,setOpeningSeed]=useState(facts.transactions[chosen]?.openingSeed??false);
  const [date,setDate]=useState(facts.transactions[chosen]?.settlementDate??"");
  const [interest,setInterest]=useState(facts.transactions[chosen]?.accruedInterest??"");
  const [taxCost,setTaxCost]=useState(facts.transactions[chosen]?.taxCostCad??"");
  const [evidence,setEvidence]=useState(facts.transactions[chosen]?.evidence??"");
  const [duplicate,setDuplicate]=useState(facts.transactions[chosen]?.duplicateOf??"");
  const act=async(fn:()=>Promise<void>)=>{setBusy(true);setMessage("");try{await fn();setMessage("Saved and verified.");}catch(e){setMessage(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  const choose=(id:string)=>{setChosen(id);const f=facts.transactions[id];setTradeDate(f?.tradeDate??"");setReview(f?.pendingReview??"");setOpeningSeed(f?.openingSeed??false);setDate(f?.settlementDate??"");setInterest(f?.accruedInterest??"");setTaxCost(f?.taxCostCad??"");setEvidence(f?.evidence??"");setDuplicate(f?.duplicateOf??"");};
  const addOpening=()=>act(async()=>{
    const a=data.assets.find(a=>a.id===asset);if(!a)throw new Error("Choose a security.");
    const o:Opening={id:crypto.randomUUID(),accountId:account,assetId:asset,symbol:a.symbol,name:a.name,throughDate:through,units,acbCad:basis,yearAcquired:year?Number(year):null,evidence:source,...(historyFrom?{historyCompleteFrom:historyFrom}:{})};
    await onSave(parseFacts(JSON.stringify({...facts,openings:[...facts.openings,o]})));
  });
  const saveEvidence=()=>act(async()=>{
    if(!current)throw new Error("Choose a transaction.");
    await onSave(parseFacts(JSON.stringify({...facts,transactions:{...facts.transactions,[current.id]:{
      fingerprint:fingerprint(current),evidence,...(tradeDate?{tradeDate}:{}),...(review?{pendingReview:review}:{}),...(openingSeed?{openingSeed:true}:{}),...(date?{settlementDate:date}:{}),...(interest?{accruedInterest:interest}:{}),...(taxCost?{taxCostCad:taxCost}:{}),...(duplicate?{duplicateOf:duplicate}:{})
    }}})));
  });
  const backup=()=>act(async()=>{await ctx.api.files.openSaveDialog(JSON.stringify({format:"canadian-acb-settings",version:1,config,facts},null,2),"canadian-acb-settings.json");});
  const restore=(file:File)=>act(async()=>{
    if(file.size>5_000_000)throw new Error("Settings file is too large.");
    const b=parseSettingsBackup(await file.text());
    await onRestore(b.config,b.facts);
  });
  return <div className="space-y-6">
    <p className="text-muted-foreground text-sm">Save verified facts once. These settings change only the tax calculation. They do not add trades or move investment cash. Changed source transactions are sent back for review.</p>
    {message&&<p role="status">{message}</p>}
    {hidden && <p className="text-sm">Show amounts to view source notes or edit opening and transaction evidence.</p>}
    <section className="space-y-3"><h2 className="font-semibold">Opening carryforward</h2>
      <p className="text-sm">Enter the position at the end of the date shown. Earlier activity for this account and security is covered by this balance and excluded from the tax calculation. Retain its evidence. Openings do not establish recent purchase history for loss rules.</p>
      {!hidden && <><div className="grid gap-3 sm:grid-cols-3">
        <Picker label="Account" value={account} onChange={setAccount} options={data.accounts.map(a=>({value:a.id,label:a.name}))}/>
        <Picker label="Security" value={asset} onChange={setAsset} options={data.assets.map(a=>({value:a.id,label:a.symbol}))}/>
        <Field label="End-of-day date" type="date" value={through} set={setThrough}/>
        <Field label="Units" value={units} set={setUnits}/><Field label="Total ACB in CAD" value={basis} set={setBasis}/><Field label="Acquisition year, if known" value={year} set={setYear}/><Field label="Complete acquisition history begins (optional)" type="date" value={historyFrom} set={setHistoryFrom}/>
      </div><Field label="Source reference or document link" value={source} set={setSource}/>
      <Button disabled={busy} onClick={()=>void addOpening()}>Save opening</Button></>}
      {facts.openings.map(o=><div key={o.id} className="border rounded p-3 text-sm">{o.symbol} · {o.throughDate} · {hidden?"Source reference hidden":o.evidence}<Button variant="link" disabled={busy||hidden} onClick={()=>void act(()=>onSave({...facts,openings:facts.openings.filter(x=>x.id!==o.id)}))}>Remove opening</Button></div>)}
    </section>
    <section className="space-y-3"><h2 className="font-semibold">Transaction evidence</h2>
      <Picker label="Transaction" value={chosen} onChange={choose} options={trades.map(t=>({value:t.id,label:`${t.date} · ${t.symbol} · ${t.type} · ${hidden?"•••":t.quantity??""} units`}))}/>
      {!hidden && <><div className="grid gap-3 sm:grid-cols-3"><Field label="Confirmed trade date (leave blank if unknown)" type="date" value={tradeDate} set={setTradeDate}/><Field label="Confirmed settlement date" type="date" value={date} set={setDate}/><Field label="Accrued interest in transaction currency (zero if none)" value={interest} set={setInterest}/><Field label="Verified purchase tax cost in CAD (optional)" value={taxCost} set={setTaxCost}/></div>
      <Field label="Source reference or document link" value={evidence} set={setEvidence}/>
      <Picker label="Confirmed duplicate of (normally none)" value={duplicate} onChange={setDuplicate} options={[{value:"",label:"Not a duplicate"},...trades.filter(t=>t.id!==chosen&&t.accountId===current?.accountId&&t.assetId===current?.assetId).map(t=>({value:t.id,label:`${t.date} · ${t.type} · ${hidden?"•••":t.quantity??""} units · ${t.id}`}))]}/>
      <Field label="Unresolved source or classification (blocks tax export until resolved)" value={review} set={setReview}/>
      <label className="block text-sm"><input type="checkbox" checked={openingSeed} onChange={e=>setOpeningSeed(e.target.checked)}/> Source confirms this record is an opening balance seed covered by a saved carryforward</label>
      <Button disabled={busy||!current} onClick={()=>void saveEvidence()}>Save evidence</Button></>}
    </section>
    <section className="space-y-3"><h2 className="font-semibold">Account date convention</h2><p className="text-sm">Confirm this only from the account's imported source. A transaction's evidenced settlement date takes priority.</p>
      {data.accounts.map(a=><Picker key={a.id} label={a.name} value={facts.dateConventions[a.id]??""} onChange={v=>void act(async()=>{const d={...facts.dateConventions};if(v)d[a.id]=v as "trade"|"settlement";else delete d[a.id];await onSave({...facts,dateConventions:d});})} options={[{value:"",label:"Unverified"},{value:"trade",label:"Trade dates: verify settlement separately"},{value:"settlement",label:"Source records settlement dates"}]}/>)}
    </section>
    <section className="space-y-3"><h2 className="font-semibold">Save or restore settings</h2><p className="text-sm">Includes account ownership, security mappings, carryforwards and evidence. Keep this private with your investment records. Restoring replaces this add-on's settings; transactions remain unchanged.</p>
      <Button disabled={busy} onClick={()=>void backup()}>Export settings</Button>
      <label className="block text-sm">Restore settings<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const f=e.target.files?.[0];if(f)void restore(f);e.target.value="";}}/></label>
    </section>
  </div>;
}
const Field=({label,value,set,type="text"}:{label:string;value:string;set:(v:string)=>void;type?:string})=><label className="block text-sm">{label}<Input type={type} value={value} onChange={e=>set(e.target.value)}/></label>;
