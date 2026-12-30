import { describe, it, expect, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AddonContext } from "@wealthfolio/addon-sdk";
import { PrivacyProvider, useBalancePrivacy } from "../src/pages/privacy";
import { ChecksTab } from "../src/pages/checks-tab";
import { EvidenceTab } from "../src/pages/evidence-tab";
import { SalesTab } from "../src/pages/sales-tab";
import { PresaleTab } from "../src/pages/presale-tab";
import { calculate } from "../src/engine/engine";
import { emptyConfig } from "../src/config";
import { emptyFacts } from "../src/tax-facts";
import type { Loaded } from "../src/data";
import type { EngineInput, Txn } from "../src/engine/types";

vi.mock("@wealthfolio/ui", () => {
  const wrap = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return Object.fromEntries(["Alert","AlertTitle","AlertDescription","Badge","Button","Card","CardContent","Input","Skeleton","Table","TableBody","TableCell","TableHead","TableHeader","TableRow"].map(k=>[k,wrap]));
});
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data:new Map(),isPending:false,error:null }) }));

const ctx={} as AddonContext;
const buy:Txn={id:"synthetic-buy",accountId:"A",assetId:"XYZ",symbol:"XYZ",name:"Synthetic security",date:"2026-01-01",timestamp:"2026-01-01T00:00:00Z",type:"BUY",subtype:null,posted:true,quantity:"10",unitPrice:"10",amount:"100",fee:"0",tax:null,currency:"CAD"};
const input:EngineInput={accounts:[{id:"A",name:"Synthetic account",owner:"Alex",treatment:"taxable",hasTransactions:true}],txns:[buy],spouses:[],sameSecurity:[],today:"2026-06-01",rate:(_currency,date)=>({rate:1,source:"cad",date})};
const data:Loaded={accounts:[],txns:[buy],assets:[],tables:new Map(),fallback:new Map(),bankProblem:null,today:input.today};
const render=(children:ReactNode)=>renderToStaticMarkup(<PrivacyProvider>{children}</PrivacyProvider>);

describe("display privacy inside an isolated frame",()=>{
 it("starts hidden without host storage or the SDK privacy hook",()=>{
  const Probe=()=>{const {isBalanceHidden}=useBalancePrivacy();return <span>{String(isBalanceHidden)}</span>;};
  expect(render(<Probe/>)).toBe("<span>true</span>");
 });
 it("masks amounts in generated check messages",()=>{
  const html=render(<ChecksTab warnings={[{code:"synthetic",level:"error",text:"Synthetic amount 31415.92 and 1234.5 units"}]}/>);
  expect(html).toContain("Financial details are hidden");
  expect(html).not.toContain("31415.92");expect(html).not.toContain("1234.5");
 });
 it("hides stored evidence fields and picker quantities",()=>{
  const facts=emptyFacts();
  facts.transactions[buy.id]={fingerprint:"synthetic",evidence:"Private synthetic source 31415.92",taxCostCad:"31415.92",pendingReview:"Review 31415.92"};
  const html=render(<EvidenceTab ctx={ctx} data={data} config={emptyConfig()} facts={facts} onSave={async()=>{}} onRestore={async()=>{}}/>);
  expect(html).not.toContain("31415.92");
  expect(html).toContain("••• units");
  expect(html).toContain("Show amounts to view source notes");
 });
 it("masks all generated sale notes",()=>{
  const result=calculate({...input,txns:[buy,{...buy,id:"synthetic-sell",type:"SELL",date:"2026-05-01",timestamp:"2026-05-01T00:00:00Z",amount:"200"}]});
  result.dispositions[0].notes=[{code:"incomplete",text:"Synthetic private adjustment 31415.92"}];
  const html=render(<SalesTab ctx={ctx} result={result} today={input.today} onChecks={()=>{}}/>);
  expect(html).not.toContain("31415.92");
  expect(html).toContain("Tax adjustment details are hidden");
 });
 it("reports price coverage instead of an all-clear when quotes are unavailable",()=>{
  const result=calculate(input);
  const html=render(<PresaleTab ctx={ctx} data={data} input={input} result={result}/>);
  expect(html).toContain("Some holdings could not be checked because prices are missing.");
  expect(html).not.toContain("No taxable holding is below its cost.");
 });
});
