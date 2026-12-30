import type { Account, ActivityDetails, AddonContext } from "@wealthfolio/addon-sdk";
import { type AssetInfo, CONFIG_KEY, type Config, emptyConfig, parseConfig, resolveAccounts } from "./config";
import { FACTS_KEY, emptyFacts, parseFacts, prepareTaxInput, type TaxFacts } from "./tax-facts";
import { addDays, localDay } from "./engine/dates";
import { findIndexGroups } from "./engine/index-funds";
import { loadBankOfCanada, type RateTable, rateOn } from "./engine/fx";
import type { Quote } from "./engine/presale";
import type { EngineInput, Rate, Txn } from "./engine/types";

import { changeSettings, checkSettings } from "./settings-store";

type Api = AddonContext["api"];

export interface Loaded {
  accounts: Account[];
  txns: Txn[];
  assets: AssetInfo[];
  tables: Map<string, RateTable>;
  /** Wealthfolio's own rates, for days the Bank of Canada does not cover. */
  fallback: Map<string, number>;
  /** Set when the Bank of Canada could not be reached or was not approved. */
  bankProblem: string | null;
  today: string;
}

const isCash = (a: ActivityDetails) => !a.assetId || /^\$?CASH[-:][A-Z]{3}$/i.test(a.assetId);
const paired = (a: ActivityDetails) =>
  !isCash(a) && (a.activityType.startsWith("TRANSFER_") || /^CONVERSION/i.test(a.subtype ?? ""));

export function toTxn(a: ActivityDetails, timeZone: string, pairId?: string): Txn {
  return {
    id: a.id, accountId: a.accountId, date: localDay(a.date, timeZone), timestamp: a.date,
    type: a.activityType, subtype: a.subtype ?? null, posted: !a.status || a.status === "POSTED",
    assetId: a.assetId, symbol: a.assetSymbol || a.assetId, name: a.assetName ?? "",
    quantity: a.quantity, unitPrice: a.unitPrice, amount: a.amount, fee: a.fee, tax: a.tax ?? null,
    currency: a.currency, ...(pairId && { pairId }),
    needsReview: a.needsReview, sourceRecordId: a.sourceRecordId, sourceSystem: a.sourceSystem,
    quoteMode: a.assetQuoteMode,
    settlementDate: typeof (a as unknown as Record<string,unknown>).settlementDate === "string"
      ? localDay((a as unknown as {settlementDate:string}).settlementDate, timeZone) : undefined,
    evidence: [a.comment, a.description].filter((s): s is string => Boolean(s)),
  };
}

export async function loadConfig(api: Api): Promise<Config> {
  await checkSettings(api.storage);
  return parseConfig(await api.storage.get(CONFIG_KEY));
}
export async function saveConfig(api: Api, config: Config): Promise<void> {
  await changeSettings(api.storage, {config});
}

export async function loadTaxFacts(api: Api): Promise<TaxFacts> {
  await checkSettings(api.storage);
  return parseFacts(await api.storage.get(FACTS_KEY));
}
export async function saveTaxFacts(api: Api, facts: TaxFacts): Promise<void> {
  await changeSettings(api.storage, {facts});
}

/**
 * Accounts the host does not list but whose transactions it still returns.
 * They hold real purchases, so keep them in view.
 */
function withUnlisted(listed: Account[], activities: ActivityDetails[]): Account[] {
  const known = new Set(listed.map((a) => a.id));
  const extra = new Map<string, Account>();
  for (const a of activities) {
    if (known.has(a.accountId) || extra.has(a.accountId)) continue;
    extra.set(a.accountId, {
      id: a.accountId, name: a.accountName, currency: a.accountCurrency, accountType: "SECURITIES",
      isDefault: false, isActive: false, isArchived: true, trackingMode: "TRANSACTIONS",
    } as Account);
  }
  return [...listed, ...extra.values()];
}

const rateKey = (currency: string, date: string) => `${currency} ${date}`;

export async function loadData(api: Api, config: Config = emptyConfig(), facts: TaxFacts = emptyFacts()): Promise<Loaded> {
  const [listed, activities, settings] = await Promise.all([
    // Ask for archived accounts too, so they can be flagged. The published 3.14 types lack this argument.
    (api.accounts.getAll as (includeArchived?: boolean) => Promise<Account[]>)(true),
    api.activities.getAll(),
    api.settings.get(),
  ]);
  const accounts = withUnlisted(listed, activities);
  const timeZone = settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = localDay(new Date().toISOString(), timeZone);

  const pairs = new Map<string, string>();
  const toPair = activities.filter(paired);
  for (let i = 0; i < toPair.length; i += 8) {
    await Promise.all(
      toPair.slice(i, i + 8).map(async (a) => {
        if (pairs.has(a.id)) return;
        const pair = await api.activities.getTransferPair(a.id);
        if (!pair) return;
        pairs.set(pair.transferOut.id, pair.transferIn.id);
        pairs.set(pair.transferIn.id, pair.transferOut.id);
      }),
    );
  }
  let txns = activities.filter((a) => !isCash(a)).map((a) => toTxn(a, timeZone, pairs.get(a.id)));

  // Instrument classification comes from the asset, never from a guessed ticker name.
  const assetIds = [...new Set(txns.map(t=>t.assetId))];
  const kinds = new Map<string,string>();
  for (let i=0;i<assetIds.length;i+=8) await Promise.all(assetIds.slice(i,i+8).map(async id=>{
    const asset=await api.assets.getProfile(id);
    kinds.set(id,(asset.instrumentType??asset.kind??"").toUpperCase());
  }));
  txns = txns.filter(t=>kinds.get(t.assetId)!=="CASH");
  for (const t of txns) t.instrumentType=kinds.get(t.assetId);
  const assets = new Map<string, AssetInfo>();
  const exchanges = new Map(activities.filter((a) => a.exchangeMic).map((a) => [a.assetId, a.exchangeMic!]));
  for (const t of txns) {
    if (!assets.has(t.assetId)) assets.set(t.assetId, { id: t.assetId, symbol: t.symbol, name: t.name, currency: t.currency, exchange: exchanges.get(t.assetId) });
  }

  // FX follows source-confirmed tax dates, and includes manually entered slips.
  const base: Loaded = {accounts,txns,assets:[...assets.values()],tables:new Map(),fallback:new Map(),bankProblem:null,today};
  const prepared = prepareTaxInput(engineInput(base,config),facts).input;
  const requirements = [
    ...prepared.txns.map(t=>({currency:t.currency,date:t.date})),
    ...(prepared.slips??[]).filter(s=>s.date<=today).map(s=>({currency:s.currency,date:s.date})),
  ];
  const first = new Map<string, string>();
  for (const t of requirements) {
    if (t.currency !== "CAD" && t.date < (first.get(t.currency) ?? "9999")) first.set(t.currency, t.date);
  }
  const tables = new Map<string, RateTable>();
  let bankProblem: string | null = null;
  await Promise.all(
    [...first].map(async ([currency, from]) => {
      try {
        tables.set(currency, await loadBankOfCanada(currency, from, (url) => api.network.request({ url, timeoutSecs: 30 })));
      } catch (error) {
        const code = (error as { code?: string }).code;
        bankProblem = code === "ADDON_HOST_NOT_APPROVED"
          ? "This add-on is not allowed to reach www.bankofcanada.ca. To use official rates, open Settings > Add-ons, view this add-on's permissions and tick that address."
          : `The Bank of Canada could not be reached (${error instanceof Error ? error.message : String(error)}).`;
      }
    }),
  );

  const missing = new Map<string, { fromCurrency: string; toCurrency: string; date: string }>();
  for (const t of requirements) {
    if (t.currency === "CAD" || rateOn(tables.get(t.currency) ?? new Map(), t.date)) continue;
    missing.set(rateKey(t.currency, t.date), { fromCurrency: t.currency, toCurrency: "CAD", date: t.date });
  }
  const fallback = new Map<string, number>();
  if (missing.size > 0) {
    for (const r of await api.exchangeRates.getRatesForDates([...missing.values()])) {
      if (r.rate !== null) fallback.set(rateKey(r.fromCurrency, r.date), r.rate);
    }
  }
  return { accounts, txns, assets: [...assets.values()], tables, fallback, bankProblem, today };
}

export function engineInput(data: Loaded, config: Config): EngineInput {
  const settings = resolveAccounts(data.accounts, config);
  const withRows = new Set(data.txns.map((t) => t.accountId));
  const rate = (currency: string, date: string): Rate | null => {
    if (currency === "CAD") return { rate: 1, date, source: "cad" };
    const bank = rateOn(data.tables.get(currency) ?? new Map(), date);
    if (bank) return bank;
    const own = data.fallback.get(rateKey(currency, date));
    return own ? { rate: own, date, source: "wealthfolio" } : null;
  };
  return {
    accounts: data.accounts.map((a) => ({
      id: a.id, name: a.name, ...settings.get(a.id)!,
      hasTransactions: withRows.has(a.id) || (!a.isArchived && a.trackingMode !== "HOLDINGS"),
    })),
    txns: data.txns, spouses: config.spouses, sameSecurity: config.sameSecurity, slips: config.slips, rate, today: data.today,
    sameIndex: [
      ...findIndexGroups(data.assets).filter((g) => !config.indexIgnored.includes(g.label)).map((g) => g.ids),
      ...config.sameIndex,
    ],
  };
}

/** Latest prices from Wealthfolio, each with today's rate to CAD. */
export async function loadQuotes(api: Api, data: Loaded): Promise<Map<string, Quote>> {
  const quotes = new Map<string, Quote>();
  const holdings = await api.portfolio.getHoldings("TOTAL");
  const currencies = [...new Set(holdings.map((h) => h.localCurrency))];
  const rates = new Map<string, Rate>([["CAD", { rate: 1, date: data.today, source: "cad" }]]);
  await Promise.all(currencies.map(async (currency) => {
    if (currency === "CAD") return;
    let rate = rateOn(data.tables.get(currency) ?? new Map(), data.today);
    if (!rate) {
      try {
        const table = await loadBankOfCanada(currency, addDays(data.today, -10), (url) => api.network.request({ url, timeoutSecs: 30 }));
        rate = rateOn(table, data.today);
      } catch { /* Wealthfolio's rate is used below, and the page already says why. */ }
    }
    if (!rate) {
      const [own] = await api.exchangeRates.getRatesForDates([{ fromCurrency: currency, toCurrency: "CAD", date: data.today }]);
      if (own?.rate) rate = { rate: own.rate, date: data.today, source: "wealthfolio" };
    }
    if (rate) rates.set(currency, rate);
  }));
  for (const h of holdings) {
    const id = h.instrument?.id;
    const value = h.marketValue.local;
    const rate = rates.get(h.localCurrency);
    // Value over quantity, so that a price quoted per 100 or in pence still comes out right.
    if (!id || !rate || !value || value <= 0 || !(h.quantity > 0)) continue;
    quotes.set(id, { price: value / h.quantity, currency: h.localCurrency, rate });
  }
  return quotes;
}
