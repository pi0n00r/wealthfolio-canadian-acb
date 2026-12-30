import { useBalancePrivacy } from "./privacy";
import { useQuery } from "@tanstack/react-query";
import type { AddonContext } from "@wealthfolio/addon-sdk";
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, Skeleton } from "@wealthfolio/ui";
import Decimal from "decimal.js";
import { useMemo, useState } from "react";
import { type Loaded, loadQuotes } from "../data";
import { type Candidate, type Outcome, type Quotes, candidates, safeToBuyBack, similarKeys, trySale, waiting } from "../engine/presale";
import type { EngineInput, EngineResult } from "../engine/types";
import { count, money } from "./format";

const NONE: Quotes = new Map();
const LABEL = {
  clear: { text: "Clear today", variant: "secondary" },
  similar: { text: "Similar fund bought", variant: "outline" },
  "all-or-wait": { text: "Part sale at risk", variant: "outline" },
  risk: { text: "At risk", variant: "destructive" },
} as const;

export function PresaleTab({ ctx, data, input, result }: { ctx: AddonContext; data: Loaded; input: EngineInput; result: EngineResult }) {
  const { isBalanceHidden: hidden } = useBalancePrivacy();
  const quotes = useQuery({
    queryKey: ["canadian-acb", "quotes", data.today], queryFn: () => loadQuotes(ctx.api, data), staleTime: 60_000, retry: false,
  });
  const prices = quotes.data ?? NONE;
  const found = useMemo(() => (quotes.isPending ? null : candidates(input, result, prices)), [input, result, prices, quotes.isPending]);
  if (!found) return <Skeleton className="h-40 w-full" />;

  const owners = [...new Set(found.list.map((c) => c.position.owner))];
  const open = waiting(result, input.today);
  const symbolOf = new Map(data.assets.map((a) => [a.id, a.symbol]));
  const alike = (key: string) => [...similarKeys(input, key)].map((k) => symbolOf.get(k) ?? k).join(", ");
  return (
    <div className="space-y-6">
      <p className="text-muted-foreground text-sm">
        Taxable holdings worth less than their cost, and whether the 30-day rule would deny the loss if you sold today.
        It only knows the transactions recorded in Wealthfolio, so import recent ones first.
      </p>
      {quotes.error && (
        <Alert>
          <AlertTitle>No prices</AlertTitle>
          <AlertDescription>
            <p>Wealthfolio did not share your holdings' prices ({quotes.error.message}). Only holdings bought in the last 30 days are listed, without amounts. If you updated this add-on, check its permissions under Settings &gt; Add-ons.</p>
            <Button variant="outline" size="sm" onClick={() => void quotes.refetch()}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}
      {open.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Already sold: do not buy back yet</h2>
          <Card>
            <CardContent className="divide-y p-0">
              {open.map((d) => (
                <p key={d.id} className="p-4 text-sm">
                  <span className="font-medium">{d.symbol}</span>, sold at a loss on {d.date} by {d.owner}. Buying it again in any
                  household account before <span className="font-medium">{safeToBuyBack(d.date)}</span> could deny the loss.
                  {alike(d.key) && ` The same may go for funds on the same index: ${alike(d.key)}.`}
                </p>
              ))}
            </CardContent>
          </Card>
        </section>
      )}
      {found.list.length > 0 && (
        <p className="text-sm">
          If you sell any of these at a loss today, nobody in the household should buy it back before{" "}
          <span className="font-medium">{safeToBuyBack(input.today)}</span>. That includes automatic purchases and reinvested dividends.
          To be safe, treat a fund on the same index the same way.
        </p>
      )}
      {owners.map((owner) => (
        <section key={owner} className="space-y-2">
          <h2 className="text-sm font-semibold">{owner}</h2>
          <Card>
            <CardContent className="divide-y p-0">
              {found.list.filter((c) => c.position.owner === owner).map((c) => (
                <Item key={c.position.key} c={c} input={input} result={result} quotes={prices} hidden={hidden} symbolOf={symbolOf} />
              ))}
            </CardContent>
          </Card>
        </section>
      ))}
      {found.list.length === 0 && !quotes.error && (
        <Card><CardContent className="text-muted-foreground p-6 text-sm">{found.unpriced > 0 ? "No priced taxable holding is below cost. Some holdings could not be checked because prices are missing." : "No taxable holding is below its cost."}</CardContent></Card>
      )}
      <p className="text-muted-foreground text-xs">
        {[
          found.gains > 0 && `${found.gains} holding${found.gains > 1 ? "s" : ""} at or above cost not shown.`,
          found.unpriced > 0 && !quotes.error && `${found.unpriced} without a price not checked.`,
          "Amounts are in CAD at the latest price and exchange rate, before commission. Dates include a few extra days because the CRA counts from settlement. This shows the tax effect only, not whether to sell.",
        ].filter(Boolean).join(" ")}
      </p>
    </div>
  );
}

function Item({ c, input, result, quotes, hidden, symbolOf }: {
  c: Candidate; input: EngineInput; result: EngineResult; quotes: Quotes; hidden: boolean; symbolOf: Map<string, string>;
}) {
  const { position: p, all } = c;
  const [text, setText] = useState("");
  const typed = /^\d*\.?\d+$|^\d+\.$/.test(text.trim()) ? new Decimal(text.trim()) : null;
  const tooMany = typed?.gt(p.units) ?? false;
  const some = useMemo(
    () => (typed && typed.gt(0) && !typed.gt(p.units) ? trySale(input, result.held, p.owner, p.key, typed, quotes) : null),
    // `text` stands for `typed`, which is a new object on every render.
    [text, input, result, quotes, p],
  );
  const label = LABEL[c.outlook];
  return (
    <div className="space-y-3 p-4 text-sm">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-medium">
            {p.symbols.join(" / ")} <Badge variant={label.variant}>{label.text}</Badge>{" "}
            {p.incomplete && <Badge variant="destructive">Incomplete</Badge>}
          </p>
          <p className="text-muted-foreground truncate text-xs">{p.name}</p>
        </div>
        <div className="shrink-0 text-right tabular-nums">
          <p className="font-medium">{all ? money(all.gainBeforeRules, hidden) : "No price"}</p>
          <p className="text-muted-foreground text-xs">{count(p.units, hidden)} units</p>
        </div>
      </div>

      <ul className="list-disc space-y-1" style={{ paddingLeft: "1.1rem" }}>
        {(c.outlook === "clear" || c.outlook === "similar") && <li>Nobody in the household bought it in the last 30 days.</li>}
        {c.similar.recent.map((r, i) => (
          <li key={`similar-${i}`}>
            {symbolOf.get(r.assetId)} follows the same index and was bought on {r.date} in {r.accountName}. The CRA may treat the two as
            identical and deny the loss. The amounts here do not include that.
          </li>
        ))}
        {c.similar.held.length > 0 && (
          <li>Same index, also held: {[...new Set(c.similar.held.map((h) => `${symbolOf.get(h.assetId)} (${h.accountName})`))].join(", ")}.</li>
        )}
        {c.recent.map((r, i) => (
          <li key={i}>Bought {count(r.units, hidden)} on {r.date} in {r.accountName}{r.owner !== p.owner && ` by ${r.owner}`}.</li>
        ))}
        {all && c.outlook !== "clear" && c.outlook !== "similar" && <li>Selling all of it: <Result o={all} hidden={hidden} /></li>}
        {c.outlook === "all-or-wait" && <li>Selling only part of it now can deny some of the loss.</li>}
        {c.safeToSell && <li>Any amount is clear from <span className="font-medium">{c.safeToSell}</span>, if nobody buys more before then.</li>}
        {c.elsewhere.length > 0 && <li>Also held in {[...new Set(c.elsewhere.map((h) => h.accountName))].join(", ")}.</li>}
        {c.habits.map((h) => <li key={h.accountName}>{h.accountName} bought it {h.times} times in the last 90 days, so it may buy again.</li>)}
        {all?.changed.map(({ sale, before, after }) => (
          <li key={sale.id}>
            Selling all of it would also change your {sale.date} sale: its denied loss goes from {money(before, hidden)} to {money(after, hidden)}.
          </li>
        ))}
      </ul>

      {all && (
        <div className="space-y-1">
          <label className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">Try selling</span>
            <input
              className="border-input bg-background text-foreground h-10 w-32 rounded-md border px-3 tabular-nums"
              inputMode="decimal" placeholder={hidden ? "units" : count(p.units, false)} value={text}
              onChange={(e) => setText(e.target.value)} aria-label={`Units of ${p.symbols.join(" / ")} to try selling`}
            />
            <span className="text-muted-foreground">units</span>
          </label>
          {tooMany && <p className="text-destructive">That is more than the taxable accounts hold.</p>}
          {some && (
            <p>
              {some.gainBeforeRules.isNegative() ? "Loss" : "Gain"} of {money(some.gainBeforeRules.abs(), hidden)}: <Result o={some} hidden={hidden} />
              {some.changed.map(({ sale, before, after }) => (
                ` It would also change the denied loss on the ${sale.date} sale from ${money(before, hidden)} to ${money(after, hidden)}.`
              ))}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Result({ o, hidden }: { o: Outcome; hidden: boolean }) {
  if (o.denied.lt("0.005")) return <>nothing denied.</>;
  const later = o.denied.minus(o.lost);
  return (
    <>
      <span className="text-destructive font-medium">{money(o.denied, hidden)} denied</span> ({o.fraction.times(100).toFixed(0)}%).
      {later.gte("0.005") && ` ${money(later, hidden)} is added to the cost of the shares bought.`}
      {o.lost.gte("0.005") && ` ${money(o.lost, hidden)} is gone for good, because a registered account bought them.`}
    </>
  );
}
