# AGENTS.md

`travel-expense` is a public, multi-user travel-expense product. `app-compact/`
is the active public client; `app-react/` is the parallel client; `app-admin-kanban/`
is the Admin frontend/BFF; `workers/credential-broker/` owns credentialed provider
calls. User instructions override this file; the global handbook owns generic
workflow and skill routing.

The shared handbook is `/Users/tommy_1/.codex/AGENTS.md`. Start with the named
client or service and expand to sibling clients only when a shared contract or
dependency is affected; keep all applicable cross-client checks below.

## Scope and evidence

- Work in this checkout's root (the directory containing this file), not a
  sibling checkout merely because an old handover names it. Inspect Git
  status first and preserve unrelated work. Use live Git/runtime/DB evidence over
  dated handover notes.
- Read `HANDOVER.md` before Admin, database, receipt-photo, or release work; read
  the app-local architecture/handover when changing that app. Read graph indexes
  only for broad architecture or symbol-flow questions, never as proof of current
  runtime state.
- This repository is public: never commit credentials, tokens, `.env`, generated
  deploy output, or local graph indexes. Keep secrets in the approved broker or
  vault; browser clients must not hold admin/service credentials. Admin browser
  traffic stays on same-origin `/api/admin/*`.

## Mandatory secret-exposure gates: before every commit, push and merge

These rules apply to every contributor, agent, branch and change in this public
repository. Run the applicable gate again immediately before each commit, push
and merge; an earlier clean scan does not cover later edits, generated output or
new commits. Stop that operation on a secret finding or when security-critical
scope cannot be verified. Record the checked scope, tool/configuration, outcome
and remaining limits without recording secret values. No scan can guarantee
absence under every possible encoding or circumstance.

- Never put real provider API keys, private/service-role tokens, passwords,
  signing secrets or privileged credentials in tracked source, configuration,
  examples, documentation, prompts, logs, tests, assets, client bundles or source
  maps. Use clearly synthetic placeholders/fixtures. Never echo secrets into
  terminal output, review comments, workflow logs or audit reports. Base64,
  `atob`, string splitting, minification, escaping and other obfuscation or
  encoding are **not** secret protection.
- Keep provider and privileged credentials server-side in the approved broker
  or vault. Browser code, browser storage and public build output must not hold
  them. Intentionally public publishable/anonymous client keys are a distinct
  category only when the provider documents that purpose and their permissions,
  RLS and intended publication are verified; never classify a provider secret
  or Supabase service-role key as public merely because a client uses it.
- Before **every commit**, inspect the staged diff and complete staged file
  contents, plus newly added/untracked files that could enter the commit. Check
  affected source/config/docs/tests and existing generated bundles/source maps;
  confirm ignored local secret files cannot enter the index or build inputs.
- Before **every push**, scan the exact outgoing commits and their reachable
  objects, including deleted/renamed files, commit messages and generated output.
  Inspect affected full history and public branches/PR refs when credentials,
  legacy hardcodes, deployment inputs or a suspected exposure are involved.
  Removing a value in the newest commit does not remove earlier exposure.
- Before **every merge**, check the proposed merged result and all commits/refs
  it introduces. Verify the relevant build/deployment artifacts and available
  workflow logs do not publish secrets, and that required secret-scan checks
  cover the actual reviewed revision. Missing retained logs or artifacts are
  coverage limits; do not call an unverified security-critical surface clean.
- Use approved local/project secret-scanning tooling with both provider-pattern
  checks and decoded/encoded detection, including common Base64/`atob`, escaped
  and split literals. When an incident credential is available through an
  authorized source, compare the exact sensitive value **in memory**; never put
  it in command-line arguments, output, reports, network search or third-party
  scanners. Do not install/upload to an unapproved scanner or validate a found
  credential through a paid or live provider request. If the required tooling or
  coverage is unavailable, block the commit/push/merge and report the exact gap.
- Design integrations with separate keys per consumer, least privilege,
  per-consumer budgets, explicit model allowlists and bounded retries/concurrency.
  Require deliberate authorization for paid image generation. Shared keys expand
  blast radius and make caller attribution difficult; never reuse one shared key
  as a shortcut across apps and agents.
- On exposure, stop the affected publication operation, preserve redacted
  evidence and use the authorized incident process for revocation/rotation and
  consumer updates. Keep a disabled exposed key disabled; do not simply re-enable
  it. History rewriting, branch/ref cleanup and deployment/cache cleanup require
  separate authorization and coordination. Deleting the current file or rewriting
  history does not revoke a credential or recall copies already taken.

Incident lesson (October 2026): the exact Travel-expense OpenRouter key was
recoverable from a Base64 `atob(...)` literal in public `index.html`, historical
commits and surviving public branches. OpenRouter recorded 67 FLUX 3 Image
requests costing **US$9.622 on October 24** against that key. Repository exposure
is confirmed; a specific theft, actor or causal link between that exposure and
those requests is not proven. Encoding and cleaning only the latest branch did
not protect the key. This policy requires human/agent compliance; these words
alone do not install hooks or enforce CI. Any automated enforcement must be
implemented and verified separately with authorization.


## Safety and data contracts

- Ask Boss before a live migration (`supabase db push` or migration repair), data
  deletion/rewrites, RLS weakening, credential/vault changes, paid usage beyond
  routine AI calls, Admin writes, R3 controls, or making `receipt-photos` private.
  Keep the legacy-row fallback and do not hide failing checks.
- Keep receipt `SourceID` identity/deduplication, active-trip scoping, and
  active-trip-only backup. Restore must remove secrets, cloud IDs, stale trip
  links, and unknown foreign trip IDs.
- Supabase is the public shared store; Notion is a mirror. Personal Notion pulls
  require the resolved active-trip `TripID` and database. Never restore a shared
  Notion database/password path for public users; credentials stay local or in
  the vault.
- Provider calls go through the Credential Broker. Preserve the selected-model
  contract: `429`, quota, and daily-limit failures are hard stops, not fallback
  opportunities. Health tests use the exact selected provider/model with
  `kind=test`, no fallback, and at most eight output tokens, except
  `openrouter/meta/muse-spark-1.3-contributor`: Boss approved its required
  16-token API minimum on 2026-10-10. This budget applies only to health tests;
  normal tasks retain strict JSON parsing and their existing output budgets.
- Compact automatic image routing is Muse Spark Contributor then MiMo-V2.6-Flash.
  Automatic text routing is free Nemotron 3 Super, North Mini Code, Apodex Mini,
  then paid Qwen3.7 Flash. Explicit category selections make one model attempt;
  errors stay visible. Hide direct Kimi/MiMo/Volcano from the Compact picker;
  preserve their other catalog surfaces. The approved Volcano LLM catalog is `doubao-seed-2.0-lite`,
  `doubao-seed-2.0-pro`, `minimax-m3`, `minimax-m2.7`,
  `doubao-seed-2.0-mini`, and `kimi-k3`; do not place Seedance in an LLM
  selector or probe.
- Persisted sync may requeue only retryable, non-exhausted, non-version-conflict
  work. Keep `40001` conflicts and exhausted failures visible. Successful merges
  preserve `supabaseId`; never auto-reload while a user may be editing.

## Change and verification

- Keep shared storage keys and public contracts compatible unless an approved
  migration changes them. For every app/code update, bump the touched app's
  visible `APP_VERSION` and matching package version in the same commit, as
  specified by `HANDOVER.md`'s Build Versioning Rule. Bump `APP_BUILD` for
  root-PWA cache changes.
- Run the smallest relevant checks first. For a touched web app, run its
  `typecheck`, `build`, `security:scan`, and smoke(s) for the changed flow. Run
  `db:policy:scan` plus a safe RLS smoke for policy/migration work; run broker
  checks for broker changes; use Android debug/QA only for Android work. UI work
  also needs a relevant mobile-sized browser check.
- Do not claim a release from a local build. GitHub Pages deploys from `main`;
  Admin production is a protected, explicitly dispatched workflow. Verify the
  intended source SHA and live target before reporting deployment success.
- Do not push, merge, dispatch a workflow, or deploy without Boss's explicit
  authorization. Stage only task-owned files. For docs/config-only work, use
  `git diff --check`; use GitNexus only when code-flow impact needs it.

## CI map

- `.github/workflows/deploy.yml` builds and deploys public Pages from `main`.
- `admin-console.yml` gates Admin, edge, clients, database, broker, and shared
  contracts; its production job requires the protected environment.
- The Netlify workflows build their named client on `main`; the receipt worker
  drains its bounded outbox on schedule or manual dispatch.
