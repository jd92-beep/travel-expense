# Compact receipt-entry polish — 2026-10-23

Scope: Compact only, local version **0.31.2**. No feature additions, backend/schema changes,
other-client changes, push or deployment. Existing untracked `.impeccable/` work was left untouched.

## Primary evidence and task

Started the current checkout in the existing safe-mode development harness (no Compact server
was running). Used disposable Chromium contexts with service workers blocked, Supabase disabled,
external network blocked and no real credentials. No previous review was used to select defects.
The initial walkthrough and its repeat used the same 390 × 844 viewport, fixed clock
2026-10-20 12:00 Hong Kong time, Tokyo/Osaka trips, JPY and fixed 20 JPY per HKD.

Task: record a Tsukiji lunch, check its amount/currency, save it, correct it from History,
reload, then verify the other trip is unaffected. Also exercised missing/invalid inputs,
recognition loading/failure/recovery, cancellation and keyboard-only navigation.

The highest-impact coherent part was **receipt review → validation → save/correction**.
This is shared by manual entry and recognized drafts, and errors here changed financial data.

## Task-based cognitive walkthrough

| Task step / question | Observed before | Repair / verification |
| --- | --- | --- |
| Find how to record the first expense | Empty Scan ledger and camera/manual routes were visible. | Kept the existing entry points and empty-state design. |
| Enter the amount printed on a receipt | `2,480` became `2` on blur and was saved as 2. Blank, `abc` and `-10` became zero; `1000000001` became `1000000000`. | Parse the complete amount, support conventional comma grouping, reject malformed/out-of-range input without mutating it. Explicit `0` remains allowed. |
| Understand the conversion before committing | HKD preview stayed at zero while typing, until blur. | Preview derives from the current valid text; invalid/blank input shows a dash. |
| Find the next action on mobile | Save/Cancel were below all optional fields. Tab escaped the modal. | Existing controls remain in a fixed header/footer around the scrollable form. Reused modal focus/scroll helpers; visible close label, initial focus, wrapping and focus return. |
| Recover from a missing date | Browser alert; focus stayed on Save and the date could be offscreen. | Persistent field-associated alert and focus on the missing date; preserve the rest of the draft. |
| Correct a saved expense | Changing JPY 680 to 1000 at rate 20 left stored HKD at 34. | Recalculate the snapshot for an explicit monetary edit; expected 1000 / 20 = HKD 50. Preserve historical rates and identity. |
| Recognize progress/success/failure | Existing scanning stages, manual-recovery editor and today's saved ledger provide feedback. | Verified delayed mocked recognition, quota failure without fallback, missing-date review and manual recovery; no early receipt write. Kept those UI features unchanged. |

**Design hypothesis, not a measured user-research result:** persistent actions and local errors
should reduce searching and re-entry effort. The tests establish reachability, focus and state
correctness, not a quantified reduction in task time or error rate.

## Acceptance criteria and outcomes

- Correct grouped/decimal values survive save; invalid/blank/negative/overflow/trailing-text
  inputs do not write. All invalid text remains available for correction.
- Date and amount errors are associated with their controls; submission focuses the first
  blocking field. Fixing the field clears the error without resetting other values.
- Preview and save use the same effective rate. New JPY 2480 at 20 gives HKD 124;
  correction to 1000 gives HKD 50. A historical rate of 10 stays 10 and gives HKD 100.
- USD 12.34 at 0.128 preserves 12.34; HKD snapshot is 96 under the existing whole-HKD
  rounding contract. No global rounding or currency API changes.
- Pinned-rate edits update the HKD snapshot. Non-monetary edits retain it. A distinct
  original-currency amount stays intact when only the displayed total changes.
- Local reload preserves one receipt, its SourceID, cloud ID (when present), trip and amount.
  Switching to Osaka shows only Osaka's existing receipt; that fixture remains unchanged.
- Save/Cancel remain reachable at 320 × 640, 390 × 844 and 1280 × 900; no horizontal
  overflow in the dialog, 44px-or-larger primary action, keyboard focus stays inside.
  Nested delete/photo cancellation returns to editing; read-only controls stay non-editable.

## Source trace and implementation boundary

`ReceiptEditor.tsx` previously called a `parseFloat`/clamping function before `validAmount`,
so validation never saw the invalid original text. Preview read the blur-committed `draft.total`.
The save callback spread the old HKD snapshot into the edited receipt; downstream
`stampReceiptForTrip` intentionally preserves historical snapshots, leaving that old value intact.

Repair stays in the editor: complete input parsing, field errors, one validation path for save
and add-to-itinerary, consistent preview/rate selection and monetary-edit snapshot refresh.
The existing persistence/stamping/sync paths and receipt schema are unchanged.
`useModalAccessibility` now filters disabled/hidden targets and keeps the close callback current
without resetting focus on each callback identity change. Only receipt-editor CSS is added;
existing surfaces, fonts, color tokens, segmented control and gradient button are reused.

## Verification

Final result: **25/25 browser tests passed (37.8s)**. Typecheck, build, security scan, currency-math,
scoped-persistence and diff checks also passed.

Run from `app-compact/` using `scripts/run-with-dev-server.mjs` and the existing Playwright config:

- `receipt-entry-smoke.spec.cjs`: 11 focused tests, including numeric/recovery/persistence,
  identity/isolation, sizes, nested dialogs, historical/pinned/original-currency data, and
  mocked recognition loading/success/error states.
- Existing `scan-smoke`, `history-smoke`, `receipt-privacy-smoke`, and
  `receipt-itinerary-regression`: 14 tests.
- `npm run typecheck`, safe-mode `npm run build`, `npm run security:scan`.
- `npm run test:domain-currency-math`, `npm run test:scoped-persistence`, `git diff --check`.
- Inspected actual mobile validation, entry, lower-form/footer and recognition-loading
  screenshots, plus the desktop footer. Corrected stretched adjacent-field layout found in QA.

Local comparison evidence is in `/tmp/compact-polish-evidence/`: before/after observation JSON,
same-input screenshots and command logs. Playwright screenshots are in ignored
`app-compact/test-results/`. No fixture data or screenshots are sent to production.

## Limits

Recognition and broker responses are mocked; this does not prove live OCR, authentication,
Supabase/Notion writes or cloud photo delivery. No physical iOS/Android keyboard or screen-reader
session was run. Local save is synchronous; no artificial saving spinner was added.
Production build reports its existing large-chunk warning. Scoped-persistence assertions passed
with a non-fatal Vite HMR-port-in-use notice. No dependency or bundle-splitting expansion was made.
