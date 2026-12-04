# Compact 0.32.0 — reliability, rates, performance and themes

Local implementation review, 2026-10-24. No push, deployment, live database write or credential change.

## Evidence-led repairs

| Observed before | Repair and verification |
| --- | --- |
| Two trips with the same dates: a new manual receipt went to the first trip, not the selected trip. | New editor drafts carry an explicit selected-trip identity. Browser checks cover ordinary IDs and known `default` / `trip_default` IDs; existing legacy fallback and archived-trip tests still pass. |
| GBP 95 at 0.095 GBP/HKD displayed/saved HKD 950 because the rate was clamped to 0.1. | Removed the artificial floor from editor, stamping and currency arithmetic. Independent expected result is HKD 1,000, preserved after reload. |
| Empty locked rate silently saved the app's fallback as a pinned rate. | Raw input is retained; empty, zero, malformed and overflowing conversions are rejected with focused recovery. No receipt is written until corrected. |
| A 90-day-old cache was treated as a current calculator rate. | One-hour retrieval freshness and publication-time checks; loading, failure, eight-second timeout and retry are visible. Fixed settings and historical receipts remain unchanged by a calculator refresh. |
| Concurrent FX refreshes made duplicate requests; provider publication time was discarded. | One in-flight request serves concurrent callers; publication and retrieval times remain distinct in the cache and UI. Two simultaneous callers now make one mocked request. |
| Setting a USD fixed rate overwrote the legacy JPY rate. | Non-JPY settings update only their rate-table entry. Independent checks retain JPY 2,480 → HKD 124 while USD 12.50 → HKD 100. |
| Some decimal currencies, including HKD, lost cents in formatted output; grouped FX input became zero. | ISO minor-unit formatting; grouped decimal input is parsed completely. Empty/invalid input is distinct from an explicit zero. Existing whole-HKD receipt snapshots are not migrated. |
| Changing OS reduced-motion preferences remounted Scan and erased Email drafts. | A stable tab tree preserves drafts, focus and the open calculator across effects tiers. |
| Boot plus five focus events generated seven deployment-index requests. | The identical fixture now generates one request. A new request is allowed after five minutes; hidden/offline checks are skipped. Update discovery still works without forced reload. |
| Returning Home from deep Settings retained scroll and clipped the budget; reduced-motion cards could initially be invisible. | Tab changes reset scroll. Reduced-motion content is visible immediately without waiting for IntersectionObserver. Desktop probe changed from scrollY 221 / budget top −143px to 0 / 78px. |
| Manual style themes first painted the default palette before hydration. | Boot CSS and runtime palettes now match for all 11 styles; saved theme selection survives reload. |
| Theme contrast defects included Brazil secondary text, Marshmallow/Kawaii status text, Tropical Candy dialog headings, and Kawaii primary-button gradient stops. | Narrow token/control fixes use semantic readable text. New styles also have static theme-coloured save buttons and visible keyboard focus. |

## More rate references

The existing quote provider remains [ExchangeRate-API](https://www.exchangerate-api.com/docs/free), labelled as daily indicative data, not an executable bank rate. The app displays available publication/retrieval timestamps and stale-data status.

New user-opened comparison links:

- [Visa official calculator](https://www.visa.co.uk/support/consumer/travel-support/exchange-rate-calculator.html)
- [Mastercard official converter](https://www.mastercard.com/gb/en/personal/get-support/currency-exchange-rate-converter.html)
- [ECB reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html)

These links do not fetch in the background or replace a confirmed accounting rate. Fees, transaction dates and merchant conversion can make the charged rate different. Calculator-only refreshes do not rewrite receipt snapshots.

## Three new themes

| Theme | Visual direction |
| --- | --- |
| 深夜帳本 / Night Ledger | Dark navy, pale-blue accents, restrained borders |
| 海港藍圖 / Harbor Blueprint | Light blue, square corners, subtle grid and dashed rules |
| 日落露台 / Sunset Terrace | Warm terracotta, arched corners, double-line borders |

All three are manual-only choices, use system fonts and static surfaces, and preserve existing regional auto-selection. Total: 23 themes, excluding Auto. Preview font loading is deferred until the theme selector opens.

## Verification

- Receipt entry: 15 browser cases, including 320/390/1280px layout, invalid-input recovery, historical snapshots, trip isolation and mocked OCR success/failure.
- Existing History, receipt modal and receipt-to-itinerary flows: 11 browser cases.
- Performance lifecycle: 4 browser cases; navigation: 10 browser cases.
- FX reliability/calculator/Scan/Settings: 16 browser cases, including the final 0.095 summary precision check.
- Theme quality and existing theme flows: 14 browser cases. All 23 themes checked at 320, 390 and 1280px; 98 screenshots. Semantic text/status colours and real primary-button gradient stops passed the targeted contrast checks. Brazil secondary-text contrast improved from 3.86:1 to 4.97:1.
- Domain currency math, archived-trip fallback, scoped persistence and theme preference unit checks passed.
- Final `typecheck`, `build`, `security:scan` and `git diff --check` passed. Package, lockfile and visible version all agree on 0.32.0. The built bootstrap file matches the source.

Total: 70 distinct browser cases passed across the targeted suites and corrective reruns. Initial runs exposed stale selectors/copy assertions and actual contrast/navigation issues, which were corrected. A timeout test lost its dialog during concurrent development-source edits; the frozen-source rerun passed. No required check remains failing.

Build diagnostics still mention the deliberately non-module first-paint bootstrap and the main JS chunk exceeding 500 kB (594.06 kB minified / 189.52 kB gzip). The bootstrap is copied intact. This work does not claim a bundle-size reduction or a dependency overhaul.

All browser fixtures use isolated local storage and a safe development harness. External backends are blocked; FX/OCR/sync responses are mocked where required. Screenshots and actual rendered style/viewport checks complement DOM assertions.

Local screenshots: `app-compact/test-results/themes-final-pass`, `rates-pass`, `performance-pass` and `receipt-upgrade-final`. Theme contact sheets: `/tmp/compact-themes-20261024/after/new-styles-390.png` and `new-styles-1280.png`.

## Limits

This is not a claim that every possible bug is eliminated. No physical-device, Safari, live bank/FX service, authenticated cloud-sync or production-deployment proof is implied. Performance evidence is reduced request count and eliminated reveal delay, not a device-wide speed percentage. Existing historical receipts with incorrect old snapshots are not bulk-rewritten.
