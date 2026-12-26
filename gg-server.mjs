#!/usr/bin/env node
// The launcher of a dedicated GunGame server. Node 22 or newer and two packages (package.json: linkedom, node-datachannel); no browser.
//   node gg-server.mjs                 the server of gg-server.json next to this file (asked for at the first start)
//   node gg-server.mjs other.json      another server: its own file, its own key
//   node gg-server.mjs a.json b.json   several servers in one window, a process each
//   flags for one server: --name Пустыня --size 12 --bots 10 --diff normal --mod ABC-234 --url https://pavellegen.ru/game/ (kept in its file)
// Each server is the game's own page with ?server (js/ded.js) run by gg-game.mjs in a Node process of its own: the page's files come
// from the site into cache/ (the same version as the players'), and a new version there makes the page ask for a fresh start
// (ded.js NEWS), done here when nobody plays. A server that fell or hangs is started again.
// In a terminal: a panel (the servers' state, the events, a command line with hints, history on the arrows, Tab).
// Without one (Docker, nohup, a pipe): plain lines, and commands still come in line by line.
import {fork} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';

if(+process.versions.node.split('.')[0]<22){ console.error('Нужен Node.js 22 или новее (сейчас '+process.version+'): https://nodejs.org'); process.exit(1); }
const here=path.dirname(fileURLToPath(import.meta.url)), CACHE=path.join(here,'cache');
if(!fs.existsSync(path.join(here,'node_modules','node-datachannel'))){
  console.error('Нет пакетов сервера. В этой папке выполните: npm install\n(или поставьте сервер заново: github.com/pavellegen/gungame-ds)'); process.exit(1); }
const SITE='https://pavellegen.ru/game/', RESTART=5, HUNG=60;
// A server's memory: a town's build makes ~100 MB of things that live a moment. With V8's big young space (32 MB) they were kept and the
// heap grew to ~240 MB at each start (RSS ~370 MB; two servers starting together nearly filled a 900 MB container). With 4 MB they go at
// once: start peak ~190 MB, a match ~160 MB, the same CPU. The cap is ~6 times what a match keeps (~40 MB): a runaway server falls and is started again
const HEAP=['--max-semi-space-size=4','--max-old-space-size=256'];
const TTY=!!(process.stdout.isTTY&&process.stdin.isTTY);

/* ---------- settings ---------- */
// --flag value pairs; the rest are the servers' files
const args=process.argv.slice(2), flags={}, files=[];
for(let i=0;i<args.length;i++){ const a=args[i];
  if(a==='-h'||a==='--help'){ console.log('node gg-server.mjs [файл.json …] [--name имя] [--size 2-16] [--bots 0-18] [--diff easy|normal|hard] [--mod код|off] [--surf 1|2|12] [--url адрес игры]'); process.exit(0); }
  if(a.startsWith('--')){ const k=a.slice(2), v=args[++i]; if(!['name','size','bots','diff','mod','surf','url'].includes(k)||v==null){ console.error('Не понял: '+a+'. Подсказка: --help'); process.exit(1); } flags[k]=v; }
  else files.push(a); }
if(!files.length) files.push('gg-server.json');
const okSize=v=>Number.isInteger(+v)&&+v>=2&&+v<=16, okBots=v=>Number.isInteger(+v)&&+v>=0&&+v<=18, DIFF=['easy','normal','hard'];
function fix(c){ // what the page would refuse becomes its default
  c.name=String(c.name??'').trim().slice(0,16); c.size=okSize(c.size)?+c.size:12; c.bots=okBots(c.bots)?+c.bots:Math.min(18,c.size-1);
  c.diff=DIFF.includes(c.diff)?c.diff:'normal'; c.mod=c.mod==null||String(c.mod).toLowerCase()==='off'?'':String(c.mod).trim(); c.url=c.url||SITE;
  c.surf=/^(1|2|12|21)$/.test(String(c.surf??''))?String(c.surf):undefined; // a surf server: its courses in turn (the page, ded.js)
  try{ const u=new URL(c.url); if(u.protocol!=='https:'&&!(u.protocol==='http:'&&/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname))) c.url=SITE; }catch(e){ c.url=SITE; }
  return c; }
const save=s=>fs.writeFileSync(s.file,JSON.stringify(s.cfg,null,2)+'\n');
// the first start in a terminal: a few questions (not for what the flags gave), Enter keeps the default in brackets
async function ask(file){
  const rl=readline.createInterface({input:process.stdin,output:process.stdout}), q=(t,d,ok)=>new Promise(r=>{ const go=()=>rl.question(t+(d!==''?' ['+d+']':'')+': ',a=>{ a=a.trim()||String(d); if(ok&&!ok(a)){ console.log('  Не подходит.'); go(); } else r(a); }); go(); });
  console.log('\nНовый сервер GunGame. Настройки запишутся в '+file+' (их можно поменять и потом, командами).\n');
  const c={...flags};
  if(c.name==null) c.name=await q('Имя сервера в списке (до 16 букв)','Мой сервер',a=>a.length<=16);
  if(c.size==null) c.size=+await q('Сколько мест, люди и боты вместе (2–16)',12,okSize);
  if(c.bots==null) c.bots=+await q('Сколько ботов, когда людей мало (0–18, но не больше мест)',Math.min(10,c.size-1),okBots);
  if(c.diff==null) c.diff=await q('Сложность ботов: easy, normal или hard','normal',a=>DIFF.includes(a));
  if(c.mod==null) c.mod=await q('Код мода из «Моды» → «Поделиться» (Enter — без мода)','',a=>!a||/^[A-Za-z0-9]{3}-?[A-Za-z0-9]{3}$/.test(a));
  rl.close(); console.log(''); return c;
}
const srvs=[];
for(const f of files){
  const file=path.resolve(here,f); let cfg;
  if(fs.existsSync(file)){ try{ cfg=JSON.parse(fs.readFileSync(file,'utf8')); }catch(e){ console.error('Файл '+file+' испорчен: '+e.message); process.exit(1); } }
  else { cfg=TTY&&files.length===1?await ask(file):{name:'Мой сервер',size:12,bots:10,diff:'normal',mod:''}; cfg.key=crypto.randomBytes(18).toString('base64url'); }
  if(files.length===1) Object.assign(cfg,flags);
  fix(cfg);
  if(!/^[A-Za-z0-9_-]{16,64}$/.test(cfg.key||'')){ console.error('В '+file+' нет ключа key (16-64 знака: A-Z a-z 0-9 _ -).'); process.exit(1); }
  // one launcher per file: a second one with the same key would take the room's code from the first, back and forth
  const lock=file+'.lock'; let pid=0; try{ pid=+fs.readFileSync(lock,'utf8'); }catch(e){}
  if(pid&&pid!==process.pid){ let alive=false; try{ process.kill(pid,0); alive=true; }catch(e){ alive=e.code==='EPERM'; }
    if(alive){ console.error('Сервер '+path.basename(file)+' уже запущен (процесс '+pid+'). Второй с тем же файлом не нужен.'); process.exit(1); } }
  fs.writeFileSync(lock,String(process.pid));
  srvs.push({file,cfg,n:srvs.length+1,lock}); save(srvs.at(-1));
}
process.on('exit',()=>{ for(const s of srvs) try{ if(+fs.readFileSync(s.lock,'utf8')===process.pid) fs.rmSync(s.lock); }catch(e){} });
const many=srvs.length>1;
// the page's address now (a command may have changed the settings)
function pageURL(cfg){
  const u=new URL(cfg.url); u.search=u.search?u.search+'&server':'?server';
  u.hash=new URLSearchParams({name:cfg.name,size:String(cfg.size),bots:String(cfg.bots),diff:cfg.diff,key:cfg.key,mod:cfg.mod,...(cfg.surf?{surf:cfg.surf}:{})}).toString();
  return u.href;
}

/* ---------- the game's files from the site ---------- */
// The page, its scripts and every module they import (static and dynamic) or start as a worker (js/mapwork.js), and gg-game.mjs of the same version, into
// cache/<site>/<path>/ as on the site. A file with a hash in its name (the site's build, tools/gg-build.mjs) is fetched once;
// the rest every time. The site does not answer: the files kept from the last time. Old files of other versions go after a day
const HASHED=/(^|\/)[\w-]*-[A-Z0-9]{8}\.js$/, IMPORT=/(?:\bfrom|\bimport|\bnew URL)\s*\(?\s*["'](\.{1,2}\/[^"'\s]+?\.m?js)["']/g;
const loading=new Map();
function getBuild(url){
  const b=new URL('.',url); b.search=''; b.hash='';
  const dir=path.join(CACHE,b.host.replace(/[^\w.-]/g,'_'),...b.pathname.split('/').filter(Boolean));
  if(!loading.has(dir)) loading.set(dir,fetchBuild(b.href,dir).finally(()=>loading.delete(dir)));
  return loading.get(dir);
}
async function get(u,bin){ const r=await fetch(u,{signal:AbortSignal.timeout(30000)}); if(!r.ok) throw new Error(r.status+' '+u); return bin?Buffer.from(await r.arrayBuffer()):r.text(); }
const sha256=b=>crypto.createHash('sha256').update(b).digest('hex');
async function fetchBuild(base,dir){
  let htmlBuf;
  try{ htmlBuf=await get(base,true); }
  catch(e){ if(fs.existsSync(path.join(dir,'index.html'))){ ev(null,'warn','Сайт не ответил ('+e.message+'): запускаю сохранённую версию игры.'); return {dir,ver:verOf(fs.readFileSync(path.join(dir,'index.html'),'utf8'))}; } throw e; }
  const html=htmlBuf.toString('utf8');
  let manifest=null;
  try{
    const r=await fetch(new URL('build-manifest.json',base).href,{signal:AbortSignal.timeout(30000)});
    if(!r.ok) throw new Error('build-manifest.json: HTTP '+r.status);
    else {
      const m=JSON.parse(await r.text());
      if(!m||m.v!==1||!m.files||typeof m.files!=='object') throw new Error('Некорректный build-manifest.json');
      manifest=m.files;
    }
  }catch(e){
    // no unchecked code: without the manifest the saved version runs (as when the site is down), or nothing
    if(fs.existsSync(path.join(dir,'index.html'))){ ev(null,'warn','Нет проверки SHA-256 ('+e.message+'): запускаю сохранённую версию игры.'); return {dir,ver:verOf(fs.readFileSync(path.join(dir,'index.html'),'utf8'))}; }
    throw e;
  }
  const verify=(rel,buf)=>{
    if(!manifest) return;
    const expect=Object.hasOwn(manifest,rel)?manifest[rel]:null;
    if(typeof expect!=='string'||!/^[0-9a-f]{64}$/i.test(expect)) throw new Error('Нет контрольной суммы в build-manifest.json для '+rel);
    if(sha256(buf)!==expect.toLowerCase()) throw new Error('Не совпала SHA-256 для '+rel);
  };
  verify('index.html',htmlBuf);
  const want=new Set(), q=[], toWrite=[], baseU=new URL(base), root=path.resolve(dir)+path.sep;
  const safePath=rel=>{
    let dec; try{ dec=decodeURIComponent(rel); }catch(e){ return null; }
    if(!dec||dec.includes('\0')||dec.includes('\\')||dec.startsWith('/')) return null;
    const parts=dec.split('/'); if(parts.some(seg=>seg==='..'||seg==='.'||seg==='')) return null;
    const full=path.resolve(dir,dec); if(!full.startsWith(root)) return null;
    return dec;
  };
  const add=rel=>{ const u=new URL(rel,base); if(u.origin!==baseU.origin||!u.pathname.startsWith(baseU.pathname)) return; const p=safePath(u.pathname.slice(baseU.pathname.length)); if(p&&!want.has(p)){ want.add(p); q.push(p); } };
  for(const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) add(m[1]);
  for(const m of html.matchAll(/<link\b[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)) add(m[1]);
  let n=0;
  while(q.length){ const p=q.shift(), f=path.resolve(dir,p);
    if(!f.startsWith(root)) continue;
    let body=null, fromCache=false;
    if(HASHED.test(p)&&fs.existsSync(f)){
      body=fs.readFileSync(f);
      if(!manifest||(Object.hasOwn(manifest,p)&&sha256(body)===String(manifest[p]).toLowerCase())) fromCache=true;
      else body=null;
    }
    if(!fromCache){ body=await get(new URL(p,base).href,true); verify(p,body); toWrite.push([f,body]); n++; }
    if(/\.m?js$/.test(p)&&!p.startsWith('vendor/')) for(const m of body.toString('utf8').matchAll(IMPORT)) add(new URL(m[1],new URL(p,base)).href); }
  let gmBuf=null;
  try{ gmBuf=await get(new URL('server-kit/gg-game.mjs',base).href,true); }catch(e){ if(manifest&&Object.hasOwn(manifest,'server-kit/gg-game.mjs')) throw e; }
  if(gmBuf){ verify('server-kit/gg-game.mjs',gmBuf); toWrite.push([path.join(dir,'server-kit','gg-game.mjs'),gmBuf]); want.add('server-kit/gg-game.mjs'); }
  for(const [f,body] of toWrite) write(f,body);
  write(path.join(dir,'index.html'),htmlBuf); want.add('index.html');
  prune(dir,'',want);
  return {dir,ver:verOf(html),n};
}
function write(f,body){ fs.mkdirSync(path.dirname(f),{recursive:true}); fs.writeFileSync(f+'.part',body); fs.renameSync(f+'.part',f); }
function prune(dir,rel,want){ for(const d of fs.readdirSync(path.join(dir,rel),{withFileTypes:true})){ const p=rel?rel+'/'+d.name:d.name, f=path.join(dir,p);
  if(d.isDirectory()) prune(dir,p,want); else if(!want.has(p)&&Date.now()-fs.statSync(f).mtimeMs>864e5) fs.rmSync(f,{force:true}); } }
const verOf=html=>(/src="js\/main-([A-Z0-9]{8})\.js"/.exec(html)||[,'исходники'])[1];

/* ---------- the servers ---------- */
// s.w: its process; s.st: its last state (ded.js GGSRV.stat); s.at: when that came; s.speed: game seconds per real second in a match;
// s.cpu, s.rss: that process's CPU (% of a core) and memory
function start(s){
  clearTimeout(s.again); s.st=null; s.speed=null; s.samples=[]; s.at=Date.now(); s.ready=false;
  ev(s,'info','Загружаю игру с '+s.cfg.url+' …');
  getBuild(s.cfg.url).then(({dir,ver,n})=>{
    if(s.stopped) return;
    s.ver=ver; const env=fs.existsSync(path.join(dir,'server-kit','gg-game.mjs'))?path.join(dir,'server-kit','gg-game.mjs'):path.join(here,'gg-game.mjs');
    const w=s.w=fork(env,[],{env:{...process.env,GG_GAME:JSON.stringify({page:pageURL(s.cfg),dir})},execArgv:HEAP,stdio:['ignore','pipe','pipe','ipc']});
    s.at=Date.now();
    for(const k of ['stdout','stderr']) readline.createInterface({input:w[k]}).on('line',l=>ev(s,k==='stderr'?'error':'info',l));
    w.on('message',m=>{
      if(m.t==='stat'){ if(m.s) got(s,m.s); s.at=Date.now(); s.cpu=m.cpu; s.rss=m.rss; }
      else if(m.t==='log') gameLog(s,m.kind,m.text);
      else if(m.t==='kill'){ const ppl=new Set((s.st?s.st.players:[]).map(p=>p.name)); // bots killing bots is no news for the owner
        if(ppl.has(m.a)||ppl.has(m.v)) ev(s,'kill',m.a+' ['+m.w+'] '+m.v+(m.head?' (в голову)':'')); }
      else if(m.t==='res'){ const f=s.wait&&s.wait.get(m.id); if(f){ s.wait.delete(m.id); f(m); } }
      else if(m.t==='up'){ s.ready=true; ev(s,'ok','Игра загружена (сборка '+ver+(n!=null?', скачано файлов: '+n:'')+').'); }
      else if(m.t==='reload') restart(s,'Перезапуск страницы сервера.');
    });
    w.on('error',e=>ev(s,'error','Ошибка игры: '+(e&&e.stack||e)));
    w.on('exit',(c,sig)=>{ if(s.w!==w) return; s.w=null; s.cpu=s.rss=0; flushWait(s,'Сервер остановился.'); if(s.stopped) return; ev(s,'warn','Сервер остановился ('+(sig||'код '+c)+'). Запускаю снова через '+RESTART+' с.'); s.again=setTimeout(()=>start(s),RESTART*1000); });
  },e=>{ if(s.stopped) return; ev(s,'error','Игра не скачалась: '+e.message+'. Пробую снова через 30 с.'); s.again=setTimeout(()=>start(s),30000); });
}
function flushWait(s,text){ if(!s.wait||!s.wait.size) return; for(const f of s.wait.values()) f({text}); s.wait.clear(); }
function safeSend(s,msg){ if(!s.w||!s.w.connected) return false; try{ s.w.send(msg,err=>{ if(err) ev(s,'warn','Связь с процессом сервера прервалась: '+err.message); }); return true; }catch(e){ return false; } }
async function restart(s,why){
  if(why) ev(s,'info',why);
  const w=s.w; s.w=null; s.cpu=s.rss=0; flushWait(s,'Сервер перезапускается.'); if(w) await stop(w);
  if(!s.stopped) start(s);
}
// Poll each server's state (every 1 s in interactive TTY panel, every 3 s brief in headless service mode); restart hung servers after HUNG s
setInterval(()=>{ for(const s of srvs){ if(!s.w) continue;
  if(Date.now()-s.at>HUNG*1000){ restart(s,'Сервер не отвечает '+HUNG+' с. Перезапускаю.'); continue; }
  safeSend(s,TTY?{t:'stat'}:{t:'stat',brief:true}); } },TTY?1000:3000).unref();
// Graceful stop: let the server notify players and close relay WS before SIGKILL fallback
const stop=w=>new Promise(ok=>{ if(w.exitCode!=null||w.signalCode){ ok(); return; }
  const tm=setTimeout(()=>{ try{ w.kill('SIGKILL'); }catch(e){} },2000);
  w.once('exit',()=>{ clearTimeout(tm); ok(); });
  try{ w.kill('SIGTERM'); }catch(e){ clearTimeout(tm); ok(); } });
let cmdN=0;
function cmd(s,line){ return new Promise(ok=>{ if(!s.w||!s.ready||!s.w.connected){ ok({text:'Сервер ещё загружается. Попробуйте через несколько секунд.'}); return; }
  const id=++cmdN; (s.wait||(s.wait=new Map())).set(id,ok);
  if(!safeSend(s,{t:'cmd',id,line})){ s.wait.delete(id); ok({text:'Сервер недоступен.'}); return; }
  setTimeout(()=>{ if(s.wait.delete(id)) ok({text:'Сервер не ответил.'}); },15000); }); }

// a new state: who came and went, the match's start and end, the game's speed
function got(s,st){
  const was=s.st; s.st=st;
  if(was){
    const old=new Map(was.players.map(p=>[p.cid,p])), now=new Map(st.players.map(p=>[p.cid,p]));
    for(const [c,p] of now) if(!old.has(c)) ev(s,'ok',p.name+' зашёл.');
    for(const [c,p] of old) if(!now.has(c)) ev(s,'info',p.name+' вышел.');
    if(was.state!==st.state) ev(s,'info',{menu:'Ждём игроков.',play:'Матч начался: ботов '+st.botsNow+'.',end:'Матч окончен.'}[st.state]||st.state);
    if(!was.up&&st.up) ev(s,'ok','Сервер в списке, код '+st.room+'.');
  } else if(st.up) ev(s,'ok','Сервер в списке, код '+st.room+'.');
  const T=Date.now()/1000, live=st.state==='play'&&!st.count;
  if(!live){ s.samples=[]; s.speed=null; return; }
  s.samples.push([T,st.t]); while(s.samples.length>6) s.samples.shift();
  if(s.samples.length>=3){ const a=s.samples[0], b=s.samples.at(-1); if(b[0]>a[0]) s.speed=(b[1]-a[1])/(b[0]-a[0]); }
}
// the page's own lines: its status line once a second is not news (the panel shows it), the rest is
function gameLog(s,kind,text){
  text=String(text).replace(/^\[gg-server\] /,'');
  if(/ · \d+ players · /.test(text)||/^connecting…$/.test(text)) return;
  ev(s,kind,kind==='error'?text.split('\n').slice(0,3).join(' | '):text);
}

/* ---------- the events ---------- */
const events=[], C={dim:'\x1b[2m',b:'\x1b[1m',red:'\x1b[31m',grn:'\x1b[32m',yel:'\x1b[33m',cyan:'\x1b[36m',x:'\x1b[0m'};
const KIND={info:'',ok:C.grn,warn:C.yel,error:C.red,kill:C.cyan};
let errors=0;
function ev(s,kind,text){
  if(kind==='error') errors++;
  const t=new Date().toLocaleTimeString('ru-RU'), who=s&&many?'['+s.n+'] ':'';
  if(!TTY){ console.log(t+'  '+who+String(text).replace(/\n/g,' | ')); return; }
  for(const l of String(text).split('\n')) events.push({t,who,kind,l});
  while(events.length>500) events.shift();
  draw();
}

/* ---------- the commands ---------- */
const CMDS=[['status','кто играет и настройки'],['kick','<имя или номер> — выгнать игрока'],['bots','<0-18> — сколько ботов, если хватит мест'],['size','<2-16> — мест, люди и боты'],
  ['name','<имя> — имя в списке серверов'],['mod','<код> или mod off — мод сервера'],['say','<текст> — надпись игрокам в матче'],['help','все команды'],['quit','остановить сервер']];
async function run(line){
  line=line.trim(); if(!line) return;
  let s=srvs[0];
  if(many){ const m=line.match(/^(\d+)\s+(.*)$/); if(m&&srvs[m[1]-1]){ s=srvs[m[1]-1]; line=m[2]; }
    else if(!/^(help|quit|exit)$/i.test(line)){ ev(null,'warn','Сначала номер сервера, 1–'+srvs.length+'. Например: 1 status'); return; } }
  const k=line.split(/\s+/)[0].toLowerCase();
  if(TTY) ev(null,'info',C.dim+'> '+(many?s.n+' ':'')+line+C.x);
  if(k==='quit'||k==='exit'){ quit(); return; }
  if(k==='help'){ for(const [c,h] of CMDS) ev(null,'info','  '+c.padEnd(7)+h); if(many) ev(null,'info','  Перед командой — номер сервера: 2 status'); return; }
  const r=await cmd(s,line);
  for(const l of String(r.text).split('\n')) ev(s,'info',l);
  if(r.save){ Object.assign(s.cfg,r.save); save(s); } // kept for the next start
}
let quitting=false;
async function quit(){
  if(quitting) return; quitting=true;
  if(TTY) screen(false);
  console.log('Останавливаю сервер…');
  await Promise.all(srvs.map(s=>{ s.stopped=true; clearTimeout(s.again); const w=s.w; s.w=null; return w?stop(w):null; }));
  console.log('Сервер остановлен.'); process.exit(0);
}
for(const sg of ['SIGINT','SIGTERM','SIGHUP']) process.on(sg,quit);

/* ---------- the panel ---------- */
// On the terminal's second screen: the servers on top, the events under them, the command line at the bottom with its hint.
// Only the lines that changed are written again
let input='', cur=0, hist=[], hi=0, last=[], drawQ=false, cpu0=process.cpuUsage(), cpuT=performance.now(), cpu=0;
const vis=s=>s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'');
function cut(s,w){ let out='', n=0; for(const p of s.split(/(\x1b\[[0-9;?]*[A-Za-z])/)){ if(p.startsWith('\x1b')){ out+=p; continue; } for(const ch of p){ if(n>=w) return out+C.x; out+=ch; n++; } } return out; }
const pad=(s,w)=>s+' '.repeat(Math.max(0,w-vis(s).length));
const mmss=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
function srvLines(s,W){
  const st=s.st, nm=C.b+(many?s.n+'  ':'')+'«'+(st&&st.name||s.cfg.name||'Сервер')+'»'+C.x;
  if(!st) return [nm+'  '+C.dim+(s.w?'загружается…':'перезапускается…')+C.x];
  const state=!st.up?C.yel+'нет связи со списком серверов'+C.x:st.state==='menu'?'ждёт игроков':st.state==='end'?'конец матча':st.count?'отсчёт':'идёт матч '+mmss(st.t);
  const sp=s.speed!=null?'  скорость '+(Math.abs(s.speed-1)<.03?C.grn:C.yel)+s.speed.toFixed(2)+C.x:'';
  const l=[nm+'  код '+C.grn+C.b+(st.room||'—')+C.x+'  '+state+sp,
    C.dim+'   мест '+st.size+' · ботов '+(st.state==='play'?st.botsNow+' из '+st.bots:st.bots)+' · '+(st.mod?'мод «'+st.mod+'»':'без мода')+' · сборка '+(s.ver||'?')+(many?' · CPU '+(s.cpu||0).toFixed(0)+'% '+((s.rss||0)/1048576).toFixed(0)+' МБ':'')+C.x];
  if(!st.players.length) l.push(C.dim+'   игроков нет'+(st.state==='menu'?' — матч начнётся, когда кто-то зайдёт':'')+C.x);
  for(const p of st.players){ const ms=p.ping==null?'  —':String(p.ping).padStart(3); const col=p.ping==null?'':p.ping<=80?C.grn:p.ping<=150?C.yel:C.red;
    l.push('   '+pad(p.name,16)+'  пинг '+col+ms+' мс'+C.x+(p.kills!=null?C.dim+'   убийств '+p.kills+C.x:'')); }
  return l;
}
function frame(){
  const W=process.stdout.columns||80, H=process.stdout.rows||24, line=C.dim+'─'.repeat(W)+C.x;
  // all of it: this window's process and the servers' ones
  const mem=(process.memoryUsage.rss()+srvs.reduce((a,s)=>a+(s.rss||0),0))/1048576, all=cpu+srvs.reduce((a,s)=>a+(s.cpu||0),0);
  const head=C.b+' GunGame'+C.x+C.dim+' · выделенный сервер'+C.x, right='CPU '+all.toFixed(0)+'%  память '+mem.toFixed(0)+' МБ'+(errors?'  '+C.red+'ошибок '+errors+C.x:'')+' ';
  const top=[pad(head,W-vis(right).length)+right,line];
  for(const s of srvs) for(const l of srvLines(s,W)) top.push(' '+l);
  top.push(line);
  // the hint under the command line: the commands that fit what is typed, or how the line works
  const w0=input.trimStart().replace(many?/^\d+\s+/:/^$/,''), k=w0.split(/\s+/)[0].toLowerCase();
  const fit=CMDS.filter(([c])=>w0.includes(' ')?c===k:c.startsWith(k));
  const hint=!w0?C.dim+'  Команды: '+CMDS.map(c=>c[0]).join(', ')+(many?'. Перед командой — номер сервера: 1 status':'')+'.  Tab — дополнить, ↑↓ — прошлые.'+C.x
    :fit.length?C.dim+'  '+fit.map(([c,h])=>c+' '+h).join('   ')+C.x:C.dim+'  Нет такой команды. help — список.'+C.x;
  const bottom=[line,C.b+'> '+C.x+input,hint];
  const room=Math.max(1,H-top.length-bottom.length), ev0=events.slice(-room).map(e=>' '+C.dim+e.t+C.x+'  '+e.who+(KIND[e.kind]||'')+e.l+C.x);
  while(ev0.length<room) ev0.unshift('');
  return [...top,...ev0,...bottom].slice(-H).map(l=>cut(l,W));
}
function draw(){ if(!TTY||quitting||drawQ) return; drawQ=true; setImmediate(paint); }
function paint(){
  drawQ=false; if(quitting) return;
  const f=frame(); let o='\x1b[?25l';
  for(let i=0;i<f.length;i++) if(f[i]!==last[i]) o+='\x1b['+(i+1)+';1H'+f[i]+'\x1b[K';
  if(f.length<last.length) o+='\x1b['+(f.length+1)+';1H\x1b[J';
  last=f;
  o+='\x1b['+(f.length-1)+';'+(3+cur)+'H\x1b[?25h';
  process.stdout.write(o);
}
function screen(on){ process.stdout.write(on?'\x1b[?1049h\x1b[H\x1b[2J':'\x1b[?25h\x1b[?1049l'); if(process.stdin.isTTY) process.stdin.setRawMode(on); }
// Tab: the command's name, or a player's name after kick
function complete(){
  const m=many?/^(\d+\s+)?(.*)$/.exec(input):[null,'',input], pre=m[1]||'', rest=m[2];
  const sp=rest.indexOf(' ');
  if(sp<0){ const l=CMDS.map(c=>c[0]).filter(c=>c.startsWith(rest.toLowerCase())); if(l.length===1) input=pre+l[0]+' '; else if(l.length>1) input=pre+common(l); }
  else if(rest.slice(0,sp).toLowerCase()==='kick'){ const s=pre?srvs[parseInt(pre)-1]:srvs[0], a=rest.slice(sp+1).toLowerCase();
    const l=(s&&s.st?s.st.players:[]).map(p=>p.name).filter(n=>n.toLowerCase().startsWith(a)); if(l.length===1) input=pre+'kick '+l[0]; else if(l.length>1) input=pre+'kick '+common(l); }
  cur=input.length;
}
const common=l=>l.reduce((a,b)=>{ let i=0; while(i<a.length&&i<b.length&&a[i].toLowerCase()===b[i].toLowerCase()) i++; return a.slice(0,i); });
function key(str,k){
  if(k&&k.ctrl&&k.name==='c'){ quit(); return; }
  if(k&&k.ctrl&&k.name==='l'){ last=[]; process.stdout.write('\x1b[2J'); draw(); return; }
  const n=k&&k.name;
  if(n==='return'||n==='enter'){ const l=input; input=''; cur=0; if(l.trim()&&hist.at(-1)!==l) hist.push(l); hi=hist.length; run(l); }
  else if(n==='backspace'){ if(cur>0){ input=input.slice(0,cur-1)+input.slice(cur); cur--; } }
  else if(n==='delete'){ input=input.slice(0,cur)+input.slice(cur+1); }
  else if(n==='left') cur=Math.max(0,cur-1);
  else if(n==='right') cur=Math.min(input.length,cur+1);
  else if(n==='home'||k&&k.ctrl&&n==='a') cur=0;
  else if(n==='end'||k&&k.ctrl&&n==='e') cur=input.length;
  else if(n==='up'){ if(hi>0){ hi--; input=hist[hi]; cur=input.length; } }
  else if(n==='down'){ if(hi<hist.length){ hi++; input=hist[hi]||''; cur=input.length; } }
  else if(n==='tab') complete();
  else if(k&&k.ctrl&&n==='u'){ input=''; cur=0; }
  else if(str&&!(k&&(k.ctrl||k.meta))&&!/[\x00-\x1f\x7f]/.test(str)){ input=input.slice(0,cur)+str+input.slice(cur); cur+=[...str].length; }
  draw();
}

if(TTY){
  screen(true);
  readline.emitKeypressEvents(process.stdin); process.stdin.on('keypress',key); process.stdin.resume();
  process.stdout.on('resize',()=>{ last=[]; process.stdout.write('\x1b[2J'); draw(); });
  process.on('exit',()=>{ if(!quitting) process.stdout.write('\x1b[?25h\x1b[?1049l'); });
} else {
  readline.createInterface({input:process.stdin}).on('line',run);
  ev(null,'info','Команды: '+CMDS.map(c=>c[0]).join(', ')+(many?'. Перед командой — номер сервера: 1 status':'')+'.');
}
// the process's CPU (all its servers) and the panel's numbers once a second; without a terminal the servers' line when it changes
setInterval(()=>{
  const u=process.cpuUsage(cpu0), t=performance.now(); cpu=(u.user+u.system)/1000/(t-cpuT)*100; cpu0=process.cpuUsage(); cpuT=t;
  if(TTY){ draw(); return; }
  for(const s of srvs){ const st=s.st; if(!st||!st.up) continue;
    const l='код '+st.room+' · '+(st.state==='menu'?'ждёт игроков':st.state==='end'?'конец матча':'идёт матч')+' · игроков '+st.players.length+(st.players.length?' ('+st.players.map(p=>p.name).join(', ')+')':'')+(st.mod?' · мод «'+st.mod+'»':'');
    if(l!==s.line){ s.line=l; ev(s,'info',l); } }
},1000);
// Stagger multi-server startup so multiple processes do not compete for CPU/RAM and relay mod fetches simultaneously
srvs.forEach((s,i)=>{ if(!i) start(s); else s.again=setTimeout(()=>start(s),i*1500); });
