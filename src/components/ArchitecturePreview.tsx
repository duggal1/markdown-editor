import { Component, memo, useDeferredValue, useId, useMemo, useState, type ReactNode } from 'react';
import { compileArchitecture, layoutArchitecture } from '../lib/architecture';
import { DEFAULT_ACCENT, type AccentTheme } from '../lib/accentTheme';
import { architectureColors, architectureConnector, sketchOutline } from '../lib/architectureStyle';
type Style='sketch'|'standard';
type Palette='accent'|'multi';
function preference<T extends string>(key:string, choices:readonly T[], fallback:T):T {
  try { const v=localStorage.getItem(key); return choices.includes(v as T)?v as T:fallback; } catch{return fallback;}
}
function persist(key:string,value:string) { try{localStorage.setItem(key,value);}catch{/* optional */} }
class DiagramBoundary extends Component<{children:ReactNode;onFallback:()=>void},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<div className="architecture-empty" role="alert"><strong>Could not render this architecture.</strong><button onClick={()=>this.setState({failed:false})}>Retry</button><button onClick={this.props.onFallback}>View Markdown</button></div>:this.props.children;}
}
function Diagram({markdown,style,palette,accent,onFallback}:{markdown:string;style:Style;palette:Palette;accent:AccentTheme;onFallback:()=>void}) {
  const graph=useMemo(()=>compileArchitecture(markdown),[markdown]);
  const layout=useMemo(()=>layoutArchitecture(graph),[graph]);
  const byId=useMemo(()=>new Map(layout.nodes.map(n=>[n.id,n])),[layout.nodes]);
  const marker=useId().replace(/[^a-zA-Z0-9_-]/g,'');
  const nodeColors=architectureColors(layout.nodes.length,accent,palette==='accent');
  const edgeColors=architectureColors(graph.edges.length,accent,palette==='accent');
  if(!graph.nodes.length)return <div className="architecture-empty"><strong>No architecture structure found</strong><p>Use a folder tree, nested Markdown lists, headings or explicit A → B connections.</p><button onClick={onFallback}>View Markdown</button></div>;
  return <>
    <div className="architecture-summary"><span>{graph.nodes.length} nodes · {graph.edges.length} connections</span><span>Local rendering · source-backed</span></div>
    {graph.truncated&&<p className="architecture-limit" role="status">Showing the first supported section of this large document (up to 240 nodes). Your Markdown is unchanged.</p>}
    <div className="architecture-canvas" tabIndex={0} aria-label="Scrollable architecture diagram">
      <svg width={layout.width} height={layout.height} viewBox={'0 0 '+layout.width+' '+layout.height} role="img" aria-label="Architecture diagram" className={'architecture-svg '+style}>
        <defs>{Array.from(new Set(edgeColors)).map(color=><marker key={color} id={marker+color.slice(1)} markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M1 1.5 Q4 3 7 4.5 Q4 6 1 7.5" fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></marker>)}</defs>
        {graph.edges.map((e,i)=>{
          const a=byId.get(e.from),b=byId.get(e.to);if(!a||!b)return null;
          const y1=a.y+a.height/2,y2=b.y+b.height/2;
          const lane=e.kind==='flow'?layout.width-24-(i%6)*9:Math.min(a.x,b.x)-16;
          const start=e.kind==='flow'?a.x+a.width:a.x, end=e.kind==='flow'?b.x+b.width:b.x;
          const d=architectureConnector(start,y1,lane,end,y2), color=edgeColors[i];
          return <path key={e.from+':'+e.to+':'+e.kind} d={d} fill="none" stroke={color} strokeOpacity={e.kind==='contains'?.75:1} strokeWidth={style==='sketch'?1.65:1.25} strokeDasharray={style==='sketch'&&e.kind==='contains'?'1 5':undefined} strokeLinecap="round" strokeLinejoin="round" markerEnd={e.kind==='flow'?'url(#'+marker+color.slice(1)+')':undefined}/>;
        })}
        {layout.nodes.map((n,i)=>{
          const color=nodeColors[i];
          const w=n.width,h=n.height;
          const d=sketchOutline(0,0,w,h);
          return <g key={n.id} transform={'translate('+n.x+' '+n.y+')'}><title>{n.label+(n.detail?' — '+n.detail:'')+' (line '+n.line+')'}</title>
            {style==='sketch'?<><path d={d} fill="var(--arch-card)" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/><path d={d} fill="none" stroke={color} strokeWidth=".65" opacity=".32" transform="translate(1.2 -0.7)"/></>:<rect width={w} height={h} rx="12" fill="var(--arch-card)" stroke={color} strokeWidth="1.2"/>}
            {n.kind==='folder'?<path d="M15 15h7l3 3h9v11H15z" fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round"/>:<circle cx="24" cy="23" r={n.kind==='section'?4:3} fill={color}/>}
            <text x="43" y="25" fill="var(--arch-ink)" fontSize="13.5" fontWeight={n.kind==='section'?500:450}>{n.lines.map((line,i)=><tspan key={i} x="43" dy={i?19:0}>{line}</tspan>)}</text>
            {n.detailLines.length>0&&<text x="43" y={25+(n.lines.length-1)*19+21} fill="var(--arch-muted)" fontSize="11.5">{n.detailLines.map((line,i)=><tspan key={i} x="43" dy={i?16:0}>{line}</tspan>)}</text>}
          </g>;
        })}
      </svg>
    </div>
    <div className="architecture-legend"><span>{style==='sketch'?'Dotted: hierarchy':'Line: hierarchy'}</span><span>Arrow: explicit flow</span></div>
  </>;
}
function ArchitecturePreview({markdown,accent=DEFAULT_ACCENT,onFallback}:{markdown:string;accent?:AccentTheme;onFallback:()=>void}){
  const [style,setStyle]=useState<Style>(()=>preference('flow.architecture.style',['sketch','standard'],'sketch'));
  const [palette,setPalette]=useState<Palette>(()=>preference('flow.architecture.palette',['accent','multi'],'multi'));
  const value=useDeferredValue(markdown);
  return <article className="architecture-preview">
    <div className="architecture-toolbar"><div role="group" aria-label="Architecture style">{(['sketch','standard'] as const).map(s=><button key={s} type="button" aria-pressed={style===s} onClick={()=>{setStyle(s);persist('flow.architecture.style',s);}}>{s==='sketch'?'Sketch':'Standard'}</button>)}</div>
      <div role="group" aria-label="Architecture palette">{(['accent','multi'] as const).map(p=><button key={p} type="button" aria-pressed={palette===p} onClick={()=>{setPalette(p);persist('flow.architecture.palette',p);}}>{p==='accent'?'Accent':'Multicolor'}</button>)}</div></div>
    <DiagramBoundary onFallback={onFallback}><Diagram markdown={value} style={style} palette={palette} accent={accent} onFallback={onFallback}/></DiagramBoundary>
  </article>;
}
export default memo(ArchitecturePreview);
