import type { AddonContext } from "@wealthfolio/addon-sdk";
import { CONFIG_KEY, emptyConfig, parseConfig, type Config } from "./config";
import { FACTS_KEY, emptyFacts, parseFacts, type TaxFacts } from "./tax-facts";
type Storage = AddonContext["api"]["storage"];
const JOURNAL = "settings-before-change";
const PENDING = "settings-change-pending";
const queues = new WeakMap<Storage, Promise<unknown>>();
const serial = <T>(s:Storage, action:()=>Promise<T>):Promise<T> => {
  const next=(queues.get(s)??Promise.resolve()).catch(()=>{}).then(action);queues.set(s,next);return next;
};
async function verified(s:Storage,key:string,value:string) {
  await s.set(key,value);
  if (await s.get(key)!==value) throw new Error("Add-on settings readback failed.");
}
export async function checkSettings(s:Storage):Promise<void> {
  if (await s.get(PENDING)==="1") throw new Error("An interrupted settings change needs recovery. Restore previous add-on settings before continuing.");
}
async function rollback(s:Storage) {
  const raw=await s.get(JOURNAL);
  if (!raw) throw new Error("No previous settings backup is available.");
  const before=JSON.parse(raw) as {version:number;config:string;facts:string};
  if(before.version!==1)throw new Error("Unsupported settings recovery record.");
  parseConfig(before.config);parseFacts(before.facts);
  await verified(s,CONFIG_KEY,before.config);await verified(s,FACTS_KEY,before.facts);await verified(s,PENDING,"0");
}
export const recoverSettings=(s:Storage):Promise<void>=>serial(s,async()=>{
  if(await s.get(PENDING)!=="1")throw new Error("No interrupted settings change needs recovery.");
  await rollback(s);
});
/** Journal + verified rollback across the host's separate storage keys. No ledger API. */
export const changeSettings=(s:Storage,next:{config?:Config;facts?:TaxFacts}):Promise<void>=>serial(s,async()=>{
  await checkSettings(s);
  const oldConfig=await s.get(CONFIG_KEY)??JSON.stringify(emptyConfig());
  const oldFacts=await s.get(FACTS_KEY)??JSON.stringify(emptyFacts());
  parseConfig(oldConfig);parseFacts(oldFacts);
  const config=next.config!==undefined?JSON.stringify(parseConfig(JSON.stringify(next.config))):oldConfig;
  const facts=next.facts!==undefined?JSON.stringify(parseFacts(JSON.stringify(next.facts))):oldFacts;
  await verified(s,JOURNAL,JSON.stringify({version:1,config:oldConfig,facts:oldFacts}));
  await verified(s,PENDING,"1");
  try {
    await verified(s,CONFIG_KEY,config);await verified(s,FACTS_KEY,facts);await verified(s,PENDING,"0");
  } catch(error) {
    try {await rollback(s);} catch {throw new Error("Settings update and recovery did not finish. The previous settings backup is retained; use Restore previous add-on settings.");}
    throw new Error("Settings update failed; previous settings were restored and verified. "+String(error));
  }
});
