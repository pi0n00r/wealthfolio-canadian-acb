import Decimal from "decimal.js";

const cad = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });
const units = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 4 });

/** Amounts follow Wealthfolio's "hide balances" switch. */
export const money = (value: Decimal, hidden: boolean) =>
  hidden ? "•••" : cad.format(value.toDecimalPlaces(2).toNumber() || 0);
export const count = (value: Decimal, hidden: boolean) => (hidden ? "•••" : units.format(value.toNumber()));
export const tone = (value: Decimal) => (value.isNegative() && !value.isZero() ? "text-destructive" : "text-success");

export function Picker<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <select
        className="border-input bg-background text-foreground h-10 rounded-md border px-3 text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

export function Field({ label, value, onChange, type = "text", placeholder, width = "9rem" }: {
  label: string; value: string; onChange: (value: string) => void; type?: "text" | "date" | "number"; placeholder?: string; width?: string;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <input
        className="border-input bg-background text-foreground h-10 rounded-md border px-3 text-sm tabular-nums"
        style={{ width, maxWidth: "100%" }} type={type === "date" ? "date" : "text"} inputMode={type === "number" ? "decimal" : undefined}
        placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** A typed amount as plain digits, "" when left empty, or null when it is not a number. */
export function amountOf(text: string): string | null {
  const clean = text.replace(/[$,\s]/g, "").replace(/^\((.+)\)$/, "-$1");
  if (clean === "") return "";
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(clean)) return null;
  // Keep ordinary typed precision while normalizing .5 and 1. for stored settings.
  return /^-?\d+(\.\d+)?$/.test(clean) ? clean : new Decimal(clean).toFixed();
}
export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
