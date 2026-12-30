import type Decimal from "decimal.js";

/** How an account is treated for Canadian tax. */
export type Treatment = "taxable" | "registered" | "ignore";

export interface EngineAccount {
  id: string;
  name: string;
  /** The person who owns the account. Pools are kept per owner. */
  owner: string;
  treatment: Treatment;
  /** False when the transactions are not complete (holdings-only or archived accounts). */
  hasTransactions: boolean;
}

/** One transaction, already reduced to plain values. Amounts are in `currency`. */
export interface Txn {
  id: string;
  accountId: string;
  /** Calendar day, YYYY-MM-DD. */
  date: string;
  /** Full timestamp, used only to order trades made on the same day. */
  timestamp: string;
  type: string;
  subtype: string | null;
  posted: boolean;
  assetId: string;
  symbol: string;
  name: string;
  quantity: string | null;
  unitPrice: string | null;
  /** Net cash: a purchase includes its fee, a sale has it taken off. */
  amount: string | null;
  fee: string | null;
  tax: string | null;
  currency: string;
  /** The other half of a linked transfer or conversion. */
  pairId?: string;
  tradeDate?: string;
  settlementDate?: string;
  dateSource?: string;
  evidence?: string[];
  needsReview?: boolean;
  sourceRecordId?: string;
  sourceSystem?: string;
  quoteMode?: string;
  instrumentType?: string;
  /** Native-currency accrued interest excluded from capital proceeds/cost. */
  accruedInterest?: string;
  /** A verified CAD tax basis; does not rewrite the host cash amount. */
  taxCostCad?: string;
  openingYear?: number;
  taxIncomplete?: boolean;
}

export interface Rate {
  rate: Decimal.Value;
  /** The day the rate was published. */
  date: string;
  source: "bank-of-canada" | "wealthfolio" | "cad";
}

/**
 * What a T3 slip, or a fund's yearly tax breakdown, does to cost. Kept in the
 * add-on's own settings, so nothing is written to Wealthfolio.
 */
export interface Slip {
  /** Original slip or issuer breakdown; required by the auditable tax view. */
  evidence?: string;
  id: string;
  assetId: string;
  symbol: string;
  /** Ex-dividend date. Units bought that day do not get the distribution. */
  date: string;
  /** `unit` applies to everyone who held it; `total` is one person's slip. */
  basis: "unit" | "total";
  /** Only for `total`. */
  owner: string;
  currency: string;
  /** Box 42. A negative amount adds to cost. */
  roc: string;
  /** Distribution kept in the fund without handing out new units. */
  reinvested: string;
}

export interface EngineInput {
  accounts: EngineAccount[];
  txns: Txn[];
  /** Source-backed acquisitions already included in an opening; loss-window analysis only. */
  priorAcquisitions?: Txn[];
  /** Pairs of owners who are spouses or common-law partners. */
  spouses: [string, string][];
  /** Asset ids that are the same property for tax, e.g. DLR and DLR.U. */
  sameSecurity: string[][];
  /** Asset ids of different funds that follow the same index. Never pooled; only used to warn. */
  sameIndex?: string[][];
  slips?: Slip[];
  rate: (currency: string, date: string) => Rate | null;
  /** Today, YYYY-MM-DD. */
  today: string;
}

export type NoteCode =
  | "superficial"
  | "superficial-lost"
  | "superficial-shared"
  | "superficial-split-holders"
  | "superficial-other-holder"
  | "window-open"
  | "near-window"
  | "year-end"
  | "fallback-rate"
  | "incomplete";

export interface Note {
  code: NoteCode;
  text: string;
}

export interface Disposition {
  id: string;
  /** The security, after grouping listings. */
  key: string;
  /** `roc` is the gain that arises when returns of capital exceed the cost. */
  kind: "sale" | "roc";
  date: string;
  year: number;
  owner: string;
  accountId: string;
  accountName: string;
  symbol: string;
  name: string;
  /** Year of the first purchase since the position was last empty. */
  yearAcquired: number | null;
  units: Decimal;
  currency: string;
  rate: Decimal | null;
  /** All in CAD, unrounded. */
  proceeds: Decimal;
  outlays: Decimal;
  acb: Decimal;
  /** Before any superficial loss is denied. */
  gainBeforeRules: Decimal;
  /** The part of a loss that is denied (positive). */
  denied: Decimal;
  /** The part of `denied` that no pool gets back, because a registered account rebought. */
  lost: Decimal;
  tradeDate?: string;
  settlementDate?: string;
  dateSource?: string;
  evidence?: string[];
  /** What counts for the year. */
  gain: Decimal;
  incomplete: boolean;
  notes: Note[];
}

export interface Position {
  owner: string;
  key: string;
  symbols: string[];
  name: string;
  units: Decimal;
  acb: Decimal;
  incomplete: boolean;
}

/** Where shares are held today, registered accounts included. */
export interface Held {
  key: string;
  assetId: string;
  accountId: string;
  accountName: string;
  owner: string;
  registered: boolean;
  units: Decimal;
}

/** A purchase that can make a loss superficial, in today's units. */
export interface Purchase extends Held {
  date: string;
}

export type WarningLevel = "error" | "review" | "info";

export interface Warning {
  transactionId?: string;
  level: WarningLevel;
  code: string;
  text: string;
  owner?: string;
  symbol?: string;
  date?: string;
}

/** Immutable calculation trace; decimal values are never rounded for storage/export. */
export interface AuditEntry {
  tradeDate?: string;
  settlementDate?: string;
  dateSource?: string;
  evidence?: string[];
  sequence: number;
  transactionId: string;
  date: string;
  owner: string;
  key: string;
  symbol: string;
  accountId: string;
  action: string;
  unitsBefore: Decimal;
  unitsChange: Decimal;
  unitsAfter: Decimal;
  acbBefore: Decimal;
  acbChange: Decimal;
  acbAfter: Decimal;
  averageAfter: Decimal | null;
  pendingBefore: Decimal;
  pendingAfter: Decimal;
  feeNative: string | null;
  currency: string;
  incomplete: boolean;
}

/** A pool's cost at the end of a day on which it changed. */
export interface CostPoint {
  /** One atomic event snapshot, including related pools. */
  sequence?: number;
  owner: string;
  key: string;
  date: string;
  cost: Decimal;
  incomplete: boolean;
}

export interface EngineResult {
  history: AuditEntry[];
  costs: CostPoint[];
  dispositions: Disposition[];
  positions: Position[];
  held: Held[];
  purchases: Purchase[];
  warnings: Warning[];
}
