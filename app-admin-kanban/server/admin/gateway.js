import { adminEdgeUrl, callSignedEdge } from './edge.js';
import { resolveGatewayRoute, validateGatewayBody } from './gateway-routes.js';
import { handler, HttpError, readJson, send } from './http.js';
import { fixedAdminRoute } from './routes.js';
import { requireAdminSession } from './session.js';

import { cancelBody, readAdminPhoto } from '../../shared/adminPhoto.js';

const INTERNAL_PATH_PARAM = '__admin_path';
const SAFE_PATH_RE = /^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/;

function invalidAdminRoute() {
  throw new HttpError('NOT_FOUND', 'Admin route not found', 404);
}

function decodedInternalPathValues(search) {
  const values = [];
  for (const pair of search.slice(1).split('&')) {
    if (!pair) continue;
    const equals = pair.indexOf('=');
    const rawName = equals < 0 ? pair : pair.slice(0, equals);
    let name;
    try {
      name = decodeURIComponent(rawName.replace(/\+/g, ' '));
    } catch {
      continue;
    }
    if (name !== INTERNAL_PATH_PARAM) continue;
    if (rawName !== INTERNAL_PATH_PARAM) invalidAdminRoute();

    const rawValue = equals < 0 ? '' : pair.slice(equals + 1);
    let value;
    try {
      value = decodeURIComponent(rawValue.replace(/\+/g, ' '));
    } catch {
      invalidAdminRoute();
    }
    if (rawValue !== encodeURIComponent(value)) invalidAdminRoute();
    values.push(value);
  }
  return values;
}

function canonicalAdminRequest(requestUrl) {
  const paths = decodedInternalPathValues(requestUrl.search);
  if (paths.length !== 1) invalidAdminRoute();

  const [value] = paths;
  if (!SAFE_PATH_RE.test(value)
    || value.split('/').some((segment) => segment === '.' || segment === '..')) {
    invalidAdminRoute();
  }

  const browserPathname = `/api/admin/${value}`;
  if (requestUrl.pathname !== browserPathname) invalidAdminRoute();

  const canonical = new URL(requestUrl);
  canonical.pathname = browserPathname;
  canonical.searchParams.delete(INTERNAL_PATH_PARAM);
  return canonical;
}

function validEdgeEnvelope(payload, requestId) {
  const meta = payload?.meta;
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    && typeof payload.ok === 'boolean'
    && Object.hasOwn(payload, 'data')
    && Object.hasOwn(payload, 'error')
    && meta && typeof meta === 'object' && !Array.isArray(meta)
    && meta.requestId === requestId
    && typeof meta.generatedAt === 'string'
    && Array.isArray(meta.warnings)
    && meta.warnings.every((warning) => typeof warning === 'string');
}

export default function adminGateway(req, res) {
  let requestUrl;
  try {
    requestUrl = canonicalAdminRequest(new URL(req.url, 'https://travel-expense-admin-kanban.vercel.app'));
  } catch (error) {
    return handler(req, res, async () => { throw error; });
  }
  const fixedRoute = fixedAdminRoute(requestUrl.pathname);
  if (fixedRoute) return fixedRoute(req, res);

  return handler(req, res, async (requestId) => {
    const route = resolveGatewayRoute(requestUrl.pathname, req.method, requestUrl.searchParams);
    const session = await requireAdminSession(req, { mutation: route.mutation === true });
    // Report the already verified lease. This never refreshes an idle
    // session by itself, and never exposes a cookie, identifier or hash.
    if (Number.isFinite(Date.parse(session.idleExpiresAt))) {
      res.setHeader('X-Admin-Idle-Expires-At', new Date(session.idleExpiresAt).toISOString());
    }
    const body = route.mutation
      ? validateGatewayBody(route.bodyKind, await readJson(req, route.bodyLimit))
      : undefined;
    let upstream;
    try {
      upstream = await callSignedEdge({
        actor: session.actor,
        baseUrl: adminEdgeUrl(),
        body,
        method: req.method,
        query: route.query,
        requestId,
        route: route.edgeRoute,
        retryRead: route.responseType !== 'stream',
        sessionHash: session.tokenHash,
      });
    } catch (error) {
      const redirected = error instanceof Error && error.message === 'Signed Edge request redirect rejected';
      throw new HttpError(
        'UPSTREAM_UNAVAILABLE',
        redirected ? 'Admin Edge redirect rejected' : 'Admin Edge unavailable',
        redirected ? 502 : 503,
        { retryable: true },
      );
    }

    if (route.responseType === 'stream' && upstream.ok) {
      if (upstream.headers.get('x-admin-request-id') !== requestId) {
        cancelBody(upstream);
        throw new HttpError('UPSTREAM_UNAVAILABLE', 'Receipt photo response provenance is invalid', 502, { retryable: true });
      }
      const { type: contentType, bytes: payload } = await readAdminPhoto(upstream).catch(() => {
        throw new HttpError('UPSTREAM_UNAVAILABLE', 'Receipt photo response is invalid', 502, { retryable: true });
      });
      const bytes = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
      res.statusCode = 200;
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Admin-Request-Id', requestId);
      res.end(bytes);
      return;
    }

    const payload = await upstream.json().catch(() => null);
    if (!validEdgeEnvelope(payload, requestId) || (upstream.ok && payload.ok !== true)) {
      throw new HttpError('UPSTREAM_UNAVAILABLE', 'Admin Edge returned an invalid response', 502, { retryable: true });
    }
    send(res, upstream.status, payload, requestId);
  });
}
