import { plannerAccess, createPlannerLimiter } from '../server/plannerAccess.js';
import { generateMarkdown, validMarkdownRequest } from '../server/flow-ai.js';

const admit = createPlannerLimiter();
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const config = plannerAccess(process.env, req.headers['x-flow-planner-key']);
  if (config.status) return res.status(config.status).json({ error: config.error });
  if (!config.protected) return res.status(503).json({ error: 'Configure FLOW_PLANNER_ACCESS_KEY (24+ characters) to enable Flow AI privately.' });
  let release, timer, heartbeat, disconnect;
  try {
    const origin = req.headers.origin, host = req.headers['x-forwarded-host'] || req.headers.host;
    if (origin && (!host || new URL(origin).host !== host)) return res.status(403).json({ error: 'Invalid origin' });
    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch { return res.status(400).json({ error: 'Invalid request' }); }
    if (!validMarkdownRequest(body)) return res.status(400).json({ error: 'Invalid request' });
    const forwarded = process.env.VERCEL === '1' ? req.headers['x-vercel-forwarded-for'] : undefined;
    const client = (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : req.socket?.remoteAddress) || 'unknown';
    release = admit(client);
    if (!release) return res.status(429).json({ error: 'Flow AI is busy. Retry shortly.' });
    const controller = new AbortController();
    disconnect = () => controller.abort();
    res.on('close', disconnect);
    timer = setTimeout(disconnect, 75000);
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const send = event => { if (!res.destroyed && !controller.signal.aborted) res.write(JSON.stringify(event) + '\n'); };
    heartbeat = setInterval(() => { if (!res.destroyed) res.write('\n'); }, 10000);
    const markdown = await generateMarkdown({ input: body.input.trim(), repositories: body.repositories, apiKey: config.apiKey, signal: controller.signal, onDelta: text => send({ type: 'delta', text }) });
    send({ type: 'done', markdown });
  } catch {
    if (!res.headersSent) return res.status(502).json({ error: 'Could not generate document.' });
    if (!res.destroyed) res.write(JSON.stringify({ type: 'error', error: 'Generation interrupted. No document was saved.' }) + '\n');
  } finally {
    if (timer) clearTimeout(timer);
    if (heartbeat) clearInterval(heartbeat);
    if (disconnect) res.off('close', disconnect);
    release?.();
    if (res.headersSent && !res.destroyed && !res.writableEnded) res.end();
  }
}
