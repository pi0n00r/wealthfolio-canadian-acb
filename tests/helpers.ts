import { calculate } from "../src/engine/engine";
import type { EngineAccount, EngineInput, Txn } from "../src/engine/types";

/** Everything here is made up. */
export const account = (
  id: string,
  owner = "Alex",
  treatment: EngineAccount["treatment"] = "taxable",
): EngineAccount => ({ id, name: id, owner, treatment, hasTransactions: true });

let counter = 0;
export function txn(
  accountId: string,
  date: string,
  type: string,
  units: number | null,
  amount: number | null,
  extra: Partial<Txn> = {},
): Txn {
  const assetId = extra.assetId ?? "XYZ";
  return {
    id: `t${++counter}`,
    accountId,
    date,
    timestamp: `${date}T00:00:00Z`,
    type,
    subtype: null,
    posted: true,
    assetId,
    symbol: assetId,
    name: `${assetId} Inc`,
    quantity: units === null ? null : String(units),
    unitPrice: null,
    amount: amount === null ? null : String(amount),
    fee: null,
    tax: null,
    currency: "CAD",
    ...extra,
  };
}

export const run = (accounts: EngineAccount[], txns: Txn[], extra: Partial<EngineInput> = {}) =>
  calculate({
    accounts,
    txns,
    spouses: [],
    sameSecurity: [],
    today: "2030-01-01",
    rate: (currency, date) => (currency === "CAD" ? { rate: 1, date, source: "cad" } : null),
    ...extra,
  });

export const money = (value: { toFixed(n: number): string }) => Number(value.toFixed(2));
export const codes = (list: { code: string }[]) => list.map((x) => x.code);
