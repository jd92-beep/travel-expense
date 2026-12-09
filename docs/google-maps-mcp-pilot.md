# Google Maps MCP receipt-place pilot (Compact 0.42.0)

The optional pilot lets a signed-in owner open **用 Google Maps 核對店舖** under the
store field in the existing receipt editor (including the OCR review). It does
not change the receipt, put provider content in the ledger, infer a location
from image metadata, call a model, launch a lookup automatically, or modify
Google user OAuth scopes.

## Architecture and guards

- Build flag: `VITE_GOOGLE_MAPS_MCP=1`. Omitted means disabled. The credential
  is never a Vite variable. Do not put the key in this public repository, a
  browser bundle, chat, test traces or command arguments.
- Worker route: `POST /receipt-place-match`. Backend-only bindings:
  `GOOGLE_MAPS_MCP_API_KEY` and `GOOGLE_MAPS_MCP_OWNER_ID` (one Supabase account
  UUID, matched to the live verified session). Both config and existing atomic
  limiter are mandatory; cap 60 provider attempts per UTC day. No query/response
  storage, diagnostics echo, provider retries, fallback provider, or redirects.
- The user enters a public city or business address and explicitly submits the
  displayed shop name. The worker accepts only `merchant` and `locality`, with
  limits, and forwards only one joined public query using the fixed official
  `https://mapstools.googleapis.com/mcp` endpoint, Google Maps API key header,
  and `tools/call` → `resolve_names`. No Supabase or Google user token goes to
  Maps. The Worker returns only a high-confidence Place ID or null. Low confidence
  or no match never sets a merchant or location. The app provides an opt-in
  ordinary Maps link for manual verification. The destination is fixed
  `www.google.com/maps/search/`, with escaped query parameters and no referrer.
- No receipt write, new database column, organization/contact change, billing
  enablement, provider entitlement or deployment is required for a local fixture.
  A real Demo Key is a personal-account, no-charge development credential; the
  account owner must finish Google's terms flow. Don't put a Demo Key into a
  production environment.

## Verify

```sh
node --test workers/credential-broker/test/google-maps-mcp.test.mjs
cd app-compact
VITE_GOOGLE_MAPS_MCP=1 node scripts/run-with-dev-server.mjs -- ./node_modules/.bin/playwright test tests/google-maps-mcp-smoke.spec.cjs --workers=1 --reporter=line
```

The live case is **opt-in** and does not test real Supabase, deploy a worker, use
a real receipt or account, or issue more than one external call. Put only
`TRAVEL_MAPS_MCP_LIVE=1` and `GOOGLE_MAPS_MCP_API_KEY` into a protected
environment file held outside the project. Use the exact local file path in the
example below, never the credential. The key enters only the Node test runner;
the safe wrapper does not pass it to Vite. The browser uses the real app UI and
worker handler; only Auth and the limiter are synthetic, and the Maps request
resolves the fixed Googleplex example.

```sh
cd app-compact
VITE_GOOGLE_MAPS_MCP=1 node scripts/run-with-dev-server.mjs -- \
  node --env-file=/absolute/private/path/maps-demo.env node_modules/@playwright/test/cli.js \
  test tests/google-maps-mcp-smoke.spec.cjs --grep 'live Maps MCP demo' --workers=1 --reporter=line
```

Official references: [Resolution MCP examples](https://developers.google.com/maps/ai/maps-experience-agent-tools/resolution-api#use_the_resolution_api_with_mcp),
[Maps URLs](https://developers.google.com/maps/documentation/urls/get-started),
[Maps Demo Key](https://developers.google.com/maps/demo-key),
[Google Maps attribution](https://developers.google.com/maps/ai/maps-experience-agent-tools/attribution).

## Itinerary route estimates (Compact 0.42.1)

Single-place links, current on-demand map preview and turn-by-turn links do not
use MCP. The timeline now provides two universal Google Maps directions links
between eligible stops. The mobile operating system opens the Google Maps app
when available/configured, otherwise the web version. Do not treat the timeline's
scheduled free time as a provider travel estimate.

Owner-only live estimates are configured with the frontend
`VITE_GOOGLE_MAPS_MCP_ROUTES=1` and backend `GOOGLE_MAPS_MCP_ROUTES_ENABLED=1`,
with the existing exact owner ID and backend key bindings. The user explicitly
enables the selected day before any calls; visible legs then populate without
clicking the navigation links. Only origin, destination and (when reliable and
future) departure time are sent. Past or untimed legs explicitly show current
departure estimates. Transit runs only within Google's supported planning window
(with a one-day margin); if unavailable, direct Maps links remain. Gaps across
flights, optional placeholders and receipt-derived stops are not inferred.

The backend calls official MCP `compute_routes` separately for `DRIVE` and
`TRANSIT` with alternatives, selects the shortest returned duration in each
mode, and includes a safe Google Maps attribution link. No guarantee this is a
globally quickest route. Default is traffic unaware (Essentials SKU), no
polyline or AI model, no logs or persistent route/result cache, no GPS or receipt
metadata. A separate atomic cap permits at most 40 upstream route attempts per
UTC day; each leg can use two. Results are cleared on switching account or
trip. Google Maps Demo Key is for local isolated tests only, not production.

Verification: `node --test workers/credential-broker/test/itinerary-route-mcp.test.mjs`,
`npm run test:journey-tools`, and the Compact
`tests/itinerary-route-times-smoke.spec.cjs` with the frontend flag. The
opt-in live browser case uses only two fixed public Hong Kong sites, synthetic
Supabase and limiter, and the real Maps MCP endpoint. Never put the demo key in
the repo or frontend; use the same ephemeral `node --env-file` approach above.

Reminder-only entries stay in the timeline, including entries imported as a
sight or with a guessed address. They are not waypoints for route estimates or
whole-day direction links. An explicitly named, genuine restaurant remains
eligible as a destination.

## Itinerary visual refinement (Compact 0.42.2)

One measured rail connects the actual stop marker centers even when a route
estimate changes the space above a destination. Stops, route rows and schedule
gaps share the content inset. The two navigation targets remain equal-width
and stack at a narrow content width; the dates, estimate controls and small
source links retain the chosen theme. Reminders remain editable but are styled
separately, and don't expose erroneous imported addresses or appear on the map.
`tests/itinerary-layout-smoke.spec.cjs` covers the retained 27 themes plus default
views, geometry, narrow bilingual labels, and a missing route mode without
disabling direct Google Maps links. Captures use only synthetic itinerary data.
