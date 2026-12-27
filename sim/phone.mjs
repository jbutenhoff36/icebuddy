// Drives the installed app on the simulated phone with real touches and takes real screen pictures.
import {execFileSync as x} from 'child_process';import fs from 'fs';
const API=process.env.LEVEL,sh=(...a)=>x('adb',a,{maxBuffer:5e7,timeout:60000}),sleep=t=>new Promise(r=>setTimeout(r,t));
const say=(...a)=>{console.log(...a);fs.appendFileSync('shots/log.txt',a.join(' ')+'\n');};
fs.mkdirSync('shots',{recursive:true});const PK='com.northernlogic.icebuddy';
let ws,id=0,wait=new Map(),logs=[];
async function attach(){for(let i=0;i<60;i++){try{const pid=sh('shell','pidof',PK).toString().trim();if(!pid)throw 0;
  sh('forward','tcp:9333','localabstract:webview_devtools_remote_'+pid);const l=await (await fetch('http://127.0.0.1:9333/json')).json();const t=l.find(t=>t.type==='page');if(!t)throw 0;
  ws=new WebSocket(t.webSocketDebuggerUrl.replace(/localhost|127\.0\.0\.1:\d+/,'127.0.0.1:9333'));await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(Error('ws'));});
  ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id){wait.get(d.id)?.(d);wait.delete(d.id);}else if(d.method==='Runtime.exceptionThrown')logs.push('EXC '+(d.params.exceptionDetails.exception?.description||d.params.exceptionDetails.text).slice(0,300));else if(d.method==='Runtime.consoleAPICalled'&&/error|warn/.test(d.params.type))logs.push(d.params.type+' '+d.params.args.map(a=>a.value||a.description||'').join(' ').slice(0,300));};
  await cmd('Runtime.enable');return;}catch(e){await sleep(1500);}}throw Error('could not reach the app');}
const cmd=(method,params={})=>new Promise((r,j)=>{const i=++id;wait.set(i,r);ws.send(JSON.stringify({id:i,method,params}));setTimeout(()=>j(Error('timeout '+method)),30000);});
const ev=async s=>{const r=await cmd('Runtime.evaluate',{expression:s,awaitPromise:true,returnByValue:true});if(r.result?.exceptionDetails)throw Error(r.result.exceptionDetails.exception?.description||'eval');return r.result?.result?.value;};
let n=0,mode='';const pic=async name=>{await sleep(900);if(!alive()){say('the simulated phone is gone');process.exit(3);}fs.writeFileSync(`shots/${API}-${mode}-${String(++n).padStart(2,'0')}-${name}.png`,x('adb',['exec-out','screencap','-p'],{maxBuffer:5e7}));};
// Tap what a finger would: the middle of the element on the real screen.
let off=null;
async function tap(t,s='button,a,summary,label,input,select'){const p=await ev(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(s)})].filter(e=>e.checkVisibility()&&new RegExp(${JSON.stringify(t)},'i').test((e.innerText||'')+' '+(e.getAttribute('aria-label')||'')+' #'+e.id)).pop();if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio];})()`);
 if(!p)throw Error('no '+t);sh('shell','input','tap',String(Math.round(p[0]*p[2])),String(Math.round(p[1]*p[2]+off)));await sleep(1200);}
const back=async()=>{sh('shell','input','keyevent','4');await sleep(1200);};
const alive=()=>{try{return x('adb',['get-state'],{timeout:9000}).toString().trim()==='device';}catch{return false;}};
const front=()=>{const s=sh('shell','dumpsys','activity','activities').toString();return (s.match(/topResumedActivity=.*?u0 (\S+)/)||s.match(/mResumedActivity.*?u0 (\S+)/)||[])[1]||'';};
const ok=(t,v,e='')=>say(v?'PASS':'FAIL',API,mode,t,v?'':e);
const insets=()=>ev(`(()=>{const d=document.createElement('div');d.style.cssText='position:fixed;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)';document.body.append(d);const c=getComputedStyle(d),r=[c.paddingTop,c.paddingBottom,getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-bottom'),innerWidth+'x'+innerHeight,screen.width+'x'+screen.height,navigator.userAgent.match(/Chrome\\/[\\d.]+/)[0]];d.remove();return r.join(' ');})()`);
const only=process.argv[2];async function run(m,night){if(only&&only!==m)return;mode=m+(night?'dark':'');n=0;sh('shell','cmd','overlay','enable-exclusive','--category','com.android.internal.systemui.navbar.'+(m==='gesture'?'gestural':'threebutton'));sh('shell','cmd','uimode','night',night?'yes':'no');await sleep(4000);
 sh('shell','pm','clear',PK);sh('shell','am','start','-W','-n',PK+'/.MainActivity');await attach();
 await ev(`new Promise(r=>{const t=setInterval(()=>{const l=document.querySelector('#loading');if(document.readyState==='complete'&&(!l||l.hidden)){clearInterval(t);r(1);}},300);setTimeout(()=>r(0),25000);})`);await sleep(3000);
 say(mode,'insets top/bottom/var, view, screen, engine:',await insets());const inner=await ev('innerHeight<screen.height-2');const bar=(sh('shell','dumpsys','window').toString().match(/type=statusBars[^\n]*?frame=\[0,0\]\[\d+,(\d+)\]/)||[])[1];off=inner?+(bar||137):0;say(mode,'web part starts at',off,'bar',bar||'not found');
 const st=async(name,f)=>{try{await f();}catch(e){ok(name,false,e.message.slice(0,200)+' | '+await ev(`document.querySelector('#panel').className+' dlg='+(document.querySelector('dialog[open]')?.id||'none')+' body='+document.body.className`).catch(()=>''));await pic('problem-'+name.replace(/\W+/g,'-'));}};
 await pic('first-open');
 await st('safety notice closes',async()=>{await tap('#safetyOk');ok('safety notice closes',!await ev(`document.querySelector('#safetyDlg')?.open||false`));await pic('tip');});
 await st('session',async()=>{await ev(`localStorage['icebuddy.tipsSeen']=JSON.stringify({guest:{seen:[],off:true}});localStorage['ib-safety-v1']='yes';localStorage['sb-127-auth-token']=${JSON.stringify(JSON.stringify({access_token:'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJleHAiOjQxMDI0NDQ4MDB9.x',refresh_token:'r',expires_at:4102444800,expires_in:9e8,token_type:'bearer',user:{id:'11111111-1111-4111-8111-111111111111',email:'tester@example.com',created_at:'2026-11-01T00:00:00Z'}}))};location.reload();1`);await sleep(9000);});
 await pic('map');
 await st('panel lowers',async()=>{await tap('#sheetBtn');await pic('panel-down');await tap('#sheetBtn');});
 await st('lake opens',async()=>{await tap('Red Lake','#list .row, #list .row .nm');await sleep(2500);ok('lake opens',await ev(`!!document.querySelector('.row.on .detail')`));await pic('lake');});
 await st('ice calculator',async()=>{await tap('Ice calc');await pic('calc');await back();ok('Back closes the calculator, app still open',front().includes(PK)&&await ev(`!!document.querySelector('.row.on')&&!document.querySelector('#fc').checkVisibility()`),front());});
 await st('report pin',async()=>{await tap('Dale','.recent button');await sleep(3000);await pic('pin');await back();await back();ok('Back returns to the list',front().includes(PK)&&await ev(`!document.querySelector('.row.on')`));});
 await st('report form',async()=>{await tap('#reportBtn');await pic('report');await tap('#addVal');await sleep(1200);sh('shell','input','text','8');await pic('report-keyboard');ok('typed with the phone keyboard',await ev(`document.querySelector('#addVal').value`)==='8',await ev(`innerHeight+' '+visualViewport.height`));await back();await pic('report-keyboard-gone');await tap('Pick on the map');const [w,h]=await ev('[innerWidth*devicePixelRatio,innerHeight*devicePixelRatio]');for(let i=0;i<4&&!await ev(`document.querySelector('#postDlg').open`);i++){sh('shell','input','tap',String(Math.round(w*.4)),String(Math.round(h*.42+off)));await sleep(3500);if(i===0)await pic('pick-spot');}ok('picking a spot asks before posting',await ev(`document.querySelector('#postDlg').open`),await ev(`document.querySelector('#toast').innerText`));await pic('post-check');await back();ok('Back from the check keeps the form',await ev(`document.querySelector('#rp').checkVisibility()&&document.querySelector('#addVal').value`)==='8');await back();ok('Back closes the report form',await ev(`!document.querySelector('#rp').checkVisibility()`));});
 await st('search with keyboard',async()=>{await tap('#q');await sleep(1200);sh('shell','input','text','mille');await sleep(800);await pic('search-keyboard');ok('search finds lakes',/Mille Lacs/.test(await ev(`document.querySelector('#list').innerText`)));await back();await sleep(600);await ev(`document.querySelector('#q').value='';document.querySelector('#q').dispatchEvent(new Event('input'));document.activeElement.blur()`);});
 await st('account',async()=>{await tap('#authBtn');await pic('account');await back();ok('Back closes the account box',await ev(`!document.querySelector('#authDlg').open`)&&front().includes(PK));});
 await st('alert',async()=>{await tap('#alertsBtn');await pic('alert');await back();await back();if(!front().includes(PK)){sh('shell','am','start','-n',PK+'/.MainActivity');await sleep(1500);}});
 await st('dark map',async()=>{await tap('#theme');await sleep(1200);await pic('dark-map');await tap('#theme');});
 await st('mark up',async()=>{await tap('#edFab');await sleep(1200);await pic('markup');await back();await back();});
 await st('leaving',async()=>{if(!front().includes(PK)){sh('shell','am','start','-n',PK+'/.MainActivity');await sleep(1500);}await back();await sleep(1000);ok('Back with nothing open puts the app away',!front().includes(PK),front());});
 say(mode,'console:',[...new Set(logs)].join(' || ')||'nothing');logs=[];try{ws.close();}catch{}
}
for(const [m,d] of [['buttons',false],['gesture',true]])await run(m,d).catch(async e=>{ok('run finished',false,e.message);await pic('stopped');});
process.exit(0);
