const B = import.meta.dir;
const old = await Bun.file(`${B}/ghost-menu/round-1.md`).text();
const G = old.match(/^const G=(\{.*\});$/m)![1];
const js = `(()=>{if(window.__dgm2)return;window.__dgm2=1;
const G=${G};
const seed=()=>({d:'on',sel:'dg',open:null,ask:null,log:null,msg:'',style:'dg',os:'lin',theme:'dark',jobs:[{n:'nightly-backup',s:'running'},{n:'mail-sync',s:'waiting'},{n:'report-build',s:'stopped'},{n:'feed-watch',s:'failed'}]});
const LOG={'nightly-backup':['02:00:01 start','02:00:04 412 files changed','02:03:40 copied 210 of 412'],'mail-sync':['09:00:00 start','09:00:03 3 new, done','next run 09:15'],'report-build':['Fri 17:02 done in 48 s'],'feed-watch':['08:58:10 connect refused','08:58:40 connect refused','08:59:10 gave up after 3 tries']};
const S={};
const svg=p=>'<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">'+p+'</svg>';
const IC={start:svg('<path d="M3 1.5v13l11-6.5z" fill="currentColor"/>'),stop:svg('<path d="M2.5 2.5h11v11h-11z" fill="currentColor"/>'),restart:svg('<path d="M13 8a5 5 0 1 1-1.6-3.7" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M14.5 .8v5.4H9.1z" fill="currentColor"/>'),log:svg('<path d="M2 3h12M2 8h12M2 13h7" stroke="currentColor" stroke-width="2.2"/>')};
const W={start:'Start',stop:'Stop',restart:'Restart'};
const b=(a,t,c='',x='')=>'<button type="button" class="'+c+'" data-a="'+a+'" '+x+'>'+t+'</button>';
const st=(s,i)=>i==='dg'?({on:'running',off:'stopped',err:'failed'})[s.d]:s.jobs[i].s;
const nm=(s,i)=>i==='dg'?'DeeGee':s.jobs[i].n;
const word=(s,i)=>i==='dg'&&s.d==='err'?'no answer':st(s,i);
const can=(s,i,v)=>{const x=st(s,i);if(i==='dg'&&s.d==='err')return v!=='start';return v==='start'?x!=='running':x==='running'};
const ico=(s,i,v)=>b(v+':'+i,IC[v],'ic '+v,(can(s,i,v)?'':'disabled ')+'title="'+W[v]+'" aria-label="'+W[v]+' '+nm(s,i)+'"');
const three=(s,i)=>'<span class="three" role="group" aria-label="Control '+nm(s,i)+'">'+['start','stop','restart'].map(v=>ico(s,i,v)).join('')+'</span>';
const sw=(s,i)=>{const r=st(s,i)==='running'||(i==='dg'&&s.d==='err');return '<button type="button" role="switch" aria-checked="'+r+'" aria-label="'+nm(s,i)+' running" title="'+(r?'Stop':'Start')+'" class="sw" data-a="'+(r?'stop:':'start:')+i+'"><i></i></button>'+ico(s,i,'restart')};
const blk=(s,i)=>{const r=st(s,i)==='running'||(i==='dg'&&s.d==='err');const v=r?'stop':'start';return b(v+':'+i,'<span class="w">'+word(s,i)+'</span><span class="h">'+IC[v]+W[v]+'</span>','blk '+st(s,i),'aria-label="'+W[v]+' '+nm(s,i)+', now '+word(s,i)+'"')+ico(s,i,'restart')};
const dot=(s,i)=>'<i class="dot '+st(s,i)+'"></i>';
const fold=(s,i)=>s.log===i?'<pre>'+LOG[s.jobs[i].n].join('\\n')+'</pre>':'';
const name=(s,i,w)=>b('log:'+i,dot(s,i)+'<span class="n">'+nm(s,i)+(w?'<small>'+word(s,i)+'</small>':'')+'</span>','name','aria-expanded="'+(s.log===i)+'" title="Show log"');
const top=(s,c)=>'<header><img alt="" src="'+G[s.d]+'"><span class="brand"><b>Dee</b>Gee<small>'+({on:'running',off:'stopped',err:'does not answer'})[s.d]+'</small></span>'+c+'</header>';
const jobs=(s,f)=>s.d==='on'?'<div class="jobs">'+s.jobs.map((j,i)=>f(i)).join('')+'</div>':'<p class="none">'+(s.d==='off'?'Start DeeGee to see your jobs.':'Stop or restart DeeGee to get your jobs back.')+'</p>';
const foot=()=>'<footer>'+b('board','Open board')+b('settings','Settings','','title="Open the settings page"')+'</footer>';
const confirm=s=>'<div class="ask" role="alertdialog" aria-label="Confirm"><b>'+W[s.ask]+' DeeGee?</b><p>Running jobs and DG Phone stop too.</p>'+b('yes',W[s.ask]+' DeeGee','danger')+b('no','Cancel')+'</div>';
const row=(s,i,c,w)=>'<div class="row">'+name(s,i,w)+c+'</div>'+fold(s,i);
const V={
A:s=>top(s,three(s,'dg'))+jobs(s,i=>row(s,i,three(s,i),1))+foot(),
B:s=>top(s,three(s,'dg'))+jobs(s,i=>'<div class="row">'+b('open:'+i,dot(s,i)+'<span class="n">'+nm(s,i)+'</span><em>'+word(s,i)+'</em>','name','aria-expanded="'+(s.open===i)+'"')+'</div>'+(s.open===i?'<div class="strip">'+['start','stop','restart'].map(v=>ico(s,i,v)).join('')+b('log:'+i,IC.log,'ic log','title="Log" aria-label="Log '+nm(s,i)+'"')+'</div>'+fold(s,i):''))+foot(),
C:s=>top(s,sw(s,'dg'))+jobs(s,i=>row(s,i,sw(s,i),1))+foot(),
D:s=>top(s,b('sel:dg','Select','pick'+(s.sel==='dg'?' cur':''),'aria-pressed="'+(s.sel==='dg')+'" aria-label="Select DeeGee"'))+jobs(s,i=>'<div class="row">'+b('sel:'+i,dot(s,i)+'<span class="n">'+nm(s,i)+'</span><em>'+word(s,i)+'</em>','name'+(s.sel===i?' cur':''),'aria-pressed="'+(s.sel===i)+'"')+'</div>'+fold(s,i))+'<div class="deck"><b>'+nm(s,s.sel)+'</b><div class="strip">'+['start','stop','restart'].map(v=>ico(s,s.sel,v)).join('')+b('log:'+s.sel,IC.log,'ic log',(s.sel==='dg'?'disabled ':'')+'title="Log" aria-label="Log '+nm(s,s.sel)+'"')+'</div></div>'+foot(),
E:s=>top(s,blk(s,'dg'))+jobs(s,i=>row(s,i,blk(s,i),0))+foot()};
const native=s=>{const li=(i)=>['start','stop','restart'].filter(v=>can(s,i,v)).map(v=>b(v+':'+i,W[v])).join('');
 return '<div class="ttl">DeeGee '+({on:'is running',off:'is stopped',err:'does not answer'})[s.d]+'</div>'+(s.d==='on'?s.jobs.map((j,i)=>b('open:'+i,dot(s,i)+j.n+'<em>'+j.s+' \\u203a</em>','','aria-expanded="'+(s.open===i)+'"')+(s.open===i?'<div class="subm">'+li(i)+b('log:'+i,'View log')+'</div>'+fold(s,i):'')).join('')+'<hr>':'')+['start','stop','restart'].filter(v=>can(s,'dg',v)).map(v=>b(v+':dg',W[v]+' DeeGee')).join('')+'<hr>'+b('board','Open board')+b('settings','Settings')};
const draw=(el,a)=>{const k=el.dataset.menu2,s=S[k],p=el.querySelector('.panel');el.dataset.style=s.style;el.dataset.os=s.os;el.dataset.theme=s.theme;
 p.innerHTML=s.ask?confirm(s):s.style==='dg'?V[k](s):native(s);el.querySelector('.msg').textContent=s.msg;el.querySelector('.gh').src=G[s.d];
 el.querySelectorAll('.info [data-a]').forEach(x=>{const [v,i]=x.dataset.a.split(':');x.setAttribute('aria-pressed',v==='state'?s.d===i:v==='look'?(i==='dg'?s.style==='dg':s.style==='os'&&s.os===i):s.theme===i)});
 if(a){const q=p.querySelector('[data-a="'+a+'"]:not(:disabled)')||p.querySelector('button:not(:disabled)');q&&q.focus({preventScroll:true})}};
const go=(el,a)=>{const s=S[el.dataset.menu2];let[v,i]=a.split(':');if(i!==undefined&&/^\\d$/.test(i))i=+i;s.msg='';const j=s.jobs[i];
 if(v==='state'){Object.assign(s,seed(),{d:i,style:s.style,os:s.os,theme:s.theme})}else if(v==='look'){s.ask=null;if(i==='dg')s.style='dg';else{s.style='os';s.os=i}}else if(v==='theme')s.theme=i;
 else if(v==='style'){s.style=s.style==='dg'?'os':'dg';s.msg=s.style==='dg'?'DeeGee style on':'System style on'}
 else if(v==='no')s.ask=null;else if(v==='yes'){const r=s.ask==='restart';s.ask=null;s.log=null;s.open=null;s.sel='dg';s.d=r?'on':'off';s.msg=r?'DeeGee restarted':'DeeGee stopped'}
 else if(i==='dg'&&(v==='stop'||v==='restart'))s.ask=v;else if(i==='dg'&&v==='start'){s.d='on';s.msg='DeeGee started'}
 else if(v==='start'){j.s='running';s.msg=j.n+' started'}else if(v==='stop'){j.s='stopped';s.msg=j.n+' stopped'}else if(v==='restart')s.msg=j.n+' restarted';
 else if(v==='log')s.log=s.log===i?null:i;else if(v==='open'){s.open=s.open===i?null:i;s.log=null}else if(v==='sel'){s.sel=i;s.log=null}else if(v==='board')s.msg='Opens the board in your browser';else if(v==='settings')s.msg='Opens the settings page; the style choice is there';
 draw(el,/^(state|look|theme)$/.test(v)?null:a)};
const init=()=>document.querySelectorAll('[data-menu2]').forEach(el=>{S[el.dataset.menu2]=seed();draw(el);el.addEventListener('click',e=>{const x=e.target.closest('[data-a]');if(x&&!x.disabled)go(el,x.dataset.a)})});
document.readyState==='loading'?addEventListener('DOMContentLoaded',init):init()})()`;
const css = `.root{--panel:#111;--ink:#e8e8e8;--muted:#9a9a9a;--line:#e8e8e8;--accent:#00f0ff;--accent2:#ff2bd6;--code:#000;--at:#00f0ff;font:14px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;padding:0 0 140px;color:inherit}
.root[data-theme=light]{--panel:#fff;--ink:#0a0a0a;--muted:#52525b;--line:#0a0a0a;--accent:#0891b2;--accent2:#c026d3;--code:#f4f4f5;--at:#0e7490}
.info{max-width:900px;margin:0 auto;padding:20px 16px}.info h1{font-size:22px;margin:0 0 4px}.info p{margin:0 0 6px;max-width:65ch;font-size:15px}.set{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:10px}.set span{min-width:52px;font-size:13px;opacity:.8}.info button{font:inherit;font-size:13px;cursor:pointer;color:inherit;background:transparent;border:1px solid #7287fd;padding:5px 10px}.info button[aria-pressed=true]{background:#7287fd;color:#0a0a0a}
.desk{background:#1b0b3a;min-height:600px;padding:0 20px 24px;color:#cdd6f4}.bar{display:flex;justify-content:flex-end;align-items:center;gap:18px;height:48px;font:15px monospace}.gh{box-sizing:content-box;width:22px;height:22px;padding:6px 14px;border-bottom:2px solid rgba(137,220,235,.42)}
.msg{min-height:24px;margin:16px 0;text-align:right;color:#a6e3a1}
.panel{box-sizing:border-box;width:min(340px,100%);margin:6px 0 0 auto;color:var(--ink);background:var(--panel)}.panel *{box-sizing:border-box}.panel button{font:inherit;cursor:pointer;color:inherit;background:transparent;border:0;border-radius:0}.panel :focus-visible{outline:3px solid var(--accent2);outline-offset:-3px}.panel button:disabled{opacity:.28;cursor:default}
.dot{display:inline-block;width:10px;height:10px;flex:none;background:var(--muted)}.dot.running{background:var(--accent)}.dot.waiting{background:transparent;border:2px solid var(--accent)}.dot.failed{background:var(--accent2)}
[data-style=dg] .panel{border:2px solid var(--line);box-shadow:6px 6px 0 var(--accent)}
[data-style=dg] header{display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:2px solid var(--line)}header img{width:28px}.brand{font-size:19px;font-weight:300;line-height:1;margin-right:auto}.brand b{font-weight:700}.brand small,.n small{display:block;font-size:11px;font-weight:400;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-top:4px}.n small{margin-top:1px}
.row{display:flex;align-items:center;min-height:46px;border-bottom:1px solid color-mix(in srgb,var(--line) 28%,transparent)}.row>:not(.name){margin-right:12px}.row .name{display:flex;align-items:center;gap:10px;flex:1;min-width:0;align-self:stretch;text-align:left;padding:4px 12px}.name:hover .n{color:var(--at)}.name em{margin-left:auto;font-style:normal;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}.name.cur{background:var(--accent);color:#000}.name.cur:hover .n,.name.cur em{color:#000}.name.cur .dot{outline:2px solid #000}
.ic{display:grid;place-items:center;width:32px;height:30px;padding:0}.ic:hover:not(:disabled){background:var(--accent);color:#000}.ic.stop:hover:not(:disabled){background:var(--accent2)}
.three{display:inline-flex;border:2px solid var(--line);flex:none}.three .ic{height:26px}.three .ic+.ic{border-left:2px solid var(--line)}
.strip{display:flex;border-bottom:2px solid var(--line)}.strip .ic{flex:1;height:38px}.strip .ic+.ic{border-left:2px solid var(--line)}
.sw{width:44px;height:24px;border:2px solid var(--line)!important;padding:2px;margin-right:6px!important;flex:none}.sw i{display:block;width:16px;height:16px;background:var(--muted)}.sw[aria-checked=true]{background:var(--accent)!important}.sw[aria-checked=true] i{background:#000;margin-left:20px}
.pick{border:2px solid var(--line)!important;padding:3px 10px!important;font-size:11px!important;text-transform:uppercase;letter-spacing:.08em}.pick.cur{background:var(--accent)!important;color:#000!important}.deck{border-top:2px solid var(--line);margin-top:-1px}.deck>b{display:block;padding:7px 12px 5px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--at)}.deck .strip{border-top:2px solid var(--line)}
.blk{width:88px;height:28px;border:2px solid var(--line)!important;font-size:11px!important;text-transform:uppercase;letter-spacing:.06em;flex:none;margin-right:4px!important;padding:0}.blk .h{display:none;align-items:center;justify-content:center;gap:6px}.blk.running{background:var(--accent)!important;color:#000!important}.blk.failed{background:var(--accent2)!important;color:#000!important}.blk:hover .h,.blk:focus-visible .h{display:flex}.blk:hover .w,.blk:focus-visible .w{display:none}.blk:hover{background:var(--ink)!important;color:var(--panel)!important}
pre{margin:0;padding:10px 12px;background:var(--code);color:var(--at);border-bottom:2px solid var(--line);font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap}.none{padding:18px 12px;margin:0;color:var(--muted)}
[data-style=dg] footer{display:flex;margin-top:-1px;border-top:2px solid var(--line)}[data-theme] footer button{flex:1;padding:10px;font-size:12px;text-transform:uppercase;letter-spacing:.08em}footer button+button{border-left:2px solid var(--line)!important}footer button:hover{background:var(--accent)!important;color:#000!important}.strip+footer,.deck+footer{border-top:0!important}
.ask{padding:14px}.ask p{margin:4px 0 12px}[data-style=dg] .ask button{border:2px solid var(--line);padding:6px 12px;margin-right:8px;font-size:12px;text-transform:uppercase;letter-spacing:.06em}.ask .danger{background:var(--accent2)!important;color:#000!important}
[data-style=os] .panel{--accent:#30a46c;--accent2:#e5484d;width:270px;padding:5px;border:1px solid #5a5a5a;border-radius:8px;background:#2b2b2b;color:#f2f2f2;--muted:#a8a8a8;--at:#ddd;--code:#1c1c1c;--line:#555;box-shadow:0 10px 28px rgba(0,0,0,.4)}[data-style=os][data-theme=light] .panel{background:#f6f6f6;color:#1d1d1f;--muted:#666;--at:#333;--code:#e9e9e9;--line:#ccc;border-color:#c4c4c4}
[data-style=os] .panel>button,.subm button{display:flex;align-items:center;gap:9px;width:100%;text-align:left;padding:5px 10px;border-radius:4px}[data-style=os] .panel em{margin-left:auto;font-style:normal;color:var(--muted)}[data-style=os] .panel>button:hover,.subm button:hover{background:#0a64d8;color:#fff}[data-style=os] .panel>button:hover em{color:#fff}.subm{padding-left:20px}.ttl{padding:5px 10px;color:var(--muted)}hr{border:0;border-top:1px solid var(--line);margin:5px 0}[data-style=os] .dot{border-radius:50%;width:8px;height:8px}[data-style=os] .ask button{border:1px solid var(--line);border-radius:5px;padding:5px 12px;margin-right:8px}[data-style=os] pre{border:0;border-radius:4px}
[data-os=mac][data-style=os] .panel{font-size:13px;border-radius:10px}[data-os=win][data-style=os] .panel>button{padding:8px 12px}[data-os=lin][data-style=os] .panel{border-radius:3px}[data-os=lin][data-style=os] .panel>button{border-radius:0}`;
const menus: [string, string, string][] = [
  ["A", "Three icons on every line", "Start, stop and restart sit on each job's own line. One click, nothing to open. Icons you can't use now are dim. Click a job's name for its log."],
  ["B", "Icon strip that folds out", "The lines stay clean. Click a job, and one strip opens with start, stop, restart and log as icons. Closest to the version you picked."],
  ["C", "On/off switch", "A switch starts or stops the job, and one icon beside it restarts it. The fewest buttons. Click a job's name for its log."],
  ["D", "One control strip", "Pick a line, then use the one strip at the bottom, like the buttons on a music player. The same strip controls DeeGee itself."],
  ["E", "The status is the button", "The colored status block is also the button. Point at it and it changes to Stop or Start. Restart is the icon beside it."],
];
await Bun.write(`${B}/ghost-menu/round-2.md`, `---
name: ghost-menu
title: How should start, stop and restart look in the DeeGee drop-down?
theme: dark
labels:
${menus.map(([k, n]) => `  ${k}: ${n}`).join("\n")}
reject_reasons:
  wrong style: wrong style
  unclear icons: unclear icons
---

${menus.map(([k, n, d]) => `::: ${k}
<style>@scope{${css}}</style>
<div class="root" data-verify-root="ghost-menu" data-menu2="${k}" data-style="dg" data-theme="dark" data-os="lin">
<div class="info"><h1>${n}</h1><p>${d}</p><p>The style choice is on the settings page. System style uses your computer's own menu look. System menus list actions as words, so there the icons become normal menu lines in every version.</p>
<div class="set"><span>Style</span><button type="button" data-a="look:dg">DeeGee</button><button type="button" data-a="look:lin">System: Linux</button><button type="button" data-a="look:mac">System: Mac</button><button type="button" data-a="look:win">System: Windows</button></div>
<div class="set"><span>Colors</span><button type="button" data-a="theme:dark">Dark</button><button type="button" data-a="theme:light">Light</button></div>
<div class="set"><span>State</span><button type="button" data-a="state:on">Running</button><button type="button" data-a="state:off">Stopped</button><button type="button" data-a="state:err">Problem</button></div></div>
<div class="desk"><div class="bar"><img class="gh" alt="DeeGee ghost"><span>vol</span><span>bat</span><span>09:12 AM</span></div><div class="panel" data-testid="panel"></div><div class="msg" role="status"></div></div>
</div>
<script>${js}</script>
:::`).join("\n\n")}
`);
