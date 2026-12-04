# Compact 0.32.1 — expense, data and modal reliability audit

Local work, 2026-10-30. Compact only. Existing uncommitted 0.32.0 rate/theme/UI work was retained; it is not newly attributed to this pass. No commit, push, deployment, live database operation, credential change or paid provider request.

## Confirmed defects and repairs

| Observed defect | Repair / acceptance evidence |
| --- | --- |
| Deleting the last structured receipt item left its old text behind; reopening restored the item. | An empty structured list now clears the serialized item text. Save/reopen regression passes. |
| Enter submitted a receipt before the focused item input committed its visible name/amount. | The visible input commits before native form submission. The saved item now matches what was typed. |
| HKD item edits ignored the first amount when both displayed values had HKD labels. | The first amount remains the editable record amount; a 68 → 78.50 correction persists. |
| Removing an item quantity retained it, while adding a new quantity discarded it. | Quantity parsing and pending-new-item propagation now round-trip both operations. |
| Converted historical receipts labelled the editable record total using the original currency. | The selector follows the stored record currency. Original foreign-currency amount and historical conversion remain intact. |
| Partial batch save discarded selected incomplete receipts. | Valid rows save once; incomplete selected rows remain editable and can subsequently save without duplicating successful rows. |
| Delayed OCR could open in a newly selected trip, and batch imports could date-match a different trip. | Extraction captures its initiating state and explicit trip identity. App callbacks reject results after leaving that trip, including a return to its old ID. Same-trip background completion still works. Account-switch draft isolation also passes. |
| A snapshot containing a newer receipt could revert newer trip, sync, roster or AI settings. | Settings follow `settingsUpdatedAt`, independently of receipt/trip freshness. Both snapshot-order regressions pass without dropping receipts. |
| Restore could select an excluded old trip and use its date; arrays were accepted as backup roots. | Restore selects an imported/retained valid trip and its date; array roots are rejected. |
| Imported sharing metadata survived sanitization; old trips without timezones could fail hydration. | Sharing metadata is removed and absent timezone lists get a valid fallback. Legacy restore/hydration regression passes. |
| Refunds changed from negative amounts to zero during ZIP backup restore. | Signed finite refund amounts survive the actual download → restore flow (`-200` record amount, `-10` HKD). |
| Escape silently discarded day edits and could close the underlying editor while a nested spot draft stayed open. | Only the active sheet handles keyboard input. Dirty-close confirmation, nested day/spot preservation, focus return and swap confirmation are covered. |
| Trip-review dismissal discarded edits; focus escaped; normal tab animation could clip the modal below the viewport. | All close paths share a dirty-discard guard. The existing accessibility hook contains focus; a body portal removes transformed-ancestor clipping. Normal and reduced-motion mobile geometry checks pass. |
| A successful empty cloud pull retained revoked shared-trip data and stale uploaded-photo flags. | Only a configured, successful cloud pull is authoritative, including empty results. Failed/unconfigured pulls retain cached data; missing server photo records allow bounded re-upload. |
| A first cloud pull could collapse identical SourceIDs from separate trips before those trips existed in local state. | Cloud mapping stamps against the resolved trip, with explicit identity. Unknown-trip receipts and tombstones are rejected instead of attached to the active trip. Cross-trip merge, delete-target and unknown-row regressions pass. |

No shared storage-key/schema migration, RLS change, selected-model routing change, fallback-budget change or historical-record bulk rewrite was introduced.

## Verification

- Typecheck passed after the final service-mapping repair. Package, lockfile and visible `APP_VERSION` agree on **0.32.1**.
- Five new data-integrity unit cases pass. Existing scoped-persistence, change-journal, receipt-tombstone, Notion-backup, domain-currency, audit, archived-trip, trip-export and itinerary-merge suites pass. The shared-ledger scan and Compact/React shared-contract smoke also passed after the last source repair.
- Main unconfigured-client browser checks: **179 enabled cases pass**, including the isolated successful desktop all-theme rerun after a development-server reload interrupted its first run. The 11 configuration-dependent/disabled skips are accounted for below.
- Configured mock-cloud group: **43 enabled cases pass** across the full group and the corrected active-selection fixture rerun. It covers auth/account scope, retries/conflicts, revocation purge, photo backfill, personal Notion boundaries and cross-trip identity. Its one local-storage-only skip is covered by the main group.
- Two additional normal-animation Scan/Timeline modal-geometry cases pass. Trip-review normal/reduced-motion geometry and draft/focus checks pass as part of the main group.
- All 23 themes pass the 344px and 1280px cross-surface runs; entry containment also passes at 320/390/1280px. Mobile nested-editor, corrected normal-animation review and representative theme screenshots were inspected.
- **223 distinct enabled browser cases pass** across these groups and corrective reruns (the persistence-failure case shared by both groups is counted once). Ten main-group configuration skips are exercised in the configured group; its local-storage-only skip is exercised in the main group. One pre-existing disabled Settings dry-run remains unassessed.
- Final `typecheck`, production `build`, project `security:scan` and `git diff --check` passed. The compiled assets contain 0.32.1 and the copied theme bootstrap matches its source.

Earlier failures were not hidden: mixed configured/unconfigured test runs used incompatible fixtures; old selectors named removed copy; older integration fixtures returned object shapes where paginated arrays were required and assumed obsolete direct receipt deletion/shared active flags. Tests now respect the isolated test origin and assert the current versioned RPC/per-user selection contract. The real cold-pull identity defect was repaired in source, not bypassed in the test.

### Useful repeat commands

From `app-compact/`:

```sh
COMPACT_SMOKE_SAFE_MODE=1 node scripts/run-vite-test.mjs scripts/data-integrity-regressions.test.ts
node scripts/run-with-dev-server.mjs -- node node_modules/@playwright/test/cli.js test tests/receipt-line-items-smoke.spec.cjs tests/scan-recovery-smoke.spec.cjs tests/itinerary-edit-smoke.spec.cjs tests/trip-review-draft-smoke.spec.cjs tests/app-account-isolation-smoke.spec.cjs --workers=1 --browser=chromium
```

Configured cloud specs additionally require the existing synthetic Supabase environment and their `SUPABASE_*_SMOKE=1` flags, passed to the child test command. A single environment cannot exercise both configured and intentionally unconfigured paths. Browser fixtures use disposable storage and blocked/mocked external services.

## Limits

This audit does not establish that every unknown bug is eliminated. No physical-device/Safari, live account/provider/Notion/database or production-deployment result is claimed. Existing production-only verification items in `HANDOVER.md` remain open. The project secret scanner is the existing working-tree pattern scan, not a full encoded-secret/history/publication audit. Local builds retain the existing main-chunk size/bootstrap diagnostics; no bundle-size or dependency-upgrade claim is made.
