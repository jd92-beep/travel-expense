# Compact 0.33.0 — 沿途 redesign

Implemented locally on 2026-11-14 in the active `app-compact` client. This replaces the main shell and visual hierarchy across Home, Scan, Itinerary, History, Weather, Statistics and Settings. The app remains a shared travel-expense product; the existing data owners and broker boundaries remain in place. No commit, push, merge, workflow dispatch or deployment was performed.

## Reference and design decision

Both supplied recordings in `Travel app UI sample/` were viewed and studied. Boss explicitly selected a blend led by the second recording's landscape style. Three rendered directions were compared: lakeside journey, dark train window and a saturated pocket route guide. The landscape won for reference fidelity and daylight readability; the dark direction lacked a coherent photo set, while the route guide felt too utilitarian. The guide's date/route clarity remains in the final layout.

The new Home leads with the trip, an optimized local illustration, selected day and next stops. The five equal mobile destinations are 主頁 / 行程 / 記帳 / 紀錄 / 更多; More contains Weather, Statistics and Settings with keyboard focus management. Desktop retains all seven direct destinations. Existing hashes remain compatible.

## Added working features

- Day, calendar and route views use the active trip's existing itinerary. The route is labelled as stop order, with bounded external-map handoff.
- Flight and stay summaries read existing booking/itinerary fields and open the existing create/edit flow. Shared viewers cannot add bookings. They do not invent live status or booking details.
- Preparation/packing checklists support adding, editing, completion, deletion with undo, validated JSON import and export. Storage is isolated by account and trip; save failures remain visible. Checklists are local to the device and use their own export/import.
- Calendar downloads use RFC 5545 escaping and UTF-8 folding. Known time zones become UTC, absent zones remain floating local times, and invalid/nonexistent local times fail visibly.
- An offline travel matching game supports score, completion and reset.

No cloud schema migration, new package dependency or provider integration was required. The two landscape illustrations are bundled WebP assets. A matching SVG mark is used inside the new shell.

## Preserved capabilities

Existing trip management and sharing, capture methods, receipt editing/photos/line items, search/filter/review, offline sync/conflicts, itinerary edits/moves/swaps, weather provenance and location controls, budget/settlement/export, manual palettes, account controls and active-trip backup/restore remain accessible. Provider routing and quota hard-stop behavior remain owned by the existing broker flow. Pre-existing work was retained; the starting tracked diff is saved in the local design evidence folder.

This preservation statement is about retained behavior and fixture-tested paths. It is not a claim of physical capture hardware or live-service verification.

## Verification

| Check | Result |
|---|---|
| `npm run typecheck` | Passed on final code |
| `npm run test:journey-tools` | Passed: storage isolation, validation/merge, calendar UTC/DST/escaping/folding and bounded maps |
| `npm run test:theme-preference` | Passed |
| `npm run build` | Passed; Vite reports the classic `theme-boot.js` notice and a >500kB chunk warning |
| `npm run security:scan` | Passed using the project's local scanner |
| Main Playwright selection | 67 passed, 1 skipped, 1 interrupted narrow-theme case |
| Final focused rerun | 4 passed: 344px themes, dark controls/search, statistics, and 200% navigation labels |
| Distinct main-suite cases after rerun | 68 passing of 69; 1 existing skipped dry-run test |
| Actual DOM design scan | 28 light/dark phone cases, zero failures; warnings explained in CRITIQUE.md |
| Visual geometry | Final changed frames fit 375px, 402px and 1440px without document overflow or page errors |

The broad selection covers navigation, capture, itinerary editing, History, Statistics, Settings, downloads, Weather and the new Journey tools. The interrupted case experienced a development-page reload while closing an editor; it passed in isolation without an application behavior change. Its full all-theme sweep completed at both 344px and 1280px. The existing skipped case is `Settings sync readiness dry run summarizes offline queue without provider calls`.

Browser verification used disposable fixture state, mocked service responses and external DNS blocking. Source/build scanning here is not a commit/push/merge or full-history exposure gate; those publication steps were not requested.

## Visual review and evidence

The independent app-designer critic completed three rounds. Scores progressed from 2/12 core criteria at 4, to 6/12, then 9/12, with none below 3 in R3. The last named search alignment issue was fixed and measured afterward. `CRITIQUE.md` retains the full scores, changes and scan-warning dispositions.

- [Full actual-screen gallery](../../app-compact/.impeccable/travel-renovation-2026-11-14/mockup.html)
- [Before/after comparison](../../app-compact/.impeccable/travel-renovation-2026-11-14/before-after.html)
- [Final overview image](../../app-compact/.impeccable/travel-renovation-2026-11-14/sheet.png)
- [Direction, feature inventory and completion checks](../../app-compact/.impeccable/travel-renovation-2026-11-14/DIRECTION.md)
- [Critique and scan dispositions](../../app-compact/.impeccable/travel-renovation-2026-11-14/CRITIQUE.md)
- [Canonical design tokens and rules](../../app-compact/DESIGN.md)

Screenshots contain fictional travel data and are browser renders, not physical iPhone captures. The gallery includes the Follow-the-day interaction states and a rendered icon specimen.

## Remaining limits

No physical-device camera/microphone, real iOS calendar import, haptics, native motion calibration or non-Mac font rendering was tested. No live Supabase, Notion or paid AI-provider workflow was exercised as part of verification. Flight/stay cards summarize supplied data, and checklist data is not cloud-synced. The local build is ready for review; no hosted release is claimed.
