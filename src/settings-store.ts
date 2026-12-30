import type { AddonContext } from "@wealthfolio/addon-sdk";
import { CONFIG_KEY, emptyConfig, parseConfig, type Config } from "./config";
import { FACTS_KEY, emptyFacts, parseFacts, type TaxFacts } from "./tax-facts";
type Storage = AddonContext["api"]["storage"];
export interface SettingsPair { config: Config; facts: TaxFacts }
type Change = Partial<SettingsPair>;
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
const canonical = (value: unknown): string => {
  const ordered = (v: unknown): unknown => Array.isArray(v) ? v.map(ordered)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,ordered(x)])) : v;
  return JSON.stringify(ordered(value));
};
export function parseSettingsBackup(text: string): SettingsPair {
  const b = JSON.parse(text);
  if (!b || b.format!=="canadian-acb-settings" || b.version!==1 || !b.config || !b.facts)
    throw new Error("A complete Canadian ACB settings backup must contain both configuration and tax facts.");
  return {config:parseConfig(JSON.stringify(b.config)),facts:parseFacts(JSON.stringify(b.facts))};
}
async function rollback(s:Storage) {
  const raw=await s.get(JOURNAL);
  if (!raw) throw new Error("No previous settings backup is available.");
  const before=JSON.parse(raw) as {version:number;config:string;facts:string;rawRecovery?:boolean};
  if(before.version!==1 || typeof before.config!=="string" || typeof before.facts!=="string")
    throw new Error("Unsupported settings recovery record.");
  if (!before.rawRecovery) {parseConfig(before.config);parseFacts(before.facts);}
  // Re-arm before touching either key, including a failed readback of the final clear.
  await verified(s,PENDING,"1");
  await verified(s,CONFIG_KEY,before.config);
  await verified(s,FACTS_KEY,before.facts);
  await verified(s,PENDING,"0");
}
export const recoverSettings=(s:Storage):Promise<void>=>serial(s,async()=>{
  if(await s.get(PENDING)!=="1")throw new Error("No interrupted settings change needs recovery.");
  await rollback(s);
});
async function commit(s:Storage,next:Change,expected:Change|undefined,restore:boolean):Promise<void> {
  await checkSettings(s);
  const oldConfig=await s.get(CONFIG_KEY)??JSON.stringify(emptyConfig());
  const oldFacts=await s.get(FACTS_KEY)??JSON.stringify(emptyFacts());
  let previous: SettingsPair | undefined;
  try {previous={config:parseConfig(oldConfig),facts:parseFacts(oldFacts)};}
  catch (error) {if(!restore)throw error;}
  if (previous && expected) for (const key of ["config","facts"] as const) {
    if (expected[key]!==undefined && canonical(previous[key])!==canonical(expected[key]))
      throw new Error("Settings changed since this form loaded. Reload the form and apply your change again; nothing was overwritten.");
  }
  const config=next.config!==undefined?JSON.stringify(parseConfig(JSON.stringify(next.config))):oldConfig;
  const facts=next.facts!==undefined?JSON.stringify(parseFacts(JSON.stringify(next.facts))):oldFacts;
  if (restore && (next.config===undefined || next.facts===undefined))
    throw new Error("Restoration requires both settings documents.");
  // Explicit restoration preserves even damaged original bytes for recovery.
  await verified(s,JOURNAL,JSON.stringify({version:1,config:oldConfig,facts:oldFacts,...(!previous?{rawRecovery:true}:{})}));
  await verified(s,PENDING,"1");
  try {
    await verified(s,CONFIG_KEY,config);
    await verified(s,FACTS_KEY,facts);
    await verified(s,PENDING,"0");
  } catch(error) {
    try {await rollback(s);} catch {throw new Error("Settings update and recovery did not finish. The previous settings backup is retained; refresh and use Restore previous add-on settings.");}
    throw new Error("Settings update failed; previous settings were restored and verified. "+String(error));
  }
}
/** Verified journaled updates. Expected documents reject stale form snapshots. */
export const changeSettings=(s:Storage,next:Change,expected?:Change):Promise<void>=>serial(s,()=>commit(s,next,expected,false));
/** Explicit complete-backup restoration also works when existing JSON is damaged. */
export const restoreSettings=(s:Storage,next:SettingsPair,expected?:Change):Promise<void>=>serial(s,()=>commit(s,next,expected,true));
