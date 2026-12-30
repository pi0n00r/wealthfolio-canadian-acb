import { useBalancePrivacy } from "./privacy";
import { Badge, Card, CardContent } from "@wealthfolio/ui";
import type { Position } from "../engine/types";
import { count, money } from "./format";

export function PositionsTab({ positions }: { positions: Position[] }) {
  const { isBalanceHidden: hidden } = useBalancePrivacy();
  const owners = [...new Set(positions.map((p) => p.owner))];
  if (!owners.length) {
    return <Card><CardContent className="text-muted-foreground p-6 text-sm">No holdings in taxable accounts.</CardContent></Card>;
  }
  return (
    <div className="space-y-6">
      <p className="text-muted-foreground text-sm">Adjusted cost base today, pooled over each person's taxable accounts.</p>
      {owners.map((owner) => (
        <section key={owner} className="space-y-2">
          <h2 className="text-sm font-semibold">{owner}</h2>
          <Card>
            <CardContent className="divide-y p-0">
              {positions.filter((p) => p.owner === owner).map((p) => (
                <div key={p.key} className="flex items-start justify-between gap-4 p-4">
                  <div className="min-w-0">
                    <p className="font-medium">{p.symbols.join(" / ")} {p.incomplete && <Badge variant="destructive">Incomplete</Badge>}</p>
                    <p className="text-muted-foreground truncate text-xs">{p.name}</p>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <p className="font-medium">{money(p.acb, hidden)}</p>
                    <p className="text-muted-foreground text-xs">{count(p.units, hidden)} × {money(p.acb.div(p.units), hidden)}</p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </section>
      ))}
    </div>
  );
}
