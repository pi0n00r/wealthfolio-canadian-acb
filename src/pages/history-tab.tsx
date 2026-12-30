import { useBalancePrivacy } from "./privacy";
import { useState } from "react";
import type { AddonContext } from "@wealthfolio/addon-sdk";
import { Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@wealthfolio/ui";
import type { AuditEntry } from "../engine/types";
import { historyCsv } from "../engine/csv";
import { count, money, Picker } from "./format";

export function HistoryTab({ ctx, history }: { ctx: AddonContext; history: AuditEntry[] }) {
  const [owner, setOwner] = useState("");
  const [security, setSecurity] = useState("");
  const [error, setError] = useState("");
  const { isBalanceHidden: hidden } = useBalancePrivacy();
  const owners = [...new Set(history.map(r => r.owner))].sort();
  const selectedOwner = owners.includes(owner) ? owner : owners[0] ?? "";
  const securities = [...new Map(history.filter(r => r.owner === selectedOwner).map(r => [r.key, r.symbol])).entries()];
  const selectedSecurity = securities.some(([id]) => id === security) ? security : securities[0]?.[0] ?? "";
  const rows = history.filter(r => r.owner === selectedOwner && r.key === selectedSecurity);
  const save = async () => { try { await ctx.api.files.openSaveDialog(historyCsv(rows), "acb-history.csv"); setError(""); } catch(e) { setError(String(e)); } };
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-3">
      <Picker label="Person" value={selectedOwner} onChange={setOwner} options={owners.map(o=>({value:o,label:o}))}/>
      <Picker label="Security" value={selectedSecurity} onChange={setSecurity} options={securities.map(([value,label])=>({value,label}))}/>
      <Button disabled={!rows.length} onClick={()=>void save()}>Export exact history</Button>
    </div>
    <p className="text-muted-foreground text-sm">Each movement shows the pooled cost before and after. Export retains full calculation precision. Source fees belong to the source transaction; related-pool rows do not represent extra cash.</p>
    {error && <p role="alert">{error}</p>}
    <div className="overflow-x-auto"><Table><TableHeader><TableRow>
      {["Date", "Movement", "Units change", "Remaining units", "Cost removed / added", "Remaining ACB", "Average ACB", "Source"].map(h=><TableHead key={h}>{h}</TableHead>)}
    </TableRow></TableHeader><TableBody>{rows.map(r=><TableRow key={r.sequence}>
      <TableCell>{r.date}</TableCell><TableCell>{r.action}{r.incomplete ? " (incomplete)" : ""}</TableCell>
      <TableCell>{count(r.unitsChange,hidden)}</TableCell><TableCell>{count(r.unitsAfter,hidden)}</TableCell>
      <TableCell>{money(r.acbChange,hidden)}</TableCell><TableCell>{money(r.acbAfter,hidden)}</TableCell>
      <TableCell>{hidden ? "•••" : r.averageAfter?.toFixed(8) ?? "—"}</TableCell><TableCell>{r.transactionId}</TableCell>
    </TableRow>)}</TableBody></Table></div>
  </div>;
}
