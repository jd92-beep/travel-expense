# Compact historical property coverage

Baseline `7f6ff9a`, local Git refs, 2026-12-01. The history walk found **391 non-merge commits touching `app-compact/src`**. A subject scan identified **202** candidate fixes. Checking commit bodies added **12**, followed by review of feature and refactor titles including the split editor, broker catalog, exports, planner redesign and Notion outbox. The resulting inventory contains **239 candidate commits**. An Android or Admin port can touch the Compact tree. A commit can contain multiple bugs or a feature with no defect. The counts measure source history coverage.

The local change journal, money and persistence example suites and the October 3, 24 and 30 reviews supply concrete behavioral oracles. November planner reviews supply ordering, overnight, checklist and route contracts. Historical deployment settings, changed product defaults and unrecorded defects require separate evidence. The census excludes unreachable history and independent service-only commits. The working-tree Supabase client is included when running tests. The isolated service fixtures never contact production.

## Reproduction

From `app-compact`, run `npm run test:historical-properties`. Set `PROPERTY_SEED` and `PROPERTY_RUNS` to repeat a reported failure or generate a new sequence. Each property derives a separate stream from its name, case index and seed. Every run exercises actual client or service functions with generated inputs and independent expected results. The count reports generated cases, with a single case sometimes containing several browser-independent assertions. Shared cloud, calendar and map checks live in `scripts/cloud-pull-properties.test.ts`, `trip-date-properties.test.ts` and `map-launch-properties.test.ts`. The broker self-test also exercises six truncated provider replies and five HTTP failures.

The December 2 follow-up also exercises legacy dates, category totals and same-name payers in `tests/ledger-display-properties.spec.cjs`, and revocation and backfill in `tests/supabase-backfill-smoke.spec.cjs`.

Browser properties run in `tests/receipt-line-items-smoke.spec.cjs`, `tests/session-persistence-smoke.spec.cjs`, `tests/account-scope-regression.spec.cjs`, `tests/scan-recovery-smoke.spec.cjs`, `tests/historical-ui-properties.spec.cjs`, `tests/welcome-guide-smoke.spec.cjs`, `tests/offline-sync-smoke.spec.cjs` and `tests/receipt-itinerary-regression.spec.cjs`. The receipt model replays six operations per seed (17, 1021 and 61803). Configured synthetic Supabase sessions vary expiry by 1, 600 and 259200 seconds, with refresh delays of 180, 1050 and 2100 milliseconds. Each scenario requires a fresh authenticated trip read, zero expired-token writes/reads and preservation of the rotated session. The account-switch fixture completes held reads, writes and hydrations after one, two or five switches and verifies the surviving account, budget, receipts and queue.

## Recorded runs

| Suite | Observed result |
| --- | --- |
| Historical domain/service properties | 42 properties × 100 inputs with seed `compact-2026-12-01` and 42 × 500 inputs each with `a11y-1`, `ledger-2`, `planner-3`. All 67,200 generated cases passed. |
| Receipt editor Chromium | Six regression examples passed, including the CHF case that previously failed. Three additional seeded sequences passed, covering 18 edit/save/reload transitions. |
| Configured cold boot Chromium | Nine configured session checks passed, including three delayed token refreshes and two early/late resend sequences under suspended timers. Both resends failed the elapsed-time contract before the deadline fix. |
| Email/OCR Chromium | Three partial save/correction patterns over 2, 5 and 7 rows passed with no lost or duplicated records. Deferred photo OCR also passed across zero, one, two and three trip switches. |
| Account transitions Chromium | Six combinations of pending push or pull and one, two or five account changes passed. |
| Receipt placement Chromium | Five in-range inserts and three out-of-range guards over 1–8 days preserved other stops, versions and queue state. |
| Onboarding and offline Chromium | Ten checks passed serially, including 320px, 390px and 1024px party/exit sequences and one, three and five offline edits per receipt. All three onboarding widths exposed the persisted Nagoya demo on cancellation before the empty-account fix. |
| Sync classification Chromium | Fourteen messages × two renderings × three object representations × two connection states, all 168 accepted or rejected as expected. |
| Rendered historical UI Chromium | Two seeds passed the 12 cases each, including route and motion transitions, dialog ownership and weather interactions. |
| Cloud/Notion fixtures | `scripts/cloud-write-properties.test.ts` exercises 134 generated cloud write, merge and persistence cases. `scripts/notion-history-properties.test.ts` covers six settings sizes plus failures and outbox drain sequences. |

## Mapped behaviors

The generated suite covers at least one specified behavior in **172** candidate commits. Each row limits the claim to its named behavior. For example, exercising a client model probe leaves the broker's remote provider behavior outside that property. The map check found a 2,064-character search URL for a single 224-character CJK name. The receipt editor rendered a CHF 100.25 item as description text and an empty amount before the decoder change. Both now have executable regressions.

| Behavior exercised by generated inputs | Historical commits |
| --- | --- |
| Signed receipt FX, pinned rates, independence of JPY, ISO identity and trip currency | `dc63498`, `ec46f7e`, `bf4ac03`, `6fc7665`, `848b629`, `23eef4e` |
| Settlement conservation across mixed expenses/refunds, ratios and foreign trips | `076753d`, `5965dd5`, `994a36d` |
| Explicit known trip binding, archived receipts and budgetless trip switching | `026723f`, `219ced9` |
| Generated retry/status/attempt combinations and superseded queue completion | `4e043b7`, `e84aa2e`, `91a576f`, `07d5188`, `c8991e1` |
| Trip-scoped tombstones and ordering of older/newer restore revisions | `cd1e4f3`, `eacaa2e` |
| Same SourceID in different trips, latest local/remote content and retained cloud links | `bd4cd4c`, `994a36d`, `cd1e4f3`, `219ced9` |
| Newer partial itineraries retain omitted days but apply explicit clears | `f0c83f7`, `00865f2` |
| Hydration order and independent setting/receipt freshness | `8a005ec`, `08de739`, `1b559db`, `332e925` |
| Portable backup/restore with signed receipts and unknown trip IDs | `dc63498`, `1cbfe46`, `bea065d` |
| Legacy receipt text and structured line items, including both OCR and editor currency labels | `9684db6`, `ce6806c`, `08c7fbf` |
| Local itinerary headers, meridiems, deduplication and diverse model JSON wrappers | `595e0d5`, `23cef3f`, `abb7889`, `57cff31`, `c578976`, `a2e9b72`, `cabdb9e`, `e84aa2e` |
| Allowed explicitly selected per-task model and exact client probe behavior | `65c3444`, `9e93aab`, `88b3eea`, `29beccb`, `67cde57`, `c4a6730` |
| Weather hours, zero vs missing observations, valid coordinates and cache identity | `cd1e4f3`, `e4d935d`, `e070570`, `c02da07` |
| CSV formula escaping and signed numeric text | `cd1e4f3` |
| Timetable overlaps, day-clock aliases, overnight durations, calendar folding, route lengths and checklist migration | `e91c0a9`, `dfa82ed`, `f6cf9d7` |
| Per-account demo trips and associated rows removed from loaded snapshots | `fc757dc`, `48ebe69`, `2d87a03`, `e84aa2e` |
| Notion outbox duplicate claims, private receipt exclusion and per-trip database choice | `45f064e`, `ecf9dff`, `47f175c`, `c8991e1`, `337fd2e` |
| Broker session token/expiry pairing and stale cached Supabase token rejection | `9bfc1fc`, `dc63498` |
| Welcome Guide input builds an independent trip with fresh identity, budget and dates | `0cb9c7c`, `7447bc1`, `48ebe69`, `d325709` |
| Inclusive daily-budget divisor, trip phase and date-preserving day swap | `2f31125`, `327c49a`, `5979505`, `95f4f24`, `026723f` |
| Relative Cantonese dates at month/year boundaries including leap years | `00168b1`, `6457071` |
| Private receipt eligibility and multi-user balances | `337fd2e` |
| Per-account theme and preferences survive service serialization | `7f898d1`, `ed60f75` |
| ISO currency formatting, full live rate table and migrated per-trip currency | `8df2f26`, `3098607`, `f59bb21`, `1f61a0e`, `fdf5c63` |
| Known Asian airport coordinates recover from wrong-region legacy values and reject foreign name matches | `c1f9807`, `a84eeff`, `a977efe`, `f71fbff` |
| Local photo bytes and existing Notion/Supabase upload indicators | `e1facfe`, `2eaaea7`, `ca616ef`, `db1b637` |
| Foreign shop translation annotations retain original names | `8211d6d`, `45c9015` |
| Motion tier respects reduced motion, data saver, core count, memory and pointer | `85d877e`, `d4a7900` |
| Browser receipt model after edit, add, delete, Enter, save, reload, resized viewport and motion preference switch | `332e925`, `9684db6`, `08de739`, `ce6806c` |
| Browser cold boot with delayed refresh observes fresh authenticated reads and no stale token use | `7f6ff9a`, `c215eb4`, `715f879` |
| Account switches with deferred hydration and stale cloud completions | `cd1e4f3`, `08de739`, `fc757dc`, `6fc7665` |
| Cross-timezone inclusive trip days including DST and calendar boundaries (trip-date-properties) | `07b7265`, `6457071` |
| Map launch flow and single external navigation in each profile (map-launch-properties) | `bebdac6` |
| Delayed OCR results stay in their initiating trip and pending email batches recover without duplicate records | `08d501e`, `994a36d`, `1536400`, `848b629`, `dfa82ed` |
| Paged backend receipts retain attachment mapping (cloud-pull-properties) | `dc63498`, `2eaaea7` |
| Shell visibility without intersection callbacks, scroll stability, metric rings and responsive controls | `46ddf81`, `92e6baa`, `5ead05d`, `597f140`, `a3e30db`, `25a4201`, `3e73efd` |
| Timeline clock/date selection, spot time edits, visible current stop and scroll position | `596eb29`, `64172d4`, `7b6a436`, `2094dd1` |
| Weather city, hourly metrics, translations, dashboard comparison and user scroll | `a24186e`, `7008424`, `dabb152`, `c18111b`, `41e808a`, `7233fe1` |
| Dirty spot, lodging and nested booking fields obey discard confirmation and modal ownership | `74ef33f`, `252003d`, `95f4f24` |
| Receipt values preserve currency and HKD in day totals and current receipt details | `9345383`, `1e5a17a` |
| Signup validates credentials before sending and mail actions observe a wall-clock cooldown after tab suspension | `0f8783c` |
| Receipt placement across trip boundaries updates just the matching day, revision and queue | `cd1e4f3` |
| Concurrent profile access shares one pending lookup and linked receipts avoid redundant trip writes | `40d7766`, `805f1b8` |
| Shared trip roster writes respect owner/admin role and owned legacy writes still provision the owner | `ecc7e5e`, `70c8b2c`, `c4cff8f` |
| Owner-only photo path reuse plus redacted errors | `166a76d` |
| One Notion backup row survives retry without thumbnails and long settings JSON round-trips through blocks | `9c1ea8c`, `6bb08ea` |
| Notion member photos mirror, each drain is bounded at 100, database UUIDs normalize and access checks resolve the account | `d524cb7`, `a53aacd`, `270f999` |
| Shared Android-port journal superseded acknowledgements, FX, translated names, cold-start refresh, percentage splits and receipt-line decoding in the web client | `a81ef28`, `fe5bc2c`, `7233fe1`, `beae1f7`, `d7cb985`, `ccf3b3e` |
| Model probe choice, small JSON prompt and approved token budgets including Muse | `8eb1bd4`, `ab854ae`, `aab3f80`, `5340f4d` |
| Safe export path components on the web, across Unicode and historical separator cases | `c06b520` |
| Initial public state before hydration cannot expose the stored trip or receipt | `3fadc0e` |
| Journal banner recovers stale empty-queue flags across routes and motion preferences | `a9b5748`, `2c1fe02` |
| A cold-boot network blip, timeout, or HTTP 502–504 is distinct from an actionable failure across message representations and offline/online states | `779a532`, `cc5cfc8`, `3f35043` |
| Offline same-receipt edits retain a unique journal entry and automatically synchronize on reconnect | `61d3f78`, `90be142`, `429a982` |
| Onboarding party stepping, percentages, duplicate local invite draft, layout, guarded discard and persisted neutral state | `96afbf7`, `2deb5bb`, `8023937` |
| Owned trip re-home is idempotent including existing ownership, repeated writes and lookup failures | `a27cc3d`, `8e7b118`, `666d139`, `9365ea7` |
| Locally owned trip upsert provisions missing membership | `a2cfae0` |
| Cloud merge preserves selected local trip and signed photo updates retain equal/newer receipt amounts | `d7fc212`, `3129aba` |
| Persisted retryable/non-exhausted work recovers; exhausted and permanent failures stay visible | `ef5b7d2`, `93da9b8` |
| Co-member display labels survive synthetic paged pulls and profile lookups | `56e1348` |
| Archived rows with null, missing or empty dates remain visible and grouped; Stats reflects the selected categories and active trip | `95302c6`, `28df415` |
| Shared member bars reconcile by owner across 4, 9 and 17 receipts, including two members with the same display name | `1dc4758` |
| Statistics include large expenses after an old schema migration; later explicit choices survive repeated migration | `d4253a4` |
| Repeated receipt-repair selections deliver the last target once | `df1e501` |
| Google and email use the same clean application root as invites. Generated custom host, root and subdirectory paths exercise that shared URL builder. The external OAuth provider is outside this run. | `69df554`, `260f8bf`, `26c8919`, `391e68b` |
| One, two and five revoked trips issue an accurate removal notice while local-only trips survive. One, three and seven extra local receipts backfill without retrying exhausted work. | `ab4a05c`, `86399dd`, `fc2cd0d` |
| Pre-trip receipt classification across 29, 30 and 31 days, five device timezones and daylight-saving changes; trip ownership remains anchored to the intended trip | `dbcbfc9` (prepaid receipts) |
| Client health probes use the small JSON prompt and reject unavailable model IDs, including the retired Volcano auto model, before another network request. The broker independently tests its allowed internal Volcano model. | `24f4ad1`, `e514402` |

## Gaps

For **67 other candidate commits**, the historical suite currently has no verified per-fix mapping. The categories below are triage hints derived from subjects. `git show --stat <sha>` and the commit body identify the files and intended change. Existing fixed-example browser coverage includes session refresh timing, account switching, cold pulls, receipt lines, visual themes and modal keyboard behavior. Such examples have their own evidence and are excluded from the property count. Mixed commits in the mapped table can contain additional uncovered behavior. A count of every individual historical bug remains undetermined.

- **AI extraction, onboarding, scan and model changes (12)** `e9c6eba`, `7050553`, `fb0889c`, `12c3216`, `9e27610`, `a09b6a6`, `5577b31`, `097b532`, `bcc6093`, `d1d0967`, `011dc48`, `ce37372`.
- **Android-labelled or emulator-specific history (15)** `3707596`, `1acbde1`, `e0199ea`, `a3e777b`, `df7046c`, `9ce635e`, `2677d9c`, `55846df`, `9a81a62`, `a0e9240`, `cc52f86`, `4443055`, `c0aefe0`, `ff64c46`, `8706ca9`.
- **Authentication, sharing, synchronization, credentials and remote services (9)** `0c53fe8`, `d58cd8d`, `8ddcc78`, `304a40f`, `60104fb`, `39b1e64`, `68efd81`, `aa81258`, `36467c6`.
- **Mixed change sets which need individual acceptance criteria (14)** `2e9e49b`, `c76408c`, `9c664dc`, `ea16431`, `a584b34`, `e2eb6aa`, `d2a538a`, `1b5d037`, `a4c5d47`, `9d4a3be`, `0493cd3`, `0b9375e`, `c841cd0`, `c6a0424`.
- **Receipts, settlement, currency, stats and exports (3)** `adc3c34`, `7324012`, `62a4ab8`.
- **Release, harness, Admin, remote configuration and mixed work (14)** `bbd1ea6`, `882de8e`, `8b1f38b`, `3215aad`, `2103852`, `47abf43`, `5aaa3f9`, `6e48b5f`, `2dc091e`, `31d3513`, `30aeaa3`, `efbd9db`, `fbae884`, `aa8aa9c`.

The following query reproduces the underlying source-history walk. The subject heuristic uses fix, bug, regression, stale, prevent, guard, harden, preserve, repair, leak, correct, wrong, missing, recover, restore, revert, clamp, resolve, stop, broken, avoid and solve, including common inflections. The body pass searches for bug, fix, regression, previously, incorrect, was broken, used to and failure phrases. Only local metadata was read.

```sh
git log --all --full-history --no-merges --format='%h %s' -- app-compact/src
```

## Android-labelled history and web applicability

All 42 candidates originally grouped by an Android or emulator subject were checked against their actual Compact file changes. A branch port can contain the same web-domain defect at a different SHA. The mapped table names the behaviors exercised by the present web client. The native targets require separate verification.

| Historical scope | Candidate SHAs | Verification boundary |
| --- | --- | --- |
| Browser-rendered shell, Scan sizing, scroll, timeline, weather and receipt currency | `2094dd1`, `25a4201`, `597f140`, `7233fe1`, `74ef33f`, `2c1fe02`, `a3e30db`, `9345383`, `1e5a17a`, `41e808a` | Generated UI cases exercise shared behaviors. Device-specific backdrop performance and frame timing require native measurement. |
| Shared account persistence, model catalog, currency, translations, splits and receipt decoding | `a81ef28`, `8eb1bd4`, `ab854ae`, `fe5bc2c`, `cc5cfc8`, `aab3f80`, `beae1f7`, `d7cb985`, `ccf3b3e` | Domain properties and the configured cold boot, classifier and receipt editor suites exercise the named web paths. |
| Receipt journal and reconnect, trip ownership and member creation | `3f35043`, `a2cfae0`, `666d139`, `9365ea7`, `90be142`, `429a982` | Classifier, offline and cloud-write suites exercise applicable web behavior. Earlier Android recovery of exhausted failures conflicts with the current journal contract, which keeps them visible. |
| Access-denial retries, attachment resets, backfill, human-readable JWT errors | `1acbde1`, `e0199ea`, `a3e777b`, `fc2cd0d`, `8023937` | The old unconditional permission retry is superseded by visible manual retry. The generated backfill suite covers the web receipt sweep in `fc2cd0d`. The other cases require their exact error and repair sequences. |
| Native hardware Back, app-kill camera recovery, cache cleanup, reachability, chooser cancellation, visual QA, login return and shell integration | `df7046c`, `9ce635e`, `2677d9c`, `55846df`, `9a81a62`, `a0e9240`, `cc52f86`, `c0aefe0`, `ff64c46`, `8706ca9` | Android bridge, lifecycle, back-stack, signing or target-specific UI needed. The web suite cannot establish that behavior. |
| Harness-only Compact runtime change | `3707596`, `4443055` | Only the version constant changed under `app-compact/src`. The Android QA harness and build are outside the web property count. |
