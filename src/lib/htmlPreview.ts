/**
 * HTML remains an isolated, opaque-origin document. Inject policy and bridge
 * scripts as strings instead of DOMParser + serialize: the latter duplicates
 * multi-megabyte documents and blocks the editor's main thread.
 */
const HTML_OPEN = /^\s*(?:<!doctype\s+html\b[^>]*>\s*|<!--[\s\S]*?-->\s*)*(?:<html(?:\s|>)|<head(?:\s|>)|<body(?:\s|>)|<(?:main|div|section|article|header|footer|nav|form|input|button|p|h[1-6]|ul|ol|table|style|script|link|meta|span|a|img|canvas|video)\b)/i;

export function looksLikeHtml(source: string): boolean {
  return HTML_OPEN.test(source.slice(0, 12000)) ||
    /^\s*<!doctype\s+html(?:\s|>)/i.test(source.slice(0, 200));
}

// Delegate only game/media capabilities; never grant same-origin access to authored HTML.
export const HTML_FRAME_PERMISSIONS = 'fullscreen *; autoplay *; picture-in-picture *; gamepad *';

export type HtmlPreviewOptions = { runtime?: boolean; route?: string; forceLight?: boolean; nativeMedia?: boolean; sampleTone?: boolean };

// An opaque origin means no access to Flow's cookies or local storage. HTTPS
// modules, shaders, GLB assets, and workers can load when their host allows CORS.
// CSP does not grant GPU scheduling priority; browsers control that.
const CSP = [
  "default-src https: data: blob:",
  "script-src 'unsafe-inline' 'unsafe-eval' https: blob:",
  "style-src 'unsafe-inline' https: blob: data:",
  "connect-src https: wss: blob: data:",
  "img-src https: data: blob:",
  "font-src https: data: blob:",
  "media-src https: data: blob:",
  "worker-src https: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action https:",
].join('; ');

// Scrollbars belong to the isolated HTML document, not to the outer
// iframe. In the phone mockup hide their chrome but retain normal scrolling;
// on desktop, match thumb color to the page rather than drawing a grey bar.
const RUNTIME_SCROLLBARS = '<style id="flow-runtime-scrollbars">' + [
  'html[data-flow-phone="true"],html[data-flow-phone="true"] *{scrollbar-width:none!important;-ms-overflow-style:none!important;}',
  'html[data-flow-phone="true"]::-webkit-scrollbar,html[data-flow-phone="true"] *::-webkit-scrollbar{display:none!important;width:0!important;height:0!important;}',
  'html[data-flow-tone="dark"]:not([data-flow-phone="true"]),html[data-flow-tone="dark"]:not([data-flow-phone="true"]) body{scrollbar-width:thin;scrollbar-color:rgba(0,0,0,.46) transparent;}',
  'html[data-flow-tone="light"]:not([data-flow-phone="true"]),html[data-flow-tone="light"]:not([data-flow-phone="true"]) body{scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.56) transparent;}',
  'html[data-flow-tone="dark"]::-webkit-scrollbar-thumb,html[data-flow-tone="dark"] body::-webkit-scrollbar-thumb{background:rgba(0,0,0,.46);border-radius:999px;}',
  'html[data-flow-tone="light"]::-webkit-scrollbar-thumb,html[data-flow-tone="light"] body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.56);border-radius:999px;}',
  'html[data-flow-tone]::-webkit-scrollbar-track,html[data-flow-tone] body::-webkit-scrollbar-track{background:transparent;}',
].join('') + '</style>';

function injectedBridge(route: string, forceLight = false, runtime = false, sampleTone = true): string {
  // Literal JSON protects quoted paths and avoids inserting user input as JS.
  return '<script>' + [
    '(function(){',
    'var currentRoute=' + JSON.stringify(route).replace(/</g, '\\u003c') + ';',
    'window.__FLOW_SITE_ROUTE__=currentRoute;',
    'var target=0, frames=0, tick=0, meterHandle=null, installed=false;',
    'var originalFrame=window.requestAnimationFrame, originalCancel=window.cancelAnimationFrame;',
    'var nativeFrame=originalFrame.bind(window),nativeCancel=originalCancel.bind(window);',
    'var callbacks=new Map(), last=-Infinity, seen=-1, admitted=true;',
    'function setCap(value){',
    ' if(target===value)return;target=value;last=-Infinity;seen=-1;',
    ' if(!target||installed)return;installed=true;',
    ' window.requestAnimationFrame=function(callback){',
    '  if(typeof callback!=="function"||!target)return nativeFrame(callback);',
    '  var id=nativeFrame(run);callbacks.set(id,id);return id;',
    '  function run(ts){',
    '   if(!callbacks.has(id))return;',
    '   if(ts!==seen){seen=ts;admitted=!target||ts-last>=1000/target-0.8;if(admitted)last=ts;}',
    '   if(target&&!admitted){callbacks.set(id,nativeFrame(run));return;}',
    '   callbacks.delete(id);callback(ts);',
    '  }',
    ' };',
    ' window.cancelAnimationFrame=function(id){var handle=callbacks.get(id);',
    '  if(handle!==undefined){nativeCancel(handle);callbacks.delete(id);}else nativeCancel(id);',
    ' };',
    '}',
    'function meter(ts){frames++;',
    ' if(ts-tick>=1000){parent.postMessage({type:"flow-runtime-fps",fps:Math.round(frames*1000/(ts-tick))},"*");frames=0;tick=ts;}',
    ' meterHandle=nativeFrame(meter);}',
    'function setMeter(enabled){',
    ' if(enabled&&meterHandle===null){frames=0;tick=performance.now();meterHandle=nativeFrame(meter);}',
    ' else if(!enabled&&meterHandle!==null){nativeCancel(meterHandle);meterHandle=null;}',
    '}',
    // Read computed page colors inside the opaque-origin iframe; the parent
    // cannot inspect them directly. Sample only on load/style changes, never
    // in the FPS loop. Canvas converts modern CSS colors (incl. oklch) to sRGB.
    'if(' + JSON.stringify(sampleTone || forceLight) + '){',
    'var previousTone="", colorProbe=document.createElement("canvas");',
    'colorProbe.width=colorProbe.height=1;',
    'var colorContext=colorProbe.getContext("2d",{willReadFrequently:true});',
    'function luminance(css){',
    ' if(!colorContext||!css||css==="transparent")return null;',
    ' try{',
    '  colorContext.clearRect(0,0,1,1);',
    '  colorContext.fillStyle=css;colorContext.fillRect(0,0,1,1);',
    '  var p=colorContext.getImageData(0,0,1,1).data;',
    '  if(p[3]<32)return null;',
    '  function linear(x){x/=255;return x<=0.04045?x/12.92:Math.pow((x+0.055)/1.055,2.4);}',
    '  return 0.2126*linear(p[0])+0.7152*linear(p[1])+0.0722*linear(p[2]);',
    ' }catch(_){return null;}',
    '}',
    'function pageTone(){',
    ' var root=document.documentElement,body=document.body;',
    ' for(var el of [body,root]){',
    '  if(!el)continue;',
    '  var n=luminance(getComputedStyle(el).backgroundColor);',
    '  if(n!==null)return n<0.23?"dark":"light";',
    ' }',
    ' var meta=document.querySelector("meta[name=theme-color]");',
    ' var m=meta&&luminance(meta.content);',
    ' if(m!==null)return m<0.23?"dark":"light";',
    ' var center=document.elementFromPoint(innerWidth/2,Math.min(innerHeight/3,250));',
    ' for(var node=center;node&&node!==body&&node!==root;node=node.parentElement){',
    '  var b=luminance(getComputedStyle(node).backgroundColor);',
    '  if(b!==null)return b<0.23?"dark":"light";',
    ' }',
    ' var text=luminance(getComputedStyle(body||root).color);',
    ' return text!==null&&text>0.55?"dark":"light";',
    '}',
    'function announceTone(){',
    ' var next=pageTone();',
    ' if(' + JSON.stringify(forceLight) + '){document.documentElement.dataset.flowLight=next==="dark"?"true":"false";next="light";}',
    ' if(document.documentElement.dataset)document.documentElement.dataset.flowTone=next;',
    ' if(previousTone!==next){previousTone=next;parent.postMessage({type:"flow-runtime-theme",theme:next},"*");}',
    '}',
    'var colorTimer;',
    'function scheduleTone(){clearTimeout(colorTimer);colorTimer=setTimeout(announceTone,90);}',
    'function watchTone(){',
    ' announceTone();',
    ' var changes=new MutationObserver(scheduleTone);',
    ' changes.observe(document.documentElement,{attributes:true,attributeFilter:["class","style","data-theme"]});',
    ' if(document.body)changes.observe(document.body,{attributes:true,attributeFilter:["class","style","data-theme"]});',
    ' if(document.head)changes.observe(document.head,{subtree:true,childList:true,characterData:true});',
    '}',
    'if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",watchTone,{once:true});',
    'else watchTone();',
    'window.addEventListener("load",scheduleTone);',
    'try{matchMedia("(prefers-color-scheme:dark)").addEventListener("change",scheduleTone);}catch(_){}',
    '}',
    // Keep the document opaque-origin; emulate app-relative history without
    // navigating the frame into Flow itself. Hash routers remain native.
    'var push=history.pushState.bind(history), replace=history.replaceState.bind(history);',
    'var virtualState=null, applyingRoute=false;',
    'function resolveRoute(url){',
    ' if(typeof url!=="string"||!url||url.startsWith("#")||url.startsWith("//")||/^[a-z][a-z0-9+.-]*:/i.test(url))return null;',
    ' try{var parsed=new URL(url,"https://flow-preview.invalid"+currentRoute);',
    ' if(parsed.origin!=="https://flow-preview.invalid")return null;',
    ' return parsed.pathname+parsed.search+parsed.hash;}catch(_){return null;}',
    '}',
    'function showRoute(path, state, pop){',
    ' currentRoute=path;virtualState=state;window.__FLOW_SITE_ROUTE__=path;',
    ' var name=path.split(/[?#]/)[0], nodes=document.querySelectorAll("[data-flow-route]");',
    ' var matching=Array.from(nodes).some(function(n){return n.getAttribute("data-flow-route")===name;});',
    ' if(matching)Array.from(nodes).forEach(function(n){n.hidden=n.getAttribute("data-flow-route")!==name;});',
    ' window.dispatchEvent(new CustomEvent("flow:route",{detail:{path:path,state:state}}));',
    ' if(pop)window.dispatchEvent(new PopStateEvent("popstate",{state:state}));',
    '}',
    'function routeTo(url, soft, mode, state){',
    ' var path=resolveRoute(url);if(path===null)return false;',
    ' showRoute(path,state,false);',
    ' if(!applyingRoute)parent.postMessage({type:"flow-runtime-route",path:path,soft:soft,mode:mode},"*");return true;',
    '}',
    'history.pushState=function(s,t,u){if(routeTo(u,true,"push",s))return;return push(s,t,u);};',
    'history.replaceState=function(s,t,u){if(routeTo(u,true,"replace",s))return;return replace(s,t,u);};',
    'try{Object.defineProperty(history,"state",{get:function(){return virtualState;},configurable:true});}catch(_){}',
    'document.addEventListener("click",function(e){',
    ' if(e.defaultPrevented||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;',
    ' var a=e.target&&e.target.closest&&e.target.closest("a[href]");',
    ' if(!a||(a.target&&a.target!=="_self")||a.hasAttribute("download"))return;',
    ' var href=a.getAttribute("href"), path=resolveRoute(href);if(path===null)return;',
    ' e.preventDefault();routeTo(href,true,"push",null);',
    '});',
    'function initialRoute(){var hash=currentRoute.indexOf("#");if(hash>=0){try{replace(null,"","about:srcdoc"+currentRoute.slice(hash));}catch(_){}}showRoute(currentRoute,virtualState,false);}',
    'if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",initialRoute,{once:true});else initialRoute();',
    'window.addEventListener("hashchange",function(){',
    ' if(applyingRoute)return;var path=currentRoute.split("#")[0]+location.hash;',
    ' currentRoute=path;window.__FLOW_SITE_ROUTE__=path;',
    ' parent.postMessage({type:"flow-runtime-route",path:path,soft:true,mode:"replace"},"*");',
    '});',
    'window.addEventListener("message",function(e){if(e.source!==parent||!e.data)return;',
    ' if(e.data.type==="flow-html-scroll"){',
    '  var progress=Math.max(0,Math.min(1,Number(e.data.progress)||0));',
    '  var root=document.scrollingElement||document.documentElement;',
    '  scrollTo(0,Math.max(0,root.scrollHeight-innerHeight)*progress);',
    ' }',
    ' if(e.data.type==="flow-runtime-settings"){',
    '  var fps=Number(e.data.fps);if(' + JSON.stringify(runtime) + '){setCap(e.data.active!==false&&[30,60,120].includes(fps)?fps:0);setMeter(e.data.diagnostics===true);}',
    '  if(document.documentElement.dataset)document.documentElement.dataset.flowPhone=e.data.phone===true||e.data.device==="tablet"?"true":"false";',
    ' }',
    ' if(e.data.type==="flow-runtime-popstate"){',
    '  applyingRoute=true;',
    '  try{var path=String(e.data.path||"/"), hash=path.indexOf("#");',
    '   try{if(hash>=0&&location.hash!==path.slice(hash))replace(null,"","about:srcdoc"+path.slice(hash));',
    '   else if(hash<0&&location.hash)replace(null,"","about:srcdoc");}catch(_){}',
    '   showRoute(path,e.data.state||null,true);',
    '   window.dispatchEvent(new HashChangeEvent("hashchange"));',
    '  }finally{applyingRoute=false;}',
    ' }',
    '});',
    '})();',
  ].join('') + '</script>';
}

// Only replace explicitly requested native video/audio controls. Do not touch
// authored players, canvases, GIF images, codecs or the browser media pipeline.
const MEDIA_CONTROLS = '<script>' + String.raw`
(function(){
  var players=new WeakMap();
  var css=':host{display:block;max-width:100%;color-scheme:dark;font:500 12px system-ui,sans-serif;box-sizing:border-box;isolation:isolate}*{box-sizing:border-box}.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;background:#171717;color:#f5f5f5;border-radius:12px;min-width:0}button{display:grid;place-items:center;background:transparent;color:inherit;border:0;border-radius:8px;min-width:32px;height:32px;padding:0 6px;cursor:pointer;transition:background .15s,transform .12s}button:hover{background:#ffffff16}button:active{transform:scale(.94)}button:focus-visible,[role=slider]:focus-visible{outline:2px solid #aaa;outline-offset:2px}button:disabled{opacity:.35;cursor:default}svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}.time{font-variant-numeric:tabular-nums;white-space:nowrap;color:#a3a3a3}.track{height:32px;min-width:60px;flex:1;display:flex;align-items:center;cursor:pointer;touch-action:none}.rail{width:100%;height:4px;border-radius:999px;background:#ffffff24;overflow:hidden}.fill{height:100%;width:0;background:#f5f5f5;border-radius:inherit}.track:hover .rail,.track:focus-visible .rail{height:6px}.vol{flex:0 1 58px;min-width:32px}@media(prefers-reduced-motion:reduce){button{transition:none}}';
  var icons={
    play:'<path d="M7 4l13 8-13 8z" fill="currentColor" stroke="none"/>',
    pause:'<path d="M8 5v14M16 5v14" stroke-width="3"/>',
    volume:'<path d="M3 9v6h4l5 4V5L7 9zM16 9a4 4 0 010 6M19 6a8 8 0 010 12"/>',
    mute:'<path d="M3 9v6h4l5 4V5L7 9zM16 9l5 6m0-6l-5 6"/>',
    full:'<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
    exit:'<path d="M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5"/>'
  };
  function icon(button,name,label){if(button.dataset.icon===name&&button.getAttribute('aria-label')===label)return;button.dataset.icon=name;button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[name]+'</svg>';button.setAttribute('aria-label',label);button.title=label;}
  function stamp(value){if(!Number.isFinite(value))return '–:––';var s=Math.max(0,Math.floor(value));return (s>=3600?Math.floor(s/3600)+':':'')+String(Math.floor(s/60)%60).padStart(s>=3600?2:1,'0')+':'+String(s%60).padStart(2,'0');}
  function enhance(media){
    if(!media.controls||!media.parentNode)return;
    if(players.has(media)){media.controls=false;return;}
    var host=document.createElement('flow-media-controls');
    var root=host.attachShadow({mode:'open'});
    var style=document.createElement('style');style.textContent=css;root.append(style);
    var bar=document.createElement('div');bar.className='bar';bar.setAttribute('role','group');bar.setAttribute('aria-label','Media playback');root.append(bar);
    var cleanup=new AbortController(), signal=cleanup.signal;
    function on(node,name,fn){node.addEventListener(name,fn,{signal:signal});}
    function button(name,label,fn){var b=document.createElement('button');b.type='button';icon(b,name,label);on(b,'click',fn);bar.append(b);return b;}
    function slider(label,cl,value,write,step){
      var t=document.createElement('div');t.className='track '+cl;t.tabIndex=0;t.setAttribute('role','slider');t.setAttribute('aria-label',label);t.setAttribute('aria-valuemin','0');t.setAttribute('aria-valuemax','100');
      var rail=document.createElement('div');rail.className='rail';var fill=document.createElement('div');fill.className='fill';rail.append(fill);t.append(rail);bar.append(t);
      function update(){var v=Math.min(1,Math.max(0,value()||0));fill.style.width=(v*100)+'%';t.setAttribute('aria-valuenow',String(Math.round(v*100)));}
      function apply(e){var r=rail.getBoundingClientRect();if(r.width)write(Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)));update();}
      on(t,'pointerdown',function(e){if(e.button!==0)return;t.setPointerCapture(e.pointerId);apply(e);});
      on(t,'pointermove',function(e){if(t.hasPointerCapture(e.pointerId))apply(e);});
      on(t,'keydown',function(e){var v=value();if(e.key==='Home')v=0;else if(e.key==='End')v=1;else if(e.key==='ArrowRight'||e.key==='ArrowUp')v+=step;else if(e.key==='ArrowLeft'||e.key==='ArrowDown')v-=step;else return;e.preventDefault();write(Math.min(1,Math.max(0,v)));update();});
      return update;
    }
    var play=button('play','Play',function(){if(media.paused||media.ended){var p=media.play();if(p)p.catch(function(){});}else media.pause();});
    var time=document.createElement('span');time.className='time';bar.append(time);
    var seek=slider('Seek','',function(){return Number.isFinite(media.duration)&&media.duration>0?media.currentTime/media.duration:0;},function(v){if(Number.isFinite(media.duration)&&media.duration>0)media.currentTime=v*media.duration;},.02);
    var mute=button('volume','Mute',function(){media.muted=!media.muted;});
    var volume=slider('Volume','vol',function(){return media.muted?0:media.volume;},function(v){media.volume=v;media.muted=false;},.05);
    var full;
    if(media.tagName==='VIDEO'&&document.fullscreenEnabled){
      full=button('full','Fullscreen',function(){var target=media.parentElement;if(document.fullscreenElement){document.exitFullscreen().catch(function(){});}else if(target&&target.requestFullscreen){target.requestFullscreen().catch(function(){});}});
      on(document,'fullscreenchange',function(){icon(full,document.fullscreenElement?'exit':'full',document.fullscreenElement?'Exit fullscreen':'Fullscreen');});
    }
    function update(){
      icon(play,media.paused||media.ended?'play':'pause',media.paused||media.ended?'Play':'Pause');
      icon(mute,media.muted||media.volume===0?'mute':'volume',media.muted?'Unmute':'Mute');
      time.textContent=stamp(media.currentTime)+' / '+stamp(media.duration);seek();volume();
    }
    ['play','pause','ended','loadedmetadata','durationchange','timeupdate','volumechange','emptied'].forEach(function(name){on(media,name,update);});
    players.set(media,{host:host,cleanup:cleanup});
    media.insertAdjacentElement('afterend',host);media.controls=false;update();
  }
  function visit(node,fn){if(node.nodeType!==1)return;if(node.matches('video,audio'))fn(node);node.querySelectorAll('video,audio').forEach(fn);}
  function detach(media){var p=players.get(media);if(p&&!media.isConnected){p.cleanup.abort();p.host.remove();players.delete(media);media.controls=true;}}
  function start(){
    document.querySelectorAll('video[controls],audio[controls]').forEach(enhance);
    var observer=new MutationObserver(function(records){records.forEach(function(r){if(r.type==='attributes'){enhance(r.target);return;}r.addedNodes.forEach(function(n){visit(n,enhance);});r.removedNodes.forEach(function(n){visit(n,detach);});});});
    observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['controls']});
    window.addEventListener('pagehide',function(e){if(!e.persisted)observer.disconnect();});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();
` + '</script>';

export function htmlPreviewDocument(source: string, options: HtmlPreviewOptions = {}): string | null {
  if (!looksLikeHtml(source)) return null;
  const csp = '<meta http-equiv="Content-Security-Policy" content="' + CSP.replace(/"/g, '&quot;') + '">';
  const lightStyle = options.forceLight ? '<style id="flow-light-preview">html[data-flow-light="true"]{filter:invert(1) hue-rotate(180deg)!important;color-scheme:dark;}html[data-flow-light="true"] :is(img,video,canvas,picture > img){filter:invert(1) hue-rotate(180deg)!important;}</style>' : '';
  const injected = csp + lightStyle + (options.runtime ? RUNTIME_SCROLLBARS : '') + injectedBridge(options.route || '/', options.forceLight, options.runtime, options.sampleTone) + (options.nativeMedia ? '' : MEDIA_CONTROLS);
  // Inject before user-authored scripts. Do not parse/serialize 10 MB of HTML.
  const prefix = source.slice(0, 12_000);
  // Stop at the first authored element other than html/head; do not mistake
  // a shader, JS string or comment containing "<head>" for the document head.
  const opening = /<!--[\s\S]*?(?:-->|$)|<!doctype\b[^>]*>|<[a-z][\w:-]*\b[^>]*>/gi;
  let htmlEnd = 0;
  for (const match of prefix.matchAll(opening)) {
    if (/^<!--|^<!doctype/i.test(match[0])) continue;
    const end = match.index! + match[0].length;
    if (/^<head\b/i.test(match[0])) return source.slice(0, end) + injected + source.slice(end);
    if (/^<html\b/i.test(match[0])) { htmlEnd = end; continue; }
    break;
  }
  if (htmlEnd) return source.slice(0, htmlEnd) + '<head>' + injected + '</head>' + source.slice(htmlEnd);
  const doctype = source.match(/^\s*<!doctype\s+html\b[^>]*>/i);
  if (doctype) return source.slice(0, doctype[0].length) + injected + source.slice(doctype[0].length);
  return injected + source;
}
