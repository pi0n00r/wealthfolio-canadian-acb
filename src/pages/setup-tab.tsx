import type { Account } from "@wealthfolio/addon-sdk";
import { Button, Card, CardContent, Checkbox, Input } from "@wealthfolio/ui";
import { useEffect, useState } from "react";
import { type AssetInfo, type Config, groupId, resolveAccounts, suggestGroups } from "../config";
import { findIndexGroups } from "../engine/index-funds";
import type { Treatment } from "../engine/types";
import { Picker } from "./format";

const TREATMENTS: { value: Treatment; label: string }[] = [
  { value: "taxable", label: "Taxable" },
  { value: "registered", label: "Registered (TFSA, RRSP, RESP…)" },
  { value: "ignore", label: "Leave out" },
];

export function SetupTab({ accounts, assets, config, onSave }: {
  accounts: Account[]; assets: AssetInfo[]; config: Config; onSave: (config: Config) => Promise<void>;
}) {
  const [settings, setSettings] = useState(() => Object.fromEntries(resolveAccounts(accounts, config)));
  useEffect(()=>setSettings(previous=>({...Object.fromEntries(resolveAccounts(accounts,config)),...previous})),[accounts,config]);
  const [spouses, setSpouses] = useState(config.spouses);
  const [saved, setSaved] = useState(config.sameSecurity);
  // Every likely pair, including those left unticked before, so a choice can be changed.
  const suggestions = suggestGroups(assets, { ...config, dismissed: [] });
  const [accepted, setAccepted] = useState<string[]>([]);
  const found = findIndexGroups(assets);
  const [ignored, setIgnored] = useState(config.indexIgnored);
  const [pairs, setPairs] = useState(config.sameIndex);
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | string>("idle");

  const clean = (name: string) => name.trim() || "Me";
  const owners = [...new Set(Object.values(settings).filter((s) => s.treatment !== "ignore").map((s) => clean(s.owner)))].sort();
  const spouseOf = (owner: string) => spouses.find((p) => p.includes(owner))?.find((o) => o !== owner) ?? "";
  const setSpouse = (owner: string, other: string) =>
    setSpouses([...spouses.filter((p) => !p.includes(owner) && !p.includes(other)), ...(other ? [[owner, other] as [string, string]] : [])]);
  const broken = spouses.filter(([a, b]) => !owners.includes(a) || !owners.includes(b));
  const byId = new Map(assets.map((a) => [a.id, a]));
  const choices = [{ value: "", label: "Choose" }, ...[...assets].sort((a, b) => a.symbol.localeCompare(b.symbol)).map((a) => ({ value: a.id, label: `${a.symbol} (${a.currency})` }))];

  const save = async () => {
    setStatus("saving");
    const picked = suggestions.map((g) => g.map((a) => a.id));
    try {
      await onSave({
        ...config,
        confirmed: true,
        accounts: { ...config.accounts, ...Object.fromEntries(Object.entries(settings).map(([id, s]) => [id, { ...s, owner: clean(s.owner) }])) },
        spouses: spouses.filter(([a, b]) => owners.includes(a) && owners.includes(b)),
        sameSecurity: merge([...saved, ...picked.filter((ids) => accepted.includes(groupId(ids)))]),
        sameIndex: pairs,
        indexIgnored: ignored,
        dismissed: picked.map(groupId).filter((id) => !accepted.includes(id)),
      });
    } catch (error) {
      setStatus(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Who owns each account?</h2>
        <p className="text-muted-foreground text-sm">Cost base is averaged per person. Use the same name for every account a person owns.
          Archived accounts are listed, but Wealthfolio 3.14.1 omits their transactions from the activity API. Keep accounts with relevant history unarchived; otherwise the missing-history check blocks complete tax results. Leave out an archived account only after verifying it has no relevant history.</p>
        <Card>
          <CardContent className="divide-y p-0">
            {accounts.map((a) => {
              const value = settings[a.id] ?? resolveAccounts([a],config).get(a.id)!;
              const set = (change: Partial<typeof value>) => setSettings({ ...settings, [a.id]: { ...value, ...change } });
              return (
                <div key={a.id} className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 sm:items-end">
                  <p className="text-sm font-medium">{a.name}{a.isArchived && <span className="text-muted-foreground"> (archived)</span>}</p>
                  <label className="flex flex-col gap-1 text-xs">
                    <span className="text-muted-foreground">Owner</span>
                    <Input value={value.owner} disabled={value.treatment === "ignore"} onChange={(e) => set({ owner: e.target.value })} />
                  </label>
                  <Picker label="Treatment" value={value.treatment} options={TREATMENTS} onChange={(treatment) => set({ treatment })} />
                </div>
              );
            })}
          </CardContent>
        </Card>
      </section>

      {owners.length > 1 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Spouses and common-law partners</h2>
          <p className="text-muted-foreground text-sm">A purchase by your spouse can make your loss superficial.</p>
          <Card>
            <CardContent className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
              {owners.map((o) => (
                <Picker
                  key={o} label={`Spouse of ${o}`} value={spouseOf(o)} onChange={(other) => setSpouse(o, other)}
                  options={[{ value: "", label: "None" }, ...owners.filter((x) => x !== o).map((x) => ({ value: x, label: x }))]}
                />
              ))}
            </CardContent>
          </Card>
        </section>
      )}

      {(suggestions.length > 0 || saved.length > 0) && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Same security, two listings</h2>
          <p className="text-muted-foreground text-sm">
            Tick listings that are the same shares, such as DLR and DLR.U or a stock listed in both Toronto and New York.
            They then share one cost base. Hedged funds and CDRs are not the same as the stock itself.
          </p>
          <Card>
            <CardContent className="divide-y p-0">
              {saved.map((ids) => (
                <Listing key={groupId(ids)} assets={ids.map((id) => byId.get(id) ?? { id, symbol: id, name: "", currency: "" })} checked onChange={() => setSaved(saved.filter((g) => g !== ids))} />
              ))}
              {suggestions.map((group) => {
                const id = groupId(group.map((a) => a.id));
                return <Listing key={id} assets={group} checked={accepted.includes(id)} onChange={() => setAccepted(accepted.includes(id) ? accepted.filter((x) => x !== id) : [...accepted, id])} />;
              })}
            </CardContent>
          </Card>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Different funds, same index</h2>
        <p className="text-muted-foreground text-sm">
          The CRA may treat two funds that follow the same index as identical property. This is not settled, hedged versions least of all.
          Ticked groups only give a warning in "Before you sell": cost bases and past sales do not change.
        </p>
        <Card>
          <CardContent className="divide-y p-0">
            {found.map((g) => (
              <label key={g.label} className="flex items-start gap-3 p-4 text-sm">
                <Checkbox
                  checked={!ignored.includes(g.label)}
                  onCheckedChange={() => setIgnored(ignored.includes(g.label) ? ignored.filter((x) => x !== g.label) : [...ignored, g.label])}
                />
                <span>
                  <span className="font-medium">{g.ids.map((id) => byId.get(id)?.symbol ?? id).join(", ")}</span>
                  <span className="text-muted-foreground block text-xs">{g.label}</span>
                </span>
              </label>
            ))}
            {pairs.map((ids) => (
              <div key={groupId(ids)} className="flex items-center justify-between gap-3 p-4 text-sm">
                <span className="font-medium">{ids.map((id) => byId.get(id)?.symbol ?? id).join(", ")}</span>
                <Button variant="outline" size="sm" onClick={() => setPairs(pairs.filter((p) => p !== ids))}>Remove</Button>
              </div>
            ))}
            <div className="flex flex-wrap items-end gap-3 p-4">
              <Picker label="Fund" value={first} onChange={setFirst} options={choices} />
              <Picker label="Follows the same index as" value={second} onChange={setSecond} options={choices} />
              <Button
                variant="outline" disabled={!first || !second || first === second}
                onClick={() => { setPairs([...pairs, [first, second]]); setFirst(""); setSecond(""); }}
              >Add</Button>
            </div>
          </CardContent>
        </Card>
      </section>

      {broken.map(([a, b]) => (
        <p key={`${a}|${b}`} role="alert" className="text-destructive text-sm">
          {owners.includes(a) ? b : a} no longer owns an account, so the link between {a} and {b} will be removed when you save.
          If you changed a name, choose the spouse again.
        </p>
      ))}
      <div className="flex items-center gap-3">
        <Button disabled={status === "saving"} onClick={() => void save()}>Save setup</Button>
        {status !== "idle" && status !== "saving" && <p role="alert" className="text-destructive text-sm">{status}</p>}
      </div>
    </div>
  );
}

const Listing = ({ assets, checked, onChange }: { assets: AssetInfo[]; checked: boolean; onChange: () => void }) => (
  <label className="flex items-start gap-3 p-4 text-sm">
    <Checkbox checked={checked} onCheckedChange={onChange} />
    <span>
      <span className="font-medium">{assets.map((a) => `${a.symbol} (${a.currency})`).join(" = ")}</span>
      <span className="text-muted-foreground block text-xs">{[...new Set(assets.map((a) => a.name).filter(Boolean))].join(" · ")}</span>
    </span>
  </label>
);

/** Join groups that share an asset. */
function merge(groups: string[][]): string[][] {
  const out: string[][] = [];
  for (const group of groups) {
    const touching = out.filter((g) => g.some((id) => group.includes(id)));
    const joined = [...new Set([...touching.flat(), ...group])];
    for (const g of touching) out.splice(out.indexOf(g), 1);
    out.push(joined);
  }
  return out;
}
