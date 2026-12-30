import Decimal from "decimal.js";
import { isAcquisition, activityTag } from "./engine/activity";
import { daysBetween } from "./engine/dates";
import { calculate } from "./engine/engine";
import type { EngineInput, EngineResult, Txn, Warning } from "./engine/types";

export interface Opening {
  id: string;
  accountId: string;
  assetId: string;
  symbol: string;
  name: string;
  /** Position at END of this date; covered history is excluded from the tax pool. */
  throughDate: string;
  units: string;
  acbCad: string;
  yearAcquired: number | null;
  /** Earliest complete acquisition-history date, supported by this opening evidence. */
  historyCompleteFrom?: string;
  evidence: string;
}
export interface TransactionFact {
  fingerprint: string;
  settlementDate?: string;
  tradeDate?: string;
  /** A host balance seed, covered by an evidenced opening, not a real purchase. */
  openingSeed?: boolean;
  pendingReview?: string;
  evidence: string;
  accruedInterest?: string;
  taxCostCad?: string;
  duplicateOf?: string;
}
export interface TaxFacts {
  version: 1;
  openings: Opening[];
  transactions: Record<string, TransactionFact>;
  /** Explicitly confirmed host date convention, per account. */
  dateConventions: Record<string, "settlement" | "trade">;
}
export const FACTS_KEY = "tax-facts-v1";
export const FACTS_PREVIOUS_KEY = "tax-facts-previous";
export const emptyFacts = (): TaxFacts => ({ version: 1, openings: [], transactions: {}, dateConventions: {} });
export const validDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s+"T00:00:00Z")) && new Date(s+"T00:00:00Z").toISOString().slice(0,10) === s;
const nonnegative = (s: unknown) => typeof s === "string" && /^\d+(\.\d+)?$/.test(s) && new Decimal(s).isFinite();
export function parseFacts(text: string | null): TaxFacts {
  if (text === null) return emptyFacts();
  const f = JSON.parse(text) as TaxFacts;
  if (!f || f.version !== 1 || !Array.isArray(f.openings) || !f.transactions || typeof f.transactions !== "object" || Array.isArray(f.transactions) || !f.dateConventions || typeof f.dateConventions !== "object" || Array.isArray(f.dateConventions)) throw new Error("Unsupported or damaged tax settings. Restore a verified backup; existing settings were not replaced.");
  const ids = new Set<string>(), positions = new Set<string>();
  for (const o of f.openings) {
    const key = `${o.accountId}\0${o.assetId}`;
    if (!o.id || !o.accountId || !o.assetId || !o.symbol || !validDate(o.throughDate) || !nonnegative(o.units) || !nonnegative(o.acbCad) || !o.evidence?.trim() || ids.has(o.id) || positions.has(key) || (o.yearAcquired !== null && (!Number.isInteger(o.yearAcquired) || o.yearAcquired < 1900 || o.yearAcquired > Number(o.throughDate.slice(0,4))))) throw new Error("Each opening needs a unique account/security, valid date, units, CAD basis and source evidence.");
    if (new Decimal(o.units).isZero() && !new Decimal(o.acbCad).isZero()) throw new Error("A zero-unit opening cannot carry a positive basis.");
    if(o.historyCompleteFrom && (!validDate(o.historyCompleteFrom) || o.historyCompleteFrom>o.throughDate))throw new Error("Invalid opening acquisition-history coverage date.");
    ids.add(o.id);positions.add(key);
  }
  for (const t of Object.values(f.transactions)) {
    if (!t || typeof t.fingerprint !== "string" || !t.evidence?.trim() || (t.settlementDate && !validDate(t.settlementDate)) || (t.tradeDate && !validDate(t.tradeDate)) || (t.openingSeed !== undefined && typeof t.openingSeed !== "boolean") || (t.pendingReview !== undefined && (typeof t.pendingReview !== "string" || !t.pendingReview.trim())) || (t.accruedInterest !== undefined && !nonnegative(t.accruedInterest)) || (t.taxCostCad !== undefined && !nonnegative(t.taxCostCad))) throw new Error("Transaction evidence has an invalid date, amount or missing source.");
  }
  if (Object.values(f.dateConventions).some(v=>v!=="trade" && v!=="settlement")) throw new Error("Unrecognized date convention.");
  return f;
}
/** Exact identity guard, not a security hash. No fuzzy matching of trades. */
export const fingerprint = (t: Txn): string => JSON.stringify([
  t.id,t.accountId,t.assetId,t.date,t.timestamp,t.type,t.subtype,t.posted,t.quantity,t.unitPrice,t.amount,t.fee,t.tax,t.currency,t.needsReview??false,t.settlementDate??null,t.instrumentType??null,t.tradeDate??null,t.sourceRecordId??null,t.sourceSystem??null,
]);
export interface Prepared { input: EngineInput; warnings: Warning[]; covered: string[] }
export function prepareTaxInput(input: EngineInput, facts: TaxFacts): Prepared {
  parseFacts(JSON.stringify(facts));
  const warnings: Warning[] = [], covered: string[] = [];
  const warn = (code: string, text: string, t?: Txn, level: Warning["level"] = "error") => warnings.push({level,code,text,transactionId:t?.id,symbol:t?.symbol,date:t?.date,owner:input.accounts.find(a=>a.id===t?.accountId)?.owner});
  const accounts = new Map(input.accounts.map(a=>[a.id,a]));
  const seen = new Map<string,string>();
  const sourceSeen = new Map<string,string>();
  const all = new Map(input.txns.map(t=>[t.id,t]));
  const txns: Txn[] = [], priorAcquisitions: Txn[] = [], coveredSplits: Txn[] = [];
  for (const original of input.txns) {
    const identity=fingerprint(original);
    if (seen.has(original.id)) {
      if (seen.get(original.id)!==identity) throw new Error(`Conflicting records share transaction ID ${original.id}; calculation stopped.`);
      continue;
    }
    seen.set(original.id,identity);
    if (accounts.get(original.accountId)?.treatment === "ignore") continue;
    const warningStart = warnings.length;
    const t={...original, evidence:[...(original.evidence??[])]};
    const fact=facts.transactions[t.id];
    if (fact && fact.fingerprint!==identity) {
      warn("stale-evidence",`Transaction ${t.id} changed since its evidence was reviewed. Recheck the date and tax facts.`,t);t.taxIncomplete=true;
    } else if (fact) {
      if(fact.pendingReview) {warn("source-review",fact.pendingReview,t);t.taxIncomplete=true;}
      if (fact.duplicateOf) {
        const target=all.get(fact.duplicateOf);
        if (!target || !target.posted || (facts.transactions[target.id]?.settlementDate ?? target.settlementDate ?? target.date)>input.today || facts.transactions[target.id]?.openingSeed || target.id===t.id || target.accountId!==t.accountId || target.assetId!==t.assetId || facts.transactions[target.id]?.duplicateOf) { warn("invalid-duplicate","Duplicate exclusion does not identify a retained transaction in the same account and security.",t);t.taxIncomplete=true; }
        else {covered.push(t.id);continue;}
      }
      if(fact.openingSeed) {
        const o=facts.openings.find(o=>o.accountId===t.accountId&&o.assetId===t.assetId&&o.throughDate>=t.date);
        if(t.type!=="BUY" || !o) {warn("invalid-opening-seed","A balance seed must be a purchase record covered by an evidenced opening.",t);t.taxIncomplete=true;}
        else {covered.push(t.id);continue;}
      }
      t.tradeDate=fact.tradeDate??t.tradeDate;
      t.settlementDate=fact.settlementDate??t.settlementDate;
      t.accruedInterest=fact.accruedInterest;t.taxCostCad=fact.taxCostCad;
      t.evidence!.push(fact.evidence);
      t.dateSource=fact.settlementDate ? "source-confirmed settlement" : t.dateSource;
    }
    if (t.sourceRecordId) {
      const key=JSON.stringify([t.accountId,t.sourceSystem,t.sourceRecordId,t.type,t.assetId]);
      if (sourceSeen.has(key)) {warn("duplicate-source",`Transactions ${sourceSeen.get(key)} and ${t.id} have the same source identity; review the original before excluding either.`,t);t.taxIncomplete=true;}
      else sourceSeen.set(key,t.id);
    }
    const trade=/^(BUY|SELL)$/.test(t.type);
    if (trade) {
      if (t.settlementDate && validDate(t.settlementDate)) {
        t.tradeDate??=facts.dateConventions[t.accountId]==="trade"?original.date:undefined;t.date=t.settlementDate;
        t.dateSource??="host settlement field";
      } else if (facts.dateConventions[t.accountId]==="settlement") {
        t.settlementDate=t.date;t.dateSource="confirmed account settlement-date convention";
      } else {
        t.tradeDate??=facts.dateConventions[t.accountId]==="trade"?t.date:undefined;t.dateSource="recorded date; settlement unverified";
        warn("missing-settlement",`Settlement date for ${t.symbol} transaction ${t.id} needs confirmation. Recorded date is provisional.`,t);t.taxIncomplete=true;
      }
      if (t.accruedInterest !== undefined && (t.amount===null || new Decimal(t.accruedInterest).gt(new Decimal(t.amount).abs()))) {warn("interest-exceeds-cash",`Accrued interest is missing its cash support or exceeds the transaction cash (${t.id}).`,t);t.taxIncomplete=true;}
      if (/BOND|DEBT|FIXED_INCOME/.test(t.instrumentType??"") && t.accruedInterest===undefined) {warn("bond-interest-split",`Bond ${t.symbol} needs evidenced accrued interest, including an explicit zero when appropriate.`,t);t.taxIncomplete=true;}
    }
    if (t.needsReview) {warn("host-review",`Wealthfolio marks transaction ${t.id} for review.`,t);t.taxIncomplete=true;}
    if (t.date>input.today) {warn("future-transaction",`Transaction ${t.id} is after the ${input.today} cutoff and was left out.`,t,"info");continue;}
    const opening=facts.openings.find(o=>o.accountId===t.accountId&&o.assetId===t.assetId);
    if (opening && t.date<=opening.throughDate) {
      // Dates well before the cutoff cannot cross it through ordinary settlement.
      // Near-boundary dates and conflicting/stale source records still require review.
      if (daysBetween(t.date,opening.throughDate)>7) {
        const retained=warnings.slice(warningStart).filter(w=>w.code!=="missing-settlement"&&w.code!=="bond-interest-split"&&w.code!=="host-review");
        warnings.splice(warningStart,warnings.length-warningStart,...retained);
      }
      if(t.posted && isAcquisition(t) && daysBetween(t.date,opening.throughDate)<=30)priorAcquisitions.push(t);
      if(activityTag(t.type)==="SPLIT" && t.posted)coveredSplits.push(t);
      covered.push(t.id);continue;
    }
    txns.push(t);
  }
  // Normalize covered acquisitions through their opening without replaying cash
  // or adding shares already represented by that opening.
  for (const acquisition of priorAcquisitions) {
    let units: Decimal;
    try { units = new Decimal(acquisition.quantity ?? "NaN").abs(); }
    catch { units = new Decimal(NaN); }
    if (!units.isFinite() || units.isZero()) {
      warn("opening-acquisition-quantity", "Covered acquisition history has no valid quantity.", acquisition);
      continue;
    }
    for (const split of coveredSplits) {
      if (split.accountId!==acquisition.accountId || split.assetId!==acquisition.assetId || split.date<=acquisition.date) continue;
      // Date-only splits precede acquisitions on the same day, as in the engine.
      let ratio: Decimal;
      try {
        const amount = new Decimal(split.amount ?? "0").abs();
        ratio = amount.isFinite() && amount.gt(0) ? amount : new Decimal(split.quantity ?? "NaN").abs();
      } catch { ratio = new Decimal(NaN); }
      if (!ratio.isFinite() || ratio.lte(0)) {warn("opening-split-ratio", "Covered split history has no valid ratio.", split);continue;}
      units = units.times(ratio);
    }
    acquisition.quantity = units.toString();
  }
  for (const id of Object.keys(facts.transactions)) if (!all.has(id)) warn("orphan-evidence",`Tax evidence references absent transaction ${id}. Check account visibility or the deleted source.`);
  const poolCutoffs=new Map<string,string>();
  for(const o of facts.openings) {
    const account=accounts.get(o.accountId);if(account?.treatment!=="taxable")continue;
    const key=JSON.stringify([account.owner,[...(input.sameSecurity.find(g=>g.includes(o.assetId))??[o.assetId])].sort()]);
    const previous=poolCutoffs.get(key);
    if(previous && previous!==o.throughDate)warn("opening-pool-cutoff",`Openings for owner ${account.owner} and ${o.symbol} need one shared cutoff date before they can be pooled.`);
    poolCutoffs.set(key,o.throughDate);
  }
  for (const o of facts.openings) {
    if(accounts.get(o.accountId)?.treatment==="ignore")continue;
    if (!accounts.has(o.accountId)) {warn("opening-account-missing",`Opening ${o.id} references an unavailable account.`);continue;}
    if (o.throughDate>input.today) {warn("future-opening",`Opening ${o.id} is after the calculation cutoff.`);continue;}
    txns.push({id:`opening:${o.id}`,accountId:o.accountId,assetId:o.assetId,symbol:o.symbol,name:o.name,date:o.throughDate,timestamp:o.throughDate+"T23:59:59Z",type:"OPENING",subtype:null,posted:true,quantity:o.units,amount:null,unitPrice:null,fee:null,tax:null,currency:"CAD",taxCostCad:o.acbCad,openingYear:o.yearAcquired??undefined,evidence:[o.evidence],dateSource:"verified end-of-day carryforward"});
    // An opening is a balance, not evidence of acquisitions within the loss window.
    const owner=accounts.get(o.accountId)?.owner;
    const affiliated=new Set([owner,...input.spouses.filter(p=>p.includes(owner??"")).flat()]);
    const group=new Set([o.assetId,...input.sameSecurity.filter(g=>g.includes(o.assetId)).flat()]);
    for (const t of txns) if (t.type==="SELL" && group.has(t.assetId) && affiliated.has(accounts.get(t.accountId)?.owner) && daysBetween(o.throughDate,t.date)>=0 && daysBetween(o.throughDate,t.date)<=30) {
      if(o.historyCompleteFrom && daysBetween(o.historyCompleteFrom,t.date)>=30)continue;
      warn("opening-loss-window",`Sale ${t.id} is within 30 days of opening ${o.id}; acquisition history before the opening may affect loss treatment.`,t);
    }
  }
  return {input:{...input,txns,priorAcquisitions},warnings,covered};
}
export function calculateTax(input: EngineInput, facts: TaxFacts): EngineResult {
  const p=prepareTaxInput(input,facts), result=calculate(p.input);
  for (const slip of p.input.slips ?? []) {
    if (slip.date > p.input.today) continue;
    if (!slip.evidence?.trim()) result.warnings.push({level:"error",code:"slip-source",symbol:slip.symbol,date:slip.date,text:"This T3 adjustment needs its original slip or issuer source reference."});
    const group=new Set([slip.assetId,...p.input.sameSecurity.filter(g=>g.includes(slip.assetId)).flat()]);
    if (p.input.txns.some(t=>group.has(t.assetId) && /^(BUY|SELL)$/.test(t.type) && t.tradeDate && t.settlementDate && t.tradeDate !== t.settlementDate && t.tradeDate <= slip.date && t.settlementDate >= slip.date)) result.warnings.push({level:"error",code:"slip-entitlement-review",symbol:slip.symbol,date:slip.date,text:"A trade spans this distribution date. Confirm entitled units from the issuer and trade evidence before using this T3 adjustment."});
  }
  const warnings=p.warnings.filter(w=>w.code!=="opening-loss-window" || result.dispositions.some(d=>d.id===w.transactionId && d.gainBeforeRules.lt(0)));
  result.warnings=[...warnings,...result.warnings];
  // Local exceptions affect the owner's related security; missing identity/history
  // without a known pool remains a global gate. Any error still blocks tax export.
  for(const w of warnings.filter(w=>w.level==="error")) {
    const source=input.txns.find(t=>t.id===w.transactionId);
    const group=source?input.sameSecurity.find(g=>g.includes(source.assetId)):undefined;
    const symbols=new Set([w.symbol,...input.txns.filter(t=>group?.includes(t.assetId)).map(t=>t.symbol)]);
    for(const row of result.dispositions) if((!w.owner||w.owner===row.owner)&&(!w.symbol||symbols.has(row.symbol)))row.incomplete=true;
  }
  return result;
}
