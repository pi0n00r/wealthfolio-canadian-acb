# AC Canadian ACB candidate 0.3.0-ac.3

Based on dnswus/wealthfolio-canadian-acb v0.3.0 (88bd695), retaining its MIT licence.
Tested against the Wealthfolio 3.14.1 web server. This is a separate candidate,
not an upstream release. It reads the host transaction records and stores only
supplemental tax facts in add-on storage. No financial transaction writes are
requested by the manifest.

Additional capabilities: auditable full-precision per-owner/security history;
source-backed non-cash opening balances; explicit trade and settlement facts;
identity-bound retained evidence and duplicate exclusions; bond accrued-interest
separation; actual ACB kept apart from denied-loss and rounding adjustments;
verified settings backup/restore with interruption recovery. The tax workpaper
export is blocked while errors remain. It is a preparation file, not a direct
TurboTax import or a claim that a tax return is ready to file.

See [OPERATIONS.md](OPERATIONS.md) for installation, exceptions, backup and removal.
The upstream project description below is adapted for this candidate.

# Canadian Tax Toolkit for Wealthfolio

An add-on for [Wealthfolio](https://github.com/wealthfolio/wealthfolio) for Canadian investors. It works out adjusted cost base (ACB) the way the CRA asks for it, averaged per person over all of their taxable accounts, and helps with superficial losses, T3 slips, Schedule 3 and Form T1135. It was called "Canadian ACB" up to version 0.2.

**This is not tax advice.** Check the figures against your slips and statements before you file. This is an independent project. It is not made or endorsed by Wealthfolio.

## What it does

- **Pools cost per person.** Shares of the same security in two brokerages share one average cost. TFSA, RRSP, RESP and other registered accounts stay out of it.
- **Finds superficial losses.** It looks 30 days either way for purchases by you or your spouse, registered accounts included. It denies the whole loss or part of it, and adds the denied part to the replacement shares.
- **Checks before you sell.** For each taxable holding below its cost, it shows whether a sale today would be superficial, which purchase causes it, what selling only part would do, and the first safe dates to sell or buy back. It uses Wealthfolio's latest prices and assumes nobody buys in the next 30 days.
- **Lists each year's sales** with proceeds, cost, outlays and gain or loss in CAD, and exports them with Schedule 3's columns.
- **Applies T3 slips.** Enter return of capital (box 42) and reinvested distributions once per fund, per unit or as one person's total. Every taxable account's cost follows.
- **Adds up foreign property for Form T1135.** Per person and year: the highest total cost, gross income, gains and top countries, with a notice from CAD 90,000. You can add property held outside Wealthfolio.
- **Warns about funds on the same index.** If you or your spouse recently bought another fund that follows the same index, "Before you sell" says so.
- **Uses Bank of Canada rates** for the day of each transaction.
- **Never changes your transactions.** What you enter here is kept in the add-on's own settings.

Return of capital, reinvested (notional) distributions, DRIPs, splits, transfers and conversions recorded in Wealthfolio are included.

## Install

Qualified host: Wealthfolio web 3.14.1. Other versions and desktop hosts require a separate compatibility check.

1. Use the exact `canadian-acb-addon-0.3.0-ac.4.zip` and checksum supplied with this candidate. Do not substitute an upstream ZIP. Do not unzip it. Rebuild with `npm ci && npm test && npm run type-check && npm run bundle`.
2. In Wealthfolio open **Settings > Add-ons > Install from File** and choose the ZIP.
3. Tick `www.bankofcanada.ca` under **Network hosts** (it starts unticked; without it, Wealthfolio's own rates are used). Install, then open **Canadian Tax** in the sidebar.
4. In **Setup**, say who owns each account, whether it is taxable, who is married to whom, and which listings are the same security (for example DLR and DLR.U).

## Read this before you rely on it

- **Use full history or evidenced opening carryforwards** for anything still held or sold. Openings replace covered history for tax only, without generating cash. Recent acquisition history is still required for superficial-loss analysis. The **Checks** tab lists missing purchases, prices and rates it can see. It cannot see an account you never added, and Wealthfolio hides the transactions of archived accounts from add-ons, so unarchive any that held shares.
- **Dates.** Tax calculations use source-confirmed settlement dates where supplied. Otherwise recorded dates remain explicitly provisional and block tax export. A recorded date is not labelled a confirmed trade date unless its convention or individual evidence establishes it. Carry both actual dates when known.
- **Partial superficial losses** use the CRA's formula: the least of units sold, units acquired in the 61 days and units still held at the end, divided by units sold. When several people or accounts bought, the denied loss is shared by units held at the end. That sharing is one defensible reading, not a published rule. Sales of one security on one day count as a single sale. If the buyer kept none and only someone else still holds shares, the loss is denied, left out of every cost base and flagged.
- **Tax workpaper file.** Original ACB, gross proceeds, fees, raw gain, denied loss, reportable gain and the cent-rounding bridge stay separate. The exporter never reduces actual ACB to make a tax-software arithmetic field fit. Review current tax software field semantics before manual entry.
- **Affiliated persons** means you, your spouse and both your registered accounts. Corporations, partnerships and trusts are not handled.
- **T3 slips.** Return of capital (box 42) and reinvested distributions count once you enter them under **T3 slips** or record them in Wealthfolio. Don't do both: some brokers, Wealthsimple among them, already export them. The add-on warns when Wealthfolio has one for the same fund around the same year, early the next year included. Per-unit amounts on each distribution's own date are the most exact. A year-end total does not correct a sale made earlier that year.
- **Form T1135.** It only knows what is in Wealthfolio and what you add, so it can't tell you that you don't have to file. Where each company or fund is resident starts as a guess that you confirm. Cost is measured after each recorded event, including intraday peaks. Uncertain same-day ordering and midyear opening coverage remain provisional. Part B's market values are not worked out.
- **Funds on the same index.** Whether the CRA treats them as identical property is not settled, so this is only a warning. Cost bases and past sales don't change. The index is read from the fund's name; add or untick groups in **Setup**.
- **Transfers** to a registered account or to someone other than your spouse count as sales at market value. These are flagged, not calculated.
- **Not supported:** options, short sales, denying losses across different funds, capital gains reserves, foreign tax credits, Quebec's TP forms, and the capital gains or attribution rules for children.
- **Before 2017** the Bank of Canada's noon rate is used for USD, back to May 2007. Where the Bank has no rate, Wealthfolio's is used and the row says so.

## Privacy

Everything is worked out inside Wealthfolio. The only thing sent out is a request to the Bank of Canada for a currency's rates from a start date. Setup is saved in Wealthfolio's add-on storage.

## Development

```bash
npm ci
npm test
npm run type-check
npm run bundle
```

The rules are in `src/engine`, which has no Wealthfolio or React code in it. All test data is made up; please never put real transactions in an issue or a test.

`tests/compare.test.ts` checks the results against the published examples of [tsiemens/acb](https://github.com/tsiemens/acb), an independent command-line ACB calculator.

## Licence

MIT

Display privacy: the add-on opens with amounts hidden and has its own Show amounts / Hide amounts control. Wealthfolio 3.14.1 does not bridge its host privacy preference into the isolated add-on frame. The control persists across add-on tabs for the current visit and resets to hidden on entry/reload. It masks displayed figures, generated notes and stored evidence fields; exported files still contain full values. No core patch or new storage key is required.
