# Compact 0.34.0 — connected journey planner

Local implementation, 2026-11-14. Boss requested implementing the first-video improvements and keeping Scan as a themed main destination. Existing unrelated dirty work is preserved. No commit, push, merge, workflow dispatch or deployment occurred.

## Reference study and implemented result

The first supplied recording (`Travel app UI sample/travel app sample UI.mp4`) was studied across its full sequence, including contact sheets and transition frames. Captured reference frames cover Day (~8.8s), calendar (~15s), map (~25s), and tools (~52s). “Friday video” was interpreted as the first video already under discussion.

- Compact date ruler with animated selected train marker and a directional day transition.
- Day / Multi-day / Map views share selected date and place. The multi-day view uses actual hour positions, entered durations, overlapping lanes, overnight times and a separate untimed section. Unknown end times remain labelled; short blocks retain a minimum tap area. Long labels truncate visually but remain available in accessible names and the selected-place panel.
- Selecting an itinerary or calendar activity updates the map panel on the same screen. Desktop places it beside the schedule; mobile places it below. Users explicitly load Google’s preview and can hand off to place search, walking/transit/driving directions or a bounded full-day route. Missing/blocked previews retain external links.
- A sliding trip-tools sheet exposes flights, stays, checklists, the game, ICS export, active-trip JSON backup and existing import/restore/settings flows. It reports actual sync state. Keyboard focus, Escape, focus return, scroll lock and reduced motion are supported.
- Checklists have coloured groups, per-group completion, search and pending filtering. Quantity/bag details can be entered in item notes. Existing account/trip isolation, undo and safe import/export remain.
- Scan remains a primary destination. Its landscape strip, outlined capture panel and compact actions match the planner. Camera, gallery, voice, email, manual entry and the currency calculator remain available. Voice/email reveal and focus their input.

The first recording supplies the operational layout and interactions; the approved landscape direction supplies atmosphere. No new provider key, dependency, cloud schema or paid service was introduced. The tools sheet reuses the existing calendar and safe-backup implementations.

## Verification

- Typecheck and planner-layout/journey-tools unit suites passed.
- Production build and project `security:scan` passed. Build retains the existing classic theme-boot script notice and >500 kB chunk warning.
- **29 distinct focused browser cases passed after corrective reruns**: Journey planner (14), performance/lifecycle (4), Scan recovery (5), and themes (6). One Scan case was interrupted by a development-page reload during a concurrent capture run; all five Scan recovery cases then passed with one owned dev server. Two older theme checks used removed header/navigation selectors; they were updated to inspect the new surfaces and More navigation, then passed. Assertions for dark surfaces and contrast remain.
- Theme contrast samples across Home, History, Weather and Statistics passed, with the lowest reported sample at 6.59:1. The new planner’s status/date contrast issues were corrected and the actual-DOM scan no longer reports contrast failures.
- 28 captured states at 344px, 402px and 1440px, including dark mode: no document overflow or page errors. Reduced-motion behavior is covered by browser cases.
- Independent critic reviewed two rounds and all 28 R2 frames: 9 of 12 core scores at 4, none below 3. The final residuals—small-phone initial calendar positioning, implementation-focused hint and 10px metadata—were corrected and recaptured. See CRITIQUE.md for raw scanner dispositions.
- `git diff --check` passed. This local source/build scan is not a publication or full-history secret gate.

## Review artifacts

- [Final overview](../../app-compact/.impeccable/connected-planner-2026-11-14/sheet.png)
- [All actual-screen captures](../../app-compact/.impeccable/connected-planner-2026-11-14/mockup.html)
- [First-video frames beside the implementation](../../app-compact/.impeccable/connected-planner-2026-11-14/reference-comparison.html)
- [Critique and detector dispositions](../../app-compact/.impeccable/connected-planner-2026-11-14/CRITIQUE.md)

## Limits

Browser checks use fictional disposable state, mocked services and blocked external DNS. No physical camera/microphone, live Google Maps, iOS calendar import, live provider/account workflow, or physical-device motion feel was verified. Checklist data remains local and separately exportable. Map previews are cross-origin, so an iframe load event cannot prove useful map content; fallback copy remains visible. No hosted release is claimed.
