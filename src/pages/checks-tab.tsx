import { useBalancePrivacy } from "./privacy";
import { Badge, Card, CardContent } from "@wealthfolio/ui";
import type { Warning, WarningLevel } from "../engine/types";

const LABEL: Record<WarningLevel, { text: string; variant: "destructive" | "secondary" | "outline" }> = {
  error: { text: "Fix", variant: "destructive" },
  review: { text: "Review", variant: "secondary" },
  info: { text: "Note", variant: "outline" },
};

export function ChecksTab({ warnings }: { warnings: Warning[] }) {
  const {isBalanceHidden:hidden}=useBalancePrivacy();
  if (!warnings.length) {
    return <Card><CardContent className="text-muted-foreground p-6 text-sm">Nothing to check. Every purchase, sale and rate needed was found.</CardContent></Card>;
  }
  return (
    <Card>
      <CardContent className="divide-y p-0">
        {warnings.map((w) => (
          <div key={w.text} className="flex items-start gap-3 p-4 text-sm">
            <Badge variant={LABEL[w.level].variant}>{LABEL[w.level].text}</Badge>
            <p className="min-w-0">{hidden ? "Financial details are hidden. Show amounts to read this check." : w.text}</p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
