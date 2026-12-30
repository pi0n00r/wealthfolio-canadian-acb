import { useBalancePrivacy } from "./privacy";
import { Badge, Button, Card, CardContent } from "@wealthfolio/ui";
import { useMemo, useState } from "react";
import { type Config, residenceOf } from "../config";
import type { Loaded } from "../data";
import { t1135 } from "../engine/t1135";
import type { EngineInput, EngineResult } from "../engine/types";
import { amountOf, Field, money, newId, Picker } from "./format";

const COUNTRIES: [string, string][] = [
  ["USA", "United States"], ["GBR", "United Kingdom"], ["AUS", "Australia"], ["BMU", "Bermuda"], ["BRA", "Brazil"], ["CYM", "Cayman Islands"],
  ["CHN", "China"], ["DNK", "Denmark"], ["FRA", "France"], ["DEU", "Germany"], ["HKG", "Hong Kong"], ["IND", "India"], ["IRL", "Ireland"],
  ["ISR", "Israel"], ["ITA", "Italy"], ["JPN", "Japan"], ["LUX", "Luxembourg"], ["MEX", "Mexico"], ["NLD", "Netherlands"], ["PHL", "Philippines"],
  ["SGP", "Singapore"], ["KOR", "South Korea"], ["ESP", "Spain"], ["SWE", "Sweden"], ["CHE", "Switzerland"], ["TWN", "Taiwan"], ["OTH", "Other"],
];
const nameOf = (code: string) => COUNTRIES.find(([c]) => c === code)?.[1] ?? code;
const EMPTY = { description: "", country: "USA", maxCost: "", income: "", gain: "" };

export function T1135Tab({ data, input, result, config, onSave, onChecks }: {
  data: Loaded; input: EngineInput; result: EngineResult; config: Config; onSave: (config: Config) => Promise<void>; onChecks: () => void;
}) {
  const { isBalanceHidden: hidden } = useBalancePrivacy();
  const owners = [...new Set(input.accounts.filter((a) => a.treatment === "taxable").map((a) => a.owner))].sort();
  const thisYear = Number(data.today.slice(0, 4));
  const years = [...new Set([...Array.from({length:thisYear-1900+1},(_,i)=>thisYear-i),...config.foreign.map(e=>e.year)])].sort((a,b)=>b-a);
  const [year, setYear] = useState(String(thisYear));
  const [chosen, setOwner] = useState("");
  const [form, setForm] = useState(EMPTY);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const owner = owners.includes(chosen) ? chosen : (owners[0] ?? "");
  const residence = (key: string) => residenceOf(key, data.assets, config);
  const report = useMemo(
    () => t1135(input, result, (key) => residenceOf(key, data.assets, config).code, config.foreign, owner, Number(year)),
    [input, result, data.assets, config, owner, year],
  );
  const guesses = report.holdings.filter((h) => !residence(h.key).confirmed);
  /** Securities taken as Canadian on a guess, so a wrong one can be caught. */
  const domestic = useMemo(() => {
    const keys = new Set(result.costs.filter((c) => c.owner === owner && c.date.slice(0, 4) <= year).map((c) => c.key));
    return [...keys].filter((k) => residenceOf(k, data.assets, config).code === "CAN")
      .map((k) => ({ key: k, symbol: data.assets.find((a) => a.id === k)?.symbol ?? k })).sort((a, b) => a.symbol.localeCompare(b.symbol));
  }, [result, data.assets, config, owner, year]);

  const store = async (next: Partial<Config>) => {
    setBusy(true);
    try {
      await onSave({ ...config, ...next });
      setStatus("");
      return true;
    } catch (error) {
      setStatus(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const setCountry = (key: string, code: string) => {
    if (code) void store({ residence: { ...config.residence, [key]: code } });
  };
  const add = async () => {
    const [maxCost, income, gain] = [form.maxCost, form.income, form.gain].map(amountOf);
    if (!form.description.trim()) return setStatus("Say what the property is.");
    if (maxCost == null || income == null || gain == null) return setStatus("Enter amounts as numbers.");
    if (!(Number(maxCost) > 0)) return setStatus("Enter the highest cost or balance in the year.");
    const extra = { id: newId(), owner, year: Number(year), description: form.description.trim(), country: form.country, maxCost, income, gain };
    if (await store({ foreign: [...config.foreign, extra] })) setForm(EMPTY);
  };

  const open = report.incomplete || report.unknown.length > 0 || guesses.length > 0 || domestic.some(h=>!residence(h.key).confirmed) || report.approximate || !report.rulesQualified;
  const headline = open ? "Provisional estimate: resolve evidence, country and coverage checks before deciding the filing requirement" : {
    none: "Under CAD 100,000, based on what is recorded here",
    close: "Close to CAD 100,000, so check for anything missing",
    simplified: "Over CAD 100,000: Form T1135 is due. Part A (simplified) can be used",
    detailed: "CAD 250,000 or more: Form T1135 is due with Part B (detailed)",
  }[report.status];

  if (!owner) return <Card><CardContent className="text-muted-foreground p-6 text-sm">No taxable accounts.</CardContent></Card>;
  return (
    <div className="space-y-6">
      <p className="text-muted-foreground text-sm">
        Each person who had foreign property costing more than CAD 100,000 in total at any time in the year files Form T1135 with their return.
        Registered accounts and Canadian funds do not count, even when the fund invests abroad.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Picker label="Year" value={year} onChange={setYear}
          options={years.map(y=>({value:String(y),label:String(y)}))} />
        <Picker label="Person" value={owner} onChange={setOwner} options={owners.map((o) => ({ value: o, label: o }))} />
      </div>

      <Card>
        <CardContent className="space-y-3 p-4">
          <p className="font-medium">{headline}{!open && Number(year) === thisYear && " (so far this year)"}.</p>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Highest total cost" value={money(report.maxCost, hidden)} note={report.maxDate ? `from ${report.maxDate}` : ""} />
            <Stat label="Gross income" value={money(report.income, hidden)} />
            <Stat label="Gain or loss on sales" value={money(report.gain, hidden)} />
            <Stat label="Countries by peak cost" value={report.countries.slice(0, 3).map((c) => c.country).join(", ") || "–"} />
          </dl>
          {report.approximate && <p className="text-muted-foreground text-sm">This may be an upper bound: same-day purchases and sales need chronological evidence, and maxima for property held elsewhere may have occurred on different dates.</p>}
          {report.unknown.length > 0 && (
            <p className="text-destructive text-sm">Not counted yet, because the country is not set: {report.unknown.map((u) => u.symbols.join(" / ")).join(", ")}.</p>
          )}
          {guesses.length > 0 && <p className="text-sm">{guesses.length} countr{guesses.length > 1 ? "ies are guesses" : "y is a guess"}, so check below.</p>}
          {report.incomplete && (
            <p className="text-destructive text-sm">Some purchases or rates are missing, so these totals are not reliable.
              <Button variant="link" size="sm" onClick={onChecks}>See checks</Button></p>
          )}
          <p className="text-muted-foreground text-xs">
            This is a preparation view, not a completed T1135. Country rankings use recorded peaks; verify the CRA month-end country ranking separately. Undated external maxima are an upper-bound estimate, not a simultaneous balance. Thresholds are verified only for 2015–2026; later years require a current-rule check.
            This can only see what is in Wealthfolio and what you add below. It misses bank accounts abroad, employer shares held elsewhere, crypto
            held abroad, foreign rental property and loans to non-residents. Canadian shares kept with a foreign broker count too.
          </p>
        </CardContent>
      </Card>
      {status && <p role="alert" className="text-destructive text-sm">{status}</p>}

      {(report.holdings.length > 0 || report.unknown.length > 0) && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Foreign holdings in taxable accounts</h2>
          <Card>
            <CardContent className="divide-y p-0">
              {report.unknown.map((u) => (
                <Row key={u.key} symbols={u.symbols} name={u.name} code="" guess={false} busy={busy} onCountry={(c) => setCountry(u.key, c)} />
              ))}
              {report.holdings.map((h) => (
                <Row key={h.key} symbols={h.symbols} name={h.name} code={h.country} guess={!residence(h.key).confirmed} busy={busy} onCountry={(c) => setCountry(h.key, c)}
                  figures={`Highest cost ${money(h.maxCost, hidden)} · income ${money(h.income, hidden)} · gain ${money(h.gain, hidden)}`} />
              ))}
            </CardContent>
          </Card>
          {guesses.length > 0 && (
            <Button variant="outline" size="sm" disabled={busy}
              onClick={() => void store({ residence: { ...config.residence, ...Object.fromEntries(guesses.map((h) => [h.key, h.country])) } })}>
              The guesses are right
            </Button>
          )}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Foreign property held elsewhere</h2>
        <p className="text-muted-foreground text-sm">In CAD, for {owner} in {year}. Each is counted at its highest cost for the whole year, so the total can be a little high.</p>
        <Card>
          <CardContent className="divide-y p-0">
            {report.extras.map((e) => (
              <div key={e.id} className="flex items-start justify-between gap-4 p-4 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{e.description}</p>
                  <p className="text-muted-foreground text-xs">{nameOf(e.country)}{!hidden && ` · highest cost ${e.maxCost} · income ${e.income || 0} · gain ${e.gain || 0}`}</p>
                </div>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void store({ foreign: config.foreign.filter((x) => x.id !== e.id) })}>Remove</Button>
              </div>
            ))}
            <div className="flex flex-wrap items-end gap-3 p-4">
              <Field label="What is it?" value={form.description} onChange={(description) => setForm({ ...form, description })} placeholder="Savings account" width="12rem" />
              <Picker label="Country" value={form.country} onChange={(country) => setForm({ ...form, country })} options={COUNTRIES.map(([value, label]) => ({ value, label }))} />
              <Field label="Highest cost or balance" type="number" value={form.maxCost} onChange={(maxCost) => setForm({ ...form, maxCost })} />
              <Field label="Gross income" type="number" value={form.income} onChange={(income) => setForm({ ...form, income })} />
              <Field label="Gain or loss" type="number" value={form.gain} onChange={(gain) => setForm({ ...form, gain })} />
              <Button disabled={busy} onClick={() => void add()}>Add</Button>
            </div>
          </CardContent>
        </Card>
      </section>

      {domestic.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Counted as Canadian</h2>
          <p className="text-muted-foreground text-sm">{domestic.map((d) => d.symbol).join(", ")}</p>
          <div className="flex gap-3">
            <Button disabled={busy || domestic.every(d=>residence(d.key).confirmed)} onClick={()=>void store({residence:{...config.residence,...Object.fromEntries(domestic.map(d=>[d.key,"CAN"]))}})}>Confirm these are Canadian</Button>
            <Picker label="One of these is foreign" value="" onChange={(key) => { if (key) setCountry(key, "USA"); }}
              options={[{ value: "", label: "Choose to move it up" }, ...domestic.map((d) => ({ value: d.key, label: d.symbol }))]} />
          </div>
        </section>
      )}
      <p className="text-muted-foreground text-xs">
        Cost uses the exchange rate on each purchase day and is measured after each recorded event; uncertain same-day order remains provisional. Income is before foreign tax was withheld. Part B also
        asks for market values, which this add-on does not work out.
      </p>
    </div>
  );
}

const Stat = ({ label, value, note }: { label: string; value: string; note?: string }) => (
  <div><dt className="text-muted-foreground text-xs">{label}</dt><dd className="text-lg font-semibold tabular-nums">{value}</dd>{note && <dd className="text-muted-foreground text-xs">{note}</dd>}</div>
);

function Row({ symbols, name, code, guess, busy, figures, onCountry }: {
  symbols: string[]; name: string; code: string; guess: boolean; busy: boolean; figures?: string; onCountry: (code: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 p-4 text-sm">
      <div className="min-w-0">
        <p className="font-medium">{symbols.join(" / ")} {guess && <Badge variant="outline">Guess</Badge>}{!code && <Badge variant="destructive">Country?</Badge>}</p>
        <p className="text-muted-foreground text-xs">{name}</p>
        {figures && <p className="text-muted-foreground text-xs tabular-nums">{figures}</p>}
      </div>
      <fieldset disabled={busy}>
        <Picker label="Resident in" value={code} onChange={onCountry}
          options={[...(code ? [] : [{ value: "", label: "Choose" }]), { value: "CAN", label: "Canada" }, ...COUNTRIES.map(([value, label]) => ({ value, label }))]} />
      </fieldset>
    </div>
  );
}
