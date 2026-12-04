# Impeccable stop-hook triage — 2026-11-14

All 34 primary findings were reviewed. No application defect requiring a new code change was found. Eight findings concern inactive or overridden legacy rules; 26 concern deliberate retained optional-theme treatments and previews.

## Attribution and scope

- `timeline.css` and `desktop.css` are unchanged from Git HEAD and from the task’s initial checkout.
- The complete current diff for `style-themes.css` exactly matches its block in `baseline/pre-existing.patch`; none of its flagged declarations was introduced by the redesign.
- The new DESIGN.md describes the default Journey system; alternatives and their selector previews can legitimately differ. No exception reason claims user confirmation.
- Normal-motion browser checks at 402px and 1440px confirmed hidden rail layers, absent legacy components and the actual font on visible headings/time text. Evidence: `app-compact/.impeccable/travel-renovation-2026-11-14/hook-runtime-evidence.json`.

## Disposition of every reported finding

| File and original line | Rule | Disposition / evidence |
|---|---|---|
| timeline.css:433 | `layout-transition` | Suppressed narrowly: Legacy rail ::after is display:none; normal-motion browser checks confirmed it at 402px and 1440px. |
| timeline.css:473 | `layout-transition` | Suppressed narrowly: Legacy rail fill is display:none in the Journey layer and its beam is hidden; no visible height animation remains. |
| timeline.css:252 | `side-tab` | Suppressed narrowly: Packing-risk component is absent from the redesigned Timeline; matching runtime element count is zero. |
| timeline.css:117 | `design-system-font` | Suppressed narrowly: Visible day headings use the documented Journey family; the old command heading is no longer rendered. |
| timeline.css:139 | `design-system-font` | Suppressed narrowly: Old command-seal component is absent from the rendered screen. |
| timeline.css:201 | `design-system-font` | Suppressed narrowly: Old day-number badge is hidden by journey.css. |
| timeline.css:632 | `design-system-font` | Suppressed narrowly: Visible time text is inside span/small descendants with the explicit Journey font; the legacy wrapper family does not draw the text. |
| desktop.css:66 | `design-system-font` | Suppressed narrowly: Old rail-brand-copy selector has no matching component in the Journey desktop shell. |
| style-themes.css:356 | `side-tab` | Suppressed narrowly: Optional Sketch Notebook desktop rail boundary is part of its deliberate paper/outline identity. |
| style-themes.css:608 | `side-tab` | Suppressed narrowly: Optional Kids Blocks rail boundary is part of its toy-block frame. |
| style-themes.css:810 | `side-tab` | Suppressed narrowly: Optional Cyberpunk HUD corner bracket is an explicit HUD motif, not an accidental primary-theme card accent. |
| style-themes.css:1220 | `side-tab` | Suppressed narrowly: Optional Japan Ukiyo-e rail boundary retains its existing print-frame identity. |
| style-themes.css:1404 | `side-tab` | Suppressed narrowly: Optional Harbor Blueprint heading marker belongs to the explicitly named blueprint style. |
| style-themes.css:581 | `border-accent-on-rounded` | Suppressed narrowly: Optional Kids Blocks navigation cap retains the toy-block frame. |
| style-themes.css:1201 | `border-accent-on-rounded` | Suppressed narrowly: Optional Japan Ukiyo-e navigation cap retains its print accent. |
| style-themes.css:1461 | `border-accent-on-rounded` | Suppressed narrowly: Kids Blocks theme-selector thumbnail intentionally illustrates a coloured block cap. |
| style-themes.css:1522 | `border-accent-on-rounded` | Suppressed narrowly: Night Ledger theme-selector thumbnail intentionally illustrates its ruled top edge. |
| style-themes.css:395 | `bounce-easing` | Suppressed narrowly: Optional Marshmallow Cloud controls use physical squash/release motion via transform; reduced-motion rules remove transitions. |
| style-themes.css:522 | `bounce-easing` | Suppressed narrowly: Optional Kids Blocks controls model a physical press with transform and release easing; reduced-motion rules remove transitions. |
| style-themes.css:638 | `bounce-easing` | Suppressed narrowly: Optional Kawaii Sticker controls retain the pre-existing tactile press/release response; reduced-motion rules remove transitions. |
| style-themes.css:1025 | `side-tab` | Suppressed narrowly: Pixel Quest header inset is a pixel-style navigation separator, not an unrelated card accent. |
| style-themes.css:1035 | `side-tab` | Suppressed narrowly: Pixel Quest dock inset is its deliberate navigation boundary. |
| style-themes.css:1080 | `side-tab` | Suppressed narrowly: Pixel Quest desktop rail inset is its deliberate navigation boundary. |
| style-themes.css:897 | `side-tab` | Suppressed narrowly: Cyberpunk HUD header strip belongs to the optional HUD decoration. |
| style-themes.css:847 | `design-system-font` | Suppressed narrowly: Share Tech Mono is the optional HUD theme’s deliberate monospaced amount/time treatment. |
| style-themes.css:1443 | `design-system-font` | Suppressed narrowly: Caveat is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |
| style-themes.css:1451 | `design-system-font` | Suppressed narrowly: Fredoka is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |
| style-themes.css:1458 | `design-system-font` | Suppressed narrowly: Baloo 2 is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |
| style-themes.css:1467 | `design-system-font` | Suppressed narrowly: Cherry Bomb One is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |
| style-themes.css:1477 | `design-system-font` | Suppressed narrowly: Chakra Petch is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |
| style-themes.css:1487 | `design-system-font` | Suppressed narrowly: Dotgothic16 is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |
| style-themes.css:1498 | `design-system-font` | Suppressed narrowly: Chiron Sung Hk is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |
| style-themes.css:1507 | `design-system-font` | Suppressed narrowly: Gowun Batang is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |
| style-themes.css:1524 | `design-system-font` | Suppressed narrowly: Georgia is used by an explicitly named optional theme-selector thumbnail; it illustrates that existing style rather than the default Journey type system. |

## Persisted exceptions and verification

The authorized `impeccable hooks ignore-value` CLI created 17 logical exceptions. Font exceptions match the specific font value and file. Findings without a value-specific command use `*` for that one rule in that one stylesheet, as the hook instructions prescribe.

The same exceptions are registered in both `.impeccable/config.json` at the repository root and `app-compact/.impeccable/config.json`: the detector reads the working-directory configuration, and a root invocation did not inherit the Compact invocation’s config. Paths are adjusted to each context. No entire file or project-wide rule was ignored.

- Targeted scan from Compact: zero primary findings.
- Targeted scan from repository root: zero primary findings.
- 399 nonblocking palette/type-scale/radius and other advisories were left standing; they were not part of the requested 34-item stop-hook triage.
- Configuration JSON and `git diff --check` passed.
- Application CSS, runtime code, package versions and previous build results are unchanged. No new app build or functional test run was necessary for detector configuration and documentation only.

No uncertain primary finding or additional approval is pending. Future changes to these stylesheet rules should revisit the recorded exceptions.
