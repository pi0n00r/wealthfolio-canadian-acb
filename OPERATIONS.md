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
5. Open ACB. Restore the prepared private settings once, or confirm account owners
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
settings back. If a save is interrupted, use Restore interrupted settings on the
error screen; it restores the verified prior pair. Do not manually clear the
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

Enter a new trade once through the existing Wealthfolio convention. Open ACB and
resolve only its new source/date exceptions. Do not force broker cost, workbook
cost and tax ACB to agree when a documented source error explains a difference.
Use source-linked private workpapers for unresolved facts and their owner. The
add-on creates no recurring timer, external messages, filing or payment action.
