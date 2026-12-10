import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { del, get, head, headMany, put } from '../server/storage.js';

// HTML sites are intentionally separate from Markdown shares. A 10 MB site is
// uploaded in bounded chunks so Vercel's request body limit is never exceeded.
// Keep legacy 12-char IDs working; new public links use a short, readable slug.
const ID = /^(?:[A-Za-z0-9_-]{12}|html-[a-z0-9]{5})$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const VERSION = /^[A-Za-z0-9_-]{8,48}$/;
const MAX_SITE_BYTES = 10 * 1024 * 1024;
const FAST_PUBLISH_BYTES = 900 * 1024;
const MAX_CHUNK_BYTES = 950_000;
const MAX_CHUNKS = 80;
const metaPath = id => 'html-sites/' + id + '/meta.json';
const chunkPath = (id, version, index) => 'html-sites/' + id + '/' + version + '/' + index + '.txt';

function respond(res, status, data) {
  res.status(status).json(data);
}
function parseBody(req) {
  if (typeof req.body !== 'string') return req.body;
  try { return JSON.parse(req.body); } catch { return null; }
}
function authorized(secret, hash) {
  if (typeof secret !== 'string' || !SECRET.test(secret) ||
      typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return false;
  return timingSafeEqual(createHash('sha256').update(secret).digest(), Buffer.from(hash, 'hex'));
}
async function readMeta(id) {
  const blob = await get(metaPath(id), { access: 'private', useCache: false });
  return blob?.statusCode === 200 && blob.stream
    ? new Response(blob.stream).json() : null;
}
async function writeMeta(id, metadata, overwrite = false) {
  await put(metaPath(id), JSON.stringify(metadata), {
    access: 'private', addRandomSuffix: false, allowOverwrite: overwrite,
    contentType: 'application/json', cacheControlMaxAge: 60,
  });
}
const SITE_CSP = [
  "sandbox allow-scripts allow-forms allow-pointer-lock allow-downloads allow-modals allow-top-navigation-by-user-activation",
  "default-src https: data: blob:",
  "script-src 'unsafe-inline' 'unsafe-eval' https: blob:",
  "style-src 'unsafe-inline' https: blob: data:",
  "connect-src https: wss: blob: data:",
  "img-src https: data: blob:",
  "font-src https: data: blob:",
  "media-src https: data: blob:",
  "worker-src blob: https:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

function routeBootstrap(id) {
  const prefix = id.startsWith('html-') ? '/play/' + id : '/slug/' + id;
  return '<script>' + [
    '(function(){',
    'var prefix=' + JSON.stringify(prefix) + ';',
    'function scoped(url){',
    ' if(typeof url!=="string"||!url.startsWith("/")||url.startsWith("//")||url===prefix||url.startsWith(prefix+"/"))return url;',
    ' return prefix+url;',
    '}',
    'var push=history.pushState, replace=history.replaceState;',
    'history.pushState=function(s,t,u){return push.call(this,s,t,scoped(u));};',
    'history.replaceState=function(s,t,u){return replace.call(this,s,t,scoped(u));};',
    'window.__FLOW_SITE_BASE__=prefix;',
    'window.__FLOW_SITE_ROUTE__=location.pathname.slice(prefix.length)||"/";',
    'document.addEventListener("click",function(e){',
    ' if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;',
    ' var a=e.target&&e.target.closest&&e.target.closest("a[href]");',
    ' if(!a||a.hasAttribute("download")||(a.target&&a.target!=="_self"))return;',
    ' var raw=a.getAttribute("href");',
    ' if(!raw||!raw.startsWith("/")||raw.startsWith("//"))return;',
    ' e.preventDefault();location.assign(scoped(raw));',
    '});',
    '})();',
  ].join('') + '</script>';
}
function injectBootstrap(html, id) {
  const bootstrap = routeBootstrap(id);
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, match => match + bootstrap);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, match => match + '<head>' + bootstrap + '</head>');
  if (/<!doctype[^>]*>/i.test(html)) return html.replace(/<!doctype[^>]*>/i, match => match + bootstrap);
  return bootstrap + html;
}
async function streamSite(res, id, metadata, raw = false) {
  if (!metadata?.version || !VERSION.test(metadata.version) ||
      !Number.isInteger(metadata.chunks) || metadata.chunks < 1 || metadata.chunks > MAX_CHUNKS) {
    return respond(res, 404, { error: 'Site not yet published' });
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', SITE_CSP);
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15, stale-while-revalidate=15');
  res.setHeader('ETag', '"' + metadata.version + '"');
  if (res.req.headers['if-none-match'] === '"' + metadata.version + '"') {
    res.status(304).end();
    return;
  }
  // Stream chunks rather than buffering a 10 MB response in a serverless
  // function, preserving both peak memory and hosted response-size limits.
  // Read a bounded window concurrently; preserve byte order and backpressure.
  // Chunk 0 goes first so the bootstrap delta is known before headers are
  // sent: with a verified total size, send an exact Content-Length. A
  // truncated stream then surfaces as a fetch error (retried by the player)
  // instead of rendering as a silently half-loaded page.
  const first = await get(chunkPath(id, metadata.version, 0), { access: 'private', useCache: false });
  if (!first?.stream || first.statusCode !== 200) {
    return respond(res, 503, { error: 'Site content unavailable' });
  }
  let firstPart = await new Response(first.stream).text();
  const firstBytes = Buffer.byteLength(firstPart, 'utf8');
  if (!raw) firstPart = injectBootstrap(firstPart, id);
  if (Number.isInteger(metadata.size) && metadata.size >= 1) {
    const total = metadata.size - firstBytes + Buffer.byteLength(firstPart, 'utf8');
    if (total >= 0) res.setHeader('Content-Length', String(total));
  }
  if (!res.write(firstPart)) await once(res, 'drain');
  const windowSize = 4;
  for (let start = 1; start < metadata.chunks; start += windowSize) {
    const parts = await Promise.all(Array.from({ length: Math.min(windowSize, metadata.chunks - start) }, (_, offset) =>
      get(chunkPath(id, metadata.version, start + offset), { access: 'private', useCache: false })));
    for (let offset = 0; offset < parts.length; offset++) {
    const index = start + offset;
    const blob = parts[offset];
    if (!blob?.stream || blob.statusCode !== 200) {
      if (!res.headersSent) return respond(res, 503, { error: 'Site content unavailable' });
      throw new Error('Published site missing chunk ' + index);
    }
    const part = await new Response(blob.stream).text();
    if (!res.write(part)) await once(res, 'drain');
    }
  }
  res.end();
}

export default async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST, PUT, DELETE');
    return respond(res, 405, { error: 'Method not allowed' });
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN && !process.env.DATABASE_URL) {
    return respond(res, 503, { error: 'Cloud storage is not configured' });
  }
  try {
    if (req.method === 'GET') {
      const id = req.query?.id;
      if (typeof id !== 'string' || !ID.test(id)) return respond(res, 404, { error: 'Site not found' });
      const meta = await readMeta(id);
      if (!meta) return respond(res, 404, { error: 'Site not found' });
      // Tiny authoritative readiness response. The client must validate a
      // committed version before offering a URL to other people.
      if (req.query?.status === '1') {
        res.setHeader('Cache-Control', 'no-store, max-age=0');
        return meta.version && VERSION.test(meta.version)
          ? respond(res, 200, { published: true, version: meta.version })
          : respond(res, 404, { error: 'Site not yet published' });
      }
      // Hosted subroutes resolve to the same immutable SPA document. Validate
      // route metadata; it must never be used to address arbitrary Blob paths.
      const route = req.query?.route;
      if (route !== undefined && (typeof route !== 'string' || route.length > 2048 ||
          !route.startsWith('/') || route.startsWith('//') || /[\\\\\u0000-\u001f]/.test(route))) {
        return respond(res, 400, { error: 'Invalid preview route' });
      }
      return await streamSite(res, id, meta, req.query?.raw === '1');
    }
    const origin = req.headers.origin;
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    if (origin && (!host || new URL(origin).host !== host)) {
      return respond(res, 403, { error: 'Invalid origin' });
    }
    if (Number(req.headers['content-length'] || 0) > 1_600_000) {
      return respond(res, 413, { error: 'Chunk too large' });
    }
    const body = parseBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return respond(res, 400, { error: 'Invalid JSON request' });
    }
    if (req.method === 'POST') {
      // Small pages publish in a single HTTP round trip instead of
      // create -> chunk -> commit -> readiness polling. For large HTML the
      // existing chunked PUT pipeline remains available up to 10 MiB.
      const inline = Object.hasOwn(body, 'html');
      if (inline && (typeof body.html !== 'string' ||
          !body.html.length || Buffer.byteLength(body.html, 'utf8') > FAST_PUBLISH_BYTES)) {
        return respond(res, 413, { error: 'Inline HTML must be between 1 byte and 900 KiB' });
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        const id = 'html-' + (randomBytes(4).readUInt32BE(0) % 60_466_176).toString(36).padStart(5, '0');
        const secret = randomBytes(32).toString('base64url');
        const metadata = {
          ownerHash: createHash('sha256').update(secret).digest('hex'),
          createdAt: Date.now(),
        };
        try {
          await writeMeta(id, metadata);
        } catch (error) {
          const code = String(error?.code || error?.message || '');
          if (/already.exists|already_exists|conflict|409/i.test(code)) continue;
          throw error;
        }
        if (inline) {
          const version = randomBytes(16).toString('hex');
          try {
            await put(chunkPath(id, version, 0), body.html, {
              access: 'private', addRandomSuffix: false, allowOverwrite: false,
              contentType: 'text/plain; charset=utf-8', cacheControlMaxAge: 60,
            });
            await writeMeta(id, { ...metadata, version, chunks: 1,
              size: Buffer.byteLength(body.html, 'utf8'), updatedAt: Date.now() }, true);
            return respond(res, 201, { id, secret, published: true, version });
          } catch (error) {
            // A partial inline publish must never leave a stale, copyable URL.
            await del(metaPath(id)).catch(() => {});
            await del(chunkPath(id, version, 0)).catch(() => {});
            throw error;
          }
        }
        return respond(res, 201, { id, secret });
      }
      return respond(res, 503, { error: 'Could not allocate a unique site URL. Retry.' });
    }
    const { id, secret } = body;
    if (typeof id !== 'string' || !ID.test(id)) {
      return respond(res, 404, { error: 'Site not found' });
    }
    const meta = await readMeta(id);
    if (!meta) return respond(res, 404, { error: 'Site not found' });
    if (!authorized(secret, meta.ownerHash)) {
      return respond(res, 403, { error: 'Only the publisher can change this site' });
    }
    if (req.method === 'DELETE') {
      // Prior versions are not referenced by the public URL. Deleting them is
      // best-effort cleanup; the metadata must be removed to revoke access.
      await del(metaPath(id));
      return respond(res, 200, { revoked: true });
    }
    if (body.action === 'inline') {
      if (typeof body.html !== 'string' || !body.html.length || Buffer.byteLength(body.html, 'utf8') > FAST_PUBLISH_BYTES) {
        return respond(res, 413, { error: 'Inline HTML must be between 1 byte and 900 KiB' });
      }
      const version = randomBytes(16).toString('hex');
      await put(chunkPath(id, version, 0), body.html, {
        access: 'private', addRandomSuffix: false, allowOverwrite: false,
        contentType: 'text/plain; charset=utf-8', cacheControlMaxAge: 60,
      });
      await writeMeta(id, { ...meta, version, chunks: 1, size: Buffer.byteLength(body.html, 'utf8'), updatedAt: Date.now() }, true);
      return respond(res, 200, { published: true, version });
    }
    if (body.action === 'chunk') {
      const { version, index, text } = body;
      if (typeof version !== 'string' || !VERSION.test(version) ||
          !Number.isInteger(index) || index < 0 || index >= MAX_CHUNKS ||
          typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_CHUNK_BYTES) {
        return respond(res, 413, { error: 'Invalid site chunk' });
      }
      await put(chunkPath(id, version, index), text, {
        access: 'private', addRandomSuffix: false, allowOverwrite: true,
        contentType: 'text/plain; charset=utf-8', cacheControlMaxAge: 60,
      });
      return respond(res, 200, { received: index });
    }
    if (body.action === 'commit') {
      const { version, chunks, size } = body;
      if (typeof version !== 'string' || !VERSION.test(version) ||
          !Number.isInteger(chunks) || chunks < 1 || chunks > MAX_CHUNKS ||
          !Number.isInteger(size) || size < 1 || size > MAX_SITE_BYTES) {
        return respond(res, 413, { error: 'Invalid site version' });
      }
      // Never promote an incomplete upload. Count actual Blob bytes instead of
      // trusting the browser's declared size.
      let actual = 0;
      const parts = await headMany(Array.from({ length: chunks }, (_, index) => chunkPath(id, version, index)));
      for (const blob of parts) {
        if (!blob) return respond(res, 409, { error: 'Upload is incomplete' });
        actual += blob.size;
        if (actual > MAX_SITE_BYTES) return respond(res, 413, { error: 'Site exceeds 10 MB' });
      }
      if (actual !== size) return respond(res, 409, { error: 'Uploaded byte count mismatch' });
      await writeMeta(id, { ...meta, version, chunks, size, updatedAt: Date.now() }, true);
      return respond(res, 200, { published: true, version });
    }
    return respond(res, 400, { error: 'Unknown update action' });
  } catch (error) {
    console.error('HTML site request failed', error);
    if (res.headersSent) { res.destroy(error); return; }
    return respond(res, 500, { error: 'Cloud site request failed. Retry the upload.' });
  }
}
