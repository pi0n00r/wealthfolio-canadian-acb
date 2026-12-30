import Decimal from "decimal.js";
import type { Account } from "@wealthfolio/addon-sdk";
import type { ForeignExtra } from "./engine/t1135";
import type { Slip, Treatment } from "./engine/types";

export interface AccountConfig {
  owner: string;
  treatment: Treatment;
}

export interface Config {
  version: 1;
  /** False until the person has looked at the setup once. */
  confirmed: boolean;
  accounts: Record<string, AccountConfig>;
  spouses: [string, string][];
  /** Asset ids that are the same property for tax. */
  sameSecurity: string[][];
  /** Suggested groups the person said are different securities, as sorted ids joined with "|". */
  dismissed: string[];
  slips: Slip[];
  /** Where each company or fund is resident, by asset id: "CAN", "USA"… */
  residence: Record<string, string>;
  foreign: ForeignExtra[];
  /** Funds the person says follow the same index, on top of those found by name. */
  sameIndex: string[][];
  /** Index names found by the add-on that should not give warnings. */
  indexIgnored: string[];
}

export const CONFIG_KEY = "config";

export const emptyConfig = (): Config => ({
  version: 1, confirmed: false, accounts: {}, spouses: [], sameSecurity: [], dismissed: [],
  slips: [], residence: {}, foreign: [], sameIndex: [], indexIgnored: [],
});

export function parseConfig(serialized: string | null): Config {
  if (serialized === null) return emptyConfig();
  const bad = () => new Error("Invalid account settings. Restore verified settings before calculating tax.");
  let value: Config;
  try { const parsed = JSON.parse(serialized); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw bad(); value = { ...emptyConfig(), ...parsed }; } catch { throw bad(); }
  if (value.version !== 1 || typeof value.confirmed !== "boolean" || !value.accounts || typeof value.accounts !== "object" || Array.isArray(value.accounts)
    || !Array.isArray(value.spouses) || !Array.isArray(value.sameSecurity) || !Array.isArray(value.dismissed)) throw bad();
  for (const a of Object.values(value.accounts)) if (!a || typeof a.owner !== "string" || !a.owner.trim() || !["taxable", "registered", "ignore"].includes(a.treatment)) throw bad();
  const owners = new Set<string>();
  for (const pair of value.spouses) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair.some(s=>typeof s!=="string" || !s.trim()) || pair[0]===pair[1] || pair.some(s=>owners.has(s))) throw bad();
    pair.forEach(s=>owners.add(s));
  }
  const assets = new Set<string>();
  for (const group of value.sameSecurity) {
    if (!Array.isArray(group) || group.length<2 || group.some(s=>typeof s!=="string" || !s || assets.has(s)) || new Set(group).size!==group.length) throw bad();
    group.forEach(s=>assets.add(s));
  }
  if (value.dismissed.some(s=>typeof s!=="string")) throw bad();
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const text = (v: unknown): v is string => typeof v === "string" && !!v.trim();
  const amount = (v: unknown, signed = true) => typeof v === "string" && (v === "" || (/^-?\d+(\.\d+)?$/.test(v) && new Decimal(v).isFinite() && (signed || new Decimal(v).gte(0))));
  const date = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v+"T00:00:00Z")) && new Date(v+"T00:00:00Z").toISOString().slice(0,10) === v;
  if (!Array.isArray(value.slips) || !Array.isArray(value.foreign) || !record(value.residence) || !Array.isArray(value.sameIndex) || !Array.isArray(value.indexIgnored)) throw bad();
  const slipIds = new Set<string>(), extraIds = new Set<string>();
  for (const s of value.slips) {
    if (!s || !text(s.id) || slipIds.has(s.id) || !text(s.assetId) || !text(s.symbol) || !date(s.date) || !["unit","total"].includes(s.basis) || typeof s.owner !== "string" || (s.basis === "total" && !s.owner.trim()) || !/^[A-Z]{3}$/.test(s.currency) || !amount(s.roc) || !amount(s.reinvested,false) || (s.evidence !== undefined && !text(s.evidence))) throw bad();
    slipIds.add(s.id);
  }
  if (Object.entries(value.residence).some(([key,code])=>!key || typeof code !== "string" || !/^[A-Z]{3}$/.test(code))) throw bad();
  for (const e of value.foreign) {
    if (!e || !text(e.id) || extraIds.has(e.id) || !text(e.owner) || !text(e.description) || !Number.isInteger(e.year) || e.year < 1900 || e.year > 9999 || !/^[A-Z]{3}$/.test(e.country) || !amount(e.maxCost,false) || !e.maxCost || !amount(e.income) || !amount(e.gain)) throw bad();
    extraIds.add(e.id);
  }
  const taxableOwners = new Set(Object.values(value.accounts).filter(a=>a.treatment==="taxable").map(a=>a.owner));
  if (value.foreign.some(e=>!taxableOwners.has(e.owner)) || value.slips.some(s=>s.basis==="total" && !taxableOwners.has(s.owner)))
    throw new Error("An owner is still referenced by foreign-property or person-total T3 records. Resolve those records explicitly before renaming or reassigning the accounts.");
  if (value.sameIndex.some(g=>!Array.isArray(g) || g.length<2 || g.some(id=>!text(id)) || new Set(g).size!==g.length) || value.indexIgnored.some(id=>!text(id))) throw bad();
  return value;
}

const REGISTERED = /\b(tfsa|rrsp|resp|fhsa|rrif|rdsp|lira|lif|lrsp|rpp|dpsp|celi|reer|reee|celiapp|ferr|reei|cri|registered|enregistr\w*)\b/i;
const TAXABLE = /\b(non[\s-]?registered|non[\s-]?enregistr\w*|taxable|imposable)\b/i;

/** A first guess from the account's type, name and group. The person confirms it. */
export function guessAccount(account: Pick<Account, "name" | "group" | "accountType">): AccountConfig {
  const text = `${account.name} ${account.group ?? ""}`;
  const treatment: Treatment =
    account.accountType === "CASH" || account.accountType === "CREDIT_CARD" ? "ignore"
    : TAXABLE.test(text) ? "taxable"
    : REGISTERED.test(text) ? "registered"
    : "taxable";
  const owner = /\(([^()]{1,40})\)\s*$/.exec(account.name)?.[1]?.trim();
  return { owner: owner && !REGISTERED.test(owner) && !/^[A-Z]{3}$/.test(owner) ? owner : "Me", treatment };
}

/** The saved setting for each account, with a guess for those not seen before. */
export function resolveAccounts(accounts: Account[], config: Config): Map<string, AccountConfig> {
  return new Map(accounts.map((a) => [a.id, config.accounts[a.id] ?? guessAccount(a)]));
}

export interface AssetInfo {
  id: string;
  symbol: string;
  name: string;
  currency: string;
  /** Market identifier code, e.g. XTSE. */
  exchange?: string;
}

/** DLR.U.TO, DLR-U.TO and DLR.TO share the root DLR; so do SHOP and SHOP.TO. */
const root = (symbol: string) =>
  symbol.toUpperCase().replace(/\.(TO|V|NE|CN|TSX|NEO)$/, "").replace(/[.-](U|USD)$/, "");

export const groupId = (ids: string[]) => [...ids].sort().join("|");

/** Assets that look like two listings of one security and have not been decided on yet. */
export function suggestGroups(assets: AssetInfo[], config: Config): AssetInfo[][] {
  const groups = new Map<string, AssetInfo[]>();
  for (const asset of assets) groups.set(root(asset.symbol), [...(groups.get(root(asset.symbol)) ?? []), asset]);
  return [...groups.values()].filter((group) => {
    if (group.length < 2) return false;
    const ids = group.map((a) => a.id);
    if (config.dismissed.includes(groupId(ids))) return false;
    return !config.sameSecurity.some((saved) => ids.every((id) => saved.includes(id)));
  });
}

const CANADIAN_MARKETS = /^(XTSE|XTSX|XCNQ|XATS|NEOE|XNEO)$/i;
/** Companies often held through their US listing that are not US residents. */
const KNOWN: Record<string, string> = {
  ...Object.fromEntries("SHOP RY TD BNS BMO CM ENB CNQ SU CNI CP TRP BCE TU MFC SLF NTR".split(" ").map((s) => [s, "CAN"])),
  SPOT: "LUX",
};

/** A first guess at where a company or fund is resident. The person confirms it. */
export function guessResidence(listings: AssetInfo[]): string | null {
  if (listings.some((a) => /\bCDRs?\b|depositary receipt/i.test(a.name))) return null;
  const canadian = listings.some((a) =>
    CANADIAN_MARKETS.test(a.exchange ?? "") || /[.-]U$|\.(TO|V|NE|CN)$/i.test(a.symbol) || (a.currency === "CAD" && !a.exchange));
  if (canadian) return "CAN";
  const known = listings.map((a) => KNOWN[a.symbol.toUpperCase()]).find(Boolean);
  return known ?? (listings.some((a) => a.currency === "USD") ? "USA" : null);
}

export interface Residence {
  code: string | null;
  confirmed: boolean;
}

/** Residence per security, where `key` is the first asset id of a group of listings. */
export function residenceOf(key: string, assets: AssetInfo[], config: Config): Residence {
  const ids = config.sameSecurity.find((g) => g[0] === key) ?? [key];
  const saved = ids.map((id) => config.residence[id]).find(Boolean);
  if (saved) return { code: saved, confirmed: true };
  return { code: guessResidence(assets.filter((a) => ids.includes(a.id))), confirmed: false };
}
