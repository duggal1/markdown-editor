import { useEffect, useRef, useState } from 'react';
import DialogFrame from './DialogFrame';
import { githubOwner, publicRepos, repoContext } from '../lib/plannerGithub';
import './flow-ai.css';

const ACCESS = 'flow.planner.access.session';
const OWNER = 'flow.planner.github.owner';
function read(key: string, session = false) { try { return (session ? sessionStorage : localStorage).getItem(key) || ''; } catch { return ''; } }
function write(key: string, value: string, session = false) { try { (session ? sessionStorage : localStorage).setItem(key, value); } catch { /* optional */ } }
async function consume(response: Response, update: (value: string) => void) {
  if (!response.body) throw Error('No response stream');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', text = '', complete = '';
  function line(raw: string) {
    if (!raw.trim()) return;
    const event = JSON.parse(raw);
    if (event.type === 'error') throw Error(event.error);
    if (complete) throw Error('Unexpected response after completion');
    if (event.type === 'delta' && typeof event.text === 'string') { text += event.text; if (text.length > 100000) throw Error('Document too large'); update(text); }
    else if (event.type === 'done' && typeof event.markdown === 'string' && event.markdown.trim() && event.markdown === text.trim() + '\n') complete = event.markdown;
    else throw Error('Invalid response');
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) { line(buffer.slice(0,end)); buffer = buffer.slice(end+1); }
      if (buffer.length > 200000) throw Error('Response too large');
      if (complete) return complete;
      if (done) { if (buffer.trim()) line(buffer); break; }
    }
    if (!complete) throw Error('Generation interrupted. No document was saved.');
    return complete;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export default function FlowAI({ onClose, onCreate }: { onClose: () => void; onCreate: (markdown: string) => Promise<void> }) {
  const [prompt,setPrompt] = useState('');
  const [access,setAccess] = useState(() => read(ACCESS,true));
  const [owner,setOwner] = useState(() => read(OWNER));
  const [includeGithub,setIncludeGithub] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [stream,setStream] = useState('');
  const [needsAccess,setNeedsAccess] = useState(!access);
  const request = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; request.current?.abort(); }; }, []);
  async function generate() {
    if (!prompt.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller; setBusy(true); setError(''); setStream('');
    try {
      let repositories = '';
      if (includeGithub) {
        const login = githubOwner(owner);
        if (!login) throw Error('Enter a valid GitHub username.');
        const lookup = new AbortController();
        const cancel = () => lookup.abort();
        controller.signal.addEventListener('abort', cancel, { once: true });
        const timer = window.setTimeout(cancel, 12000);
        try { repositories = await repoContext(prompt, await publicRepos(login, lookup.signal), lookup.signal); write(OWNER,login); }
        finally { clearTimeout(timer); controller.signal.removeEventListener('abort', cancel); }
      }
      const response = await fetch('/api/flow-ai', { method:'POST', credentials:'same-origin', signal:controller.signal,
        headers:{ 'Content-Type':'application/json','X-Flow-Planner-Key':access }, body:JSON.stringify({input:prompt,repositories}) });
      if (response.status === 401) setNeedsAccess(true);
      if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || 'Generation failed');
      write(ACCESS,access,true);
      const markdown = await consume(response, value => { if (alive.current && !controller.signal.aborted) setStream(value); });
      if (!alive.current || controller.signal.aborted) return;
      await onCreate(markdown);
    } catch(cause) {
      if (alive.current) setError(controller.signal.aborted ? 'Stopped. No partial document was saved.' : cause instanceof Error ? cause.message : 'Generation failed');
    } finally { request.current = null; if (alive.current) setBusy(false); }
  }
  return <DialogFrame id="flow-ai-dialog" title="Ask Flow AI" icon="edit" describedBy="flow-ai-description" busy={busy} onClose={onClose}
    footer={<><button type="button" onClick={busy ? () => request.current?.abort() : onClose}>{busy ? 'Stop' : 'Cancel'}</button><button type="button" className="flow-ai-submit" disabled={busy || !prompt.trim()} onClick={() => void generate()}>{busy ? 'Writing…' : 'Create page'}</button></>}>
    <p id="flow-ai-description">Describe the Markdown document you want to create.</p>
    <textarea className="flow-ai-prompt" data-dialog-initial-focus value={prompt} disabled={busy} maxLength={12000} onChange={e=>setPrompt(e.target.value)} placeholder="Create a product roadmap, to-do list, or technical plan…" onKeyDown={e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();void generate();}}}/>
    <label className="flow-ai-option"><input type="checkbox" checked={includeGithub} disabled={busy} onChange={e=>setIncludeGithub(e.target.checked)}/> Include public GitHub context</label>
    {includeGithub && <input className="flow-ai-input" aria-label="GitHub username" placeholder="GitHub username" value={owner} disabled={busy} onChange={e=>setOwner(e.target.value)}/>}
    {needsAccess && <input className="flow-ai-input" aria-label="Private access key" type="password" autoComplete="off" placeholder="Private Flow access key" value={access} disabled={busy} onChange={e=>setAccess(e.target.value)}/>}
    {busy && <div className="flow-ai-shimmer" role="status">{stream ? 'Writing document' : 'Preparing document'}</div>}
    {stream && <pre className="flow-ai-manuscript">{stream}</pre>}
    {error && <p role="alert">{error}</p>}
  </DialogFrame>;
}
