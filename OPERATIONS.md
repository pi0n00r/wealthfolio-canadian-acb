# Install and use the AC Canadian ACB candidate

## Scope and prerequisites

Use Wealthfolio web 3.14.1 with administrator access to Settings / Add-ons. The
candidate is tested on its official Linux amd64 server, with Chromium and a
copy of the database. It neither upgrades Wealthfolio nor imports transactions.
Use the existing host database as the sole transaction record. Ownership,
identical-security mappings, opening tax balances and evidence are supplemental
settings; they do not form a second cash ledger.

The build uses Node 24 and Python 3 on Debian 13 amd64. From a clean machine,
install Git, Python 3 and Node 24/npm, obtain the exact source archive and its
per-file manifest, verify every checksum, then run:

    npm ci
    npm test
    npm run type-check
    npm run bundle

The lockfile pins dependencies. The ZIP is written to dist/. Packaging fixes
ZIP member timestamps and modes. It contains the bundle, manifest and MIT
notice; it must not contain private evidence or actual financial transactions.
The source commit and package checksum are supplied in the release receipt.

If the host must also be rebuilt, install the official Wealthfolio 3.14.1 server
for the replacement platform before installing this add-on. Follow the pinned
upstream self-host guide and use a persistent data directory, a private bind or
authenticated ingress, and a new independently retained login credential. The
candidate does not require extra services, subscriptions, scheduled tasks,
provider credentials or database migrations. Installing the program does not
recover lost financial data. Independently retained official database backups,
original statements and exported add-on settings are needed for that recovery.
Without them, history must be reconstructed from original sources, not guessed.

## Install

1. Verify the candidate version and ZIP checksum against the release receipt.
2. In Wealthfolio create a database backup and download it to independent custody.
   If this add-on is already installed, also export its settings from Evidence.
3. Open Settings / Add-ons / Install from File and select the intact ZIP.
4. Review the read-only transaction permissions. Its sole optional network host is
   www.bankofcanada.ca for public currency/date queries. No portfolio data is sent.
5. Open Canadian Tax. Restore the prepared private settings once, or confirm account owners
   and tax treatment in Setup. Keep registered accounts visible for loss rules.
6. Confirm the counts, known dispositions and current positions against the
   private reconciliation receipt before relying on the view. Inspect Checks.

Never import the existing trades again to initialize this add-on. If its ID
already exists, the ZIP updates that add-on; do not rename the ID to create a
second copy. This candidate has not been authorized for live installation by
its protected trial alone.

## Source facts and exceptions

Openings are end-of-day units and total CAD tax basis, with a source link. Every
account in one owner's security pool must use the same opening cutoff. Covered
host buys that merely represent opening seeds must be marked explicitly as such;
they do not count as replacement acquisitions. Actual acquisitions before the
opening remain relevant to the 61-day loss window. Confirm complete coverage
only from the underlying history, not from the balance alone.

Enter source-confirmed trade and settlement dates separately. Unknown dates
stay unknown. A stored fact is attached to the exact host transaction identity;
a later change invalidates it and requires rechecking. A duplicate exclusion
requires evidence and a retained transaction in the same account/security.
Do not exclude a trade because its amount resembles another trade.

For bonds, enter only accrued interest included in that transaction's amount.
Enter zero if interest is already recorded separately. Do not subtract it a
second time, add embedded dealer remuneration twice, or treat principal as income.
A verified purchase CAD tax-cost override changes tax basis only, never cash.

Use the unresolved-source field for corporate-action/slip questions. Error
checks block Tax workpaper CSV. Details and history are provisional working
files. Actual ACB remains distinct from superficial-loss denial and the exported
rounding bridge. Preserve this distinction in T5008/TurboTax preparation.
No forecast is an executed trade, and no opening carryforward is a cash receipt.

### Archived accounts in 3.14.1

The host returns archived account names but omits archived transactions even
when an account is explicitly requested. This was demonstrated with one synthetic
trade in an archived account in an isolated copy, then removed. Keep accounts
with relevant transaction history unarchived for this host version; otherwise
missing-history checks block complete results. Leave an archived account out
only with independent evidence of no relevant history. This is not qualification for arbitrary hidden archived histories.
A host fix is required when relevant history cannot be recovered through
the supported activity API.

### Unsupported or unqualified cases

Options, shorts, attribution through corporations/trusts, and missing affiliated
holdings are outside the engine's supported scope. Registered replacement losses
and allocations between several replacement holders require source review.
Open 30-day windows are not settled filing results. All amounts remain provisional
until source dates, corporate actions, FX and issued slips are reconciled.

## Backup, restore, update and remove

Export settings from Evidence before replacing a configuration. The JSON includes
private account IDs and evidence; retain it privately with the database backup.
Restore validates the schema and writes a pre-change journal, then reads both
settings back. If a save is interrupted, refresh the page if needed to reach the
error screen, then use Restore previous add-on settings; it restores the verified
prior pair. A damaged settings document can instead be replaced using the complete
backup importer on that screen; the original damaged bytes are retained in its
journal. Missing tax-facts documents are rejected. Stale forms must be reloaded
before reapplying their edit. Do not manually clear the
pending marker and accept a mixed configuration.

To update, repeat the backup, checksum and ZIP installation steps. Verify saved
owners and opening counts after reload, followed by one known sale and position.
The live transaction/cash totals must remain unchanged. Quote updates can change
market values; they must not change activities or tax cost facts.

To stop using it, first export settings, then disable the add-on in Settings.
To remove it, uninstall that same ID. Treat its private storage as removable;
retain the exported settings if restoration is desired. Reinstall the exact
verified ZIP, restore settings and repeat the source readback. No reversal trades,
withdrawals or deposits are required. Restore the whole host database only for
actual host-data loss: restoring an older database also reverses later legitimate
bookkeeping and is not the normal add-on rollback procedure.

## Routine operation

Enter a new trade once through the existing Wealthfolio convention. Open Canadian Tax and
resolve only its new source/date exceptions. Do not force broker cost, workbook
cost and tax ACB to agree when a documented source error explains a difference.
Use source-linked private workpapers for unresolved facts and their owner. The
open page refreshes investment data every 60 seconds and on focus; this can request
Bank of Canada rates for the required currencies and tax dates. It creates no
background schedule, correspondence, tax filing or payment action.

## Upstream 0.3.0 integration

This candidate combines upstream commit 88bd695 (T3, T1135 and same-index
screening) with the audited history and source-fact changes. Existing settings
migrate in place: the add-on ID, owner mappings and transaction facts are retained,
while new fields default to empty. Export settings before updating.

T3 entries are supplemental tax adjustments, never host cash transactions.
Retain the original slip or issuer reference and the effective distribution date.
Positive box 42 reduces ACB; negative box 42 increases it. Enter reinvested
distributions only when they are not already recorded in the host. Duplicate,
late total, missing-source and trade/settlement entitlement checks block the tax
workpaper export. A future-dated adjustment is excluded at the current cutoff.
An annual total after a sale cannot silently rewrite that sale's gain: reconstruct
the actual allocation from issuer evidence before relying on it.

T1135 is a coverage and threshold screen, not a completed form. It now retains
intraday cost changes so positions bought and sold in one day are visible.
Untimed same-day buys/sells are a conservative upper bound, as are sums of
independent maxima for property held outside the host. These cases, missing
sources, unconfirmed residence and unknown holdings keep the result provisional.
Currency and exchange listings only suggest residence; confirm the issuer.
The displayed countries are ranked by peak cost, not the CRA Part A month-end
ranking. Verify that ranking separately before filing. Foreign cash and other
property outside investments require separate source coverage; no household
cash ledger is added here. Thresholds are qualified only for 2015–2026. Recheck
enacted rules and current CRA instructions for later years.

Same-index groups produce warnings, not automatic identical-property pooling.
Only an explicitly confirmed same-security mapping changes pooled ACB.

Primary rule references checked 2026-12-30:
- [CRA T1135 questions and answers](https://www.canada.ca/en/revenue-agency/services/tax/international-non-residents/information-been-moved/foreign-reporting/questions-answers-about-form-t1135.html)
- [CRA special rules for capital gains and T3 box 42](https://www.canada.ca/en/revenue-agency/services/tax/individuals/topics/about-your-tax-return/tax-return/completing-a-tax-return/personal-income/line-12700-capital-gains/special-rules-other-transactions.html)

Authenticated deployment-helper requests require HTTPS except for literal loopback trial addresses. Owner changes that orphan person-total T3 or foreign-property records are blocked until those references are explicitly resolved.

Display privacy: the add-on opens with amounts hidden and has its own Show amounts / Hide amounts control. Wealthfolio 3.14.1 does not bridge its host privacy preference into the isolated add-on frame. The control persists across add-on tabs for the current visit and resets to hidden on entry/reload. It masks displayed figures, generated notes and stored evidence fields; exported files still contain full values. No core patch or new storage key is required.

### Same-day cost distributions

Returns of capital and notional distributions participate in clock ordering with purchases and sales when all have distinct times. Otherwise the date-only convention puts cost distributions before sales. A mixed purchase/sale day with an unsequenced cost distribution blocks tax qualification until the source order is known.
