import {describe,it,expect} from "vitest";
import type {AddonContext} from "@wealthfolio/addon-sdk";
import {changeSettings,checkSettings,recoverSettings} from "../src/settings-store";
import {emptyConfig,parseConfig,CONFIG_KEY} from "../src/config";
import {emptyFacts,FACTS_KEY} from "../src/tax-facts";
function storage(){
 const values=new Map<string,string>();let fail:string|null=null;
 const api={get:async(k:string)=>values.get(k)??null,set:async(k:string,v:string)=>{if(k===fail){fail=null;throw Error("simulated write failure");}values.set(k,v);}};
 return {values,api:api as AddonContext["api"]["storage"],failOnce:(key:string)=>{fail=key;}};
}
describe("recoverable add-on settings",()=>{
 it("restores both settings after a partial write, without a ledger interface",async()=>{
  const s=storage();const old=emptyConfig();s.values.set(CONFIG_KEY,JSON.stringify(old));s.values.set(FACTS_KEY,JSON.stringify(emptyFacts()));
  s.failOnce(FACTS_KEY);
  await expect(changeSettings(s.api,{config:{...old,confirmed:true},facts:emptyFacts()})).rejects.toThrow("restored and verified");
  expect(JSON.parse(s.values.get(CONFIG_KEY)!)).toEqual(old);await expect(checkSettings(s.api)).resolves.toBeUndefined();
 });
 it("recovers a process interrupted between separate settings writes",async()=>{
  const s=storage();const config=JSON.stringify(emptyConfig()),facts=JSON.stringify(emptyFacts());
  s.values.set("settings-before-change",JSON.stringify({version:1,config,facts}));s.values.set("settings-change-pending","1");s.values.set(CONFIG_KEY,JSON.stringify({...emptyConfig(),confirmed:true}));
  await expect(checkSettings(s.api)).rejects.toThrow("interrupted");await recoverSettings(s.api);
  expect(s.values.get(CONFIG_KEY)).toBe(config);expect(s.values.get(FACTS_KEY)).toBe(facts);
 });
 it("serializes concurrent saves so each retained change survives",async()=>{
  const s=storage();const config={...emptyConfig(),confirmed:true};const facts={...emptyFacts(),dateConventions:{A:"settlement" as const}};
  await Promise.all([changeSettings(s.api,{config}),changeSettings(s.api,{facts})]);
  expect(JSON.parse(s.values.get(CONFIG_KEY)!)).toEqual(config);expect(JSON.parse(s.values.get(FACTS_KEY)!)).toEqual(facts);
 });
 it("rejects damaged account mappings instead of resetting tax ownership",()=>{
  expect(()=>parseConfig('{"version":2}')).toThrow();expect(()=>parseConfig('invalid')).toThrow();
  expect(()=>parseConfig(JSON.stringify({...emptyConfig(),accounts:{A:{owner:"",treatment:"taxable"}}}))).toThrow();
 });
});

describe("settings failure boundaries",()=>{
 for(const forward of ["config-write","facts-write","final-write","final-read"]){
  for(const rollback of ["config","facts"]){
   it(forward+" followed by rollback "+rollback+" never accepts a mixed pair",async()=>{
    const oldC=JSON.stringify(emptyConfig()),oldF=JSON.stringify(emptyFacts());
    const values=new Map([[CONFIG_KEY,oldC],[FACTS_KEY,oldF]]);
    let forwardFailed=false,rollbackFailed=false,cleared=false;
    const api={
     get:async(k:string)=>{
      if(forward==="final-read" && cleared && k==="settings-change-pending" && !forwardFailed){forwardFailed=true;throw Error("injected read");}
      return values.get(k)??null;
     },
     set:async(k:string,v:string)=>{
      const fail=forward==="config-write"?k===CONFIG_KEY:forward==="facts-write"?k===FACTS_KEY:forward==="final-write"?k==="settings-change-pending"&&v==="0":false;
      if(!forwardFailed&&fail){forwardFailed=true;throw Error("injected write");}
      if(forwardFailed&&!rollbackFailed&&((rollback==="config"&&k===CONFIG_KEY&&v===oldC)||(rollback==="facts"&&k===FACTS_KEY&&v===oldF))){rollbackFailed=true;throw Error("injected rollback");}
      values.set(k,v);if(k==="settings-change-pending"&&v==="0")cleared=true;
     }
    } as AddonContext["api"]["storage"];
    await expect(changeSettings(api,{config:{...emptyConfig(),confirmed:true},facts:{...emptyFacts(),dateConventions:{A:"trade"}}})).rejects.toThrow("recovery did not finish");
    expect(values.get("settings-change-pending")).toBe("1");
    await expect(checkSettings(api)).rejects.toThrow("interrupted");
    await recoverSettings(api);
    expect(values.get(CONFIG_KEY)).toBe(oldC);expect(values.get(FACTS_KEY)).toBe(oldF);
    await expect(checkSettings(api)).resolves.toBeUndefined();
   });
  }
 }
});
