import type { Account } from "@wealthfolio/addon-sdk";
import type { Treatment } from "./engine/types";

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
}

export const CONFIG_KEY = "config";

export const emptyConfig = (): Config => ({
  version: 1, confirmed: false, accounts: {}, spouses: [], sameSecurity: [], dismissed: [],
});

export function parseConfig(text: string | null): Config {
  if (text === null) return emptyConfig();
  const bad = () => new Error("Invalid account settings. Restore verified settings before calculating tax.");
  let value: Config;
  try { value = { ...emptyConfig(), ...JSON.parse(text) }; } catch { throw bad(); }
  if (value.version !== 1 || typeof value.confirmed !== "boolean" || !value.accounts || Array.isArray(value.accounts)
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
