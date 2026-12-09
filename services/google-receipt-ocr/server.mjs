import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const MAX_BODY = 3_334_000;
function sameSecret(a, b) {
  const hash = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
}

export async function visionText(image, fetcher = fetch) {
  const metadata = await fetcher('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' }, redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  if (!metadata.ok) throw new Error('Service identity unavailable');
  const { access_token: token } = await metadata.json();
  if (typeof token !== 'string' || !token) throw new Error('Service identity unavailable');
  const reply = await fetcher('https://vision.googleapis.com/v1/images:annotate', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(14000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [{ image: { content: image }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }] }] }),
  });
  if (!reply.ok) throw new Error('Vision unavailable');
  const result = (await reply.json())?.responses?.[0];
  if (!result || result.error) throw new Error('Vision unavailable');
  return String(result.fullTextAnnotation?.text || '').slice(0, 16000);
}

export function createReceiptServer({ secret = process.env.RECEIPT_OCR_BRIDGE_SECRET || '', recognize = visionText } = {}) {
  return createServer(async (req, res) => {
    function respond(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    }
    if (req.url !== '/receipt-ocr' || req.method !== 'POST') return respond(404, { error: 'Not found' });
    if (secret.length < 32) return respond(503, { error: 'OCR not configured' });
    if (!sameSecret(req.headers.authorization || '', 'Bearer ' + secret)) return respond(401, { error: 'Unauthorized' });
    if (Number(req.headers['content-length']) > MAX_BODY) return respond(413, { error: 'Image too large' });
    let body;
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > MAX_BODY) return respond(413, { error: 'Image too large' });
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return respond(400, { error: 'Invalid image request' });
    }
    const image = body?.image;
    if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || typeof image !== 'string' || image.length < 12 || image.length > 3_333_336 || image.length % 4
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)
      || !(image.startsWith('/9j/') || image.startsWith('iVBORw0KGgo'))) return respond(400, { error: 'Invalid image' });
    try {
      return respond(200, { text: await recognize(image) });
    } catch {
      return respond(502, { error: 'OCR unavailable' });
    }
  });
}
