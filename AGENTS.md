# AGENTS.md

`travel-expense` is a public, multi-user travel-expense product. `app-compact/`
is the active public client; `app-react/` is the parallel client; `app-admin-kanban/`
is the Admin frontend/BFF; `workers/credential-broker/` owns credentialed provider
calls. Start with the named client or service; expand to siblings only when a
shared contract changes.

- Read `HANDOVER.md` before Admin, database, receipt-photo or release work, and
  the app-local architecture/handover when changing that app.
- Admin browser traffic stays on same-origin `/api/admin/*`; browser code and
  storage never hold provider, admin or service-role credentials.

## Secrets (public repo)

Enforced by code: `scripts/security-scan.mjs` (provider patterns plus Base64/
`atob`, escaped and split literals), `.githooks/` (pre-commit `--staged`,
pre-push `--range` of outgoing commits, plus the version rule; enable with
`git config core.hooksPath .githooks`) and `.github/workflows/guardrails.yml`.
The scan covers text; what it cannot decide stays with you:

- Never validate a found credential with a live or paid provider call, and never
  print, pass on a command line or upload a secret value; redact evidence.
- On exposure: stop the publication step and tell Boss. Rotation, keeping a
  disabled key disabled, history rewrites and branch/deploy cleanup each need
  Boss's authorization. Deleting the file does not revoke the key.
- One key per consumer with its own budget and model allowlist; paid image
  generation needs deliberate authorization.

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
  Notion database/password path for public users.
- Provider calls go through the Credential Broker. `429`, quota and daily-limit
  failures are hard stops, not fallback opportunities; health tests use the exact
  selected provider/model with `kind=test` and no fallback.
- Compact automatic image routing is Muse Spark Contributor then MiMo-V2.6-Flash.
  Automatic text routing is free Nemotron 3 Super, North Mini Code, Apodex Mini,
  then paid Qwen3.7 Flash. Explicit category selections make one model attempt;
  errors stay visible.
- Persisted sync may requeue only retryable, non-exhausted, non-version-conflict
  work. Keep `40001` conflicts and exhausted failures visible. Successful merges
  preserve `supabaseId`; never auto-reload while a user may be editing.

## Change and verification

- Keep shared storage keys and public contracts compatible unless an approved
  migration changes them. Bump `APP_BUILD` for root-PWA cache changes (each app's
  `typecheck` fails until its `APP_VERSION` and package version are bumped together).
- For a touched web app run its `typecheck`, `build` and the smoke for the changed
  flow; `db:policy:scan` plus a safe RLS smoke for policy/migration work; broker
  checks for broker changes; a mobile-sized browser check for UI work.
- Do not claim a release from a local build: verify the deployed source SHA and
  live target. Admin production is a protected, explicitly dispatched workflow;
  dispatching or deploying needs Boss's authorization.
