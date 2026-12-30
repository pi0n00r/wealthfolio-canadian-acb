# Changelog

## 0.3.0-ac.5 — distribution and sale ordering

- Include returns of capital and notional distributions in same-day clock ordering, so a timed sale cannot jump ahead of a date-only distribution.
- Block tax qualification when mixed purchases/sales and distributions lack a complete order.
- Add six synthetic regression cases; preserve the ac.4 checkpoint and settings schema.

## 0.3.0-ac.4 — initial review corrections

- Preserve security activities, source-confirmed FX dates, unknown-value errors, chronological fills and covered DRIP/split loss history.
- Qualify incomplete annual foreign-property coverage and income; preserve intraday cost peaks.
- Reject stale evidence/settings, invalid duplicate targets, orphan owner references and incomplete backups; recover interrupted or damaged settings explicitly.
- Start with amounts hidden using an add-on display control; mask source notes and evidence fields without changing exports.
- Correct data-entry, refresh and packaged recovery documentation.
- Require protected transport for authenticated remote deployment.

## 0.2.0

- New **Before you sell** tab: for each taxable holding below its cost, whether the 30-day rule would deny the loss today, which purchase causes it, and the first safe dates to sell or buy back.
- New permission: read holdings, for current prices.

## 0.1.0

First version: per-person cost base over taxable accounts, superficial losses, yearly sales list with Schedule 3 and detail CSV files, Bank of Canada rates, and checks for missing data.
