// One dedicated server: the game's own page with ?server (js/ded.js), run by Node in a process of its own started by gg-server.mjs, no browser.
// (A process, not a worker thread: node-datachannel works in one thread of a process only — two servers in two threads stopped Node.)
// The page's files come from the site (gg-server.mjs keeps them in cache/): the same code and version as the players have.
// What a browser would give the page is here only as far as a server page uses it:
//  - the page's HTML as a document (linkedom): its modules find their elements and change them, nobody sees them;
//  - window, location (the page's address with ?server and the settings after #), localStorage in memory, timers, requestAnimationFrame;
//  - a 2D canvas that draws nothing (a server's pictures are never seen), no WebGL (js/nogl.js stands in for three's renderer);
//  - Worker for the search of the next town only (map.js ahead, js/mapwork.js), as a Node thread; nothing else asks for one here;
//  - WebRTC data channels from node-datachannel (libdatachannel) with the browser's API; fetch and WebSocket are Node's own.
// The page's console lines, errors and kills go to gg-server.mjs (its panel); location.reload() asks it for a fresh start.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import v8 from 'node:v8';
import {Worker as Thread} from 'node:worker_threads';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {parseHTML} from 'linkedom';
import {RTCPeerConnection as NodeRTC,RTCSessionDescription,RTCIceCandidate} from 'node-datachannel/polyfill';

const {page,dir}=JSON.parse(process.env.GG_GAME); // page: the server page's address (…/?server#name=…); dir: the folder of its index.html in the cache
const base=new URL('.',page).href, out=m=>{ try{ process.send(m); }catch(e){} };
process.on('disconnect',()=>process.exit(0)); // gg-server.mjs is gone: so is its server
const log=(kind,...a)=>out({t:'log',kind,text:a.map(x=>x instanceof Error?x.stack||x.message:typeof x==='string'?x:fmt(x)).join(' ')});
const fmt=x=>{ try{ return JSON.stringify(x); }catch(e){ return String(x); } };
for(const k of ['log','info','debug']) console[k]=(...a)=>log('info',...a);
console.warn=(...a)=>log('warn',...a); console.error=(...a)=>log('error',...a);

const html=fs.readFileSync(path.join(dir,'index.html'),'utf8');
const {window:W,document}=parseHTML(html);
const g=globalThis, def=(k,v)=>Object.defineProperty(g,k,{value:v,writable:true,configurable:true});

// the window is the global object, as in a browser
def('window',g); def('self',g); def('top',g); def('parent',g); def('document',document);
for(const k of ['Element','Node','Text','Comment','DocumentFragment','Image','DOMParser','MutationObserver','ShadowRoot','InputEvent','customElements'])
  if(W[k]&&!(k in g)) def(k,W[k]);
for(const k of Object.getOwnPropertyNames(Object.getPrototypeOf(W)).concat(Object.keys(W))) if(/^(HTML|SVG)\w*Element$/.test(k)&&!(k in g)) def(k,W[k]);
for(const k of ['HTMLElement','HTMLCanvasElement','HTMLImageElement','HTMLInputElement','HTMLButtonElement','HTMLDivElement','HTMLTemplateElement','SVGElement'])
  if(!(k in g)&&W[k]) def(k,W[k]);
const wev=new EventTarget(); // the window's own events: 'error' and 'unhandledrejection' below, the rest never come
def('addEventListener',wev.addEventListener.bind(wev)); def('removeEventListener',wev.removeEventListener.bind(wev)); def('dispatchEvent',wev.dispatchEvent.bind(wev));

// the address: the page's, with ?server and the server's settings after #. reload(): gg-server.mjs starts the page again (with the site's newest files)
const U=new URL(page);
def('location',{get href(){ return U.href; },get search(){ return U.search; },get hash(){ return U.hash; },get pathname(){ return U.pathname; },
  get hostname(){ return U.hostname; },get host(){ return U.host; },get port(){ return U.port; },get protocol(){ return U.protocol; },get origin(){ return U.origin; },
  reload(){ out({t:'reload'}); },assign(){ out({t:'reload'}); },replace(){ out({t:'reload'}); },toString(){ return U.href; }});
def('history',{state:null,length:1,replaceState(){},pushState(){},back(){},forward(){},go(){}});
function storage(){ const m=new Map(); return {get length(){ return m.size; },key:i=>[...m.keys()][i]??null,getItem:k=>m.has(String(k))?m.get(String(k)):null,
  setItem:(k,v)=>{ m.set(String(k),String(v)); },removeItem:k=>{ m.delete(String(k)); },clear:()=>m.clear()}; }
def('localStorage',storage()); def('sessionStorage',storage());
def('navigator',{userAgent:'Mozilla/5.0 (GG server; Node '+process.versions.node+')',language:'ru',languages:['ru'],platform:process.platform,
  hardwareConcurrency:navigator.hardwareConcurrency||2,maxTouchPoints:0,onLine:true,cookieEnabled:false});
const mq={matches:false,media:'',addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}};
def('matchMedia',()=>mq);
def('innerWidth',640); def('innerHeight',360); def('devicePixelRatio',1); def('screen',{width:640,height:360,availWidth:640,availHeight:360});
def('requestAnimationFrame',f=>setTimeout(()=>f(performance.now()),16)); def('cancelAnimationFrame',clearTimeout);
def('requestIdleCallback',f=>setTimeout(()=>f({didTimeout:false,timeRemaining:()=>50}),1)); def('cancelIdleCallback',clearTimeout);
def('getComputedStyle',el=>new Proxy(el&&el.style||{},{get:(o,k)=>{ const v=o[k]; return typeof v==='function'?v.bind(o):v??''; }}));
class Watch{ observe(){} unobserve(){} disconnect(){} takeRecords(){ return []; } } // nothing is laid out, so nothing ever crosses or resizes
def('IntersectionObserver',Watch); def('ResizeObserver',Watch);
for(const k of ['KeyboardEvent','MouseEvent','PointerEvent','TouchEvent','WheelEvent','FocusEvent','UIEvent']) if(!(k in g)) def(k,class extends Event{ constructor(t,o){ super(t,o); Object.assign(this,o); } });
def('Option',function(text,value,dflt,sel){ const o=document.createElement('option'); if(text!=null) o.textContent=text; if(value!=null) o.value=value; if(sel) o.selected=true; return o; });
def('alert',()=>{}); def('confirm',()=>false); def('prompt',()=>null);
def('scrollTo',()=>{});
Object.defineProperty(document,'hidden',{value:false}); Object.defineProperty(document,'visibilityState',{value:'visible'});

// linkedom's <select> has no value to set: the option with it becomes the selected one
Object.defineProperty(W.HTMLSelectElement.prototype,'value',{configurable:true,get(){ const o=this.querySelector('option[selected]')||this.querySelector('option'); return o?o.value:''; },
  set(v){ for(const o of this.querySelectorAll('option')) o.toggleAttribute('selected',o.value===String(v)); }});

// a canvas that draws nothing: what is read back from it has the right shape
class ImageData{ constructor(a,w,h){ if(typeof a==='number'){ h=w; w=a; a=new Uint8ClampedArray(Math.max(1,w*h*4)); } this.data=a; this.width=w; this.height=h; } }
def('ImageData',ImageData);
const noop=()=>{}, grad=()=>({addColorStop:noop});
const ctxFn={measureText(t){ const px=parseFloat(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1])||10; return {width:String(t).length*px*.55,actualBoundingBoxAscent:px*.75,actualBoundingBoxDescent:px*.2,actualBoundingBoxLeft:0,actualBoundingBoxRight:String(t).length*px*.55}; },
  getImageData:(x,y,w,h)=>new ImageData(Math.max(1,Math.abs(w|0)),Math.max(1,Math.abs(h|0))),
  createImageData:(w,h)=>typeof w==='object'?new ImageData(w.width,w.height):new ImageData(Math.max(1,Math.abs(w|0)),Math.max(1,Math.abs(h|0))),
  createLinearGradient:grad,createRadialGradient:grad,createConicGradient:grad,createPattern:grad,getLineDash:()=>[],isPointInPath:()=>false,isPointInStroke:()=>false,
  getTransform:()=>({a:1,b:0,c:0,d:1,e:0,f:0}),getContextAttributes:()=>({})};
function ctx2d(canvas){
  const st={canvas,font:'10px sans-serif',fillStyle:'#000000',strokeStyle:'#000000',globalAlpha:1,lineWidth:1,textAlign:'start',textBaseline:'alphabetic',globalCompositeOperation:'source-over',imageSmoothingEnabled:true};
  const p=new Proxy(st,{get:(o,k)=>k in ctxFn?ctxFn[k]:k in o?o[k]:typeof k==='string'?noop:undefined,set:(o,k,v)=>{ o[k]=v; return true; }});
  return p;
}
W.HTMLCanvasElement.prototype.getContext=function(type){ return type==='2d'?this.__c2d||(this.__c2d=ctx2d(this)):null; };
W.HTMLCanvasElement.prototype.toDataURL=()=>'data:,';
W.HTMLCanvasElement.prototype.toBlob=f=>setTimeout(()=>f(null),0);

// sound: a server makes none (audio.js), but its module fills a noise buffer as it loads
class AudioBuffer{ constructor(o){ this.length=o.length; this.sampleRate=o.sampleRate; this.numberOfChannels=o.numberOfChannels||1; this.duration=o.length/o.sampleRate; }
  getChannelData(){ return this.d||(this.d=new Float32Array(this.length)); } }
def('AudioBuffer',AudioBuffer);

// fetch: the page's addresses are relative to it; a module's own (import.meta.url) points into the cache and means the same file on the site
const nodeFetch=g.fetch;
def('fetch',(u,o)=>{
  let s=typeof u==='string'?u:u instanceof URL?u.href:u&&u.url||String(u);
  if(s.startsWith('file:')) s=new URL(path.relative(dir,fileURLToPath(s)).split(path.sep).join('/'),base).href; else s=new URL(s,U.href).href;
  if(o&&'cache' in o){ o={...o}; delete o.cache; } // (Node's fetch keeps no cache anyway)
  return nodeFetch(s,o);
});
// Optional local relay override (e.g. GG_RELAY=ws://127.0.0.1:18793 for servers co-located with the relay)
if(process.env.GG_RELAY&&/^wss?:\/\//i.test(process.env.GG_RELAY)) def('RELAY',process.env.GG_RELAY);

// Optional WebRTC UDP port range / ICE UDP mux for firewall-friendly direct connections (GG_UDP_PORT_RANGE=50000-50499, GG_ICE_UDP_MUX=1)
const rtcExtra=(()=>{
  const o={};
  const rng=/^(\d{1,5})-(\d{1,5})$/.exec((process.env.GG_UDP_PORT_RANGE||'').trim());
  if(rng){ const a=+rng[1], b=+rng[2]; if(a>=1024&&b<=65535&&a<=b){ o.portRangeBegin=a; o.portRangeEnd=b; } }
  if(/^(1|true|yes)$/i.test((process.env.GG_ICE_UDP_MUX||'').trim())) o.enableIceUdpMux=true;
  if(process.env.GG_BIND_ADDRESS&&process.env.GG_BIND_ADDRESS.trim()) o.bindAddress=process.env.GG_BIND_ADDRESS.trim();
  return Object.keys(o).length?o:null;
})();

// The next town's tries (map.js ahead) in a thread of their own, as in a browser. Without it the server tried them all at the match's
// start with everybody connected: usually ~50 ms on a fast computer, over a second for some seeds, and nothing moved meanwhile.
// The thread goes as soon as it has answered: a server needs it once a match, and it holds memory.
// js/mapwork.js is not in the cache (a launcher from before 2026-12-26 does not fetch it): no Worker, the tries run here as before
const TOWNS=path.join(dir,'js','mapwork.js');
if(fs.existsSync(TOWNS)) def('Worker',class{
  constructor(u){ if(path.basename(fileURLToPath(u))!=='mapwork.js') throw new Error('No worker for '+u); this.asked=0; this.onmessage=this.onerror=null; }
  postMessage(data){ if(!this.t) this.start(); this.asked++; this.t.postMessage(data); }
  start(){
    const t=this.t=new Thread(`const {parentPort:p,workerData:w}=require('node:worker_threads'), g=globalThis; g.self=g; g.location=new URL(w.at);
      g.postMessage=m=>p.postMessage(m); g.addEventListener=(k,f)=>{ if(k==='message') p.on('message',data=>f({data})); }; import(w.file);`,
      {eval:true,execArgv:[],workerData:{at:new URL('js/mapwork.js',base).href,file:pathToFileURL(TOWNS).href},resourceLimits:{maxOldGenerationSizeMb:128}});
    t.unref();
    t.on('message',data=>{ if(this.t!==t) return; this.asked--; if(this.onmessage) this.onmessage({data}); if(!this.asked) this.terminate(); }); // (the answer may ask for another seed)
    t.on('error',e=>{ if(this.t!==t) return; this.t=null; this.asked=0; if(this.onerror) this.onerror(e); });
  }
  terminate(){ const t=this.t; this.t=null; this.asked=0; if(t) t.terminate(); }
});

// WebRTC as in a browser. Its stats give the round trip in ms (libdatachannel); the browser's API says seconds
class RTCPeerConnection extends NodeRTC{
  constructor(cfg){ super(rtcExtra?{...cfg,...rtcExtra}:cfg); }
  async getStats(){ const r=await super.getStats(); for(const s of r.values()) if(s.type==='candidate-pair'&&s.currentRoundTripTime!=null){ s.currentRoundTripTime/=1000; s.totalRoundTripTime/=1000; } return r; }
}
def('RTCPeerConnection',RTCPeerConnection); def('RTCSessionDescription',RTCSessionDescription); def('RTCIceCandidate',RTCIceCandidate);

// Graceful stop: let the game notify connected players and close relay WS cleanly before exiting
process.on('SIGTERM',()=>{
  try{ if(g.GGSRV&&g.GGSRV.stop) g.GGSRV.stop(); }catch(e){}
  setTimeout(()=>process.exit(0),300).unref();
});

// an error a browser would print and go on after: the panel shows it, the game's own error report (js/errors.js) gets it, the server goes on
function oops(err,kind){
  log('error',err);
  const e=new Event(kind); if(kind==='error'){ e.error=err; e.message=err&&err.message||String(err); e.filename=''; e.lineno=0; e.colno=0; } else e.reason=err;
  try{ wev.dispatchEvent(e); }catch(x){}
}
process.on('uncaughtException',e=>oops(e,'error'));
process.on('unhandledRejection',e=>oops(e,'unhandledrejection'));

// Fast zero-DOM kill hook used by modern hud.js on DED; MutationObserver below stays as fallback for older game builds
def('__ggKill',(a,v,w,head)=>{ if(a?.human||v?.human) out({t:'kill',a:a.name,w:w?.short||w?.name||'',v:v.name,head:!!head}); });

// the kills, as the page puts them in its kill feed (hud.js addFeed: killer, gun, maybe a headshot mark, victim): one each to the panel
new MutationObserver(l=>{ for(const m of l) for(const n of m.addedNodes){ if(!n.classList||!n.classList.contains('kf')) continue;
  const c=[...n.children], w=c[1]; if(c.length<3) continue;
  out({t:'kill',a:c[0].textContent,w:w.tagName==='IMG'?w.getAttribute('alt')||'':w.textContent,v:c.at(-1).textContent,head:c.length>3}); } }).observe(document.getElementById('feed'),{childList:true});

// the panel's questions: the server's state once a second (js/ded.js GGSRV.stat), the owner's commands (GGSRV.cmd)
// and this process's CPU (% of one core since the last ask) and memory, for the panel's sum
let cpu0=process.cpuUsage(), t0=performance.now();
// A town is built at the start and at each match (map.js, world.js): ~120 MB of short-lived things. With nobody playing the server makes
// almost no new garbage, so V8 never collected them and an empty server held ~370 MB instead of ~180. So: one full collection
// GC_WAIT s after the server comes to waiting or to a match's end (a server's own pause of a few tens of ms, nobody is in a fight).
// (not when a match began meanwhile: the state here comes with the launcher's question, up to 3 s old)
// 'last-resort': it also gives the freed heap back to the system (a plain gc() kept it: RSS stayed ~320 MB)
const GC_WAIT=3; let gcNow=null, gcState='', gcT=null;
try{ v8.setFlagsFromString('--expose-gc'); gcNow=vm.runInNewContext('gc'); }catch(e){}
function gcOn(state){ if(!gcNow||state===gcState) return; gcState=state; clearTimeout(gcT);
  if(state==='menu'||state==='end') gcT=setTimeout(()=>{ if(gcState===state&&!(g.DUST&&g.DUST.G.state==='play')) try{ gcNow({type:'major',execution:'sync',flavor:'last-resort'}); }catch(e){} },GC_WAIT*1000); }
process.on('message',async m=>{
  if(m.t==='stat'){ let s=null; try{ s=g.GGSRV&&g.GGSRV.stat?await g.GGSRV.stat(!!m.brief):null; }catch(e){}
    if(s) gcOn(s.state);
    const c=process.cpuUsage(cpu0), t=performance.now(); cpu0=process.cpuUsage(); const cpu=(c.user+c.system)/10/(t-t0); t0=t;
    out({t:'stat',s,cpu,rss:process.memoryUsage.rss()}); }
  else if(m.t==='cmd'){ let r=null; try{ r=g.GGSRV?await g.GGSRV.cmd(m.line):{text:'Сервер ещё загружается.',save:null}; }catch(e){ r={text:'Ошибка: '+(e&&e.message||e),save:null}; } out({t:'res',id:m.id,...r}); }
});

// the page's scripts in order: the classic ones (three.js…) into this global scope, then its module
const rootDir=path.resolve(dir)+path.sep, baseU=new URL(base);
const safeLocal=src=>{
  const u=new URL(src,base); if(u.origin!==baseU.origin||!u.pathname.startsWith(baseU.pathname)) return null;
  let rel; try{ rel=decodeURIComponent(u.pathname.slice(baseU.pathname.length)); }catch(e){ return null; }
  if(!rel||rel.includes('\0')||rel.includes('\\')) return null;
  const f=path.resolve(dir,rel); return f.startsWith(rootDir)?{f,href:u.href}:null;
};
for(const s of document.querySelectorAll('script')){
  const src=s.getAttribute('src'), type=s.getAttribute('type')||'';
  if(type==='module'){ if(!src) continue;
    const loc=safeLocal(src); if(!loc) continue;
    try{ await import(pathToFileURL(loc.f).href); }
    catch(e){ log('error','Игра не загрузилась:',e); process.exit(1); } // gg-server.mjs starts it again
    continue; }
  if(type&&!/javascript/.test(type)) continue;
  if(src){ const loc=safeLocal(src); if(!loc) continue; // another site's script (an ad, a counter): not on a server
    vm.runInThisContext(fs.readFileSync(loc.f,'utf8'),{filename:loc.href}); }
  else try{ vm.runInThisContext(s.textContent,{filename:base+'index.html'}); }catch(e){ log('warn',e); }
}
out({t:'up'});
