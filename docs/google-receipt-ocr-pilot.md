# Google receipt OCR pilot (Compact 0.41.0)

Purpose: opt-in OCR in the existing Scan tab. The current scan routes, data
store, provider selections and save flow are unchanged. No browser-only
credential, Google API key, generated account key or raw OCR text in the ledger.
The user deliberately submits one image and can inspect the extracted text
before opening the existing receipt confirmation form.

## Before a separate staging deployment

- Obtain approval for Google Cloud project and Billing, Cloud Run, Broker
  configuration/secret, and deployment. Use an isolated test project, and read
  the billing-account Vision reports before use. No production change is
  required to run synthetic tests. Vision pricing, compute/egress, and Cloud
  Run/Artifact Registry billing are independent. Do not upload real receipts
  during acceptance testing.
- Enable the Vision API. Deploy the directory services/google-receipt-ocr to
  a scale-to-zero staging Cloud Run service on its own dedicated runtime
  service account. Use the runtime identity (metadata token); grant only
  permissions needed to consume Vision in the intended project. Do not export
  a Google service-account JSON key or set GOOGLE_APPLICATION_CREDENTIALS.
- Configure a unique randomly generated server-to-server bearer secret as
  RECEIPT_OCR_BRIDGE_SECRET through Secret Manager and the existing Broker's
  approved secret mechanism. The bridge is publicly reachable at the network
  layer but rejects unauthorized requests before reading the image or calling
  Vision; it does not expose the secret to the client. Restrict Cloud Run
  resources, rotate a suspected leaked secret immediately, and never expose the
  bridge secret as a client environment variable. A leaked bridge secret can
  bypass the Broker budget, so this is not a Cloud billing cap.
- Set Broker vars RECEIPT_OCR_BRIDGE_URL to the exact https run.app URL with
  /receipt-ocr, and RECEIPT_OCR_OWNER_ID to just the intended Supabase Auth UUID.
  Existing Broker CORS and verified-Supabase-user requirements apply. Ensure its
  existing RATE_LIMITER Durable Object binding is live. Do not attempt a
  rolling reset or change the binding mid-month. Test a signed-out and a
  different identity before any OCR calls.
- The Broker reserves one unit per exact input before the relay call; the
  existing Durable Object stores only SHA-256 image hashes and limits the
  entire configured pilot to 200 requests per UTC month, atomically across
  instances. A duplicate exact input returns 409; the 201st unique attempt
  returns 429. Failures can consume a reservation conservatively. No automatic
  retry, Gemini fallback, or upload to Google Storage. Google bills per
  processed image/feature and accounting windows can differ: inspect all
  other use on the same Cloud Billing account. Monthly objects retain up to
  200 hashes each; set a retention policy before a broader rollout.
- Only after the Broker and bridge are ready, enable
  VITE_GOOGLE_RECEIPT_OCR=1 in Compact staging. The control is off by default.
  The client build flag is not authorization. Test in a mobile viewport; then
  run one authorized synthetic Vision request and verify result, quota delta
  and billing report. Do not treat a mock as live API/identity validation.

Local checks:
- node --test workers/credential-broker/test/google-receipt-ocr.test.mjs services/google-receipt-ocr/server.test.mjs
- cd app-compact; node --experimental-strip-types --test scripts/google-receipt-ocr.test.ts
- From app-compact, build with and without VITE_GOOGLE_RECEIPT_OCR=1 and run typecheck, security:scan, existing Scan smoke and new Google OCR smoke.

Verified in the isolated checkout on Node 22.23.5: Compact typecheck, default
build hiding the control, enabled build showing it, repository secret scan,
two mobile-width Chromium tests (new OCR and existing Scan). Three parser
tests, five mock Broker/bridge tests and the existing Broker self-test passed.
No production deployment, Google API call, live account, Cloud Run IAM or
physical-phone camera behavior was verified.

Receipt parsing binds amount and currency on the same labelled total line.
Unsupported or conflicting totals stay blank; a card currency elsewhere on
the receipt is never used to label the purchase amount.

## Hong Kong staging acceptance, December 8, 2026

- Compact 0.41.1 shows a separate Google Cloud Vision card with native camera and
  gallery choices, local preview, and explicit Send. Oversized supported JPG/PNG
  images are prepared locally. Existing scan routes remain unchanged.
- Cloud Run revision travel-expense-ocr-stage-00001-wmf in asia-east2 is private
  under IAM, scale-to-zero, max one instance and concurrency one. Attached
  identity obtains the actual Vision access token. Request without Google
  identity returned 403; Google identity without the relay credential returned
  401. Authorized synthetic OCR returned 200 and correctly read HKD 49.50.
- An auth-only, loopback staging preview is separate from the production app.
  It permits only the supplied synthetic receipt and blocks production ledger
  calls. Anonymous OCR returned 401. Interactive owner login and end-to-end
  receipt confirmation through that authenticated preview remain to be verified.
- No production deployment, Cloudflare Worker rollout, receipt upload, migration,
  or push. Cloud Run/Build/registry/Secret Manager usage is separate from Vision.

## Account isolation and rollout gate (Compact 0.41.3)

- Google Sign-In establishes an app identity. OCR never sends a Google user token,
  cloud file ID, Google user email or Drive/Gmail scope; Google receives only the
  explicitly selected image from the dedicated service identity. The existing
  personal AI sign-in attestation is separate and checks Google UserInfo.
- The screen, editor draft and pending scan results are keyed by app account and
  trip, including when two accounts have the same trip ID. The client refuses an
  OCR upload or discards a response when the session belongs to another account.
  The server independently checks the signed-in app user against the pilot owner
  before quota reservation or Vision. It accepts only an inline image payload.
- OCR drafts start with private visibility and no pasted OCR transcript or
  attached photo. The review form shows this choice; an intentional shared
  expense still follows normal trip visibility rules. A small same-format
  upload was originally allowed to retain metadata; Compact 0.41.4 now rasterizes
  every selected image before upload, as detailed below.
- Do not publish or accept real receipts until the deployed data backend's
  ownership policies and private photo access are independently verified with
  two unrelated isolated accounts, including sign-out, same-device switching,
  and the existing signed-photo URL lifetime. The unsigned OCR relay denies
  access independently of this separate Travel Expense storage validation.


## Local security remediation, December 9, 2026 (Compact 0.41.4)

Work was completed in the actual Mac checkout, preserving its existing uncommitted
0.41.3 OCR/account-binding changes and unrelated files. Nothing was pushed or deployed.
Production OCR configuration was not changed; the feature remains off by default.

Changes:
- Every selected OCR JPG/PNG is decoded and rasterized locally, including small files.
  Original EXIF/GPS/ancillary metadata and filenames are not forwarded. A synthetic PNG
  containing a valid tEXt metadata chunk is previewed successfully; the upload contains
  the re-encoded image and no original metadata marker. Upload still requires explicit
  Send. This does not remove text or location visibly printed within the image itself.
- Supabase Storage signed photo URLs no longer enter localStorage/IndexedDB snapshots.
  In-memory previews, account-scoped thumbnails, photo paths and original local image
  data remain usable. Normal pulls sign photos with the initiating account for 900 seconds;
  export signing remains 60 seconds. Already issued bearer links are not revoked by logout
  and can remain usable until expiration. Previously persisted links are removed on the
  next snapshot save; this is not a deletion of existing device data or browser HTTP cache.
- Prepared `supabase/migrations/20261209090000_restore_receipt_rpc_only_writes.sql`
  locally. It repeats the canonical revoke of direct INSERT/UPDATE/DELETE on receipts
  from authenticated; it does not change rows, policies, shared-trip visibility or the
  legacy-row read fallback. No production permission was changed.

Verification boundaries:

| Evidence | Result and limit |
| --- | --- |
| Code reviewed | OAuth requests add no Drive/Gmail scopes; callback paths discard incidental query/hash state. Supabase session-bound data clients retain their initiating token; existing account/trip guards reject stale OCR results. Google Vision receives inline image content through the service identity, without a Google user token. Actual provider-side OAuth settings and consent scopes were not inspected. |
| Local browser fixtures | 33 existing account-scope/session/privacy cases passed. Final targeted run passed 8 cases: full-App two-account UI fixture, OCR, existing Scan and five OAuth redirect/no-extra-scope cases. Same local trip/receipt IDs intentionally collide between the two accounts; distinct photos, B edits/reload, logout/reload and A draft cancellation remain isolated. The auth hook is synthetic; this does not exercise real Google login. Mobile OCR screenshot inspected at 390px. |
| Local database fixtures | `python3 scripts/run-local-isolation.py` replays repository migrations in disposable PostgreSQL over a private Unix socket. Both mutually unshared synthetic identities read/edit only their own trips, receipts/photo metadata and objects; anonymous reads/writes and cross-account actions are denied. Original shared-trip/private-receipt smoke passes. A grant-drift fixture reproduces UPDATE and verifies the prepared revoke while leaving the receipt RPC callable. Auth/Storage platform tables are local shims; only pg_net/pg_cron extension loader statements are omitted. No live DB URL is accepted. This is PostgreSQL RLS evidence, not hosted Auth or Storage service verification. |
| Other local checks | Compact typecheck, enabled and disabled builds, secret scan, scoped persistence, three OCR parser tests, photo-pull contracts across 13 ledger sizes, five broker/bridge mock tests, broker syntax/self-test, migration policy scan, cross-client shared-ledger contract and diff checks passed. The build artifacts were inspected to confirm OCR label absent when disabled and present when enabled. |
| Deployed policy definitions, read only | Inspected pg_policies, RLS flags, grants, helper function definitions, role memberships and receipt bucket configuration on the linked Supabase project. Trips/receipts/photo metadata have RLS and FORCE RLS; anon lacks SELECT grants. Bucket is private, 6 MB, JPG/PNG/WebP. Trip membership/owner checks and private-receipt guards exist; app roles do not inherit the named privileged helper roles. No application rows, photo bytes or signed links were retrieved. |

Unresolved release blockers:
- Deployed authenticated still has direct receipt UPDATE and an owner/editor-bound UPDATE
  policy. The repository canonical baseline revokes this permission. This is a confirmed
  versioned-write contract drift, not evidence of cross-account disclosure. The repair SQL
  is prepared and fixture-tested only; it requires a separately authorized deployment.
- The runbook's IAM-private Cloud Run staging service requires a Google-signed ID token,
  but the current Worker relay implements only its application bearer secret. That relay
  is not sufficient to invoke the documented private service. Keep IAM private and OCR
  disabled; do not add a service-account key or make the service public to bypass this gate.
  [Cloud Run service authentication](https://docs.cloud.google.com/run/docs/authenticating/service-to-service)
  documents a separate X-Serverless-Authorization identity header when custom bearer
  authorization is already used. No identity federation, role grants or token minting was
  performed here. The named service was not found in the currently selected CLI project;
  the actual staging project and effective IAM/service-account bindings remain unverified.
- Runtime source uses the attached metadata identity and one DOCUMENT_TEXT_DETECTION
  request. Least-privilege IAM still needs inspection on the actual staging project:
  dedicated runtime account, no broad Owner/Editor/Viewer or unrelated storage access,
  only required API consumption and any specifically referenced secret access. Follow
  [Vision authentication](https://docs.cloud.google.com/vision/docs/authentication) for
  identity and quota-project requirements; this session did not grant roles or validate
  effective permissions through a paid Vision call.
- Real Google OAuth completion, deployed redirect allowlist/provider scopes, and the
  actual private Storage HTTP signer/download/expiry behavior need a controlled private
  staging fixture with two mutually unshared app identities and synthetic images. Separate
  successful local UI and PostgreSQL tests do not constitute that full hosted flow.

No production data probes/writes, real receipts, password use, credentials, migrations,
role changes or deployments were performed. Local fixture success does not establish
that production database isolation or Google login is fully verified.
