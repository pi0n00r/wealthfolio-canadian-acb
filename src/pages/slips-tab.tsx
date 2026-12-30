import { useBalancePrivacy } from "./privacy";
import { Button, Card, CardContent } from "@wealthfolio/ui";
import { useState } from "react";
import type { Config } from "../config";
import type { Loaded } from "../data";
import type { EngineInput, EngineResult, Slip } from "../engine/types";
import { amountOf, Field, newId, Picker } from "./format";

const EMPTY = { assetId: "", date: "", basis: "unit" as Slip["basis"], owner: "", currency: "CAD", evidence: "", roc: "", reinvested: "" };

export function SlipsTab({ data, input, result, config, onSave }: {
  data: Loaded; input: EngineInput; result: EngineResult; config: Config; onSave: (config: Config) => Promise<void>;
}) {
  const { isBalanceHidden: hidden } = useBalancePrivacy();
  const [form, setForm] = useState(EMPTY);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (change: Partial<typeof EMPTY>) => setForm({ ...form, ...change });

  const taxable = input.accounts.filter((a) => a.treatment === "taxable");
  const ids = new Set(taxable.map((a) => a.id));
  const owned = new Set(input.txns.filter((t) => ids.has(t.accountId)).map((t) => t.assetId));
  const assets = data.assets.filter((a) => owned.has(a.id)).sort((a, b) => a.symbol.localeCompare(b.symbol));
  const owners = [...new Set(taxable.map((a) => a.owner))].sort();
  const owner = owners.includes(form.owner) ? form.owner : (owners[0] ?? "");
  const notes = result.warnings.filter((w) => w.code.startsWith("slip-"));
  const slips = [...config.slips].sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));

  const store = async (next: Slip[]) => {
    setBusy(true);
    try {
      await onSave({ ...config, slips: next });
      setStatus("");
      return true;
    } catch (error) {
      setStatus(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const roc = amountOf(form.roc);
    const reinvested = amountOf(form.reinvested);
    const asset = assets.find((a) => a.id === form.assetId);
    if (!asset) return setStatus("Choose a fund.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return setStatus("Enter the date.");
    if (roc === null || reinvested === null) return setStatus("Enter amounts as numbers.");
    if (!Number(roc) && !Number(reinvested)) return setStatus("Enter at least one amount.");
    if (Number(reinvested) < 0) return setStatus("A reinvested amount cannot be negative.");
    if (!form.evidence.trim()) return setStatus("Enter the original slip or issuer source reference.");
    const slip: Slip = { id: newId(), assetId: asset.id, symbol: asset.symbol, date: form.date, basis: form.basis, owner: form.basis === "total" ? owner : "", currency: form.currency, evidence: form.evidence.trim(), roc, reinvested };
    if (await store([...config.slips, slip])) setForm({ ...form, date: "", roc: "", reinvested: "" });
  };
  const per = form.basis === "unit" ? " per unit" : "";

  return (
    <div className="space-y-6">
      <p className="text-muted-foreground text-sm">
        Return of capital lowers your cost, and distributions a fund reinvests without giving you new units raise it. Both only show up on
        T3 slips or the fund's yearly tax breakdown. Entries stay in this add-on; your transactions are not changed.
      </p>
      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="flex flex-wrap items-end gap-3">
            <Picker label="Fund" value={form.assetId} onChange={(assetId) => set({ assetId })}
              options={[{ value: "", label: "Choose" }, ...assets.map((a) => ({ value: a.id, label: `${a.symbol} (${a.currency})` }))]} />
            <Picker label="Amounts are" value={form.basis} onChange={(basis) => set({ basis })}
              options={[{ value: "unit", label: "Per unit, for everyone" }, { value: "total", label: "One person's total" }]} />
            {form.basis === "total" && <Picker label="Person" value={owner} onChange={(o) => set({ owner: o })} options={owners.map((o) => ({ value: o, label: o }))} />}
            <Field label={form.basis === "unit" ? "Ex-dividend date" : "Last distribution date"} type="date" width="10.5rem" value={form.date} onChange={(date) => set({ date })} />
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <Field label={`Return of capital${per} (box 42)`} type="number" value={form.roc} onChange={(roc) => set({ roc })} placeholder="0.00" width="13rem" />
            <Field label={`Reinvested${per}, no new units`} type="number" value={form.reinvested} onChange={(reinvested) => set({ reinvested })} placeholder="0.00" width="13rem" />
            <Picker label="Currency" value={form.currency} onChange={(currency) => set({ currency })} options={[{ value: "CAD", label: "CAD" }, { value: "USD", label: "USD" }]} />
            <Field label="Source reference" value={form.evidence} onChange={(evidence) => set({ evidence })} placeholder="Original slip or issuer breakdown" width="18rem" />
            <Button disabled={busy} onClick={() => void add()}>Add</Button>
          </div>
          {status && <p role="alert" className="text-destructive text-sm">{status}</p>}
          <ul className="text-muted-foreground list-disc space-y-1 text-xs" style={{ paddingLeft: "1.1rem" }}>
            <li>Per unit is the most exact: use the fund company's yearly tax breakdown and add each distribution on its own date.</li>
            <li>For one person's total, use the fund's last distribution date in the year on which they still held it.</li>
            <li>Some brokers, Wealthsimple among them, already export these as "adjusted cost base entry only" rows. Don't enter those again.</li>
            <li>A slip from a broker can cover several funds. Enter only this fund's part.</li>
            <li>If box 42 is negative or in brackets, enter it as negative. It then adds to your cost, so do not enter the same amount as reinvested too.</li>
            <li>Leave out dividends reinvested into new units (DRIP). Those purchases already count.</li>
          </ul>
        </CardContent>
      </Card>

      {notes.length > 0 && (
        <Card><CardContent className="space-y-2 p-4 text-sm">{notes.map((w) => <p key={w.text} className="text-destructive">{hidden?"Financial details are hidden. Show amounts to read this check.":w.text}</p>)}</CardContent></Card>
      )}
      {slips.length === 0 ? (
        <Card><CardContent className="text-muted-foreground p-6 text-sm">No entries yet.</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="divide-y p-0">
            {slips.map((s) => (
              <div key={s.id} className="flex items-start justify-between gap-4 p-4 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{s.symbol} <span className="text-muted-foreground font-normal">{s.date}</span></p>
                  <p className="text-muted-foreground text-xs">
                    {[
                      Number(s.roc) ? `Return of capital ${show(s.roc, s, hidden)}` : "",
                      Number(s.reinvested) ? `Reinvested ${show(s.reinvested, s, hidden)}` : "",
                      s.basis === "unit" ? "per unit, everyone" : `total for ${s.owner}`,
                    ].filter(Boolean).join(" · ")}
                  </p>
                  {s.evidence && <p className="text-muted-foreground text-xs">{hidden?"Source reference hidden":s.evidence}</p>}
                </div>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void store(config.slips.filter((x) => x.id !== s.id))}>Remove</Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

const show = (amount: string, slip: Slip, hidden: boolean) => `${hidden && slip.basis === "total" ? "•••" : amount} ${slip.currency}`;
