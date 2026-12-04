# Compact 0.37.0 local audit

The production build shrank from 64.30 MB to 3.30 MB. The first visit to another tab took about one twelfth of its former time in the 390 px mobile benchmark. The largest export tested completed in 5.66 ms for 1,000 receipts on a 28-day trip. This work covers the local Compact client and Credential Broker 0.1.2. Production and physical phones were outside the test environment.

[Seven-tab contact sheet](compact-0.37.0/seven-tabs.jpg) · [Pocket Planner recording](compact-0.37.0/pocket_planner.mp4) · [Alpine Postcard recording](compact-0.37.0/alpine_postcard.mp4) · [Measurements and SHA-256 output hashes](compact-0.37.0/measurements.json)

## Pages and interactions

| Page | Verified behavior |
| --- | --- |
| Dashboard | Choose a day, open its place in the planner, change trips, and recover or discard a trip draft. A cancelled setup leaves a fresh account empty. |
| Scan | Camera and album inputs, manual receipt entry, voice and email entry points, offline recovery and late OCR results after a trip switch. |
| Timeline | Day schedule, multi-day calendar, route, flights, stays, checklist and games. Highlights follow the selected date between Dashboard and Timeline. Unsaved booking references are protected. |
| History | Search, edit, delete and restore fixture receipts, resolve sync conflicts, retain undated legacy rows and show signed values in their original currency. |
| Weather | Selected place and language, current hour, forecast readings, scroll preservation, offline responses and explicit geolocation consent. |
| Stats | Expense and refund totals, category scope and payer attribution. Same-name members are keyed by owner, and a different trip's receipts stay out of totals. |
| Settings | Theme and model selections, confirmed FX edits, exports, backups, session restoration and keyboard controls. Read-only roles have disabled actions. |

The two local sample videos informed the day rail, card entrance, calendar switch and sliding tools sheet. The recordings show those interactions with a synthetic Tokyo trip in the actual Compact build. A slow destination keeps the existing tab interactive and provides a loading status. Keyboard users can close the sheet and return focus to its trigger. The reduced-motion setting suppresses decorative travel. Exact timing equivalence with individual video frames and native device frame rates was not measured.

## Performance and size

| Local workload | Before | After |
| --- | ---: | ---: |
| 390 px, first visit to an unloaded tab, normal motion | 423.5 ms | 35 ms |
| 390 px, revisiting tabs, normal motion | 124 ms | 18.5 ms |
| 1280 px, first visit to an unloaded tab, normal motion | 428 ms | 28.5 ms |
| 1280 px, revisiting tabs, normal motion | 121.5 ms | 22 ms |
| 390 px, revisiting tabs, reduced motion | 20 ms | 20.5 ms |
| Select a day on the 24-day, 480-receipt trip | 26.15 ms | 25.85 ms |
| Export 1,000 seven-day receipts with saved region data | 7.23 ms | 5.20 ms |
| Export 1,000 seven-day receipts missing saved regions | 293.46 ms | 5.18 ms |
| Export 1,000 receipts on a 28-day trip missing saved regions | 989.69 ms | 5.66 ms |
| Production TS, TSX and CSS under Compact src | 59,935 lines | 49,289 lines |
| Compact code including tests and tools | 80,851 lines | 72,476 lines |
| All production build files, decimal bytes | 64,303,692 | 3,298,015 |
| JS and CSS linked in the entry HTML, gzip | 380,621 bytes | 351,170 bytes |

Four Chromium production runs used the order before, after, after, before. Timing starts at the navigation click and ends after the destination is present and two animation frames have elapsed. At each width and motion setting, the first-visit median includes 12 transitions across the six tabs other than the initially loaded Scan tab. The warm median includes 28 transitions across all seven tabs. These are local rendering measurements. Day selection eliminated 49 repeated itinerary lookups per click and had little effect on observed interaction time.

The data benchmark used the same alternating build order, a warm-up and nine timed executions per process. The two process medians for each version were combined. All five outputs matched by SHA-256. Caching the currency formatter and sharing the itinerary lookup across an export benefited the legacy receipt workload most. Its 28-day speedup was 174.8× in the alternating run and 121.8× in an earlier paired run.

Fourteen unused Compact media copies accounted for 60,814,932 bytes. Every file matched both the tracked baseline and its retained React-client counterpart. They included the obsolete background loop and nine wallpapers. The full build shrank 94.9%. The entry HTML's compressed JS and CSS shrank 7.7%. The overall source-line reduction, including the additional regression tests, was 10.4%. Production source fell 17.8%. The requested 50% code reduction and a 100× application-wide speedup remain unmet.

## Regression and visual evidence

- The historical audit found 391 non-merge commits touching Compact source and 239 candidate fix commits. Generated tests exercise at least one identified behavior in 172 candidates. The other 67 are listed individually, including native lifecycle, external configuration and mixed changes. A candidate commit can contain several fixes. [Historical coverage ledger](2026-12-01-compact-property-coverage.md)
- All 67,200 inputs passed across 42 historical properties and four seeds. Additional suites exercised 134 cloud write, merge and queue cases, photo lookup across 13 ledger sizes, 56 map-launch combinations, 210 calendar ranges and 175 receipt dates around the pre-trip boundary. The latter reproduced a 31-day-old fare being classified inside a 30-day window in New York before the fix.
- The broker fixture checked all six provider transports with explicitly truncated but syntactically valid itinerary replies. Such replies are rejected before they can be saved. Local fixtures also covered 429 hard stops, Notion backup failure and recovery, shared membership removal, and retry without creating duplicate trips.
- The CSS-only comparison covered 67 full-page screenshot pairs from the previous and cleaned styles. All measured element boxes matched. Sixty-four pairs matched pixel for pixel. The remaining three differed on a combined 121 of 91,175,755 pixels. This comparison isolates the cleanup from intentional visual changes.
- The slim production build produced 400 screenshots across all 25 selectable themes, two viewport widths and eight surfaces per theme. The checks tracked overflow, modal bounds and missing local media. Eight WebKit interaction checks passed across focus, keyboard dismissal, selected day, pending edits and Scan. Camera, voice hardware and live provider quality require separate device or live-service evidence.
- The full Chromium matrix passed 252 local cases and 67 configured mock-cloud cases. Eight configuration-dependent skips are exercised in their applicable group. The trimmed production build passed 13 additional browser checks.
- Typecheck, production build, the repository secret scan, tab parity, shared storage contract, shared ledger contract, 16 domain suites and broker syntax/self-test passed locally. Production credentials and customer records were excluded.

## Reproduction

Use Node 22 from the repository checkout. For the before/after route test, supply production build directories made with the same base path. The benchmark entry points and their fixtures live in the Compact client.

```sh
cd app-compact
npm run test:properties
PROPERTY_SEED=ledger-2 PROPERTY_RUNS=500 npm run test:historical-properties
npm run smoke:all
COMPACT_SMOKE_SAFE_MODE=1 npm run build
npm run bench:routes -- /path/to/baseline/dist ./dist ./dist /path/to/baseline/dist
npm run bench:data
```

Boss chose to keep the legacy personal Notion connection on December 2. Migration of those users to Credential Broker remains deferred. No live provider, customer trip, hosted database, deployment or credential was changed for this audit.
