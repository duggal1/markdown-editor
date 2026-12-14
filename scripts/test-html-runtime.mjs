import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import ts from 'typescript';

const apiSource = readFileSync(new URL('../api/site.js', import.meta.url), 'utf8');
const blobs = new Map();
const blobOps = {
  async put(path, data) {
    blobs.set(path, typeof data === 'string' ? data : String(data));
    return { pathname: path };
  },
  async get(path) {
    if (!blobs.has(path)) return null;
    return { statusCode: 200, stream: new Blob([blobs.get(path)]).stream() };
  },
  async head(path) {
    const data = blobs.get(path);
    return data === undefined ? null : { size: Buffer.byteLength(data) };
  },
  async del(path) { blobs.delete(path); },
};
const handler = runInNewContext(
  apiSource
    .replace(/^import .+;$/gm, '')
    .replace('export default async function handler', 'async function handler') +
    '\nhandler',
  {
    ...blobOps, headMany: paths => Promise.all(paths.map(path => blobOps.head(path))), createHash, randomBytes, timingSafeEqual, once,
    Buffer, Response, Blob, URL,
    process: { env: { BLOB_READ_WRITE_TOKEN: 'test-token' } },
    console,
  },
);

function mockRequest(method, body = {}, query = {}) {
  const req = { method, body, query, headers: {
    host: 'example.test', origin: 'https://example.test',
    'content-length': Buffer.byteLength(JSON.stringify(body)),
  } };
  let result = '';
  let json = null;
  const headers = new Map();
  const res = {
    req, statusCode: 200, headersSent: false,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { headers.set(name.toLowerCase(), value); return this; },
    json(value) { json = value; this.headersSent = true; return this; },
    write(chunk) { result += chunk; this.headersSent = true; return true; },
    end() { this.headersSent = true; },
    destroy(error) { throw error; },
  };
  return handler(req, res).then(() => ({
    status: res.statusCode, body: json, html: result, headers,
  }));
}

// The common small-HTML path must publish its first version in one request,
// with no separately scheduled chunk/commit calls from the client.
const quickHtml = '<!doctype html><html><head><title>Quick</title></head><body>Ready</body></html>';
const quick = await mockRequest('POST', { html: quickHtml });
assert.equal(quick.status, 201, 'A short HTML page must publish in one HTTP request.');
assert.match(quick.body.id, /^html-[a-z0-9]{5}$/);
assert.equal(quick.body.published, true);
assert.match(quick.body.version, /^[a-f0-9]{32}$/);
const quickStatus = await mockRequest('GET', {}, { id: quick.body.id, status: '1' });
assert.equal(quickStatus.status, 200);
assert.equal(quickStatus.body.published, true);
assert.equal((await mockRequest('GET', {}, { id: quick.body.id, raw: '1' })).html, quickHtml,
  'Inline publishing must preserve the original HTML verbatim.');
assert.equal((await mockRequest('POST', { html: '' })).status, 413,
  'Empty inline publishing must fail.');
assert.equal((await mockRequest('POST', { html: 'x'.repeat(900 * 1024 + 1) })).status, 413,
  'Oversized inline requests must use the existing chunked upload path.');
const nextQuickHtml = quickHtml.replace('Ready', 'Updated');
assert.equal((await mockRequest('PUT', { id: quick.body.id, secret: 'invalid', action: 'inline', html: nextQuickHtml })).status, 403);
assert.equal((await mockRequest('PUT', { id: quick.body.id, secret: quick.body.secret, action: 'inline', html: '' })).status, 413);
const quickUpdate = await mockRequest('PUT', { id: quick.body.id, secret: quick.body.secret, action: 'inline', html: nextQuickHtml });
assert.equal(quickUpdate.status, 200);
assert.notEqual(quickUpdate.body.version, quick.body.version);
assert.equal((await mockRequest('GET', {}, { id: quick.body.id, raw: '1' })).html, nextQuickHtml);
assert.equal((await mockRequest('DELETE', { id: quick.body.id, secret: quick.body.secret })).status, 200);

const created = await mockRequest('POST');
assert.equal(created.status, 201);
const { id, secret } = created.body;
assert.match(id, /^html-[a-z0-9]{5}$/, 'Public sites should have a short human-readable HTML slug.');
assert.equal((await mockRequest('GET', {}, { id, status: '1' })).status, 404,
  'Unpublished metadata must not be exposed as a valid public link.');
const source = '<!doctype html><html><head><title>Game</title></head><body><a href="/engine">Engine</a>';
const extra = '<script>const a = "3D";</script></body></html>';
const version = 'abcdefgh1234';
const credentials = { id, secret };
assert.equal((await mockRequest('PUT', { ...credentials, action: 'commit',
  version, chunks: 2, size: Buffer.byteLength(source + extra) })).status, 409,
'Cannot publish incomplete content');
assert.equal((await mockRequest('PUT', { ...credentials, action: 'chunk',
  version, index: 0, text: source })).status, 200);
assert.equal((await mockRequest('PUT', { ...credentials, action: 'chunk',
  version, index: 1, text: extra })).status, 200);
assert.equal((await mockRequest('PUT', { ...credentials, action: 'commit',
  version, chunks: 2, size: Buffer.byteLength(source + extra) })).status, 200);
const readiness = await mockRequest('GET', {}, { id, status: '1' });
assert.equal(readiness.status, 200, 'Only committed hosted HTML is shareable.');
assert.equal(readiness.body.published, true);
assert.equal(readiness.body.version, version);
assert.equal(readiness.headers.get('cache-control'), 'no-store, max-age=0');
const shared = await mockRequest('GET', {}, { id, raw: '1' });
assert.equal(shared.status, 200);
assert.equal(shared.html, source + extra, 'Raw loads must not rewrite source');
assert.equal((await mockRequest('GET', {}, { id, raw: '1', route: '/history?filter=all' })).html, source + extra);
assert.equal((await mockRequest('GET', {}, { id, raw: '1', route: '//other.test' })).status, 400);
assert.match(shared.headers.get('content-security-policy'), /sandbox/);
const hosted = await mockRequest('GET', {}, { id });
assert.match(hosted.html, /__FLOW_SITE_BASE__/, 'Hosted route bootstrap is installed');
assert.match(hosted.html, new RegExp('/play/' + id),
  'Hosted HTML internal navigation must use the new /play/ slug, not /slug/.');
assert.match(hosted.html, /href="\/engine"/, 'Source links are preserved');
assert.equal((await mockRequest('DELETE', { id, secret: 'invalid' })).status, 403);
assert.equal((await mockRequest('DELETE', credentials)).status, 200);
assert.equal((await mockRequest('GET', {}, { id })).status, 404);

// Verify 10MB is an explicit bound rather than an assumed browser capability.
const createdLarge = await mockRequest('POST');
const creds = createdLarge.body;
const large = 'x'.repeat(209_000);
const version2 = 'abcdefgh12345678';
for (let i = 0; i < 49; i++) {
  const response = await mockRequest('PUT', {
    ...creds, action: 'chunk', version: version2, index: i, text: large,
  });
  assert.equal(response.status, 200);
}
const size = 49 * large.length;
assert.equal(size, 10_241_000);
const committed = await mockRequest('PUT', {
  ...creds, action: 'commit', version: version2, chunks: 49, size,
});
assert.equal(committed.status, 200, '49 chunks totaling almost 10MB must publish');
assert.equal((await mockRequest('PUT', {
  ...creds, action: 'commit', version: version2, chunks: 49, size: 11_000_000,
})).status, 413, 'Oversized site must fail');

const htmlSource = readFileSync(new URL('../src/lib/htmlPreview.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(htmlSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = { exports: {} };
runInNewContext(compiled, { module: mod, exports: mod.exports });
const { htmlPreviewDocument, looksLikeHtml } = mod.exports;
assert.equal(looksLikeHtml('<html><head></head><body></body></html>'), true);
const hugeSource = '<html><head></head><body>' + 'x'.repeat(10_000_000) + '</body></html>';
const transformed = htmlPreviewDocument(hugeSource, { route: '/engine' });
assert.ok(transformed.length > 10_000_000);
assert.match(transformed.slice(0, 8000), /flow-runtime-route/);
assert.ok(transformed.endsWith('x'.repeat(10_000_000) + '</body></html>'),
  'Heavy HTML should preserve source bytes without DOM parsing');
assert.equal(htmlPreviewDocument('## markdown'), null);
const routed = htmlPreviewDocument('<html><head></head><body><section data-flow-route="/history">History</section></body></html>', { route: '/history?q=one#two' });
assert.match(routed, /flow:route/);
assert.match(routed, /data-flow-route/);
assert.match(routed, /flow-runtime-popstate/);
assert.match(routed, /"replace"/);
assert.ok(!htmlPreviewDocument('<html></html>', { route: '/</script><script>bad()' }).includes('</script><script>bad()'), 'Initial route cannot terminate the bridge script.');

const player = readFileSync(new URL('../src/components/HtmlPlayPage.tsx', import.meta.url), 'utf8');
const phone = readFileSync(new URL('../src/components/IPhoneFrame.tsx', import.meta.url), 'utf8');
assert.match(player, /readPrefs\(\)\.htmlToolkitEnabled === true/);
assert.match(player, /<span>HTML toolkit<\/span>/);
assert.match(player, /allow=\{HTML_FRAME_PERMISSIONS\} allowFullScreen/);
assert.match(transformed, /function setCap/);
assert.match(transformed, /function setMeter/);
assert.match(transformed, /flow-media-controls/);
assert.match(transformed, /media\.controls=false/);
assert.match(transformed, /worker-src https: blob:/);
for (const script of transformed.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  // Parse both injected scripts without executing the large fixture.
  new (await import('node:vm')).Script(script[1]);
}
for (const pair of ['<IPhoneFrame', 'width: 306, height: 623',
  'width: 340 * phoneScale, height: 700 * phoneScale',
  'setControlsVisible(current => !current)']) {
  assert.ok(player.includes(pair), 'Missing exact device viewport or player control: ' + pair);
}
for (const pair of ['height={681}', 'width={322}', 'x={9}', 'y={9.5}',
  'rx={63}', 'ry={63}', 'strokeWidth={5}', 'width={96}',
  'height={28}', 'x={122}', 'y={24}', 'cx={186}', 'cy={38}',
  'r={2.8}', 'fill="#07e00a"']) {
  assert.ok(phone.includes(pair), 'The supplied SVG geometry changed: ' + pair);
}
assert.equal((phone.match(/<svg/g) || []).length, 2,
  'The supplied iPhone has exactly two original SVG layers.');
assert.doesNotMatch(player, /<div className="html-play-device"|html-play-device-island|const IPHONES/,
  'Do not introduce a synthetic bezel, island or mislabeled iOS model.');
assert.doesNotMatch(phone, /boxShadow|linear-gradient|backgroundImage/,
  'The raw SVG frame must not acquire decorative effects.');
const rewrites = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
assert.ok(rewrites.rewrites.some(rule => rule.source === '/slug/:id/:path*'),
  'Old URLs must remain routable.');
assert.ok(rewrites.rewrites.some(rule => rule.source === '/play/local/:id/:path*'));
assert.ok(rewrites.rewrites.some(rule => rule.source === '/play/:id'));
assert.ok(rewrites.rewrites.some(rule => rule.source === '/play/:id/:path*'));
assert.equal(rewrites.trailingSlash, false,
  'Vercel must redirect /play/html-ID/ to slash-free /play/html-ID instead of returning 404.');
const routeSource = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
assert.match(routeSource, /route.startsWith\('\/play\/'\) \? HtmlPlayPage/,
  'The new public play route must open the same player as local full HTML.');
const hosting = readFileSync(new URL('../src/lib/siteHosting.ts', import.meta.url), 'utf8');
const modal = readFileSync(new URL('../src/components/HtmlSiteDialog.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
assert.match(hosting, /verifyHostedHtml\(record.id\)/,
  'Sync must verify real server readiness after commit.');
assert.match(modal, /const published = Boolean\(record\?\.syncedVersion && verified && status === 'synced'\)/,
  'Do not enable public Copy before remote HTML is verifiably ready.');
assert.match(hosting, /siteUrl\(id: string\)/);
assert.match(hosting, /encodeURIComponent\(id\);/,
  'Copied public URLs must not append the broken trailing slash.');
assert.match(hosting, /method: 'HEAD', signal, cache: 'no-store'/,
  'Status verification must check the public entrypoint, not just Blob metadata.');
assert.match(hosting, /FAST_PUBLISH_BYTES = 900 \* 1024/,
  'Keep a single round trip for the normal small HTML case.');
assert.match(hosting, /\{ html: doc\.markdown \} : \{\}/,
  'The client must use inline publish for small HTML and chunk uploads for large files.');

assert.match(hosting, /id.startsWith\('html-'\) \? '\/play\/' : '\/slug\/'/,
  'New slugs should be /play/ and previous public URLs must remain valid.');
const openFullHtml = app.slice(app.indexOf('  function openFullHtml()'), app.indexOf('  const matching = useMemo'));
assert.match(openFullHtml, /window\.open\(localHtmlUrl\(doc\.id, doc\.updatedAt\), '_blank'\)/,
  'Full HTML must open the current local revision immediately.');
assert.doesNotMatch(openFullHtml, /\bawait\b|verifyHostedHtml\(|publishHtml\(/,
  'Local preview must never wait for public hosting; public sharing is verified separately.');
assert.match(openFullHtml, /flush\(doc\.id\)/,
  'Opening a local preview must still flush an outstanding local edit.');
assert.match(player, /const PUBLIC_PREFIX = PATH\[0\] === 'slug' \? '\/slug\/' : '\/play\/'/,
  'Hosted subroutes must stay scoped under the current public URL prefix.');
console.log('HTML hosting, 10MB chunking, route reload, safety, runtime, and exact iPhone SVG tests passed.');

const viewportModule = { exports: {} };
const viewportSource = readFileSync(new URL('../src/lib/deviceViewport.ts', import.meta.url), 'utf8');
runInNewContext(ts.transpileModule(viewportSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: viewportModule, exports: viewportModule.exports });
const { tabletViewport, fitDevice } = viewportModule.exports;
const portrait = tabletViewport('portrait');
const landscape = tabletViewport('landscape');
assert.equal(portrait.width, 820);
assert.equal(portrait.height, 1180);
assert.equal(landscape.width, 1180);
assert.equal(landscape.height, 820);
assert.equal(portrait.outerWidth, 844);
assert.equal(portrait.outerHeight, 1204);
assert.equal(fitDevice(2000, 2000, 844, 1204), 1);
const scale = fitDevice(390, 844, 844, 1204);
assert.ok(844 * scale <= 366 && 1204 * scale <= 820);
assert.match(player, /width: tabletSize.width, height: tabletSize.height/);
assert.match(player, /setFrameRoute\(currentRoute\(\)\);\s*setDevice\(next\)/);
assert.match(player, /label="Orientation"/);
assert.match(player, /name="tablet"/);


// GPU/game runtime contract: preserve isolation, native canvas APIs and assets.
const { HTML_FRAME_PERMISSIONS } = mod.exports;
for (const feature of ['fullscreen', 'autoplay', 'picture-in-picture', 'gamepad']) {
  assert.ok(HTML_FRAME_PERMISSIONS.includes(feature + ' *'));
}
const inlineCanvas = readFileSync(new URL('../src/components/HtmlCanvas.tsx', import.meta.url), 'utf8');
// Execute the actual readiness effect against controllable browser primitives.
function exerciseCanvasGate(embedded, hasObserver = true) {
  const effects = [];
  const state = [];
  const frames = new Map();
  let nextFrame = 0;
  let cursor = 0;
  let host;
  let resize;
  let intersection;
  let constructions = 0;
  const react = {
    memo: fn => fn,
    useState: initial => {
      const index = state.length;
      state.push(initial);
      return [initial, value => { state[index] = value; }];
    },
    useRef: value => {
      const ref = { current: value };
      if (cursor++ === 0) host = ref;
      return ref;
    },
    useLayoutEffect: fn => effects.push(fn),
    useEffect: () => {},
    useMemo: fn => fn(),
  };
  const mod = { exports: {} };
  runInNewContext(ts.transpileModule(inlineCanvas, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    module: mod, exports: mod.exports,
    require: name => {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null };
      return { looksLikeHtml: () => true, htmlPreviewDocument: () => { constructions++; return '<html>'; } };
    },
    ResizeObserver: class {
      constructor(fn) { resize = fn; }
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: hasObserver ? class {
      constructor(fn) { intersection = fn; }
      observe() {}
      disconnect() {}
    } : undefined,
    requestAnimationFrame: fn => { frames.set(++nextFrame, fn); return nextFrame; },
    cancelAnimationFrame: id => frames.delete(id),
  });
  mod.exports.default({ source: '<html>latest</html>', embedded, theme: 'dark' });
  assert.equal(constructions, 0, 'Do not construct an HTML document before readiness');
  host.current = { clientWidth: 0 };
  const cleanups = effects.map(fn => fn());
  function paint() {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(fn => fn());
  }
  return {
    state, paint,
    width: value => { host.current.clientWidth = value; resize(); },
    intersect: (...values) => intersection(values.map(isIntersecting => ({ isIntersecting, intersectionRatio: 0 }))),
    dispose: () => cleanups.forEach(fn => fn?.()),
  };
}
{
  const gate = exerciseCanvasGate(true);
  gate.width(800); gate.paint();
  assert.equal(gate.state[1], false, 'Offscreen HTML must not start');
  gate.intersect(true, false); gate.paint();
  assert.equal(gate.state[1], false, 'Latest intersection wins');
  gate.intersect(true); gate.paint();
  assert.equal(gate.state[1], true, 'Boundary intersection must not strand the iframe');
  gate.dispose();
}
{
  const gate = exerciseCanvasGate(false);
  gate.paint();
  assert.equal(gate.state[1], false, 'Collapsed standalone pane must wait');
  gate.width(800); gate.paint();
  assert.equal(gate.state[1], true, 'Standalone HTML must not wait for intersection');
  gate.dispose();
}
{
  const gate = exerciseCanvasGate(true, false);
  gate.width(800); gate.paint();
  assert.equal(gate.state[1], true, 'Browsers without IntersectionObserver retain previews');
  gate.dispose();
}
{
  const gate = exerciseCanvasGate(true);
  gate.width(800); gate.intersect(true); gate.dispose(); gate.paint();
  assert.equal(gate.state[1], false, 'Unmount cancels queued initialization');
}
for (const frame of [player, inlineCanvas]) {
  assert.match(frame, /allow=\{HTML_FRAME_PERMISSIONS\} allowFullScreen/);
  assert.doesNotMatch(frame, /allow-same-origin/);
}
for (const directive of ['connect-src https: wss: blob: data:', 'font-src https: data: blob:', 'style-src ']) {
  assert.ok(transformed.includes(directive));
  assert.ok(apiSource.includes(directive));
}
const authored = '<!doctype html><html><body><script>const fake = "<head>";</script><canvas></canvas></body></html>';
const isolated = htmlPreviewDocument(authored, { runtime: true });
assert.ok(isolated.indexOf('Content-Security-Policy') < isolated.indexOf('const fake'));
assert.ok(isolated.includes('<script>const fake = "<head>";</script>'));
const game = htmlPreviewDocument(authored, { runtime: true, nativeMedia: true, sampleTone: false });
assert.doesNotMatch(game, /flow-media-controls|media\.controls=false|flow-light-preview/);
assert.match(game, /if\(false\)\{var previousTone=/);
assert.ok(game.includes('<script>const fake = "<head>";</script>'));
assert.doesNotMatch(isolated, /GPUCanvasContext\.prototype|HTMLCanvasElement\.prototype|WebGLRenderingContext\.prototype/);
const queue = new Map();
let sequence = 0;
const calls = [];
const request = cb => { queue.set(++sequence, cb); return sequence; };
const cancel = id => queue.delete(id);
const clock = { requestAnimationFrame: request, cancelAnimationFrame: cancel };
const schedulerSource = htmlSource.slice(htmlSource.indexOf("    'var target=0"), htmlSource.indexOf("    // Read computed page colors"));
const schedulerStrings = schedulerSource.split('\n').filter(line => line.trim().startsWith("'")).map(line => line.trim().slice(1, -2)).join('\n');
const scheduler = runInNewContext(schedulerStrings + '\n({setCap,setMeter})', { window: clock, performance: { now: () => 0 }, parent: { postMessage() {} } });
assert.equal(clock.requestAnimationFrame, request);
assert.equal(queue.size, 0);
function flushGameFrame(ts) { for (const [id, cb] of [...queue]) if (queue.delete(id)) cb(ts); }
scheduler.setCap(30);
clock.requestAnimationFrame(ts => calls.push(['a', ts]));
clock.requestAnimationFrame(ts => calls.push(['b', ts]));
flushGameFrame(0);
assert.deepEqual(calls, [['a', 0], ['b', 0]]);
clock.requestAnimationFrame(ts => calls.push(['c', ts]));
const canceled = clock.requestAnimationFrame(() => { throw Error('Cancelled callback ran'); });
flushGameFrame(16);
clock.cancelAnimationFrame(canceled);
flushGameFrame(34);
assert.deepEqual(calls, [['a', 0], ['b', 0], ['c', 34]]);
scheduler.setCap(0);
clock.requestAnimationFrame(ts => calls.push(['d', ts]));
flushGameFrame(50);
assert.equal(calls.at(-1)[0], 'd');
scheduler.setMeter(true);
assert.equal(queue.size, 1);
scheduler.setMeter(false);
assert.equal(queue.size, 0);
