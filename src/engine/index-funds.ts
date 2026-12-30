import type { AssetInfo } from "../config";

/** Funds whose name says which index they follow. Variants that hold something else are left out. */
const VARIANT = /equal[\s-]?weight|esg|screened|covered|premium|yield|income|enhanced|leverag|\b[23]x\b|\bbull\b|\bbear\b|inverse|growth|value|dividend|quality|momentum|volatility|sector|\bex[\s-]/i;
const FUND = /\b(etf|fund|trust|index)\b/i;
const NAMES: [RegExp, string][] = [
  [/s&p\s?500\b/i, "S&P 500"],
  [/nasdaq[\s-]?100\b/i, "NASDAQ-100"],
  [/s&p\/tsx\s?60\b/i, "S&P/TSX 60"],
  [/s&p\/tsx capped composite/i, "S&P/TSX Capped Composite"],
  [/msci emerging markets imi/i, "MSCI Emerging Markets IMI"],
  [/msci eafe imi/i, "MSCI EAFE IMI"],
  [/morningstar (u\.?s\.? )?total (stock )?market/i, "Morningstar US Total Market"],
];
/** Funds whose name leaves the index out. */
const SYMBOLS: Record<string, string> = {
  QQQ: "NASDAQ-100", IEMG: "MSCI Emerging Markets IMI", IEFA: "MSCI EAFE IMI",
  VTI: "Morningstar US Total Market", VUN: "Morningstar US Total Market", VUS: "Morningstar US Total Market",
};

export function indexOf(asset: Pick<AssetInfo, "symbol" | "name">): string | null {
  const symbol = SYMBOLS[asset.symbol.toUpperCase().replace(/\.(TO|NE)$/, "")];
  if (symbol) return symbol;
  if (!FUND.test(asset.name) || VARIANT.test(asset.name)) return null;
  return NAMES.find(([pattern]) => pattern.test(asset.name))?.[1] ?? null;
}

export interface IndexGroup {
  label: string;
  ids: string[];
}

/** Groups of two or more funds on one index among the assets in Wealthfolio. */
export function findIndexGroups(assets: AssetInfo[]): IndexGroup[] {
  const groups = new Map<string, string[]>();
  for (const a of assets) {
    const label = indexOf(a);
    if (label) groups.set(label, [...(groups.get(label) ?? []), a.id]);
  }
  return [...groups].filter(([, ids]) => ids.length > 1).map(([label, ids]) => ({ label, ids }));
}
