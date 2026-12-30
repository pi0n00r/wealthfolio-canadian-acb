import type { AuditEntry, Disposition } from "./types";

const cell = (value: string | number | null): string => {
  let text = value === null ? "" : String(value);
  // Keep spreadsheets from running text as a formula; plain numbers are left alone.
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
export const table = (rows: (string | number | null)[][]) =>
  "\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";

/** Preparation workpaper, not a claimed direct-import format for tax software. */
export function schedule3Csv(rows: Disposition[]): string {
  return table([
    ["Number", "Name", "Year of acquisition", "Proceeds of disposition", "Actual adjusted cost base", "Outlays and expenses", "Gain before tax adjustments", "Superficial loss denied", "Reportable gain or loss", "Rounding bridge", "Transaction ID", "Incomplete", "Trade date", "Settlement date", "Date source", "Evidence"],
    ...rows.map((d) => {
      const proceeds = d.proceeds.toDecimalPlaces(2), acb = d.acb.toDecimalPlaces(2);
      const outlays = d.outlays.toDecimalPlaces(2), denied = d.denied.toDecimalPlaces(2);
      const gain = d.gain.toDecimalPlaces(2);
      const bridge = gain.minus(proceeds.minus(acb).minus(outlays).plus(denied));
      return [d.units.toString(), `${d.name} (${d.symbol})`, d.yearAcquired,
        proceeds.toFixed(2), acb.toFixed(2), outlays.toFixed(2), d.gainBeforeRules.toFixed(2),
        denied.toFixed(2), gain.toFixed(2), bridge.toFixed(2), d.id, d.incomplete ? "yes" : "", d.tradeDate??"",d.settlementDate??"",d.dateSource??"",d.evidence?.join(" | ")??""];
    }),
  ]);
}

/** Full-precision pooled tax history; no invented investment cash flows. */
export function historyCsv(rows: AuditEntry[]): string {
  return table([
    ["Sequence", "Transaction ID", "Date", "Owner", "Security ID", "Symbol", "Account ID", "Action",
      "Units before", "Units change", "Units after", "ACB before CAD", "ACB change CAD", "ACB after CAD",
      "Average ACB after CAD", "Pending denied loss before CAD", "Pending denied loss after CAD", "Source fee", "Source currency", "Incomplete", "Trade date", "Settlement date", "Date source", "Evidence"],
    ...rows.map(r => [r.sequence, r.transactionId, r.date, r.owner, r.key, r.symbol, r.accountId, r.action,
      r.unitsBefore.toString(), r.unitsChange.toString(), r.unitsAfter.toString(), r.acbBefore.toString(),
      r.acbChange.toString(), r.acbAfter.toString(), r.averageAfter?.toString() ?? "", r.pendingBefore.toString(),
      r.pendingAfter.toString(), r.feeNative, r.currency, r.incomplete ? "yes" : "",r.tradeDate??"",r.settlementDate??"",r.dateSource??"",r.evidence?.join(" | ")??""]),
  ]);
}

/** Every figure behind each sale, for your own records. */
export function detailCsv(rows: Disposition[]): string {
  return table([
    ["Date", "Owner", "Account", "Symbol", "Name", "Kind", "Units", "Currency", "Rate to CAD", "Proceeds CAD", "Outlays CAD", "ACB CAD", "Gain before superficial loss", "Loss denied", "Of which lost for good", "Gain or loss", "Incomplete", "Notes"],
    ...rows.map((d) => [
      d.date, d.owner, d.accountName, d.symbol, d.name, d.kind === "roc" ? "Return of capital over cost" : "Sale",
      d.units.toDecimalPlaces(6).toString(), d.currency, d.rate?.toString() ?? "",
      d.proceeds.toFixed(2), d.outlays.toFixed(2), d.acb.toFixed(2), d.gainBeforeRules.toFixed(2),
      d.denied.toFixed(2), d.lost.toFixed(2), d.gain.toFixed(2), d.incomplete ? "yes" : "",
      d.notes.map((n) => n.text).join(" "),
    ]),
  ]);
}
