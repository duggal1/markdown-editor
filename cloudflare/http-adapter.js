import { createServer } from 'node:http';
const LIMIT = 5 * 1024 * 1024;
const routes = new Map([
  ['/api/backup', () => import('../api/backup.js')],
  ['/api/draw-review', () => import('../api/draw-review.js')],
  ['/api/flow-ai', () => import('../api/flow-ai.js')],
  ['/api/planner', () => import('../api/planner.js')],
  ['/api/share', () => import('../api/share.js')],
  ['/api/site', () => import('../api/site.js')],
  ['/api/storage', () => import('../api/storage.js')],
]);
async function bodyFor(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  if (Number(req.headers['content-length'] || 0) > LIMIT) throw Object.assign(new Error('Request too large'), {status:413});
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk); size += bytes.length;
    if (size > LIMIT) throw Object.assign(new Error('Request too large'), {status:413});
    chunks.push(bytes);
  }
  const bytes = Buffer.concat(chunks);
  const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type === 'application/octet-stream') return bytes;
  if (!bytes.length) return undefined;
  const text = bytes.toString('utf8');
  if (type === 'application/json' || type.endsWith('+json')) {
    try { return JSON.parse(text); } catch { throw Object.assign(new Error('Invalid JSON'),{status:400}); }
  }
  return text;
}
export function createApiServer(loaders = routes) {
  return createServer(async (req,res) => {
    res.status = code => {res.statusCode=code; return res;};
    res.json = data => {if (!res.hasHeader('Content-Type')) res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data));return res;};
    res.send = data => {if (Buffer.isBuffer(data)||typeof data==='string') res.end(data);else res.json(data);return res;};
    if (!res.req) res.req=req;
    try {
      const url=new URL(req.url || '/', 'http://localhost');
      const load=loaders.get(url.pathname.replace(/\/$/,''));
      if (!load) return res.status(404).json({error:'API route not found'});
      req.query=Object.create(null);
      for (const [key,value] of url.searchParams) {
        if (!Object.hasOwn(req.query,key)) req.query[key]=value;
        else if (Array.isArray(req.query[key])) req.query[key].push(value);
        else req.query[key]=[req.query[key],value];
      }
      req.body=await bodyFor(req);
      const {default:handler}=await load();
      await handler(req,res);
      if (!res.writableEnded && !res.destroyed) res.end();
    } catch(error) {
      if(res.headersSent){if(!res.writableEnded)res.destroy();return;}
      const status=[400,413].includes(error?.status)?error.status:503;
      res.setHeader('Cache-Control','private, no-store');
      res.status(status).json({error:status===503?'Service temporarily unavailable':error.message});
    }
  });
}
