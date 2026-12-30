import type { AddonContext } from "@wealthfolio/addon-sdk";
import {
  Badge, Button, Card, CardContent, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, useBalancePrivacy,
} from "@wealthfolio/ui";
import Decimal from "decimal.js";
import { Fragment, useState } from "react";
import { detailCsv, schedule3Csv } from "../engine/csv";
import type { Disposition, EngineResult } from "../engine/types";
import { count, money, Picker, tone } from "./format";

// Inline, because the host table styles win over the alignment classes.
const RIGHT = { textAlign: "right", fontVariantNumeric: "tabular-nums" } as const;

const sum = (rows: Disposition[], pick: (d: Disposition) => Decimal) =>
  rows.reduce((total, d) => total.plus(pick(d)), new Decimal(0));

export function SalesTab({ ctx, result, today, onChecks }: {
  ctx: AddonContext; result: EngineResult; today: string; onChecks: () => void;
}) {
  const { isBalanceHidden: hidden } = useBalancePrivacy();
  const thisYear = Number(today.slice(0, 4));
  const years = [...new Set([thisYear, ...result.dispositions.map((d) => d.year)])].sort((a, b) => b - a);
  const owners = [...new Set([...result.dispositions, ...result.positions].map((x) => x.owner))].sort();
  const [year, setYear] = useState(String(thisYear));
  const [chosen, setOwner] = useState("");
  const [message, setMessage] = useState("");
  // Each person files their own return, so there is no combined view.
  const owner = owners.includes(chosen) ? chosen : (owners[0] ?? "");
  const rows = result.dispositions.filter((d) => String(d.year) === year && d.owner === owner);
  const denied = sum(rows, (d) => d.denied);
  const net = sum(rows, (d) => d.gain);
  const unreliable = rows.filter((d) => d.incomplete).length;

  const download = async (kind: "schedule-3" | "details") => {
    const text = kind === "schedule-3" ? schedule3Csv(rows) : detailCsv(rows);
    const name = `${kind}-${year}-${owner.replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase()}.csv`;
    try {
      await ctx.api.files.openSaveDialog(text, name);
      setMessage("");
    } catch (error) {
      setMessage(`Could not save the file: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Picker label="Year" value={year} onChange={setYear} options={years.map((y) => ({ value: String(y), label: String(y) }))} />
        {owners.length > 0 && <Picker label="Person" value={owner} onChange={setOwner} options={owners.map((o) => ({ value: o, label: o }))} />}
        <div className="flex gap-2">
          <Button variant="outline" disabled={!rows.length || unreliable > 0 || result.warnings.some(w=>w.level === "error")} onClick={() => void download("schedule-3")}>Tax workpaper CSV</Button>
          <Button variant="outline" disabled={!rows.length} onClick={() => void download("details")}>Details CSV</Button>
        </div>
      </div>
      {message && <p role="alert" className="text-destructive text-sm">{message}</p>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Net gain or loss" value={money(net, hidden)} className={tone(net)} />
        <Stat label="Proceeds" value={money(sum(rows, (d) => d.proceeds), hidden)} />
        <Stat label="Losses denied" value={money(denied, hidden)} />
        <Stat label="Sales" value={String(rows.length)} />
      </div>
      {unreliable > 0 && (
        <p className="text-destructive text-sm">
          {unreliable} of these have unresolved source, date, history or rate checks. Totals are provisional.
          <Button variant="link" size="sm" onClick={onChecks}>See checks</Button>
        </p>
      )}

      {rows.length === 0 ? (
        <Card><CardContent className="text-muted-foreground p-6 text-sm">No sales in taxable accounts{owner && ` for ${owner}`} in {year}.</CardContent></Card>
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {rows.map((d) => (
              <Card key={`${d.id}-${d.kind}`}>
                <CardContent className="space-y-2 p-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{d.symbol} <Flags row={d} /></span>
                    <span className={`font-medium tabular-nums ${tone(d.gain)}`}>{money(d.gain, hidden)}</span>
                  </div>
                  <p className="text-muted-foreground text-xs">{d.date} · {d.accountName}{d.kind === "sale" && ` · ${count(d.units, hidden)} units`}</p>
                  <dl className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                    <Pair label="Proceeds" value={money(d.proceeds, hidden)} />
                    <Pair label="Cost base" value={money(d.acb, hidden)} />
                    <Pair label="Outlays" value={money(d.outlays, hidden)} />
                  </dl>
                  <Notes row={d} hidden={hidden} />
                </CardContent>
              </Card>
            ))}
          </div>
          <Card className="hidden md:block">
            <CardContent className="overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead><TableHead>Security</TableHead><TableHead style={RIGHT}>Units</TableHead>
                    <TableHead style={RIGHT}>Proceeds</TableHead><TableHead style={RIGHT}>Cost base</TableHead>
                    <TableHead style={RIGHT}>Outlays</TableHead><TableHead style={RIGHT}>Denied</TableHead>
                    <TableHead style={RIGHT}>Gain or loss</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((d) => (
                    <Fragment key={`${d.id}-${d.kind}`}>
                      <TableRow>
                        <TableCell className="whitespace-nowrap">{d.date}</TableCell>
                        <TableCell><span className="font-medium">{d.symbol}</span> <Flags row={d} /><div className="text-muted-foreground text-xs">{d.accountName}</div></TableCell>
                        <TableCell style={RIGHT}>{d.kind === "sale" ? count(d.units, hidden) : "–"}</TableCell>
                        <TableCell style={RIGHT}>{money(d.proceeds, hidden)}</TableCell>
                        <TableCell style={RIGHT}>{money(d.acb, hidden)}</TableCell>
                        <TableCell style={RIGHT}>{money(d.outlays, hidden)}</TableCell>
                        <TableCell style={RIGHT}>{d.denied.isZero() ? "–" : money(d.denied, hidden)}</TableCell>
                        <TableCell style={RIGHT} className={`font-medium ${tone(d.gain)}`}>{money(d.gain, hidden)}</TableCell>
                      </TableRow>
                      {d.notes.length > 0 && <TableRow><TableCell /><TableCell colSpan={7}><Notes row={d} hidden={hidden} /></TableCell></TableRow>}
                    </Fragment>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
      <p className="text-muted-foreground text-xs">
        All amounts are in CAD at each day's exchange rate, from the Bank of Canada unless a row says otherwise. Years follow the dates recorded in Wealthfolio;
        source-confirmed settlement dates take priority. Missing dates remain provisional. The CSV is a preparation workpaper, not a direct tax-software import.
      </p>
    </div>
  );
}

const Stat = ({ label, value, className = "" }: { label: string; value: string; className?: string }) => (
  <Card><CardContent className="p-4"><p className="text-muted-foreground text-xs">{label}</p><p className={`text-lg font-semibold tabular-nums ${className}`}>{value}</p></CardContent></Card>
);
const Pair = ({ label, value }: { label: string; value: string }) => (
  <div><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>
);
const Flags = ({ row }: { row: Disposition }) => (
  <>
    {row.kind === "roc" && <Badge variant="outline">Return of capital</Badge>}
    {row.denied.gt(0) && <Badge variant="secondary">Superficial</Badge>}
    {row.incomplete && <Badge variant="destructive">Incomplete</Badge>}
  </>
);
const Notes = ({ row, hidden }: { row: Disposition; hidden: boolean }) =>
  row.notes.length === 0 ? null : (
    <ul className="text-muted-foreground space-y-1 text-xs">
      {row.notes.map((n) => <li key={n.code}>{hidden && n.code === "superficial-lost" ? "Part of this loss is gone for good, because the replacement shares are in a registered account." : n.text}</li>)}
    </ul>
  );
