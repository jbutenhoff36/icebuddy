import maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { supabase } from './supabase.js';
import { logError } from './errors.js';
import * as markup from './markup.js';
import * as editor from './editor.js';
import {checkVideo} from './video.js';
import * as resort from './resort.js';
import * as depth from './depth.js';
import { openShare, initShare, shareLink } from './share.js';
import * as native from './native.js';
import * as tips from './tips.js';
import { readWhole } from './tiles.js';
import { isMain, allLakes, counties, searchLakes, letterOf, fillList } from './lakelist.js';
import { savedOutlines, saveOutlines, queue, newId } from './device.js';

const $=s=>document.querySelector(s);
native.start();
/* small per-device settings */
const store={get(k){try{return localStorage.getItem('icebuddy.'+k);}catch(e){return null;}},set(k,v){try{localStorage.setItem('icebuddy.'+k,v);}catch(e){}}};
const css=n=>getComputedStyle(document.documentElement).getPropertyValue(n).trim();
/* On phones the panel is a bottom sheet and the map credits line sits just above it. Put the sheet in its
   saved state and start tracking its height now, before the lake data loads, so the credits line isn't
   drawn halfway up the screen for the first few seconds and then jumps down. */
{const pn=$('#panel');if(pn){if(store.get('list')==='closed')pn.classList.add('collapsed','min');
  if(window.ResizeObserver)new ResizeObserver(()=>document.documentElement.style.setProperty('--sheet-h',pn.offsetHeight+'px')).observe(pn);}}

/* ---------- load data ---------- */
const BASE=import.meta.env.BASE_URL+'data/mn/';
let IDX,BORDERS;
try{
  [IDX,BORDERS]=await Promise.all([fetch(BASE+'lake_index.json').then(r=>r.json()),fetch(BASE+'borders.json').then(r=>r.json())]);
  $('#lbar').style.width='60%';
}catch(e){$('#ltxt').textContent='The lake data did not load. Check your connection and reload.';$('#ltxt').dataset.set='1';throw e;}
// Tiles are read straight from the .pmtiles file with range requests, so only what is on screen downloads.
const protocol=new Protocol();maplibregl.addProtocol('pmtiles',protocol.tile);
// In the phone apps the built-in file server can't answer those range requests, so read the files whole there.
if(native.isNative)readWhole(protocol,['lakes.pmtiles','contours.pmtiles'].map(f=>new URL(BASE+f,location.href).href));
/* USGS returns plain white where it has no imagery (Canada, Lake Superior). JPEG blurs that white
   into a ragged off-white fringe at the edge of its coverage. Turn the pure white see-through, then
   grow that hole a few pixels into the pale fringe beside it, so the Landsat layer underneath shows
   cleanly instead of white specks and lines. */
const NOIMG=250,FRINGE=200,GROW=3;
maplibregl.addProtocol('usgs',async(params,abort)=>{
  const r=await fetch(params.url.replace('usgs://','https://'),{signal:abort.signal});
  if(!r.ok)throw new Error('tile '+r.status);
  const buf=await r.arrayBuffer();
  try{const bmp=await createImageBitmap(new Blob([buf]));
    const w=bmp.width,h=bmp.height,c=new OffscreenCanvas(w,h),x=c.getContext('2d',{willReadFrequently:true});x.drawImage(bmp,0,0);
    const img=x.getImageData(0,0,w,h),d=img.data,n=w*h,hole=new Uint8Array(n);let hit=0;
    for(let i=0;i<n;i++){const k=i*4;if(d[k]>=NOIMG&&d[k+1]>=NOIMG&&d[k+2]>=NOIMG){hole[i]=1;hit++;}}
    if(!hit)return {data:buf};
    const pale=i=>{const k=i*4;return d[k]>=FRINGE&&d[k+1]>=FRINGE&&d[k+2]>=FRINGE;};
    for(let g=0;g<GROW;g++){const add=[];
      for(let i=0;i<n;i++){if(hole[i]||!pale(i))continue;const px=i%w,py=(i-px)/w;
        if((px>0&&hole[i-1])||(px<w-1&&hole[i+1])||(py>0&&hole[i-w])||(py<h-1&&hole[i+w]))add.push(i);}
      for(const i of add)hole[i]=1;}
    for(let i=0;i<n;i++)if(hole[i])d[i*4+3]=0;
    x.putImageData(img,0,0);
    return {data:await (await c.convertToBlob({type:'image/png'})).arrayBuffer()};
  }catch{return {data:buf};}
});
const TILE_URL='pmtiles://'+new URL(BASE+'lakes.pmtiles',location.href).href;

/* ---------- color scale (one scheme everywhere) ---------- */
const STOPS=[[0,'--ice-0'],[3,'--ice-0'],[5.5,'--ice-1'],[9.5,'--ice-2'],[13,'--ice-3'],[16.5,'--ice-4'],[20,'--ice-5']];
let RGB=[];
const hexRgb=h=>{h=h.replace('#','');return [0,2,4].map(i=>parseInt(h.slice(i,i+2),16));};
function loadColors(){RGB=STOPS.map(([v,n])=>[v,hexRgb(css(n))]);}
function iceRGB(v){
  if(v<=RGB[0][0])return RGB[0][1];
  for(let i=1;i<RGB.length;i++){if(v<=RGB[i][0]){const [a,ca]=RGB[i-1],[b,cb]=RGB[i];const t=(v-a)/(b-a);return ca.map((c,k)=>Math.round(c+(cb[k]-c)*t));}}
  return RGB[RGB.length-1][1];
}
const iceCSS=v=>`rgb(${iceRGB(v).join(',')})`;
loadColors();

/* ---------- lakes ---------- */
// Saganaga is half in Ontario, and the DNR files it under no county. Its Minnesota side is in Cook County.
const INDEX=new Map(IDX.lakes.map(r=>[r[0],{id:r[0],name:r[1],county:r[2]==='NOT IN MN'?'Cook':r[2],center:[r[3],r[4]],bbox:r[5],acres:r[6]}]));
// Counts come from the data so they stay right after each lake rebuild.
$('#loading b').textContent=`Loading ${IDX.lakes.length.toLocaleString()} Minnesota lakes…`;
const NAMED=IDX.lakes.filter(r=>r[1]).length;
$('#q').placeholder=`Search ${NAMED.toLocaleString()} lakes`;
const lakes=new Map();               // lakes we know about this session (reported or selected)
function lakeInfo(id,props){
  if(lakes.has(id))return lakes.get(id);
  const ix=INDEX.get(id);
  const l={id,name:ix?.name||props?.name||'',county:ix?.county||'',acres:ix?.acres??props?.acres??0,center:ix?.center||null,bbox:ix?.bbox||null,geom:null,n:0,avg:null};
  lakes.set(id,l);return l;
}
const label=l=>l.name||'Unnamed lake';
// Many Minnesota lakes share a name (Mud Lake: 175 of them), so those rows say the county too,
// unless this is the big one everyone means, at least 5 times the size of the next.
const nameAcres=new Map();for(const l of INDEX.values())if(l.name)(nameAcres.get(l.name)||nameAcres.set(l.name,[]).get(l.name)).push(l.acres||0);
const sharedName=l=>{const a=nameAcres.get(l.name);return a?.length>1&&a.some((x,i)=>x*5>(l.acres||0)&&i!==a.indexOf(l.acres||0));};
// Some even share a county (13 Mud Lakes in Otter Tail County). Their size tells those apart.
const twins=new Map();for(const l of INDEX.values())if(l.name)twins.set(l.name+'|'+l.county,(twins.get(l.name+'|'+l.county)||0)+1);
const hasTwin=l=>twins.get(l.name+'|'+l.county)>1;
const geomWait=new Map();
function fillBox(l){
  if(!l.bbox){let b=[180,90,-180,-90];for(const p of l.geom)for(const [x,y] of p[0]){b=[Math.min(b[0],x),Math.min(b[1],y),Math.max(b[2],x),Math.max(b[3],y)];}l.bbox=b;}
  if(!l.center)l.center=[(l.bbox[0]+l.bbox[2])/2,(l.bbox[1]+l.bbox[3])/2];
}
/* Outlines come from the database, only for lakes that need them (reported or selected). */
async function loadGeoms(ls){
  const need=ls.filter(l=>!l.geom&&!geomWait.has(l.id));
  for(let i=0;i<need.length;i+=200){
    const part=need.slice(i,i+200);
    const use=m=>{for(const l of part){const g=m.get(l.id);if(g){l.geom=g.type==='Polygon'?[g.coordinates]:g.coordinates;fillBox(l);}}};
    // Outlines this phone already has come from its own storage; only the rest are downloaded.
    const p=(async()=>{
      use(await savedOutlines(part.map(l=>l.id)));
      const ids=part.filter(l=>!l.geom).map(l=>l.id);if(!ids.length)return;
      const {data,error}=await supabase.rpc('lake_outlines',{ids});
      if(error)throw error;
      const m=new Map(data.map(r=>[r.id,r.geojson]));use(m);saveOutlines(m);
    })().catch(e=>{console.warn('outlines',e);for(const l of part)if(!l.geom)geomWait.delete(l.id);});
    for(const l of part)geomWait.set(l.id,p);
  }
  await Promise.all(ls.map(l=>geomWait.get(l.id)));
}
async function loadGeom(l){await loadGeoms([l]);return l.geom;}
let reports=[];
/* Reports in the chosen date range (default: the last 30 days), newest first. */
const DAY=864e5;
let range={mode:'now',from:0,to:0};   // from/to in ms; to is the end of the last day picked
const isHist=()=>range.mode!=='now';
const live=()=>['now','day','week','all'].includes(range.mode);
// In a past range, ages count back from the newest report in it, so the map shades it like it looked that day.
let histRef=0;
const refT=()=>isHist()?histRef:Date.now();
// Older than 4 days, also when picked dates run up to today. Past dates are history, so nothing in them counts as old.
const trueAge=l=>l.newest+(refT()?(Date.now()-refT())/3.6e6:0);   // hours since the newest report, also in past dates
const isStale=l=>range.to>=dayStart(Date.now())&&trueAge(l)>96;
const dayStart=d=>{const x=new Date(d);x.setHours(0,0,0,0);return x.getTime();};
const ymd=t=>{const d=new Date(t);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const parseYmd=v=>{const [y,m,d]=v.split('-').map(Number);return new Date(y,m-1,d).getTime();};
function winterOf(t){const d=new Date(t);const y=d.getMonth()>=6?d.getFullYear():d.getFullYear()-1;return [new Date(y,10,1).getTime(),new Date(y+1,3,30,23,59,59,999).getTime()];}
function setRange(mode){
  const now=Date.now();range.mode=mode;
  if(mode==='now'){range.from=now-30*DAY;range.to=now;}
  else if(mode==='day'){range.from=now-DAY;range.to=now;}
  else if(mode==='week'){range.from=dayStart(now-6*DAY);range.to=now;}
  else if(mode==='all'){range.from=new Date(2000,0,1).getTime();range.to=now;}
  else if(mode==='winter'){[range.from,range.to]=winterOf(now);}
  else if(mode==='lastwinter'){const y=new Date(winterOf(now)[0]).getFullYear();[range.from,range.to]=winterOf(new Date(y-1,11,1).getTime());}
  else if(mode==='custom'){
    const f=$('#dFrom').value,t=$('#dTo').value;
    range.from=f?parseYmd(f):dayStart(now-30*DAY);range.to=(t?parseYmd(t):dayStart(now))+DAY-1;
    if(range.from>range.to)[range.from,range.to]=[dayStart(range.to),range.from+DAY-1];
  }
  $('#dateMode').value=mode;$('#drange').hidden=mode!=='custom';
  if(mode==='custom'){$('#dFrom').value=ymd(range.from);$('#dTo').value=ymd(range.to);}
  const tag=$('#histTag');tag.hidden=!isHist();tag.textContent=isHist()?rangeTxt():'';
}
function rangeTxt(){
  if(range.mode==='all')return 'All dates';
  if(range.mode==='day')return 'Last 24 hours';
  const o={month:'short',day:'numeric'},a=new Date(range.from),b=new Date(Math.min(range.to,Date.now()));
  if(a.getFullYear()!==b.getFullYear()||a.getFullYear()!==new Date().getFullYear())o.year='numeric';
  return a.toLocaleDateString(undefined,o)+' – '+b.toLocaleDateString(undefined,o);
}
const OFFLINE_KEY='icebuddy.offlineReports';
/* What the list is showing when the newest reports can't load: 0 is fine, a time means "saved copy from then",
   'none' means nothing loaded. The note stays up until fresh reports arrive, so old ice never passes for new. */
let offState=0;
function setOffline(s){
  offState=s;const p=$('#offNote');p.replaceChildren();p.hidden=!s;if(!s)return;
  const when=s!=='none'&&new Date(s).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  p.append(el('span',null,(navigator.onLine?'Couldn’t load new reports.':'No signal.')+(when?` These were saved ${when}.`:' Reports aren’t showing.')));
  const b=el('button','link','Try again');b.type='button';
  b.onclick=async()=>{b.disabled=true;b.textContent='Trying…';await refresh();if(offState){toast('Still can’t load new reports.');$('#offNote button')?.focus();}};
  p.append(' ',b);
}
function saveOffline(data){try{localStorage.setItem(OFFLINE_KEY,JSON.stringify({at:Date.now(),data}));}catch(e){}}
function offlineReports(){try{const o=JSON.parse(localStorage.getItem(OFFLINE_KEY)||'null');
  return o&&Date.now()-o.at<30*864e5&&Array.isArray(o.data)?o:null;}catch(e){return null;}}
/* Refreshes are cheap: every 2 minutes the app asks only for reports changed since its last look (readings.updated_at,
   supabase/migrations/20261213_scale_ready.sql) and merges them in. A full download happens on first load, when the
   date range changes, after your own changes, and every 15 minutes (that also drops reports removed meanwhile).
   Without this, every open phone downloaded every report in Minnesota every 2 minutes. */
const FULL_EVERY=15*60e3,DELTA_OVERLAP=3*60e3;
let rows=new Map(),lastFull=0,syncedTo=0,syncKey='',deltaOk=true;
async function loadDelta(){
  const COLS='id,lake_id,user_id,inches,snow_inches,ice,note,observed_at,lon,lat,photo_path,display_name,flag,confirms,disputes,hidden_at,edited_at,updated_at'+(videoCol?',video_url':'');
  const {data,error}=await supabase.from('readings_history').select(COLS)
    .gte('observed_at',new Date(range.from).toISOString()).gt('updated_at',new Date(syncedTo-DELTA_OVERLAP).toISOString())
    .order('updated_at',{ascending:true}).range(0,999);
  if(error||data.length===1000){if(error&&error.code==='42703')deltaOk=false;return false;}
  for(const r of data){rows.set(r.id,r);syncedTo=Math.max(syncedTo,Date.parse(r.updated_at));}
  for(const [id,r] of rows)if(Date.parse(r.observed_at)<range.from)rows.delete(id);
  return true;
}
async function loadReports(opts={}){
  if(live())setRange(range.mode);
  const key=range.mode+'|'+(live()?'':range.from+'-'+range.to);
  if(opts.delta&&live()&&deltaOk&&key===syncKey&&syncedTo&&Date.now()-lastFull<FULL_EVERY&&await loadDelta()){
    const data=[...rows.values()].sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at)).slice(0,5000);
    if(range.mode==='now')saveOffline(data);
    setOffline(0);return useReports(data);
  }
  const COLS='id,lake_id,user_id,inches,snow_inches,ice,note,observed_at,lon,lat,photo_path,display_name,flag,confirms,disputes,hidden_at';
  // With no signal at all, go straight to the saved reports instead of waiting for the request to give up.
  const ask=cols=>{if(!navigator.onLine)return {data:null,error:{message:'offline'}};let q=supabase.from('readings_history').select(cols).gte('observed_at',new Date(range.from).toISOString());
    // "Current" and "Last 7 days" run up to the present, so a report saved after the page loaded still shows.
    if(!live())q=q.lte('observed_at',new Date(range.to).toISOString());
    return q.order('observed_at',{ascending:false}).range(0,4999);};
  let {data,error}=await ask(COLS+',edited_at,video_url,updated_at');videoCol=!error;
  if(error&&error.code==='42703'){deltaOk=false;({data,error}=await ask(COLS+',edited_at,video_url'));videoCol=!error;}
  // edited_at and video_url arrive with supabase/migrations/20261212_edit_own_reports.sql and 20261212_video_links.sql.
  // Until they're applied, load without them and hide the video box so posting still works.
  if(error&&error.code==='42703')({data,error}=await ask(COLS+',edited_at'));
  if(error&&error.code==='42703')({data,error}=await ask(COLS));
  syncVideo();
  if(error){console.warn('readings',error);
    // No signal on the ice: show the last current reports this phone saw, if any.
    const saved=range.mode==='now'?offlineReports():null;
    if(saved){data=saved.data;setOffline(saved.at);}
    else{setOffline('none');reports=[];return;}}
  else{setOffline(0);if(range.mode==='now')saveOffline(data);
    rows=new Map(data.map(r=>[r.id,r]));lastFull=Date.now();syncKey=key;
    syncedTo=data.reduce((m,r)=>r.updated_at?Math.max(m,Date.parse(r.updated_at)):m,0);}
  useReports(data);
}
function useReports(data){
  if(data.length===5000)toast('That date range has a lot of reports, so only the newest 5,000 are shown. Pick a shorter range to see the rest.',5000);
  histRef=data.length?Math.max(...data.map(r=>Date.parse(r.observed_at))):Math.min(Date.now(),range.to);
  const ref=refT();
  reports=data.map(r=>({id:r.id,lake:r.lake_id,user:r.user_id,lon:r.lon,lat:r.lat,inches:+r.inches,snow:r.snow_inches==null?null:+r.snow_inches,
    ice:r.ice,note:r.note,photo:r.photo_path,by:r.display_name,flag:r.flag,c:r.confirms||0,d:r.disputes||0,mod:!!r.hidden_at,edited:!!r.edited_at,video:r.video_url||null,ageH:Math.max(0,(ref-Date.parse(r.observed_at))/3.6e6)}));
}
let videoCol=false;
const recency=h=>Math.exp(-h/96);
/* ---------- how reports combine (see docs/ice-rules.md) ----------
   1. Growth: an older report fades behind a newer one at least about as thick (>= its inches - 1).
      Thin ice grows fast (Stefan: growth ~ 1/thickness), so the time constant is 6.7 h per inch, 12–96 h:
      2 in is about an inch behind after ~13 h, 12 in after ~80 h. Each extra newer, thicker report (12 h+ newer) halves it again.
      Ice rarely thins until it breaks up, so a newer thinner report never replaces an older thick one.
   2. Odd ones out: a report more than max(3 in, 30%) away from the lake average (allowing for growth since)
      counts x0.25 until 2 more reports within max(2 in, 20%) of it, inside 48 h, agree, or someone confirms it.
   3. Thin spots: reports under 4 in, or odd thin ones, keep a solid spot on the map (see drawSpots). */
const keepH=inches=>Math.min(96,Math.max(12,6.7*inches));
const freshAt=(r,newestH,n=1)=>Math.exp(-Math.max(0,r.ageH-newestH)/keepH(r.inches))*Math.pow(0.5,Math.max(0,n-1));
const NEAR_M=2000,SPOT_M=150,RED_IN=4;
const ODD_GAP=v=>Math.max(3,0.3*v),AGREE=v=>Math.max(2,0.2*v);
const GROW_FAST=19.2;   // in^2 per day: fast growth (bare ice, ~30 freezing degree-days a day), for "could it have grown that much"
const fresh=r=>r.near==null?1:freshAt(r,r.near,r.nNear);
const distM=(a,b)=>{const k=Math.cos(a.lat*Math.PI/180),dx=(b.lon-a.lon)*k*111320,dy=(b.lat-a.lat)*110540;return Math.sqrt(dx*dx+dy*dy);};
/* Trust: how much a report counts toward the lake average, on top of recency.
   Same numbers as supabase/functions/notify-alerts. */
const TRUST={hidden:0,confirmed:1.25,flagged:0.25,disputed:0.5,normal:1};
function trustOf(r){
  if(r.mod||(r.d>=3&&r.d>r.c))return 'hidden';
  if(r.c>r.d)return 'confirmed';
  if(r.flag&&!(r.flag==='outlier'&&r.agreed))return 'flagged';
  if(r.d>r.c)return 'disputed';
  return 'normal';}
const trust=r=>TRUST[trustOf(r)];
const shown=r=>trust(r)>0||(user&&r.user===user.id);
function stats(){
  for(const l of lakes.values()){l.n=0;l.avg=null;}
  const by=new Map();for(const r of reports){r.agreed=false;r.odd=null;r.near=null;if(!trust(r))continue;(by.get(r.lake)||by.set(r.lake,[]).get(r.lake)).push(r);}
  for(const [id,rs] of by){const l=lakeInfo(id);l.newest=Math.min(...rs.map(r=>r.ageH));
    // agreement: 2+ other reports within AGREE inches and 48 h (anywhere on the lake)
    for(const r of rs){let n=0;for(const o of rs)if(o!==r&&Math.abs(o.ageH-r.ageH)<=48&&Math.abs(o.inches-r.inches)<=AGREE(r.inches))n++;r.agreed=n>=2;}
    let sw=0,s=0;
    for(const r of rs){let sup=r.ageH,n=0,nl=0;r.near=r.ageH;r.nNear=0;
      for(const o of rs)if(o.ageH<r.ageH&&o.inches>=r.inches-1){if(r.ageH-o.ageH>=12)n++;if(o.ageH<sup)sup=o.ageH;
        if(distM(r,o)<NEAR_M){r.nNear++;if(o.ageH<r.near)r.near=o.ageH;}}
      r.lw=freshAt(r,sup,n)*trust(r);sw+=r.lw;s+=r.lw*r.inches;}
    // Odd ones out: compare each report with the rest of the lake (leaving out it and the reports that agree
    // with it), with that average grown (or not) to the report's time.
    const a1=s/sw;sw=0;s=0;
    for(const r of rs){let ow=0,os=0,ot=0;
      for(const o of rs)if(o!==r&&!(Math.abs(o.ageH-r.ageH)<=48&&Math.abs(o.inches-r.inches)<=AGREE(r.inches))){ow+=o.lw;os+=o.lw*o.inches;ot+=o.lw*o.ageH;}
      r.odd=null;
      if(ow>0.05){const a=os/ow,dd=(ot/ow-r.ageH)/24,g=ODD_GAP(a);   // dd: days after the rest's typical report
        const hi=dd>0?Math.sqrt(a*a+GROW_FAST*dd):a,lo=dd<0?Math.sqrt(Math.max(0,a*a+GROW_FAST*dd)):a;
        r.odd=r.inches<lo-g?'thin':r.inches>hi+g?'thick':null;}
      const w=r.lw*(r.odd&&!r.agreed&&trustOf(r)!=='confirmed'?0.25:1);sw+=w;s+=w*r.inches;}
    l.n=rs.length;l.avg=sw?s/sw:a1;l.min=Math.min(...rs.map(r=>r.inches));l.max=Math.max(...rs.map(r=>r.inches));}
  spots=reports.filter(r=>shown(r)&&trust(r)>0&&(r.inches<RED_IN||r.odd==='thin')).map(spotOf).filter(sp=>sp.a>0.04);
}
/* A thin spot stays solid for 24 h (72 h when 3+ reports within SPOT_M agree), fading after.
   Newer, thicker reports within SPOT_M clear it: fully once there are as many of them as the spot had (up to 3). */
let spots=[];
function spotOf(r){
  const near=reports.filter(o=>o!==r&&trust(o)>0&&o.lake===r.lake&&distM(r,o)<SPOT_M);
  const n=1+near.filter(o=>Math.abs(o.ageH-r.ageH)<=72&&Math.abs(o.inches-r.inches)<=AGREE(r.inches)).length;
  const over=near.filter(o=>o.ageH<r.ageH&&o.inches>=r.inches+AGREE(r.inches)).length,need=Math.min(3,n);
  const a=Math.exp(-r.ageH/(n>=3?72:24))*(over>=need?0.12:1-0.6*over/need);
  return {r,n,a,clear:over>=need};
}
stats();
const reported=()=>[...lakes.values()].filter(l=>l.avg!=null);

/* ---------- geometry helpers ---------- */
function inRing(x,y,ring){let c=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [xi,yi]=ring[i],[xj,yj]=ring[j];if(((yi>y)!==(yj>y))&&(x<(xj-xi)*(y-yi)/(yj-yi)+xi))c=!c;}return c;}
function inLake(l,x,y){if(!l.geom)return false;const b=l.bbox;if(x<b[0]||x>b[2]||y<b[1]||y>b[3])return false;
  for(const poly of l.geom){if(inRing(x,y,poly[0])&&!poly.slice(1).some(h=>inRing(x,y,h)))return true;}return false;}
const fc=f=>({type:'FeatureCollection',features:f});
const dotFC=()=>fc(reported().filter(l=>l.center).map(l=>({type:'Feature',properties:{avg:varies(l)?l.min:l.avg},geometry:{type:'Point',coordinates:l.center}})));

/* ---------- map ---------- */
const wide=()=>innerWidth>760;
// Keeps a lake clear of the panel on the left and the map buttons on the right.
const sides=()=>wide()?{left:Math.round($('#panel').getBoundingClientRect().right)+30,right:innerWidth-Math.round($('#zoom').getBoundingClientRect().left)+24}:{left:20,right:innerWidth-Math.round($('#zoom').getBoundingClientRect().left)+14};
const MN=[[-97.3,43.45],[-89.45,49.4]];
/* Without WebGL (switched off, blocked by the browser, or a very old phone) the map can't start.
   Say so plainly instead of leaving the loading bar up forever. errors.js still logs it. */
function noMap(){const b=$('#loading .bar');if(b)b.hidden=true;$('#loading b').textContent='This browser can’t show the map';
  $('#ltxt').textContent='IceBuddy needs WebGL, which is turned off or blocked here. Try updating your browser, turning on hardware acceleration in its settings, or opening IceBuddy in Chrome or Safari.';}
section($('#legendBtn'),$('#legend'),'legend',!matchMedia('(max-width:760px),(max-height:520px)').matches);   // first, so the map fits below the key as it will stand
const map=(()=>{try{return new maplibregl.Map({container:'map',attributionControl:false,dragRotate:false,pitchWithRotate:false,touchPitch:false,
  bounds:innerHeight<=700&&!wide()?[[-97.3,45.1],[-89.45,49.4]]:MN,fitBoundsOptions:{padding:{top:wide()?60:innerHeight<=700?40:Math.max(64,$('#legend').getBoundingClientRect().bottom+14),bottom:wide()?60:innerHeight*(innerHeight<=640?0.63:0.53),left:wide()?(innerWidth<=1000?366:420):20,right:wide()?(innerHeight<=520?170:innerWidth<=1000?64:260):20}},
  maxBounds:[[-140,5],[-45,68]],minZoom:4,maxZoom:15.5,
  style:{version:8,sources:{},layers:[{id:'bg',type:'background',paint:{'background-color':css('--land')}}]}});}
  catch(e){noMap();throw e;}})();
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
/* 2D/3D: tilt only from the button, so a two-finger swipe can't tip the map by accident. */
const TILT=55;
function setTilt(on){
  // Tip around the middle of the map you can see, not the part under the bottom sheet, so the view doesn't slide away.
  const H=map.getContainer().clientHeight,y=wide()?H/2:(H-($('#panel').offsetHeight||0)+(document.body.classList.contains('editing')?$('#ed').offsetHeight:0))/2;
  map.easeTo({pitch:on?TILT:0,center:map.unproject([map.getContainer().clientWidth/2,y]),offset:[0,y-H/2],duration:600});const b=$('#dimBtn');
  b.classList.toggle('on',on);b.setAttribute('aria-label',on?'Show the map flat (2D)':'Show the map in 3D');
  b.title=on?'2D view':'3D view';b.querySelector('.zl').textContent=on?'2D':'3D';}
$('#dimBtn').addEventListener('click',()=>setTilt(map.getPitch()<1));
const HAS=['!=',['feature-state','avg'],null];
const iceExpr=input=>['interpolate',['linear'],input,...STOPS.flatMap(([v,n])=>[v,css(n)])];
/* Smaller lakes join the tiles at each whole zoom step. Fade them in over 0.6 of a zoom level
   instead of letting thousands appear in one frame. ZMIN mirrors zoom_min_acres in regions/mn.json. */
const ZMIN={4:2000,5:800,6:300,7:100,8:40,9:10};
let satellite=false;
function fillOpacity(){
  const has=z=>z<=7.2?0.92:z>=8.4?0.3:0.92+(0.3-0.92)*(z-7.2)/1.2;
  const stops=[5,5.6,6,6.6,7,7.2,7.6,8,8.4,8.6,9,9.6,10];
  const out=['interpolate',['linear'],['zoom']];
  for(const z of stops){const fresh=Number.isInteger(z)&&ZMIN[z-1]?['<',['get','acres'],ZMIN[z-1]]:false;
    out.push(z,['case',HAS,satellite?Math.max(has(z)*0.85,0.5):has(z),fresh,0,satellite?0.18:1]);}
  return out;}
// Every lake with a report is shaded, also when its reports disagree: the shading is the core of the map.
// Thin spots show on top as their own dots and as their own color in the blend.
const fillColor=()=>['case',HAS,iceExpr(['coalesce',['feature-state','avg'],0]),css('--water')];

map.on('load',()=>{
  // Free public-domain aerial imagery from the USGS National Map (no key, not the newest photos).
  // Under it, a seamless Landsat mosaic (about 2000, 30 m, NASA GIBS, no key, no use limits) fills the
  // places USGS has no photos, such as the Canadian side of Lake of the Woods. It is blurry up close.
  map.addSource('sat-base',{type:'raster',tileSize:256,maxzoom:12,attribution:'Landsat: NASA EOSDIS GIBS, USGS',
    tiles:['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual/default/2000-12-01/GoogleMapsCompatible_Level12/{z}/{y}/{x}.jpeg']});
  map.addLayer({id:'sat-base',type:'raster',source:'sat-base',layout:{visibility:'none'},paint:{'raster-fade-duration':150}});
  map.addSource('sat',{type:'raster',tileSize:256,maxzoom:16,attribution:'Imagery: USDA, USGS The National Map: Orthoimagery',
    tiles:['usgs://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}']});
  map.addLayer({id:'sat',type:'raster',source:'sat',layout:{visibility:'none'},paint:{'raster-fade-duration':150}});
  map.addSource('lakes',{type:'vector',url:TILE_URL,promoteId:'id'});
  map.addSource('borders',{type:'geojson',data:fc(BORDERS.borders.map(c=>({type:'Feature',properties:{},geometry:{type:'LineString',coordinates:c}})))});
  map.addSource('dots',{type:'geojson',data:dotFC()});
  map.addLayer({id:'borders',type:'line',source:'borders',paint:{'line-color':css('--land-line'),'line-width':1.2,'line-dasharray':[3,2]}});
  map.addLayer({id:'water',type:'fill',source:'lakes','source-layer':'lakes',paint:{'fill-color':fillColor(),
    'fill-opacity':fillOpacity()}});
  map.addLayer({id:'water-edge',type:'line',source:'lakes','source-layer':'lakes',minzoom:8,paint:{'line-color':css('--water-edge'),'line-opacity':['interpolate',['linear'],['zoom'],8,0,8.6,1],'line-width':['interpolate',['linear'],['zoom'],8,0.4,13,1.4]}});
  map.addLayer({id:'sel',type:'line',source:'lakes','source-layer':'lakes',filter:['==',['get','id'],''],paint:{'line-color':css('--accent'),'line-width':['interpolate',['linear'],['zoom'],5,2,12,3.5]}});
  map.addLayer({id:'dots',type:'circle',source:'dots',paint:{'circle-color':iceExpr(['get','avg']),'circle-radius':4.5,'circle-stroke-width':1.5,'circle-stroke-color':css('--panel-solid'),
    'circle-opacity':['interpolate',['linear'],['zoom'],6.3,1,7,0],'circle-stroke-opacity':['interpolate',['linear'],['zoom'],6.3,1,7,0]}});
  map.addSource('me',{type:'geojson',data:fc([])});
  map.addLayer({id:'me-acc',type:'fill',source:'me',filter:['==',['geometry-type'],'Polygon'],paint:{'fill-color':'#3b82f6','fill-opacity':0.12}});
  map.addLayer({id:'me',type:'circle',source:'me',filter:['==',['geometry-type'],'Point'],paint:{'circle-color':'#3b82f6','circle-radius':6,'circle-stroke-width':2.5,'circle-stroke-color':'#fff'}});
  markup.init(map,supabase,()=>user,{ownerActions:editor.ownerActions,checkActions:editor.checkActions,onChange:editor.markupChanged,flag:id=>openFlag('markup',id),onPopClose:()=>unfoldAfterPin()});
  editor.init(map,supabase,{needUser,toast,sendPrivate,signedIn:()=>!!user,resortRequest:resort.open,setSatellite,getSatellite:()=>satellite,collapse,unfold:unfoldAfterTool,lakeInfo:(id,p)=>id?lakeInfo(id,p):null,
    highlight:id=>map.setFilter('sel',['==',['get','id'],id||'']),select:id=>selectLake(id,false),
    onOpen:()=>{navButtons();tips.show('markup');},onClose:()=>{navButtons();tips.left('markup');}});
  setSatellite(store.get('sat')==='on',false);
  depth.init(map,{base:BASE,before:'sel',toast,getSatellite:()=>satellite,onCharted:()=>{if(selected)renderList();}});
  syncStates();resize();draw();
  watchLakeTiles();
  $('#loading').hidden=true;
  mapReady();
});
/* Lake outlines that fail to load stay blank until the page reloads. In the Android app the farthest zoom
   has shown no lakes while closer zooms did, and nothing said why. Send any lake or depth tile failure to the
   error log with the tile and zoom, retry the lakes once, and log once if the map is zoomed out, finished
   drawing, and still has no lake outlines at all. */
let lakeRetried=false,emptyLogged=false,lakeTileErrors=0;
function watchLakeTiles(){
  if(native.isNative)lakeMapCheck();
  map.on('error',e=>{
    if(e.sourceId!=='lakes'&&e.sourceId!=='depth')return;
    if(e.sourceId==='lakes')lakeTileErrors++;
    const c=e.tile?.tileID?.canonical;
    // Wrapped so the error log's filter for ordinary network blips doesn't drop it.
    logError(new Error(`Map tile failed (${e.error?.message||e.error||'no message'})`),`tile ${e.sourceId} ${c?c.z+'/'+c.x+'/'+c.y:'?'} at zoom ${map.getZoom().toFixed(1)}${native.isNative?' '+native.platform:''}`);
    if(e.sourceId==='lakes'&&!lakeRetried){lakeRetried=true;
      setTimeout(()=>{try{map.getSource('lakes')?.setUrl(TILE_URL);}catch(err){logError(err,'lake tile retry');}},1500);}
  });
  map.on('idle',()=>{
    if(emptyLogged||map.getZoom()>=7||!map.getSource('lakes'))return;
    if(map.querySourceFeatures('lakes',{sourceLayer:'lakes'}).length)return;
    emptyLogged=true;
    logError(new Error('No lake outlines drawn when zoomed out'),`zoom ${map.getZoom().toFixed(1)}${native.isNative?' '+native.platform:''}`);
  });
}
/* The phone app has shown no lakes zoomed out while the website does, and nothing reached the error log.
   Once per app version, the app sends one short report of what the map has: how many lake shapes are loaded
   and drawn, and whether the app's own file server returns the right bytes for a piece of the lake file.
   Comparing those bytes with the real file tells us whether the lake file is read correctly on the phone. */
async function rangeProbe(from){
  try{const r=await fetch(new URL(BASE+'lakes.pmtiles',location.href).href,{headers:{Range:`bytes=${from}-${from+7}`},cache:'no-store'});
    const b=new Uint8Array(await r.arrayBuffer());
    return `${r.status} len ${b.length} cr ${r.headers.get('content-range')||'-'} ${[...b.slice(0,8)].map(x=>x.toString(16).padStart(2,'0')).join('')}`;}
  catch(err){return 'fail '+(err?.message||err);}
}
function lakeMapCheck(){
  const key='lakeCheck:'+__APP_BUILD__;
  try{if(localStorage.getItem(key))return;}catch{return;}
  let done=false;
  const run=async()=>{
    if(done||map.getZoom()>=7)return;done=true;
    try{localStorage.setItem(key,'1');}catch{}
    const src=map.querySourceFeatures('lakes',{sourceLayer:'lakes'}).length;
    const drawn=map.queryRenderedFeatures({layers:['water']}).length;
    const [a,b]=await Promise.all([rangeProbe(0),rangeProbe(1000000)]);
    logError(new Error(`Lake map check: zoom ${map.getZoom().toFixed(1)}, loaded ${src}, drawn ${drawn}, tile errors ${lakeTileErrors}, source ready ${map.isSourceLoaded('lakes')}`),
      `${native.platform} ${innerWidth}x${innerHeight}@${devicePixelRatio} | r0 ${a} | r1M ${b}`,true);
  };
  map.once('idle',()=>setTimeout(run,1500));
  setTimeout(run,12000);
}
function setSatellite(on,save=true){
  satellite=on;if(save)store.set('sat',on?'on':'off');navButtons();
  $('#satBtn').setAttribute('aria-pressed',String(on));$('#satBtn').setAttribute('aria-label','Satellite imagery');
  if(!map.getLayer('sat'))return;
  for(const id of ['sat-base','sat'])map.setLayoutProperty(id,'visibility',on?'visible':'none');
  map.setPaintProperty('water','fill-opacity',fillOpacity());
  map.setPaintProperty('water-edge','line-color',on?'rgba(255,255,255,.75)':css('--water-edge'));
  depth.restyle();
}
function syncStates(){
  if(!map.getSource('lakes'))return;
  for(const l of lakes.values())map.setFeatureState({source:'lakes',sourceLayer:'lakes',id:l.id},{avg:l.avg});
  map.getSource('dots').setData(dotFC());
}
function restyle(){
  loadColors();if(!map.getLayer('water'))return;
  map.setPaintProperty('bg','background-color',css('--land'));
  map.setPaintProperty('borders','line-color',css('--land-line'));
  map.setPaintProperty('water','fill-color',fillColor());
  map.setPaintProperty('water-edge','line-color',css('--water-edge'));map.setPaintProperty('sel','line-color',css('--accent'));
  map.setPaintProperty('dots','circle-color',iceExpr(['get','avg']));map.setPaintProperty('dots','circle-stroke-color',css('--panel-solid'));
  setSatellite(satellite,false);draw();renderList();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',restyle);
new MutationObserver(restyle).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});

/* ---------- the clipped blend layer ---------- */
const cv=$('#overlay'),ctx=cv.getContext('2d');
const off=document.createElement('canvas'),octx=off.getContext('2d');
let DPR=1,W=0,H=0;
function resize(){DPR=Math.min(2,devicePixelRatio||1);W=map.getContainer().clientWidth;H=map.getContainer().clientHeight;
  cv.width=W*DPR;cv.height=H*DPR;cv.style.width=W+'px';cv.style.height=H+'px';}
map.on('resize',()=>{resize();draw();});
/* How far each report spreads its color: about 2.5 km zoomed out, narrowing as you zoom in to 80 m at the closest zoom. */
const radiusAt=z=>Math.max(80,Math.min(2500,2500*Math.pow(2,-(z-9)*5/6)));
const ramp=(z,a,b)=>Math.max(0,Math.min(1,(z-a)/(b-a)));
const blendAlpha=z=>ramp(z,7.2,8.4)*(1-0.55*ramp(z,10.4,12.2));
const pinAlpha=z=>ramp(z,9.6,10.6);
const mpp=(lat,z)=>40075016.686*Math.cos(lat*Math.PI/180)/(512*Math.pow(2,z));
let pinsOnScreen=[];
function lakePath(l){const p=new Path2D();
  for(const poly of l.geom)for(const ring of poly){ring.forEach((c,i)=>{const s=map.project(c);i?p.lineTo(s.x,s.y):p.moveTo(s.x,s.y);});p.closePath();}
  return p;}
function draw(){
  if(!W)return;
  const z=map.getZoom();
  ctx.setTransform(DPR,0,0,DPR,0,0);ctx.clearRect(0,0,W,H);
  pinsOnScreen=[];
  // Lighten the blend where ice roads and other markup are on screen so they read through it.
  const ba=blendAlpha(z)*(markup.onScreen()?0.5:1)*depth.blendFactor(),pa=pinAlpha(z),vb=map.getBounds();
  const visible=reported().filter(l=>l.geom&&!(l.bbox[2]<vb.getWest()||l.bbox[0]>vb.getEast()||l.bbox[3]<vb.getSouth()||l.bbox[1]>vb.getNorth()));
  // Thin ice that nothing nearby has cleared.
  const thin=new Set(spots.filter(sp=>!sp.clear).map(sp=>sp.r));
  if(ba>0.01){
    for(const l of visible){
      // All four corners, so the box still covers the lake when the map is tilted in 3D.
      const cs=[[0,3],[2,3],[0,1],[2,1]].map(([i,j])=>map.project([l.bbox[i],l.bbox[j]])),xs=cs.map(p=>p.x),ys=cs.map(p=>p.y);
      const x0=Math.max(0,Math.floor(Math.min(...xs))),y0=Math.max(0,Math.floor(Math.min(...ys))),x1=Math.min(W,Math.ceil(Math.max(...xs))),y1=Math.min(H,Math.ceil(Math.max(...ys)));
      if(x1-x0<2||y1-y0<2)continue;
      const cell=Math.max(3,Math.min(8,Math.round(Math.sqrt((x1-x0)*(y1-y0)/9000))));
      const gw=Math.ceil((x1-x0)/cell),gh=Math.ceil((y1-y0)/cell);
      const R=radiusAt(z)/mpp(l.center[1],z);
      const pts=reports.filter(r=>r.lake===l.id&&trust(r)>0).map(r=>{const s=map.project([r.lon,r.lat]);return [s.x,s.y,r.inches,fresh(r)*trust(r),recency(r.ageH)*trust(r),thin.has(r)];})
        .filter(p=>p[0]>x0-3*R&&p[0]<x1+3*R&&p[1]>y0-3*R&&p[1]<y1+3*R);
      off.width=gw;off.height=gh;
      const img=octx.createImageData(gw,gh),d=img.data;
      const inv=1/(R*R),W0=0.06,cut=9*R*R;
      for(let j=0;j<gh;j++){const py=y0+(j+.5)*cell;
        for(let i=0;i<gw;i++){const px=x0+(i+.5)*cell;
          // Colour from newest-first weights; how solid it looks from how recent the reports are.
          let sw=0,s=0,sa=0;
          for(let k=0;k<pts.length;k++){const dx=pts[k][0]-px,dy=pts[k][1]-py,dd=dx*dx+dy*dy;if(dd>cut)continue;const g=Math.exp(-dd*inv),w=pts[k][3]*g;sw+=w;s+=w*pts[k][2];sa+=pts[k][4]*g;}
          let v=(s+W0*l.avg)/(sw+W0);
          // Thicker reports next to an uncleared thin spot can't average its color away.
          for(let k=0;k<pts.length;k++)if(pts[k][5]&&pts[k][2]<v){const dx=pts[k][0]-px,dy=pts[k][1]-py,dd=dx*dx+dy*dy;if(dd<=cut)v+=(pts[k][2]-v)*Math.exp(-dd*inv);}
          const c=iceRGB(v),o=(j*gw+i)*4;
          d[o]=c[0];d[o+1]=c[1];d[o+2]=c[2];d[o+3]=Math.round(255*(0.62+0.38*Math.min(1,sa*1.4)));
        }}
      octx.putImageData(img,0,0);
      ctx.save();ctx.clip(lakePath(l),'evenodd');
      ctx.globalAlpha=ba;ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
      ctx.drawImage(off,0,0,gw,gh,x0,y0,gw*cell,gh*cell);
      ctx.restore();
    }
  }
  // Depth chart lines on top of the ice colors, under thin spots and pins.
  if(ba>0.01)depth.drawOver(ctx,new Set(visible.map(l=>l.id)));
  drawSpots(z);
  if(pa>0.01){
    const big=z>=12.2,r=big?14:8;
    ctx.lineWidth=2;ctx.strokeStyle=css('--panel-solid');
    ctx.font='700 12px Inter,system-ui,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
    const ids=new Set(visible.map(l=>l.id));
    // Oldest first, so the newest pins sit on top. Pins that newer reports have replaced shrink and fade.
    // Thin ice that nothing nearby has cleared goes last, at full size and strength with its number, so it is never the faintest pin.
    const order=[...reports].reverse().sort((a,b)=>thin.has(a)-thin.has(b));
    for(const rp of order){if(!ids.has(rp.lake)||!shown(rp))continue;
      const s=map.project([rp.lon,rp.lat]);if(s.x<-20||s.y<-20||s.x>W+20||s.y>H+20)continue;
      const t=trustOf(rp),weak=t==='flagged'||t==='disputed'||t==='hidden',f=fresh(rp),bold=thin.has(rp),rr=bold?Math.max(r,12):r*(0.6+0.4*f);
      ctx.globalAlpha=bold?pa:pa*(0.25+0.75*Math.min(f,0.3+0.7*recency(rp.ageH)))*(weak?0.7:1);
      ctx.beginPath();ctx.arc(s.x,s.y,rr+1.5,0,Math.PI*2);ctx.fillStyle='rgba(10,20,28,.45)';ctx.fill();
      ctx.beginPath();ctx.arc(s.x,s.y,rr,0,Math.PI*2);ctx.fillStyle=iceCSS(rp.inches);ctx.fill();
      if(weak){ctx.save();ctx.setLineDash([3,2.5]);ctx.strokeStyle='#f5a524';ctx.stroke();ctx.restore();}else ctx.stroke();
      if((big||bold)&&rr>=10){ctx.fillStyle=rp.inches<9.5&&rp.inches>5.5?'#1a1a1a':'#fff';ctx.fillText(rp.inches%1?rp.inches.toFixed(1):rp.inches,s.x,s.y+.5);}
      pinsOnScreen.push([s.x,s.y,rp]);}
    ctx.globalAlpha=1;
  }
  // Markup shows from zoom 10 in. Farther out, the picked lake still shows where its hazards are.
  if(z<10&&selHaz.length&&selHaz[0].lake_id===selected)for(const m of selHaz){const s=map.project(markup.hazardSpot(m));drawHazard(s.x,s.y);}
  updateMode(z);
  if(popFor)placePop();
}
let selHaz=[];
function drawHazard(x,y){y-=14;ctx.beginPath();ctx.moveTo(x,y-17);ctx.lineTo(x+10,y);ctx.lineTo(x-10,y);ctx.closePath();
  ctx.lineJoin='round';ctx.lineWidth=2.5;ctx.strokeStyle='#fff';ctx.stroke();ctx.fillStyle='#dc2626';ctx.fill();
  ctx.fillStyle='#fff';ctx.fillRect(x-1,y-11,2,5.5);ctx.fillRect(x-1,y-4,2,2);}
map.on('render',draw);

/* Thin spots: a solid dot about 25 yd across on the ground, never smaller than a few pixels, so thin ice
   stands out at every zoom. Fades with age; see spotOf. */
function drawSpots(z){
  if(!spots.length)return;
  ctx.lineWidth=1.5;
  for(const sp of spots){const r=sp.r,p=map.project([r.lon,r.lat]);if(p.x<-30||p.y<-30||p.x>W+30||p.y>H+30)continue;
    // Until thicker reports nearby clear it, a thin spot is the boldest dot on the map, not the faintest.
    const rad=Math.max(23/mpp(r.lat,z),sp.clear?(z<8?4.5:6):7);
    if(!sp.clear)sp.a=Math.max(sp.a,0.9);
    ctx.lineWidth=sp.clear?1.5:2;ctx.globalAlpha=sp.a;
    if(sp.n>=3){ctx.beginPath();ctx.arc(p.x,p.y,rad*1.9,0,Math.PI*2);ctx.fillStyle=iceCSS(r.inches);ctx.globalAlpha=sp.a*0.35;ctx.fill();ctx.globalAlpha=sp.a;}
    ctx.beginPath();ctx.arc(p.x,p.y,rad,0,Math.PI*2);ctx.fillStyle=iceCSS(r.inches);ctx.fill();
    ctx.strokeStyle='#fff';ctx.stroke();}
  ctx.globalAlpha=1;
}
function updateMode(z){
  // A map scale: the longest round distance (feet up close, miles farther out) that fits in about 110 px.
  const lat=map.getCenter().lat,maxFt=mpp(lat,z)*110*3.28084;
  const nice=v=>{const p=Math.pow(10,Math.floor(Math.log10(v)));return [5,2,1].map(k=>k*p).find(x=>x<=v)||p;};
  let ft,txt;
  if(maxFt<2640){ft=nice(maxFt);txt=ft.toLocaleString()+' ft';}
  else{const mi=nice(maxFt/5280);ft=mi*5280;txt=mi+(mi===1?' mile':' miles');}
  const px=Math.round(ft/maxFt*110);
  if(updateMode.px!==px)$('#sbarLine').style.width=px+'px';updateMode.px=px;
  if(updateMode.txt!==txt){$('#sbarTxt').textContent=txt;updateMode.txt=txt;}
}

/* ---------- list and search ---------- */
let selected=null,query='';
const ago=h=>isHist()?new Date(refT()-h*3.6e6).toLocaleDateString(undefined,{month:'short',day:'numeric'}):h<1?'just now':h<24?Math.round(h)+' h ago':Math.floor(h/24)+' d ago';
const fmt=v=>(Math.round(v*2)/2).toFixed(1).replace('.0','');
const acresTxt=a=>a>=1000?(a/1000).toFixed(a>=10000?0:1)+'k acres':Math.round(a)+' acres';
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;}
const search=q=>searchLakes(INDEX.values(),q);
const count=n=>n+(n===1?' report':' reports');
const varies=l=>l.avg!=null&&l.max-l.min>=8;
const rangeIn=(a,b)=>fmt(a)===fmt(b)?fmt(a)+' in':`${fmt(a)}–${fmt(b)} in`;
/* The newest reports on a lake, in its card. Each one opens its pin, so reports can be read without finding a small dot
   on the map (and with a keyboard or a screen reader). */
let allFor=null; // the lake whose reports are all listed, kept when the list redraws
function recentList(l){
  const rs=reports.filter(r=>r.lake===l.id&&trustOf(r)!=='hidden').sort((a,b)=>a.ageH-b.ageH);
  const ul=el('ul','recent');ul.setAttribute('role','list');
  const add=r=>{const li=el('li'),b=el('button');b.type='button';
    const v=el('span','icev',fmt(r.inches)+' in');v.style.setProperty('--sw',iceCSS(r.inches));
    b.append(v,el('span','by',r.by?'by '+r.by:''),el('span','when',ago(r.ageH)));
    b.addEventListener('click',ev=>{ev.stopPropagation();goToReport(r);});li.append(b);ul.append(li);return b;};
  const short=rs.length>5&&allFor!==l.id;
  rs.slice(0,short?4:rs.length).forEach(add);
  if(short){const li=el('li','allrep'),m=el('button',null,`Show all ${rs.length} reports`);m.type='button';
    m.addEventListener('click',ev=>{ev.stopPropagation();allFor=l.id;li.remove();const first=rs.slice(4).map(add)[0];first.focus();});li.append(m);ul.append(li);}
  return ul;
}
/* Fly to one report's pin and open it. */
function goToReport(r){
  const go=()=>{map.once('moveend',()=>{foldForPin();showPop(r);});
    map.easeTo({center:[r.lon,r.lat],zoom:Math.max(map.getZoom(),13),duration:900,offset:[wide()?(s=>(s.left-s.right)/2)(sides()):0,innerHeight*(wide()?0.62:innerHeight<720?0.64:0.67)-innerHeight/2]});};
  map.isMoving()?map.once('moveend',go):go();
}
/* A hazard someone marked on this lake goes at the top of its card, so a good average never hides open water. */
function hazardLine(l){
  const b=el('button','hazline');b.type='button';b.hidden=true;
  (async()=>{
    if(!l.bbox)await loadGeom(l);
    const hs=l.bbox?await markup.hazardsOn(l.id,l.bbox):[];if(!hs.length)return;
    if(selected===l.id){selHaz=hs;draw();}
    const names=[...new Set(hs.map(h=>h.name||'Hazard'))],m=hs[0];
    b.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20Z"/><path d="M12 10v4"/><path d="M12 17h.01"/></svg>';
    b.append(el('span',null,(hs.length>1?hs.length+' hazards marked: ':'Hazard marked: ')+names.slice(0,2).join(', ')+(names.length>2?' and more':'')),el('small',null,markup.hazardAge(m)+' ›'));b.title='Show it on the map';
    b.addEventListener('click',ev=>{ev.stopPropagation();foldForPin();markup.openHazard(m);});
    b.hidden=false;
  })().catch(()=>{});
  return b;
}
function lakeRow(l,detail,mark=true){
  const nil=offState==='none'?'reports not loaded':'no reports yet';
  const on=selected===l.id,li=el('li','row'+(on?' on':''));li.dataset.id=l.id;
  const sw=el('span','sw');sw.style.background=l.avg==null?css('--water'):varies(l)?`linear-gradient(${iceCSS(l.min)} 35%,${iceCSS(l.max)} 65%)`:iceCSS(l.avg);
  const avg=el('span','avg');
  // When reports are far apart, one average would hide the thin ones, so the range takes its place.
  const vary=varies(l);
  if(l.avg!=null){avg.textContent=vary?rangeIn(l.min,l.max).slice(0,-3):fmt(l.avg);avg.append(el('small',null,vary||l.n===1?'in':'in avg'));}
  // Each part stays whole, so a long line breaks between them and never inside "2 h ago".
  const meta=el('span','meta');
  (l.avg==null?[l.county,acresTxt(l.acres),nil]:[!detail&&sharedName(l)&&l.county,!detail&&hasTwin(l)&&acresTxt(l.acres),!vary&&l.n>1&&rangeIn(l.min,l.max),count(l.n),ago(l.newest)]).filter(Boolean)
    .forEach((t,i,a)=>meta.append(el('span','part',t+(i<a.length-1?' ·':'')),' '));
  const flags=el('span','flags');
  const main=!detail&&mark&&(browsing||query)&&isMain(l);
  if(main)flags.append(el('span','flag main','Main lake'));
  if(vary)flags.append(el('span','flag vary','Varies a lot'));
  if(isStale(l)&&l.avg!=null)flags.append(el('span','flag','Old report'));
  // The name is a real button, so the list works by keyboard and screen reader; tapping anywhere on the row works too.
  const nm=el('button','nm',label(l));nm.type='button';if(on)nm.setAttribute('aria-current','true');
  nm.setAttribute('aria-label',label(l)+(l.county?', '+l.county+' County':'')+(hasTwin(l)?', '+acresTxt(l.acres):'')+(main?', main lake':'')+(l.avg==null?', '+nil:`, ${vary?`reports vary a lot, ${fmt(l.min)} to ${fmt(l.max)} inches`:`about ${fmt(l.avg)} inches`}, ${count(l.n)}, newest ${ago(l.newest)}`));
  avg.setAttribute('aria-hidden','true');
  li.append(sw,nm,avg,meta,flags);
  if(detail){
    const d=el('div','detail');
    const acts=el('div','acts');
    const act=(name,icon,title,fn)=>{const b=el('button','tile');b.type='button';if(title)b.title=title;
      b.innerHTML=`<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>`;
      b.append(el('span',null,name));b.addEventListener('click',ev=>{ev.stopPropagation();fn();});return b;};
    const rb=el('button','btn primary big','Report ice here');rb.type='button';rb.addEventListener('click',ev=>{ev.stopPropagation();openReport(l);});
    acts.append(rb,
      act('Notify me','<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>','',()=>openAlert(l)),
      act('Mark up','<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>','Draw ice roads, trails, ridges, hazards and labels',()=>editor.openForLake(l)),
      act('Ice calc','<path d="M4 4v16h16"/><path d="m7 15 4-4 3 3 6-7"/>','Estimate how fast the ice will grow',()=>openForecast(l)),
      act('Share','<path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>','Send a link that opens this lake',()=>shareLake(l)));
    const st=(v,k,warn)=>{const e=el('div','stat'+(warn?' warn':''));e.append(el('b',null,v),el('span',null,k));return e;};
    if(!isHist())d.append(hazardLine(l));
    if(l.avg!=null&&l.n>1){const nw=reports.find(r=>r.lake===l.id&&trust(r)>0);
      d.append(st(fmt(nw?nw.inches:l.avg)+' in','Newest, '+ago(nw?nw.ageH:l.newest)),st(fmt(l.min)+' in','Thinnest',l.max-l.min>=8),st(fmt(l.max)+' in','Thickest'));}
    d.append(acts);
    if(l.avg!=null){
      d.append(el('h2',null,'Newest reports'),recentList(l));
      d.append(el('p',null,`${l.county?l.county+' County · ':''}${Math.round(l.acres).toLocaleString()} acres · DNR lake ${l.id.split(':')[1]}. ${varies(l)?`Average ${fmt(l.avg)} in, but reports vary too much to rely on it.`:'The average leans toward newer and confirmed reports.'}`));}
    else d.append(el('p',null,`${l.county?l.county+' County · ':''}${Math.round(l.acres).toLocaleString()} acres. ${offState==='none'?'The ice reports for this lake didn’t load. That doesn’t mean there are none.':range.mode==='now'?'No one has reported ice here in the last 30 days. Be the first: tap “Report ice here”.':'No ice reports here in the dates you picked.'}`));
    const w=el('p','safewarn');w.append('No ice is guaranteed safe. Reports can be wrong or old. ');
    const a=el('a',null,'DNR ice safety');a.href='https://www.dnr.state.mn.us/safety/ice/index.html';a.target='_blank';a.rel='noopener';
    a.addEventListener('click',ev=>ev.stopPropagation());w.append(a);
    const ch=depth.chartFor(l.id);
    if(ch){const p=el('p','depthline',ch===true?'Depth chart from a DNR lake survey. It shows water depth, not ice. ':typeof ch==='string'?`Depth chart from ${ch}. It shows water depth, not ice. `:`Depth chart from a ${ch} DNR lake survey. It shows water depth, not ice. `);
      const t=el('button','link',depth.isOn()?'Hide depth charts':'Show depth chart');t.type='button';
      t.addEventListener('click',ev=>{ev.stopPropagation();depth.set(!depth.isOn());renderList();});p.append(t);d.append(p);}
    else if(ch===null&&depth.isOn())d.append(el('p','depthline','No free depth chart is available for this lake yet.'));
    d.append(w);
    li.append(d);
  }
  li.addEventListener('click',()=>selectLake(l.id,true));
  return li;
}
/* The panel lists lakes with reports, or every named lake (the All lakes button): the main ones first, then A to Z.
   listed is how far down the full list has been opened, so a redraw or coming back from a lake keeps the place. */
let browsing=false,listed=0,browseTop=0;
const PAGE=60;
const sec=t=>()=>el('li','sec',t);
const moreRow=(add,left)=>{const li=el('li','more'),b=el('button','btn','Show more lakes');b.type='button';
  b.addEventListener('click',()=>{let e=add();while(e&&!e.querySelector('.nm'))e=e.nextElementSibling;e?.querySelector('.nm').focus();});li.append(b);return li;};
const rowOf=(ix,mark=true)=>()=>lakeRow(lakes.get(ix.id)||ix,selected===ix.id,mark);
function setBrowse(on){
  browsing=on;listed=0;query='';$('#q').value='';
  const b=$('#allBtn');b.setAttribute('aria-pressed',String(on));$('#panel').classList.toggle('browsing',on);
  if(on&&$('#county').options.length<2)for(const c of counties(INDEX.values()))$('#county').append(new Option(c+' County',c));
  renderList();$('#list').scrollTop=0;
}
$('#allBtn').addEventListener('click',()=>setBrowse(!!query||!browsing));
for(const id of ['#order','#county'])$(id).addEventListener('change',()=>{listed=0;renderList();$('#list').scrollTop=0;});
function renderAll(ul){
  const order=$('#order').value,county=$('#county').value,{main,rest}=allLakes(INDEX.values(),order,county),n=main.length+rest.length,rows=[];
  const sel=selected&&lakeInfo(selected);
  if(sel)rows.push(sec('Selected lake'),()=>lakeRow(sel,true));
  if(main.length)rows.push(sec(county?`Main lakes in ${county} County`:'Main lakes'),...main.filter(l=>l.id!==selected).map(l=>rowOf(l,false)));
  let letter='';
  if(order==='big')rows.push(sec('Biggest first'));
  for(const l of rest){if(l.id===selected)continue;
    if(order!=='big'){const c=letterOf(l);if(c!==letter){letter=c;rows.push(sec(main.length&&c===letterOf(rest[0])?'All other lakes, '+c:c));}}
    rows.push(rowOf(l));}
  if(!county)rows.push(()=>el('li','empty',`${(INDEX.size-NAMED).toLocaleString()} more small lakes have no name in the state’s list. Tap one on the map to open it.`));
  $('#count').textContent=`${n.toLocaleString()} ${n===1?'lake':'lakes'}${county?` in ${county} County`:''}`;
  fillList(ul,rows,{start:Math.max(PAGE,listed),step:PAGE,more:moreRow,onCount:k=>listed=k});
}
function renderList(){
  const ul=$('#list');ul._seen?.disconnect();ul.replaceChildren();
  $('#panel').classList.toggle('searching',!!query);
  if(query){
    const hits=search(query);
    $('#count').textContent=hits.length?hits.length.toLocaleString()+(hits.length===1?' match':' matches'):'No matches';
    if(!hits.length){ul.append(el('li','empty',`No Minnesota lake matches “${query}”. Try part of the name or a county.`));return;}
    fillList(ul,hits.map(l=>rowOf(l)),{start:PAGE,step:PAGE,more:moreRow});
    return;
  }
  if(browsing){renderAll(ul);return;}
  const sortBy=$('#sort').value,stale=isStale;
  const key={thick:l=>-(varies(l)?l.min:l.avg),thin:l=>varies(l)?l.min:l.avg,recent:l=>l.newest,count:l=>-l.n}[sortBy];
  const ls=reported().sort((a,b)=>{
    if(sortBy==='az')return label(a).localeCompare(label(b));
    if(sortBy!=='recent'&&stale(a)!==stale(b))return stale(a)?1:-1;
    return key(a)-key(b);});
  const sel=selected&&lakes.get(selected);
  if(sel&&sel.avg==null){ul.append(el('li','sec','Selected lake'),lakeRow(sel,true),el('li','sec','Lakes with reports'));}
  $('#count').textContent=offState==='none'&&!ls.length?'Reports not loaded':ls.length+(ls.length===1?' lake':' lakes')+(isHist()?' with reports in these dates':' with reports');
  let old=false;
  for(const l of ls){if(!old&&sortBy!=='recent'&&sortBy!=='az'&&stale(l)){old=true;ul.append(el('li','sec','4 days old or older'));}
    ul.append(lakeRow(l,selected===l.id));}
  // Nothing in these dates (a quiet day, or early in the season): say what to try instead of an empty list.
  if(!ls.length)ul.append(el('li','empty',offState==='none'?'Ice reports didn’t load, so this list is empty. That doesn’t mean there are none.':range.mode==='now'?'No ice reports in the last 30 days yet. Search for your lake, or tap Report ice to add the first one.'
    :'No ice reports in these dates. Pick a wider range from the dates menu above, or tap Report ice to add one.'));
  const li=el('li','more'),b=el('button','btn',`Show all ${NAMED.toLocaleString()} lakes`);b.type='button';b.addEventListener('click',()=>{setBrowse(true);$('#allBtn').focus({preventScroll:true});});li.append(b);ul.append(li);
}
function focusRow(id){$('#list .row[data-id="'+CSS.escape(id)+'"] .nm')?.focus({preventScroll:true});}
async function selectLake(id,fly,props){
  if(fcLakeRef&&fcLakeRef.id!==id)$('#fc').hidden=true;
  if(browsing&&!selected&&!query)browseTop=$('#list').scrollTop;
  selected=id;const l=lakeInfo(id,props);
  editor.setLake(l);
  map.setFilter('sel',['==',['get','id'],id||'']);
  if(fly){query='';$('#q').value='';}
  const fromList=$('#list').contains(document.activeElement)||document.activeElement===$('#q');
  renderList();
  // Picking a lake, from the list or the map, swaps the list for just that lake's card.
  setSheet('card',false);$('#list').scrollTop=0;
  if(fromList)focusRow(id);   // the list was just redrawn: keep the keyboard where it was, on this lake
  if(!document.body.classList.contains('editing'))tips.show('lake');
  await loadGeom(l);
  if(fly&&l.bbox){const below=wide()?70:Math.min(innerHeight*0.74,$('#panel').offsetHeight+14);
    map.fitBounds([[l.bbox[0],l.bbox[1]],[l.bbox[2],l.bbox[3]]],
    {padding:{top:!wide()&&innerHeight<=700?44:70,bottom:below,...sides()},maxZoom:12,duration:1400});}
}
/* Tapping away from a lake (or All lakes) brings the list back, unless you folded the panel away yourself. */
function clearSel(){tips.left('lake');selected=null;editor.setLake(null);map.setFilter('sel',['==',['get','id'],'']);renderList();
  if(sheet!=='min'||pinMin)setSheet('open',false);}
$('#backBtn').addEventListener('click',()=>{const id=selected;clearSel();setSheet('open',false);if(browsing)$('#list').scrollTop=browseTop;id&&focusRow(id);if(!$('#list').contains(document.activeElement))$('#backBtn').blur();});
/* Typing on a phone: the keyboard takes half the screen, so the panel grows and its buttons step aside for the matches.
   Leaving the box waits a moment, so a tap on a match lands before the list moves. */
let typ;$('#q').addEventListener('focus',()=>{clearTimeout(typ);if(!wide())$('#panel').classList.add('typing');});
$('#q').addEventListener('blur',()=>{typ=setTimeout(()=>$('#panel').classList.remove('typing'),250);});
let qt;$('#q').addEventListener('input',e=>{clearTimeout(qt);qt=setTimeout(()=>{query=e.target.value.trim();renderList();$('#list').scrollTop=0;},120);});
$('#q').addEventListener('keydown',e=>{if(e.key==='Enter'){const f=document.querySelector('#list .row');f&&selectLake(f.dataset.id,true);}});
$('#sort').addEventListener('change',renderList);

/* The lake panel has three states:
   open: the lake list, with nothing picked. card: only the picked lake, with All lakes to go back.
   min: only the top bar, so the whole map shows. The arrow minimizes, and brings back what was there before.
   On phones a map pin (or a markup item) folds the panel to min so its popup has the map; closing the
   popup brings the panel back. Open or minimized (by the arrow) is remembered per device. */
let sheet='open',sheetBefore='open',pinMin=false,toolMin=false;
function setSheet(st,save=true){
  pinMin=toolMin=false;
  if(st==='min'&&sheet!=='min')sheetBefore=sheet;
  sheet=st;const pn=$('#panel'),b=$('#sheetBtn'),down=st!=='open';
  pn.classList.toggle('collapsed',down);pn.classList.toggle('min',st==='min');
  b.setAttribute('aria-expanded',String(st!=='min'));
  b.setAttribute('aria-label',st==='min'?'Show lake info':'Minimize lake info');b.title=b.getAttribute('aria-label');
  b.style.transform=st==='min'?'rotate(180deg)':'';
  syncGrab();
  if(save)store.set('list',st==='min'?'closed':'open');}
// A sheet (report, calculator, markup) opened from the list has no lake card to show, so the list folds away
// until the sheet closes. Without this the panel came back as an empty bar.
const collapse=(c,save=true)=>{if(c&&sheet==='min')return;if(c&&!selected){setSheet('min',false);toolMin=true;}else setSheet(c?'card':'open',save);};
function unfoldAfterTool(){if(toolMin&&sheet==='min')setSheet(selected?'card':'open',false);toolMin=false;if(!popFor)unfoldAfterPin();}
const unfoldTo=()=>sheetBefore==='card'&&selected?'card':'open',unfold=()=>setSheet(unfoldTo());
$('#sheetBtn').addEventListener('click',()=>sheet==='min'?unfold():setSheet('min'));
function foldForPin(){if(wide()||sheet==='min')return;setSheet('min',false);pinMin=true;}
function unfoldAfterPin(){if(pinMin&&sheet==='min')setSheet(unfoldTo(),false);pinMin=false;}
$('#searchBtn').addEventListener('click',()=>{collapse(false);const q=$('#q');q.focus();q.select();});
/* On phones the open list has two heights: about half the screen, or tall (about three quarters) to see
   several lakes at once. Drag the grab bar or the panel's top up or down, or tap the bar:
   list: tap switches half and tall, a drag snaps to half or tall, or folds away well below half.
   lake card: tap or drag down folds it away. Folded: tap or drag up brings back the list or the card.
   The list height you pick is remembered per device. */
let tall=store.get('listSize')==='tall',grabDrag=null,grabMoved=false;
function syncGrab(){const g=$('#sheetGrab');if(!g)return;$('#panel').classList.toggle('tall',tall);
  const l=sheet==='open'?(tall?'Show fewer lakes':'Show more lakes'):sheet==='card'?'Fold lake info away'
    :unfoldTo()==='card'?'Show lake info':'Show lake list';g.setAttribute('aria-label',l);}
function setTall(t,save=true){tall=t;if(save)store.set('listSize',t?'tall':'half');syncGrab();}
function sheetStep(up){
  if(up){if(sheet==='min')unfold();else if(sheet==='open')setTall(true);}
  else if(sheet==='open'&&tall)setTall(false);else if(sheet!=='min')setSheet('min');}
$('#sheetGrab').addEventListener('click',()=>{if(grabMoved){grabMoved=false;return;}
  if(sheet==='open')setTall(!tall);else if(sheet==='card')setSheet('min');else unfold();});
$('#sheetGrab').addEventListener('keydown',e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();sheetStep(e.key==='ArrowUp');}});
{const pn=$('#panel');
  const start=e=>{if(wide()||document.body.classList.contains('editing')||(e.pointerType==='mouse'&&e.button!==0))return;
    if(e.target.closest('input,select,textarea,a,label,button:not(#sheetGrab)'))return;
    grabMoved=false;grabDrag={id:e.pointerId,y0:e.clientY,h0:pn.offsetHeight,y:e.clientY,t:e.timeStamp,v:0,el:e.currentTarget,on:false,act:null};};
  const move=e=>{const d=grabDrag;if(!d||e.pointerId!==d.id)return;
    if(!d.on){if(Math.abs(e.clientY-d.y0)<6)return;
      d.on=true;grabMoved=true;try{d.el.setPointerCapture(d.id);}catch(_){}
      const up=e.clientY<d.y0;
      // The lake card and the folded bar don't follow the finger: they fold or come back on release.
      if(sheet==='card'){d.act=up?'none':'fold';return;}
      if(sheet==='min'){if(!up){d.act='none';return;}
        if(unfoldTo()==='card'){d.act='unfold';return;}
        setSheet('open',false);}
      pn.classList.add('dragging');}
    if(d.act)return;
    const H=pn.parentElement.clientHeight||innerHeight,top=Math.min(H*0.76,H-100);
    pn.style.height=Math.max(80,Math.min(top,d.h0+d.y0-e.clientY))+'px';
    const dt=e.timeStamp-d.t;if(dt>0){d.v=(d.y-e.clientY)/dt;d.y=e.clientY;d.t=e.timeStamp;}};
  const end=e=>{const d=grabDrag;if(!d||e.pointerId!==d.id)return;grabDrag=null;
    if(!d.on)return;
    // The click that follows a drag on the bar is not a tap.
    setTimeout(()=>{grabMoved=false;},250);
    if(d.act){if(e.type==='pointercancel')return;if(d.act==='fold')setSheet('min');else if(d.act==='unfold')unfold();return;}
    const H=pn.parentElement.clientHeight||innerHeight,h=pn.offsetHeight,half=H*0.52,hi=Math.min(H*0.76,H-100);
    // A quick flick moves one step; otherwise snap to the nearest height, or fold away well below half.
    let to=d.v>0.5?(h>half?'tall':'half'):d.v<-0.5?(h<half?'down':'half'):h<half*0.7?'down':Math.abs(h-half)<Math.abs(h-hi)?'half':'tall';
    if(e.type==='pointercancel')to=tall?'tall':'half';
    pn.style.height=`${h}px`;void pn.offsetHeight;pn.classList.remove('dragging');
    if(to==='down')setSheet('min');else{setSheet('open');setTall(to==='tall');}
    pn.style.height='';};
  for(const el of [$('#sheetGrab'),pn.querySelector('.p-head')]){
    el.addEventListener('pointerdown',start);el.addEventListener('pointermove',move);
    el.addEventListener('pointerup',end);el.addEventListener('pointercancel',end);}}
syncGrab();
function section(btn,box,key,openByDefault=true){
  const set=(open,save=true)=>{box.classList.toggle('closed',!open);btn.setAttribute('aria-expanded',String(open));if(save)store.set(key,open?'open':'closed');};
  btn.addEventListener('click',()=>set(box.classList.contains('closed')));
  const saved=store.get(key);set(saved?saved==='open':openByDefault,false);
}
if(store.get('list')==='closed')setSheet('min',false);

/* light / dark map */
const MOON='M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z',SUN='M12 4V2M12 22v-2M4.9 4.9 3.5 3.5M20.5 20.5l-1.4-1.4M4 12H2M22 12h-2M4.9 19.1l-1.4 1.4M20.5 3.5l-1.4 1.4M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z';
const isDark=()=>{const t=document.documentElement.dataset.theme;return t?t==='dark':matchMedia('(prefers-color-scheme: dark)').matches;};
function themeIcon(){const d=isDark();$('#themeIcon').setAttribute('d',d?SUN:MOON);$('#theme').setAttribute('aria-label',d?'Switch to light map':'Switch to dark map');$('#theme .zl').textContent=d?'Light':'Dark';navButtons();}
/* In the Android app, keep the phone's own buttons readable: on phones they sit on the panel, and on the map
   when it is wide or while marking up. */
/* Very large text: the words under the map buttons no longer fit, so the buttons go back to pictures with spoken names. */
{const fit=el('span','zl','Satellite');fit.id='zlFit';fit.setAttribute('aria-hidden','true');$('#zoom').append(fit);
  new ResizeObserver(()=>$('#zoom').classList.toggle('nowords',fit.offsetWidth>56)).observe(fit);}
function navButtons(){const onMap=wide()||document.body.classList.contains('editing');native.navButtons(isDark()||(onMap&&satellite));}
matchMedia('(max-width:760px)').addEventListener('change',navButtons);
const savedTheme=store.get('theme');if(savedTheme==='light'||savedTheme==='dark')document.documentElement.dataset.theme=savedTheme;
themeIcon();
$('#theme').addEventListener('click',()=>{const next=isDark()?'light':'dark';document.documentElement.dataset.theme=next;store.set('theme',next);themeIcon();});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',themeIcon);

/* ice growth forecast (Stefan's rule: h = sqrt(h0^2 + a^2 * freezing degree-days)) */
const PRESETS={cold:[4,-2,-8,-5,2,6,9],normal:[16,12,10,14,18,15,11],warm:[28,31,34,36,33,29,26]};
const ALPHA=[0.80,0.60,0.40];   // in per sqrt(F-day): bare windy ice, some snow, deep snow (Ashton's typical lake values)
let fcLakeRef=null,fcSnow=1,fcTemps=PRESETS.normal.slice();
const dayNames=()=>{const out=[],d=new Date();for(let i=1;i<=7;i++){const x=new Date(d);x.setDate(d.getDate()+i);out.push(x.toLocaleDateString(undefined,{weekday:'short'}));}return out;};
function buildDays(){const g=$('#fcDays');g.replaceChildren();dayNames().forEach((n,i)=>{const lab=el('label',null,n);const inp=document.createElement('input');
  inp.type='number';inp.id='fcT'+i;inp.value=fcTemps[i];inp.step='1';inp.min='-40';inp.max='60';inp.setAttribute('aria-label',n+' average temperature °F');
  inp.addEventListener('input',()=>{fcTemps[i]=parseFloat(inp.value);markPreset(null);runForecast();});lab.append(inp);g.append(lab);});}
function markPreset(p){document.querySelectorAll('#fcPreset button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.p===p)));}
function step(h,T,a){if(isNaN(T))return h;if(T<32){const fdd=32-T;return Math.sqrt(h*h+a*a*fdd);}return Math.max(0,h-0.06*(T-32));}
function series(h0,a){const out=[h0];let h=h0;for(const T of fcTemps){h=step(h,T,a);out.push(h);}return out;}
const inch=v=>fmt(v)+(fmt(v)==='1'?' inch':' inches');
function runForecast(){
  const blank=!Number.isFinite(parseFloat($('#fcStart').value));$('#fcChart').toggleAttribute('hidden',blank);
  if(blank){$('#fcEnd').textContent='—';$('#fcEnd').classList.remove('icev');$('#fcEndTxt').replaceChildren(el('span',null,'Enter today’s ice to see the estimate.'));return;}
  const h0=Math.min(60,Math.max(0,parseFloat($('#fcStart').value)||0)),a=ALPHA[fcSnow];
  const mid=series(h0,a),lo=series(h0,Math.max(0.2,a-0.15)),hi=series(h0,a+0.15);
  const end=mid[7];$('#fcEnd').textContent=fmt(end)+' in';$('#fcEnd').classList.add('icev');$('#fcEnd').style.setProperty('--sw',iceCSS(end));
  const diff=end-h0;$('#fcEndTxt').replaceChildren();
  $('#fcEndTxt').append(el('span',diff<-0.05?'melt':null,diff>=0.05?`About ${inch(diff)} thicker in 7 days`:diff<=-0.05?`About ${inch(-diff)} thinner in 7 days`:'Little change in 7 days'),
    el('span',null,`Likely range ${fmt(lo[7])} to ${inch(hi[7])}`));
  // chart
  const svg=$('#fcChart'),Wc=340,Hc=150,L=30,Rt=14,T=10,B=24;
  const all=[...lo,...hi],ymin=Math.max(0,Math.floor((Math.min(...all)-1)/2)*2),ymax=ymin+Math.max(1,Math.ceil((Math.max(...all)+1-ymin)/4))*4;   // four even steps in whole inches
  const X=i=>L+i*(Wc-L-Rt)/7,Y=v=>T+(Hc-T-B)*(1-(v-ymin)/(ymax-ymin));
  const NS='http://www.w3.org/2000/svg',mk=(t,at)=>{const e=document.createElementNS(NS,t);for(const k in at)e.setAttribute(k,at[k]);return e;};
  svg.replaceChildren();
  const ticks=4;for(let k=0;k<=ticks;k++){const v=ymin+(ymax-ymin)*k/ticks,y=Y(v);
    svg.append(mk('line',{x1:L,x2:Wc-Rt,y1:y,y2:y,stroke:css('--rule'),'stroke-width':1}));
    const t=mk('text',{x:L-6,y:y+4,'text-anchor':'end'});t.textContent=fmt(v);svg.append(t);}
  const names=['Now',...dayNames()];names.forEach((n,i)=>{const t=mk('text',{x:X(i),y:Hc-6,'text-anchor':'middle'});t.textContent=n;svg.append(t);});
  const band='M'+hi.map((v,i)=>X(i)+','+Y(v)).join('L')+'L'+lo.map((v,i)=>X(7-i)+','+Y(lo[7-i])).join('L')+'Z';
  svg.append(mk('path',{d:band,fill:css('--accent'),'fill-opacity':0.14}));
  svg.append(mk('path',{d:'M'+mid.map((v,i)=>X(i)+','+Y(v)).join('L'),fill:'none',stroke:css('--accent'),'stroke-width':2.5,'stroke-linejoin':'round'}));
  mid.forEach((v,i)=>svg.append(mk('circle',{cx:X(i),cy:Y(v),r:i===7?4.5:2.5,fill:iceCSS(v),stroke:css('--panel-solid'),'stroke-width':1.5})));
}
/* National Weather Service forecast (free, no key): average of each day's high and night's low, next 7 days. */
const nwsCache=new Map();
async function nwsTemps(lon,lat){
  const k=lat.toFixed(2)+','+lon.toFixed(2);if(nwsCache.has(k))return nwsCache.get(k);
  const p=(async()=>{
    const pt=await fetch(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`,{headers:{Accept:'application/geo+json'}}).then(r=>{if(!r.ok)throw 0;return r.json();});
    const fc=await fetch(pt.properties.forecast,{headers:{Accept:'application/geo+json'}}).then(r=>{if(!r.ok)throw 0;return r.json();});
    const byDay=new Map();
    for(const per of fc.properties.periods){
      const t=per.temperatureUnit==='C'?per.temperature*9/5+32:per.temperature;
      // a night period belongs to the day it starts on
      const d=per.startTime.slice(0,10);(byDay.get(d)||byDay.set(d,[]).get(d)).push(t);}
    const out=[],d=new Date();
    for(let i=1;i<=7;i++){const x=new Date(d);x.setDate(d.getDate()+i);
      const key=x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0');
      const ts=byDay.get(key);out.push(ts?Math.round(ts.reduce((a,b)=>a+b,0)/ts.length):null);}
    return out;})();
  nwsCache.set(k,p);p.catch(()=>nwsCache.delete(k));return p;
}
let nwsNow=null;
async function loadNws(l){
  const b=$('#fcPreset button[data-p="nws"]');b.hidden=false;b.disabled=true;b.textContent='Loading…';nwsNow=null;
  try{if(!l.center)await loadGeom(l);const [lon,lat]=l.center;const t=await nwsTemps(lon,lat);
    if(fcLakeRef!==l)return;
    if(t.every(v=>v==null))throw 0;
    nwsNow=t.map((v,i)=>v??fcTemps[i]);b.disabled=false;b.textContent='Forecast';
    fcTemps=nwsNow.slice();markPreset('nws');buildDays();runForecast();
    $('#fcSrc').textContent='Temperatures: National Weather Service forecast for this lake. Change any day to try your own.';
  }catch(e){b.hidden=true;$('#fcSrc').textContent='The weather forecast did not load, so these are typical early-winter temperatures.';}
}
function openForecast(l){
  fcLakeRef=l;$('#fcLake').textContent=label(l)+(l.county?' · '+l.county+' County':'');
  // Only a recent report can stand in for today's ice. Otherwise the box waits for a measurement.
  const age=l.avg==null?Infinity:trueAge(l),fresh30=age<=720;
  $('#fcStart').value=fresh30?fmt(varies(l)?l.min:l.avg):'';$('#fcStart').placeholder='?';
  $('#fcLake').textContent+=!fresh30?'. No recent report here, so enter the ice you measured.'
    :(varies(l)?`. Reports here run from ${rangeIn(l.min,l.max)}, so this starts at the thinnest.`:'. This starts at the lake’s average.')
      +(age>96?` The newest report is ${Math.floor(age/24)} days old, so check today’s ice.`:'');
  fcTemps=PRESETS.normal.slice();markPreset('normal');buildDays();runForecast();$('#fc').hidden=false;focusTitle('#fcTitle');
  loadNws(l);tips.show('calc',tipHost('calc'));
  if(!wide())collapse(true,false);
}
function closeForecast(){$('#fc').hidden=true;tips.left('calc');unfoldAfterTool();giveBack();}
$('#fcClose').addEventListener('click',closeForecast);
/* Side sheets and the pin popup: move the keyboard to their title when they open, and back to where it was when they
   close. The number box isn't focused on its own, because that throws the phone's keyboard over half the sheet. */
let cameFrom=null;
function focusTitle(s){const a=document.activeElement;if(a&&a!==document.body)cameFrom={el:a,lake:a.closest?.('.row')?.dataset.id};
  const t=$(s);t.tabIndex=-1;t.focus({preventScroll:true});}
function giveBack(){const c=cameFrom;cameFrom=null;if(!c)return;if(c.el.isConnected&&c.el.offsetParent)c.el.focus({preventScroll:true});else if(c.lake)focusRow(c.lake);}
/* The phone's Back button (and the browser's) closes what's open, one thing at a time, the way people expect:
   a box, the markup tools, a sheet, a pin, then a lake's card. Returns false when only the map and list are left. */
const topDialog=()=>{const ds=[...document.querySelectorAll('dialog[open]')];
  return ds.find(d=>{const r=d.getBoundingClientRect();return d.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})||ds.pop();};
const somethingOpen=()=>!!(document.querySelector('dialog[open]:not(#safetyDlg)')||editor.active()||adding||!$('#fc').hidden||!$('#rp').hidden||popFor||selected);
function goBack(){
  const d=topDialog();
  if(d){if(d.id==='safetyDlg')return false;if(d.dispatchEvent(new Event('cancel',{cancelable:true})))d.close();return true;}
  if(editor.active()){editor.tryClose();return true;}
  if(adding){setAdding(false);return true;}
  if(!$('#fc').hidden)closeForecast();else if(!$('#rp').hidden)closeReport();else if(popFor){hidePop();unfoldAfterPin();giveBack();}
  else if(selected)$('#backBtn').click();
  else return false;
  return true;
}
if(native.isNative)native.onBack(goBack);
else{
  // On the web, one extra history step stands in for "something is open", so Back closes it instead of leaving the site.
  let held=false;
  const hold=()=>{if(!held&&somethingOpen()){held=true;history.pushState({ib:'open'},'');}};
  for(const t of ['click','keyup'])document.addEventListener(t,()=>setTimeout(hold,350));
  window.addEventListener('popstate',()=>{if(!held)return;held=false;if(goBack())hold();else history.back();});
}
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape'||e.defaultPrevented||document.querySelector('dialog[open]')||document.body.classList.contains('editing'))return;
  if(!$('#fc').hidden)closeForecast();else if(!$('#rp').hidden)closeReport();else if(popFor){hidePop();unfoldAfterPin();giveBack();}
});
$('#fcStart').addEventListener('input',runForecast);
document.querySelectorAll('#fcSnow button').forEach(b=>b.addEventListener('click',()=>{fcSnow=+b.dataset.v;
  document.querySelectorAll('#fcSnow button').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));runForecast();}));
document.querySelectorAll('#fcPreset button').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.p==='nws'&&!nwsNow)return;fcTemps=(b.dataset.p==='nws'?nwsNow:PRESETS[b.dataset.p]).slice();markPreset(b.dataset.p);buildDays();runForecast();}));

/* ---------- map interaction ---------- */
const pop=$('#pop');let popFor=null;
let popH=0,popTop=16;
if(window.ResizeObserver)new ResizeObserver(()=>{popH=pop.offsetHeight;popTop=Math.max(8,$('#zoom').offsetTop,parseFloat(getComputedStyle(pop).scrollMarginTop)+6||0);if(popFor)placePop();}).observe(pop);
// Over its pin, but never past the top of the screen: on a sideways phone it slides down over the pin instead.
function placePop(){const s=map.project([popFor.lon,popFor.lat]);pop.style.left=s.x+'px';pop.style.top=(s.y>0&&s.y<H?Math.max(s.y,Math.min(popH+14+popTop,H+6)):s.y)+'px';}
function showPop(r,focus=true){popFor=r;pop.replaceChildren();
  pop.setAttribute('role','group');pop.setAttribute('aria-label',`Ice report: ${fmt(r.inches)} inches on ${label(lakeInfo(r.lake))}`);
  const x=el('button','x','×');x.setAttribute('aria-label','Close');x.onclick=()=>{hidePop();unfoldAfterPin();giveBack();};
  const v=el('div','v icev',fmt(r.inches)+' in');v.style.setProperty('--sw',iceCSS(r.inches));
  const iceTxt={clear:'Clear ice',white:'White / snow ice',mixed:'Clear under white'}[r.ice]||'Ice type not given';
  const snowTxt=r.snow==null?'snow not given':r.snow?fmt(r.snow)+' in snow on top':'no snow';
  const l=el('div','l',`${label(lakeInfo(r.lake))}\n${iceTxt} · ${snowTxt}`);l.style.whiteSpace='pre-line';
  v.append(el('small',null,ago(r.ageH)));
  pop.append(x,v,l,el('div','l',`By ${r.by||'an IceBuddy user'}`+(r.edited?' · edited':'')));if(r.note)pop.append(el('p','pnote',`“${r.note}”`));
  const t=trustOf(r),mine=user&&r.user===user.id;
  const badge={confirmed:`✓ Confirmed by ${r.c} ${r.c===1?'person':'people'}`,
    flagged:r.flag==='outlier'?'Unconfirmed: far from other recent reports here':'Unconfirmed: one of many reports posted quickly. If you know this is a real survey (a guide or resort, say), vouch for it.',
    disputed:`${r.d} ${r.d===1?'person says':'people say'} this doesn’t match`,
    hidden:r.mod?(mine?'Hidden while we review reports about it. Only you can see it.':'Hidden from everyone while it’s reviewed. You see it because you’re an admin.'):'Hidden: several people said this doesn’t match'}[t];
  if(badge){const b=el('div','trust '+t,badge);if(t!=='confirmed'&&t!=='hidden')b.title='Counts for less in the lake average until someone confirms it.';pop.append(b);}
  if(!mine){const row=el('div','votes');
    const batch=t==='flagged'&&r.flag==='burst';
    for(const [kind,txt] of batch?[['confirm','Vouch for this batch'],['dispute','Looks fake']]:[['confirm','I saw this too'],['dispute','Doesn’t match']]){
      const b=el('button','btn sm',txt);b.setAttribute('aria-pressed',String(myVotes.get(r.id)===kind));
      b.onclick=()=>needUser('Sign in to confirm reports',()=>vote(r,kind,batch));row.append(b);}
    pop.append(row);}
  if(r.photo){const url=supabase.storage.from('photos').getPublicUrl(r.photo).data.publicUrl;
    const a=el('a','pphoto');a.href=url;a.target='_blank';a.rel='noopener';const im=new Image();im.src=url;im.alt='Photo of the ice with this report';im.onerror=()=>{a.replaceWith(el('p','nophoto','The photo didn’t load.'));};a.append(im);pop.append(a);}
  if(r.video){const ok=checkVideo(r.video);if(ok.url){const site=ok.site;
    const a=el('a','btn sm pvideo');a.href=ok.url;a.target='_blank';a.rel='noopener noreferrer nofollow ugc';
    a.innerHTML='<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
    a.append(document.createTextNode('Watch video'));a.setAttribute('aria-label',`Watch the video with this report on ${site} (opens in a new tab)`);
    pop.append(a);}}
  // Open water or thin ice someone marked close by matters as much as this one number.
  const near=el('p','warn nearhaz');near.hidden=true;v.after(near);nearHazard(r,near);
  pop.append(el('p','warn','Posted by people, not checked by IceBuddy. Ice changes fast. Check it yourself.'));
  const pa=el('div','popacts');
  const sh=el('button','btn','Share');sh.setAttribute('aria-label','Share this report');sh.type='button';sh.onclick=()=>shareReport(r);pa.append(sh);
  if(user&&r.user===user.id){const e=el('button','btn','Edit');e.type='button';e.setAttribute('aria-label','Edit my report');e.onclick=()=>openEdit(r);
    const d=el('button','btn','Delete');d.type='button';d.setAttribute('aria-label','Delete my report');d.onclick=()=>{if(sure(d,'Tap again to delete'))deleteReading(r);};pa.append(e,d);}
  else{const f=el('button','btn flaglink','Flag a problem');f.type='button';f.onclick=()=>openFlag('reading',r.id,r.by?r.user:null);pa.append(f);}
  pop.append(pa);
  if(isAdmin&&!(user&&r.user===user.id))adminRemoveReading(r);
  pop.hidden=false;placePop();if(focus)focusTitle('#pop');if(!mine)tips.show('pin');}
async function nearHazard(r,p){
  const l=lakeInfo(r.lake);if(!l.bbox)await loadGeom(l).catch(()=>{});if(!l.bbox)return;
  const hs=(await markup.hazardsOn(l.id,l.bbox)).map(m=>{const [lon,lat]=markup.hazardSpot(m);return [distM(r,{lon,lat})/1609.34,m];}).sort((a,b)=>a[0]-b[0]);
  if(!hs.length||hs[0][0]>3||popFor!==r)return;
  const mi=hs[0][0];p.textContent=`${hs[0][1].name||'A hazard'} marked ${mi<0.15?'right by here':`about ${mi<0.95?mi.toFixed(1)+' mile':Math.round(mi)===1?'1 mile':Math.round(mi)+' miles'} away`}.`;p.hidden=false;
}
/* For anything that can't be undone: the first tap asks, the second does it. */
function sure(b,ask){if(b.dataset.sure==='1')return true;const was=b.textContent,lab=b.getAttribute('aria-label');
  b.dataset.sure='1';b.textContent=ask;b.removeAttribute('aria-label');say(ask);
  setTimeout(()=>{if(b.isConnected&&!b.disabled){delete b.dataset.sure;b.textContent=was;if(lab)b.setAttribute('aria-label',lab);}},5000);return false;}
/* Admins can remove anyone's report: a reason, then tap twice. The server keeps a copy and the reason. */
function adminRemoveReading(r){
  const link=el('button','link mkadmin','Admin: remove this report…');link.type='button';
  link.onclick=()=>{link.remove();
    const f=el('form','mkadminf');
    const why=el('input');why.placeholder='Reason (kept in the log)';why.maxLength=200;why.setAttribute('aria-label','Reason for removing');
    const go=el('button','btn sm dangerbtn','Remove for everyone');go.type='submit';go.disabled=true;
    why.oninput=()=>{go.disabled=why.value.trim().length<3;};
    f.append(el('p','sub',`This deletes ${r.by||'this user'}’s report${r.photo?' and its photo':''} for everyone.`),why,go);
    f.onsubmit=async ev=>{ev.preventDefault();
      if(go.dataset.sure!=='1'){go.dataset.sure='1';go.textContent='Tap again to remove';return;}
      go.disabled=true;
      const {data,error}=await supabase.rpc('admin_remove_reading',{rid:r.id,reason:why.value.trim()});
      if(error){toast('Couldn’t remove it: '+error.message);go.disabled=false;return;}
      if(data)supabase.storage.from('photos').remove([data]);
      hidePop();await refresh();toast('Removed. A copy and your reason are kept in the log.');};
    pop.append(f);why.focus();};
  pop.append(link);
}
function hidePop(){popFor=null;pop.hidden=true;tips.left('pin');}

/* ---------- sharing ---------- */
const APP_TEXT='Free ice-thickness reports for Minnesota lakes. See what people measured and add your own.';
function shareApp(){openShare({url:shareLink(),title:'IceBuddy',text:APP_TEXT,heading:'Share IceBuddy',
  lead:'Send IceBuddy to a friend, post it to your fishing group, or let someone scan the code.'});}
// What a friend must not miss when they only read the message: thin reports and hazards someone marked.
async function cautions(l,range=true){
  const hs=l.bbox?await Promise.race([markup.hazardsOn(l.id,l.bbox),new Promise(r=>setTimeout(r,1500,[]))]):[];
  const names=[...new Set(hs.map(h=>(h.name||'a hazard').toLowerCase()))].slice(0,2);
  return (range&&varies(l)?`Reports on the lake run from ${rangeIn(l.min,l.max)}. `:'')+(names.length?`Marked on the lake: ${names.join(' and ')}. `:'');
}
async function shareLake(l){const name=label(l),care=l.avg!=null?await cautions(l,false):'';
  const text=l.avg!=null?`${name}: ${varies(l)?rangeIn(l.min,l.max):`about ${fmt(l.avg)} in`} of ice from ${l.n} ${l.n===1?'report':'reports'} on IceBuddy. ${care}Ice is never guaranteed safe.`
    :`Ice reports for ${name} on IceBuddy.`;
  openShare({url:shareLink(l.id),title:name+' ice on IceBuddy',text,heading:'Share '+name,signName:name,
    lead:'The link opens IceBuddy right on this lake, with the latest reports.'});}
async function shareReport(r){const name=label(lakeInfo(r.lake)),care=await cautions(lakeInfo(r.lake)),when=new Date(refT()-r.ageH*3.6e6);
  const day=when.toLocaleDateString(undefined,{month:'short',day:'numeric'});
  openShare({url:shareLink(r.lake,r.id),title:name+' ice report on IceBuddy',
    text:`${fmt(r.inches)} in of ice reported on ${name} (${day}) on IceBuddy. ${care}Ice is never guaranteed safe.`,
    heading:'Share this report',signName:name,lead:`The link opens ${name} on this ${fmt(r.inches)} in report.`});}
/* Private markup to friends: one link per lake (see supabase/migrations/20261213_markup_friend_links.sql). */
async function sendPrivate(lakeId){
  const name=label(lakeInfo(lakeId));
  let {data,error}=await supabase.from('markup_shares').select('token').eq('lake_id',lakeId).maybeSingle();
  if(!error&&!data)({data,error}=await supabase.from('markup_shares').insert({lake_id:lakeId}).select('token').single());
  if(error||!data){toast('Couldn’t make a link right now'+(error?': '+error.message:'.'),4500);return;}
  openShare({url:shareLink(lakeId)+'&mk='+data.token,title:'My markup on '+name,
    text:`My private ice roads and markup on ${name}, on IceBuddy. Ice is never guaranteed safe.`,heading:'Send to friends',noSign:true,
    lead:`Anyone with this link can see all your private markup on ${name}, including changes you make later. Only send it to people you trust. To turn the link off, open one of your private items and tap Stop sharing.`});
}
$('#shareApp').addEventListener('click',shareApp);
initShare(toast);
let adding=false;
/* Longer messages stay up longer. They're read out through #live, which is always on the page: a screen reader can miss
   a message box that appears together with its text. */
function toast(msg,ms=3200){const t=$('#toast');if(!msg){clearTimeout(toast.t);t.hidden=true;return;}t.textContent=msg;t.hidden=false;
  // A popover sits on top of an open dialog too. Reopening it moves it above one that opened since.
  if(t.showPopover)try{t.hidePopover();t.showPopover();}catch(e){}
  clearTimeout(toast.t);toast.t=setTimeout(()=>t.hidden=true,Math.max(ms,msg.length*60));say(msg);}
function say(msg){const l=$('#live');l.textContent='';setTimeout(()=>{l.textContent=msg;},60);}

/* Messages IceBuddy's database writes for people (hourly limits, the 3-day vote rule) read fine on their own,
   so show them without a "Could not save" lead-in. Anything else keeps the lead-in. */
const ownMsg=e=>!!e?.message&&(e.code==='P0001'||(e.code==='23514'&&!/violates/i.test(e.message)));
const errText=(e,lead)=>ownMsg(e)?e.message:lead+e.message;
/* ---------- dialogs ---------- */
document.querySelectorAll('dialog [data-close]').forEach(b=>b.addEventListener('click',()=>b.closest('dialog').close()));
resort.init(supabase,{needUser,toast,onOfficialChange:()=>markup.reload()});

/* ---------- sign-in, public name ---------- */
let user=null,profile=null,afterSignIn=null;
function renderAuth(){
  const signed=!!user,nm=profile?.display_name||user?.email||'';
  $('#authBtn').textContent=signed?nm.slice(0,1).toUpperCase():'Sign in';
  $('#authBtn').classList.toggle('avatar',signed);
  $('#authBtn').setAttribute('aria-label',signed?'Your account':'Sign in');
}
function openAuth(why){
  const d=$('#authDlg');
  $('#authOut').hidden=!!user;$('#authIn').hidden=!user;
  $('#authTitle').textContent=why||'Sign in to IceBuddy';d.setAttribute('aria-labelledby',user?'acctTitle':'authTitle');
  if(user){$('#authWho').textContent=user.email;$('#acctName').value=profile?.display_name||'';renderAlertList();resort.renderStatus();renderRole();}
  if(!d.open){$('#authMsg').textContent='';if(!user&&!authEmailSent)authStep(false);}
  if(!d.open)d.showModal();
  if(!user&&$('#codeForm').hidden)setTimeout(()=>$('#authEmail').focus(),50);
}
/* Run fn now if signed in, otherwise ask to sign in and run it right after. */
function needUser(why,fn){if(user)return fn();afterSignIn=fn;openAuth(why);}
$('#authBtn').addEventListener('click',()=>openAuth());
$('#authClose').addEventListener('click',()=>$('#authDlg').close());
/* Sign in with a code typed into the app. The email also has a link, but on phones the link often opens
   in a different browser than the app (it can't finish signing in there), so the code is the main path. */
let authEmailSent='';
function authStep(code){
  $('#authForm').hidden=code;$('#codeForm').hidden=!code;$('#authBack').hidden=!code;
  $('#authLead').textContent=code?`We sent a code to ${authEmailSent}. Type it below.`:'We\'ll email you a sign-in code. No password needed.';
  if(code){$('#authCode').value='';setTimeout(()=>$('#authCode').focus(),50);}
}
function authErr(error){
  const m=(error.message||'').toLowerCase();
  if(error.status===429||m.includes('rate limit'))return 'Too many sign-in emails have gone out in the last hour. Please try again a bit later.';
  if(m.includes('expired')||m.includes('invalid')||m.includes('token'))return 'That code didn’t work. Check it, or send a new one.';
  return 'That did not work: '+error.message;
}
$('#authForm').addEventListener('submit',async e=>{
  e.preventDefault();const email=$('#authEmail').value.trim();if(!email)return;
  $('#authSend').disabled=true;$('#authMsg').textContent='Sending…';
  const {error}=await supabase.auth.signInWithOtp({email,options:{emailRedirectTo:native.isNative?native.SITE:location.origin+import.meta.env.BASE_URL}});
  $('#authSend').disabled=false;
  if(error){$('#authMsg').textContent=authErr(error);return;}
  authEmailSent=email;$('#authMsg').textContent='It can take a minute. Check spam if you don’t see it.';authStep(true);
});
$('#codeForm').addEventListener('submit',async e=>{
  e.preventDefault();const token=$('#authCode').value.replace(/\D/g,'');if(token.length<6)return;
  $('#codeBtn').disabled=true;$('#authMsg').textContent='Signing in…';
  const {error}=await supabase.auth.verifyOtp({email:authEmailSent,token,type:'email'});
  $('#codeBtn').disabled=false;
  $('#authMsg').textContent=error?authErr(error):'';
});
/* "Continue with Google" shows only once the Google provider is switched on in Supabase. */
fetch(import.meta.env.VITE_SUPABASE_URL+'/auth/v1/settings',{headers:{apikey:import.meta.env.VITE_SUPABASE_KEY}})
  .then(r=>r.ok?r.json():null).then(j=>{if(j?.external?.google&&!native.isNative){$('#googleBtn').hidden=false;$('#googleOr').hidden=false;}}).catch(()=>{});
$('#googleBtn').addEventListener('click',async()=>{
  $('#authMsg').textContent='Opening Google…';
  const {error}=await supabase.auth.signInWithOAuth({provider:'google',options:{redirectTo:location.origin+import.meta.env.BASE_URL+location.search}});
  if(error)$('#authMsg').textContent='Google sign-in isn’t available right now. Use the email code instead.';
});
$('#authBack').addEventListener('click',()=>{$('#authMsg').textContent='';authStep(false);$('#authEmail').focus();});
$('#signOut').addEventListener('click',async()=>{await supabase.auth.signOut();$('#authDlg').close();toast('Signed out.');});
const NAME_OK=/^[A-Za-z0-9 ._'-]{2,40}$/;
async function saveName(name,msgEl){
  name=name.trim().replace(/\s+/g,' ');
  if(name&&!NAME_OK.test(name)){msgEl&&(msgEl.textContent='Use 2 to 40 letters, numbers, spaces, or . _ \' -');return false;}
  const {error}=await supabase.from('profiles').upsert({id:user.id,display_name:name||null,asked_name:true});
  if(error){msgEl&&(msgEl.textContent='Could not save: '+error.message);return false;}
  profile={...(profile||{}),display_name:name||null,asked_name:true};renderAuth();await refresh();return true;
}
async function accountAction(action){
  const {data:{session}}=await supabase.auth.getSession();
  const r=await fetch(import.meta.env.VITE_SUPABASE_URL+'/functions/v1/account',{method:'POST',
    headers:{apikey:import.meta.env.VITE_SUPABASE_KEY,Authorization:'Bearer '+session?.access_token,'Content-Type':'application/json'},body:JSON.stringify({action})});
  const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Something went wrong ('+r.status+').');return j;
}
$('#acctTestPush').addEventListener('click',async()=>{const m=$('#acctMsg'),b=$('#acctTestPush');b.disabled=true;m.textContent='Sending…';
  try{let j=await accountAction('test_push');
    if(!j.phones){m.textContent='Turning on notifications for this phone…';await ensurePush();j=await accountAction('test_push');}
    m.textContent=j.sent?`Sent to ${j.sent} phone${j.sent>1?'s':''}. It should pop up in a few seconds.`:'This phone isn’t set up for notifications yet. Save an alert on this phone first.';}
  catch(e){m.textContent=e.message;}finally{b.disabled=false;}});
$('#delConfirm').addEventListener('input',e=>{$('#delBtn').disabled=e.target.value.trim().toUpperCase()!=='DELETE';});
$('#delBtn').addEventListener('click',async()=>{const b=$('#delBtn');b.disabled=true;b.textContent='Deleting…';
  try{await accountAction('delete');await supabase.auth.signOut().catch(()=>{});$('#authDlg').close();$('#delConfirm').value='';
    await refresh();toast('Your account and reports were deleted.',5000);}
  catch(e){$('#acctMsg').textContent=e.message;b.disabled=false;}finally{b.textContent='Delete my account';}});
$('#acctNameSave').addEventListener('click',async()=>{if(await saveName($('#acctName').value,$('#acctMsg')))toast('Name saved.');});
$('#nameSave').addEventListener('click',async()=>{if(await saveName($('#nameInput').value,$('#nameMsg')))$('#nameDlg').close();});
$('#nameSkip').addEventListener('click',async()=>{await saveName('',null);$('#nameDlg').close();});
// After picking a name, whatever they were doing carries on.
$('#nameDlg').addEventListener('close',()=>{const f=afterSignIn;afterSignIn=null;f&&f();});

/* ---------- quick tips: a few tips for each part of the app, the first time it opens (src/tips.js) ---------- */
tips.init(()=>user?.id||null);
// The part that's open now, newest first, for the Tips link.
const tipHost=p=>p==='alerts'?$('#alertDlg'):wide()?null:p==='report'?$('#rp'):p==='calc'?$('#fc'):null;
function tipPage(){if($('#alertDlg').open)return 'alerts';if(document.body.classList.contains('editing'))return 'markup';
  if(!$('#rp').hidden)return 'report';if(!$('#fc').hidden)return 'calc';if(!$('#pop').hidden)return 'pin';return selected?'lake':'map';}
$('#acctTips').addEventListener('click',()=>{tips.reset();$('#authDlg').close();toast('Tips will show again as you open each part of IceBuddy.',4500);{const p=tipPage();tips.show(p,tipHost(p));}});
$('#tipsLink').addEventListener('click',e=>{e.preventDefault();const p=tipPage();tips.replay(p,tipHost(p));});
$('#alertDlg').addEventListener('close',()=>tips.left('alerts'));
async function loadProfile(){
  if(!user){profile=null;return;}
  const {data}=await supabase.from('profiles').select('display_name,asked_name').eq('id',user.id).maybeSingle();
  profile=data||{display_name:null,asked_name:false};
}
supabase.auth.onAuthStateChange((ev,session)=>{
  // Without signal an expired sign-in can't refresh, but it isn't a sign-out: stay signed in so a report can still be written.
  if(!session&&user&&!navigator.onLine&&ev!=='SIGNED_OUT')return;
  const was=user?.id;user=session?.user??null;
  setTimeout(async()=>{   // never await Supabase inside this callback
    if(user&&user.id!==was){await loadProfile();await loadVotes();await loadAdmin();renderAuth();
      if($('#authDlg').open)$('#authDlg').close();
      if(!profile.asked_name){$('#nameMsg').textContent='';$('#nameDlg').showModal();return;}
      const f=afterSignIn;afterSignIn=null;f&&f();}
    if(!user){profile=null;myVotes=new Map();isAdmin=false;renderAuth();}
    if(popFor)showPop(popFor,false);
    sendQueued();
  },0);
});

/* ---------- location (asks every time until it's allowed) ---------- */
function locSteps(){
  const ua=navigator.userAgent,ios=/iPhone|iPad|iPod/.test(ua),android=/Android/.test(ua);
  // In the phone apps there is no address bar, so point at the app's own switch.
  if(native.isNative&&ios)return ['Open the <b>Settings</b> app and find <b>IceBuddy</b> in the app list.','Tap <b>Location</b> and choose <b>While Using the App</b>.',
    'If Location isn’t listed, check <b>Privacy &amp; Security → Location Services</b> is on. Then come back and tap <b>Try again</b>.'];
  if(native.isNative)return ['Open your phone’s <b>Settings</b>, then <b>Location</b>, and make sure it is on.',
    'Under <b>Apps → IceBuddy → Permissions → Location</b>, choose <b>Allow only while using the app</b>.','Come back here and tap <b>Try again</b>.'];
  if(ios)return ['Open the <b>Settings</b> app, then <b>Privacy &amp; Security → Location Services</b>. Make sure it is on.',
    'Scroll to <b>Safari Websites</b> and choose <b>While Using the App</b>.',
    'Back in IceBuddy, tap <b>aA</b> in the address bar → <b>Website Settings → Location → Allow</b>, then <b>Try again</b>.'];
  if(android)return ['Tap the <b>lock icon</b> next to the web address (or ⋮ → <b>Settings → Site settings</b>).',
    'Choose <b>Permissions → Location → Allow</b>.',
    'If it is still blocked, open phone <b>Settings → Location</b> and turn it on, then <b>Try again</b>.'];
  return ['Click the <b>lock icon</b> next to the web address.','Set <b>Location</b> to <b>Allow</b>, then <b>Try again</b>.'];
}
let locWaiter=null;
function showLocHelp(denied){
  $('#locWhy').textContent=denied?(native.isNative?'Location is off for IceBuddy, or off on this phone. Here is where to turn it on:':'Location is blocked for IceBuddy. Phones don’t let a website open their settings for you, so here is where to turn it on:')
    :'IceBuddy needs your location to show where you are and drop a report where you’re standing. It’s only used when you tap a location button.';
  $('#locSteps').innerHTML=denied?locSteps().map(t=>`<li>${t}</li>`).join(''):'';
  if(!$('#locDlg').open)$('#locDlg').showModal();
  return new Promise(res=>{locWaiter=res;});
}
$('#locRetry').addEventListener('click',()=>{$('#locDlg').close();const w=locWaiter;locWaiter=null;w&&w(true);});
$('#locDlg').addEventListener('close',()=>{const w=locWaiter;locWaiter=null;w&&w(false);});
function rawLocate(){
  return new Promise((res,rej)=>navigator.geolocation.getCurrentPosition(p=>res(p.coords),rej,{enableHighAccuracy:true,timeout:20000,maximumAge:5000}));
}
async function locate(){
  if(!navigator.geolocation)throw new Error('This device does not share its location.');
  for(;;){
    let state='prompt';try{state=(await navigator.permissions?.query({name:'geolocation'}))?.state||'prompt';}catch(e){}
    if(state==='denied'){if(!await showLocHelp(true))throw new Error('');continue;}
    try{return await rawLocate();}
    catch(e){
      if(e.code===1){if(!await showLocHelp(true))throw new Error('');continue;}
      throw new Error('Could not get a GPS fix. Step into the open and try again.');
    }
  }
}
function showMe(c){
  map.getSource('me')?.setData(fc([{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[circle(c.longitude,c.latitude,c.accuracy)]}},
    {type:'Feature',properties:{},geometry:{type:'Point',coordinates:[c.longitude,c.latitude]}}]));
}
function circle(lon,lat,m){const pts=[];for(let i=0;i<=48;i++){const a=i/48*2*Math.PI;
  pts.push([lon+m*Math.cos(a)/(111320*Math.cos(lat*Math.PI/180)),lat+m*Math.sin(a)/110540]);}return pts;}
$('#locBtn').addEventListener('click',async()=>{
  try{const c=await locate();showMe(c);map.easeTo({center:[c.longitude,c.latitude],zoom:Math.max(map.getZoom(),13),duration:900});}
  catch(e){e.message&&toast(e.message,4500);}
});

/* ---------- reporting ice ---------- */
let rpLake=null,photoBlob=null,editing=null,photoKept=false;
function openReport(l){
  needUser('Sign in to report ice',()=>{
    endEdit();setAdding(false);
    rpLake=l||(selected?lakes.get(selected):null)||null;
    $('#rpLake').textContent=rpLake?`On ${label(rpLake)}${rpLake.county?' · '+rpLake.county+' County':''}. Use your GPS spot or pick the spot on the map.`
      :'We’ll find the lake from your GPS spot or where you tap on the map.';
    $('#fc').hidden=true;$('#rp').hidden=false;focusTitle('#rpTitle');if(!wide())collapse(true,false);
    tips.show('report',tipHost('report'));
  });
}
function closeReport(){tips.left('report');$('#rp').hidden=true;setAdding(false);endEdit();thickMsg('');unfoldAfterTool();giveBack();}

/* Editing your own report: the same sheet, filled in. The spot and time stay put (they're what others confirmed);
   to move a report, delete it and post it again. The database keeps the rules: only the poster can change it,
   flags and votes can't be touched, a new thickness drops earlier "I saw this too" votes and is checked again
   against the lake, and the report shows "edited". */
function openEdit(r){
  if(!user||r.user!==user.id)return;
  setAdding(false);editing=r;
  const l=lakeInfo(r.lake);
  $('#rpTitle').textContent='Edit your report';
  $('#rpLake').textContent=`On ${label(l)}, reported ${ago(r.ageH)}. The spot stays the same. To move it, delete it and report again.`;
  $('#addVal').value=r.inches;$('#addSnow').value=r.snow==null?'':r.snow;$('#addIce').value=r.ice||'';$('#addNote').value=r.note||'';$('#addVideo').value=r.video||'';videoMsg('');syncVideo(!!r.video);
  photoBlob=null;photoKept=!!r.photo;
  if(r.photo){$('#photoPrev').src=supabase.storage.from('photos').getPublicUrl(r.photo).data.publicUrl;$('#photoPrev').hidden=false;$('#photoDel').hidden=false;$('#photoLbl').textContent='Change photo';}
  else{$('#photoPrev').hidden=true;$('#photoDel').hidden=true;$('#photoLbl').textContent='Add a photo';}
  $('#postBtns').hidden=true;$('#editBtns').hidden=false;
  hidePop();$('#fc').hidden=true;$('#rp').hidden=false;if(!wide())collapse(true,false);
  $('#addVal').focus();
}
function endEdit(){
  if(!editing)return;
  editing=null;photoKept=false;
  $('#rpTitle').textContent='Report ice';
  clearForm();
  $('#postBtns').hidden=false;$('#editBtns').hidden=true;
}
async function saveEdit(){
  const r=editing;if(!r)return;
  const f=readForm();if(!f)return;
  const b=$('#editSave');b.disabled=true;toast('Saving…',20000);
  try{
    let photo_path=photoKept?r.photo:null;
    if(photoBlob){
      photo_path=`${user.id}/${Date.now().toString(36)}${Math.random().toString(36).slice(2,8)}.jpg`;
      const {error}=await supabase.storage.from('photos').upload(photo_path,photoBlob,{contentType:'image/jpeg',cacheControl:'31536000'});
      if(error){toast('The photo did not upload: '+error.message,4500);return;}
    }
    const {data,error}=await supabase.from('readings').update({...f,photo_path}).eq('id',r.id).select('id');
    if(error||!data?.length){
      if(photoBlob)supabase.storage.from('photos').remove([photo_path]);
      toast(error?errText(error,'Could not save your changes: '):'Could not save your changes. Sign in again and try once more.',4500);return;}
    if(r.photo&&r.photo!==photo_path)supabase.storage.from('photos').remove([r.photo]);
    closeReport();await refresh();
    const nr=reports.find(x=>x.id===r.id);if(nr)showPop(nr);
    const why=nr&&nr.inches!==r.inches&&nr.flag==='outlier'?' It’s quite different from other recent reports here, so it shows as unconfirmed until someone confirms it.'
      :nr&&nr.inches!==r.inches&&r.c?' Earlier confirmations were for the old thickness, so they were cleared.':'';
    toast('Your report was updated.'+why,why?7000:3500);
  }finally{b.disabled=false;}
}
$('#editSave').addEventListener('click',saveEdit);
$('#editCancel').addEventListener('click',closeReport);
$('#reportBtn').addEventListener('click',()=>openReport(null));
$('#rpClose').addEventListener('click',closeReport);
/* Photos are shrunk on the phone (longest side 1280 px, JPEG) to about 150 KB before upload. */
async function shrinkPhoto(file){
  const bmp=await createImageBitmap(file,{imageOrientation:'from-image'}).catch(()=>null);
  if(!bmp)throw new Error('That photo could not be read. Try a JPEG or PNG.');
  for(const [max,q] of [[1280,0.72],[1024,0.62],[800,0.55]]){
    const k=Math.min(1,max/Math.max(bmp.width,bmp.height)),w=Math.round(bmp.width*k),h=Math.round(bmp.height*k);
    const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(bmp,0,0,w,h);
    const b=await new Promise(r=>c.toBlob(r,'image/jpeg',q));
    if(b&&b.size<=380000)return b;
  }
  throw new Error('That photo is too large even after shrinking.');
}
$('#addPhoto').addEventListener('change',async e=>{
  const f=e.target.files?.[0];if(!f)return;
  $('#photoLbl').textContent='Preparing…';
  try{photoBlob=await shrinkPhoto(f);const u=URL.createObjectURL(photoBlob);$('#photoPrev').src=u;$('#photoPrev').hidden=false;$('#photoDel').hidden=false;
    $('#photoLbl').textContent='Change photo';}
  catch(err){photoBlob=null;toast(err.message);$('#photoLbl').textContent='Add a photo';}
  e.target.value='';
});
$('#photoDel').addEventListener('click',()=>{photoBlob=null;photoKept=false;$('#photoPrev').hidden=true;$('#photoDel').hidden=true;$('#photoLbl').textContent='Add a photo';});
function clearForm(){for(const s of ['#addVal','#addSnow','#addIce','#addNote','#addVideo'])$(s).value='';videoMsg('');thickMsg('');$('#photoDel').click();syncVideo(false);}
/* The video box stays folded behind its button until someone wants it: most reports have none. */
function syncVideo(open){const row=$('#videoRow');if(open!==undefined)row.hidden=!open;if(!videoCol)row.hidden=true;$('#videoBtn').hidden=!videoCol||!row.hidden;}
$('#videoBtn').addEventListener('click',()=>{syncVideo(true);$('#addVideo').focus();});
/* The thickness starts blank on purpose: with a number already filled in, a quick tap posted ice nobody measured. */
function thickMsg(t){const e=$('#addErr');e.textContent=t;e.hidden=!t;$('#addVal').setAttribute('aria-invalid',String(!!t));}
$('#addVal').addEventListener('input',()=>{if(!$('#addErr').hidden)thickMsg('');});
function readForm(){
  const inches=parseFloat($('#addVal').value);
  if(!(inches>=0&&inches<=60)){if(adding)setAdding(false);thickMsg('Enter the ice you measured, from 0 to 60 inches.');$('#addVal').focus();return null;}
  const snow=parseFloat($('#addSnow').value),note=$('#addNote').value.trim().slice(0,140);
  const f={inches:Math.round(inches*2)/2,snow_inches:isNaN(snow)?null:Math.max(0,Math.min(48,snow)),ice:$('#addIce').value||null,note:note||null};
  if(videoCol){const v=checkVideo($('#addVideo').value);
    if(v.error){syncVideo(true);videoMsg(v.error);$('#addVideo').focus();return null;}
    f.video_url=v.url||null;}
  return f;
}
function videoMsg(t){const e=$('#videoErr');e.textContent=t;e.hidden=!t;$('#addVideo').setAttribute('aria-invalid',String(!!t));}
$('#addVideo').addEventListener('input',()=>{if(!$('#videoErr').hidden)videoMsg('');});
$('#addVideo').addEventListener('change',()=>{const v=checkVideo($('#addVideo').value);videoMsg(v.error||'');if(v.url)$('#addVideo').value=v.url;});
/* Post one report: its photo first, then the report. Returns {ok}, {offline} when there's no usable signal, or {msg}. */
const noSignal=e=>!navigator.onLine||e?.name==='TypeError'||/failed to fetch|load failed|networkerror|fetch failed|timed out|network request failed/i.test(e?.message||'');
async function postReading(it){
  if(!navigator.onLine)return {offline:true};
  const limit=p=>withTimeout(Promise.resolve(p),25000,'timed out');
  let photo_path=null;
  try{
    if(it.photo){
      photo_path=`${it.user}/${it.id}.jpg`;
      const {error}=await limit(supabase.storage.from('photos').upload(photo_path,it.photo,{contentType:'image/jpeg',cacheControl:'31536000'}));
      // "Already exists" means an earlier try got the photo through before the signal dropped.
      if(error&&!/exists/i.test(error.message))return noSignal(error)?{offline:true}:{msg:'The photo did not upload: '+error.message};
    }
    const {error}=await limit(supabase.from('readings').insert({id:it.id,lake_id:it.lake,...it.f,photo_path,...(Date.now()-it.at>120e3?{observed_at:new Date(it.at).toISOString()}:{}),   // just written: the server's clock is the one to trust
      location:`SRID=4326;POINT(${it.lon} ${it.lat})`}));
    if(!error||error.code==='23505')return {ok:true};   // 23505: this same report already posted on an earlier try
    if(noSignal(error))return {offline:true};
    if(photo_path)supabase.storage.from('photos').remove([photo_path]);
    return {msg:error.code==='23514'&&/on the lake/i.test(error.message)?`That spot is not on ${it.name}. Reports can only go on the lake.`:errText(error,'Could not save the report: ')};
  }catch(e){return noSignal(e)?{offline:true}:{msg:'Could not save the report: '+e.message};}
}
/* Reports written without signal wait on this phone and post by themselves once it's back, with the time they were
   measured. After a day they stop posting on their own, because old ice would go out as news: tap Post now or Discard. */
const QUEUE_FRESH=24*3600e3;let sending=false;
async function showQueued(){
  const mine=user?(await queue.all()).filter(i=>i.user===user.id):[],p=$('#queued');
  p.hidden=!mine.length;p.replaceChildren();if(!mine.length)return;
  const one=mine.length===1,old=mine.some(i=>Date.now()-(i.made||i.at)>QUEUE_FRESH),bad=mine.find(i=>i.msg);
  p.append(el('span',null,bad?`Your ${fmt(bad.f.inches)} in report on ${bad.name} didn’t post. ${bad.msg}`
    :old?`${one?'A report':mine.length+' reports'} on this phone never got signal and ${one?'is':'some are'} more than a day old.`
    :`${one?`Your ${fmt(mine[0].f.inches)} in report on ${mine[0].name} is`:mine.length+' reports are'} saved on this phone and will post when you have signal.`));
  const go=el('button','link','Post now');go.type='button';go.onclick=()=>sendQueued(true);
  const no=el('button','link','Discard');no.type='button';no.onclick=async()=>{if(!sure(no,'Tap again to discard'))return;for(const i of bad?[bad]:mine)await queue.drop(i.id);showQueued();};
  p.append(' ',go,' ',no);
}
async function sendQueued(asked=false){
  if(sending||!user)return;sending=true;let posted=0,last=null;
  try{
    for(const it of await queue.all()){
      if(it.user!==user.id||(!asked&&(it.msg||Date.now()-(it.made||it.at)>QUEUE_FRESH)))continue;
      const r=await postReading(it);
      if(r.ok){await queue.drop(it.id);posted++;last=it;}
      else if(r.offline){if(asked)toast('Still no signal. The report stays saved on this phone.');break;}
      else await queue.add({...it,msg:r.msg}).catch(()=>{});
    }
  }finally{sending=false;}
  await showQueued();
  if(posted){await refresh();toast(posted===1?`You’re back online. Your ${fmt(last.f.inches)} in report on ${last.name} is posted.`:`You’re back online. ${posted} saved reports are posted.`,5000);}
}
window.addEventListener('online',()=>{sendQueued();refresh();});
window.addEventListener('offline',()=>refresh());
/* One look before it goes public: a glove can turn 6 into 60 or land on the wrong lake. */
function checkPost(l,f,where){
  const d=$('#postDlg'),ice={clear:'clear ice',white:'white / snow ice',mixed:'clear under white'}[f.ice];
  $('#postTitle').textContent=`Post ${fmt(f.inches)} in on ${label(l)}?`;
  $('#postWhat').textContent=[`At ${where||'your spot'}`,l.county&&l.county+' County',ice||'ice type not given',f.snow_inches==null?'snow not given':f.snow_inches?fmt(f.snow_inches)+' in snow on top':'no snow',f.note&&`“${f.note}”`,photoBlob&&'with your photo'].filter(Boolean).join(' · ');
  $('#postWhen').value='0';$('#toast').hidden=true;
  return new Promise(res=>{let ok=null;$('#postGo').onclick=()=>{ok=+$('#postWhen').value;d.close();};
    d.addEventListener('close',()=>res(ok),{once:true});d.showModal();});
}
async function submitReading(l,lon,lat,where){
  const f=readForm();if(!f)return false;
  const hrs=await checkPost(l,f,where);
  if(hrs==null){setAdding(false);return false;}
  toast('Saving…',30000);
  const it={id:newId(),user:user.id,lake:l.id,name:label(l),f,lon,lat,at:Date.now()-hrs*3600e3,made:Date.now(),photo:photoBlob};
  const res=await postReading(it);
  if(res.msg){toast(res.msg,5000);return false;}
  if(res.offline){
    try{await queue.add(it);}catch(e){toast('There’s no signal and this browser won’t let IceBuddy save the report. Keep this page open and try again when you have signal.',7000);return false;}
    clearForm();closeReport();await showQueued();
    toast(`No signal, so your ${fmt(f.inches)} in report on ${label(l)} is saved on this phone. It posts by itself when you’re back online.`,7000);return true;}
  clearForm();
  if(isHist())setRange('now');
  await refresh();selected=l.id;map.setFilter('sel',['==',['get','id'],l.id]);renderList();
  closeReport();
  const mineNew=reports.find(r=>r.id===it.id);
  const why=mineNew?.flag==='outlier'?' It’s quite different from other recent reports here, so it shows as unconfirmed and counts for less until someone else confirms it.'
    :mineNew?.flag==='burst'?' You’ve added a lot of reports quickly, so this batch shows as unconfirmed until someone else confirms one of them.':'';
  toast(`Saved ${fmt(f.inches)} in on ${label(l)}. It now averages ${fmt(lakeInfo(l.id).avg)} in. Thanks!`+why,why?8000:4500);
  return true;
}
function setAdding(on){adding=on;$('#addBtn').setAttribute('aria-pressed',String(on));document.body.classList.toggle('adding',on);
  if(on){$('#rp').classList.add('peek');toast(map.getZoom()<11?'Zoom in on the spot you measured, then tap the lake.':'Tap the spot on the lake where you measured.',6000);}
  else $('#rp').classList.remove('peek');}
$('#addBtn').addEventListener('click',()=>{if(adding||readForm())setAdding(!adding);});
/* Which lake a GPS spot is on. Without signal, check the outlines on this phone, then the map tiles, then the lake that was picked. */
async function lakeHere(lon,lat){
  if(navigator.onLine){
    try{const {data,error}=await withTimeout(Promise.resolve(supabase.rpc('lake_at',{lon,lat})),12000,'timed out');
      if(!error){if(!data?.length)return null;const l=lakeInfo(data[0].id,{name:data[0].name});if(!l.county)l.county=data[0].county||'';return l;}
      if(!noSignal(error))throw new Error('Could not check which lake you are on.');
    }catch(e){if(!noSignal(e))throw e;}
  }
  for(const l of lakes.values())if(inLake(l,lon,lat))return l;
  const f=map.getLayer('water')&&map.queryRenderedFeatures(map.project([lon,lat]),{layers:['water']})[0];
  if(f)return lakeInfo(f.properties.id,f.properties);
  const b=rpLake?.bbox;if(b&&lon>=b[0]&&lon<=b[2]&&lat>=b[1]&&lat<=b[3])return rpLake;
  throw new Error('There’s no signal to check which lake you’re on. Find your lake in the list, tap Report ice here, then try again.');
}
$('#gpsBtn').addEventListener('click',async()=>{
  if(!readForm())return;
  const b=$('#gpsBtn');b.disabled=true;
  try{
    toast('Getting your GPS position…',20000);
    const c=await locate();showMe(c);
    map.easeTo({center:[c.longitude,c.latitude],zoom:Math.max(map.getZoom(),14),duration:900});
    if(c.accuracy>75){toast(`GPS is only good to about ${Math.round(c.accuracy)} m right now. Wait a moment and try again, or pick the spot on the map.`,6000);return;}
    const l=await lakeHere(c.longitude,c.latitude);
    if(!l){toast(`You don't seem to be on a lake (GPS ±${Math.round(c.accuracy)} m). Reports can only go on the ice.`,5000);return;}
    await submitReading(l,c.longitude,c.latitude,'your GPS spot');
  }catch(e){e.message?toast(e.message,4500):$('#toast').hidden=true;}
  finally{b.disabled=false;}
});

map.on('click',async e=>{
  if(editor.click(e))return;
  const {x,y}=e.point,ll=e.lngLat;
  const f=map.queryRenderedFeatures(e.point,{layers:['water']})[0];
  if(adding){
    if(!f){toast('That spot is on land. Reports can only go on water.');return;}
    if(map.getZoom()<11){map.easeTo({center:ll,zoom:12.5,duration:800});toast('Zoomed in. Now tap the exact spot you measured.');return;}
    const l=lakeInfo(f.properties.id,f.properties);
    await loadGeom(l);
    if(l.geom&&!inLake(l,ll.lng,ll.lat)){toast(`That spot is right on the ${label(l)} shoreline. Tap a little farther out.`);return;}
    await submitReading(l,ll.lng,ll.lat,'the spot you tapped');
    return;
  }
  if(pinAlpha(map.getZoom())>0.3){let best=null,bd=e.originalEvent?.pointerType==='mouse'||matchMedia('(pointer:fine)').matches?18*18:26*26;
    for(const [px,py,r] of pinsOnScreen){const d=(px-x)**2+(py-y)**2;if(d<=bd){bd=d;best=r;}}
    // A pin shows only its own report. On phones the bottom panel folds away so the pin and its popup
    // have the map; closing the popup brings the panel back as it was.
    if(best){markup.closePop();foldForPin();showPop(best);return;}}
  hidePop();
  if(markup.click(e)){foldForPin();return;}
  // Zoomed out, a finger on a report dot can land beside the lake it stands for. Take the closest dot and fly to its lake.
  const zoomedOut=map.getZoom()<8.5;let dot=null;
  if(zoomedOut){let bd=26*26;for(const l of reported()){if(!l.center)continue;const p=map.project(l.center),d=(p.x-x)**2+(p.y-y)**2;if(d<bd&&(!f||d<14*14)){bd=d;dot=l;}}}
  if(dot)selectLake(dot.id,true);else if(f)selectLake(f.properties.id,zoomedOut,f.properties);else clearSel();
});

/* ---------- Report this, admin review (the safety notice is in safety.js) ---------- */
const REASONS={
  reading:[['wrong','Wrong or made up'],['dangerous','Could put someone in danger'],['photo','Bad photo or video'],['offensive','Offensive note'],['spam','Spam or an ad'],['copyright','Someone else’s photo, video or content'],['other','Something else']],
  markup:[['wrong','Wrong or out of date'],['dangerous','Could put someone in danger'],['offensive','Offensive'],['spam','Spam or an ad'],['private','Private property or personal info'],['copyright','Someone else’s photo, video or content'],['other','Something else']],
  name:[['offensive','Offensive name'],['private','Personal info'],['spam','Spam or an ad']]};
let flagFor=null;
function openFlag(kind,target,nameOf){
  needUser('Sign in to report a post',()=>{
    flagFor={kind,target,nameOf};
    const box=$('#flagReasons');box.replaceChildren();
    const opts=[...REASONS[kind]];if(nameOf)opts.splice(-1,0,['name','The person’s name is offensive']);   // before "Something else"
    opts.forEach(([v,t],i)=>{const lab=el('label','reason');const inp=document.createElement('input');inp.type='radio';inp.name='flagReason';inp.value=v;if(!i)inp.checked=true;lab.append(inp,' '+t);box.append(lab);});
    $('#flagNote').value='';$('#flagMsg').textContent='';$('#flagSend').disabled=false;
    $('#flagDlg').showModal();
  });
}
$('#flagForm').addEventListener('submit',async e=>{
  e.preventDefault();if(!flagFor)return;
  const v=new FormData(e.target).get('flagReason');
  const row=v==='name'?{kind:'name',target:flagFor.nameOf,reason:'offensive'}:{kind:flagFor.kind,target:flagFor.target,reason:v};
  row.note=$('#flagNote').value.trim()||null;
  $('#flagSend').disabled=true;
  const {error}=await supabase.from('flags').insert(row);
  $('#flagSend').disabled=false;
  if(error&&error.code==='23505'){$('#flagDlg').close();toast('You already reported this. Thanks.');return;}
  if(error){$('#flagMsg').textContent=errText(error,'Couldn’t send that: ');return;}
  $('#flagDlg').close();toast('Thanks. We’ll take a look.',3500);
});

let isAdmin=false;
async function loadAdmin(){isAdmin=false;if(!user)return;const {data}=await supabase.rpc('is_admin');isAdmin=data===true;}
async function openMod(){
  const list=$('#modList'),msg=$('#modMsg');list.replaceChildren();msg.textContent='Loading…';
  if(!$('#modDlg').open)$('#modDlg').showModal();
  const {data,error}=await supabase.rpc('mod_queue');
  if(error){msg.textContent='Couldn’t load flags: '+error.message;return;}
  msg.textContent=data.length?'':'Nothing is flagged right now.';
  const KIND={reading:'Ice report',markup:'Markup',name:'Public name'};
  for(const f of data){
    const li=el('li','moditem');
    li.append(el('div','mk',`${KIND[f.kind]} · ${f.flags} ${f.flags===1?'flag':'flags'} · ${f.reasons}${f.hidden?' · hidden now':''}`));
    li.append(el('div','ms',f.summary||'(already deleted)'));
    if(f.notes)li.append(el('div','mn','“'+f.notes+'”'));
    if(f.photo_path){const im=new Image();im.src=supabase.storage.from('photos').getPublicUrl(f.photo_path).data.publicUrl;im.alt='Photo with the report';im.loading='lazy';im.className='mp';li.append(im);}
    const row=el('div','btns');
    const act=(txt,a,cls)=>{const b=el('button','btn sm'+(cls?' '+cls:''),txt);b.type='button';b.onclick=async()=>{
      if(a==='delete'&&b.dataset.sure!=='1'){b.dataset.sure='1';b.textContent='Tap again to delete for good';return;}
      row.querySelectorAll('button').forEach(x=>x.disabled=true);
      const {error}=await supabase.rpc('mod_act',{p_kind:f.kind,p_target:f.target,p_action:a});
      if(error){toast('Couldn’t do that: '+error.message);row.querySelectorAll('button').forEach(x=>x.disabled=false);return;}
      if(a==='delete'&&f.kind==='reading'&&f.photo_path)supabase.storage.from('photos').remove([f.photo_path]);
      li.remove();if(!list.children.length)msg.textContent='Nothing is flagged right now.';
      toast({hide:'Hidden.',restore:'Restored.',delete:'Deleted.'}[a]);refresh();markup.reload();};return b;};
    if(f.lon!=null){const g=el('button','btn sm','Show on map');g.type='button';g.onclick=()=>{$('#modDlg').close();$('#authDlg').open&&$('#authDlg').close();map.flyTo({center:[f.lon,f.lat],zoom:15});};row.append(g);}
    if(!f.hidden)row.append(act('Hide','hide'));
    row.append(act('Restore','restore'));
    if(f.kind!=='name')row.append(act('Delete','delete','dangerbtn'));
    if(f.kind!=='name')row.append(copyrightBtn(f,li,list,msg));
    li.append(row);list.append(li);
  }
  loadTakedowns();
}
/* Copyright takedown (DMCA): hides the post so it can come back after a counter-notice, deletes its photo
   file (photos are public links), and adds a strike against the poster. 3 strikes and they can't post. */
function copyrightBtn(f,li,list,msg){
  const b=el('button','btn sm','Copyright takedown');b.type='button';
  b.title='Use this for a valid copyright notice. Hides the post and counts a strike against the poster.';
  b.onclick=async()=>{
    if(b.dataset.sure!=='1'){b.dataset.sure='1';b.textContent='Tap again: take down for copyright';return;}
    b.disabled=true;
    const {data,error}=await supabase.rpc('mod_copyright',{p_kind:f.kind,p_target:f.target,p_note:f.notes||null});
    if(error){toast('Couldn’t do that: '+error.message);b.disabled=false;return;}
    const r=(data&&data[0])||{};
    if(r.photo_path)supabase.storage.from('photos').remove([r.photo_path]);
    li.remove();if(!list.children.length)msg.textContent='Nothing is flagged right now.';
    toast(r.blocked?`Taken down. That’s strike ${r.strikes}, so this person can’t post any more.`:`Taken down. That’s strike ${r.strikes||1} of 3 for this person.`,5000);
    refresh();markup.reload();loadTakedowns();};
  return b;
}
/* Recent copyright takedowns, with a way to put one back after a valid counter-notice. */
async function loadTakedowns(){
  const ul=$('#cpList'),m=$('#cpMsg');if(!ul)return;
  const {data,error}=await supabase.rpc('mod_copyright_list');
  ul.replaceChildren();
  if(error){m.textContent=error.code==='PGRST202'?'Copyright tools need the 20261216_copyright.sql migration.':'Couldn’t load takedowns: '+error.message;return;}
  m.textContent=data.length?'':'No copyright takedowns in the last 120 days.';
  for(const t of data){
    const li=el('li','moditem');
    li.append(el('div','mk',`${t.kind==='reading'?'Ice report':'Markup'} · taken down ${new Date(t.created_at).toLocaleDateString()} · ${t.poster}: ${t.strikes} ${t.strikes===1?'strike':'strikes'}${t.blocked?' · blocked from posting':''}`));
    li.append(el('div','ms',t.summary||''));
    if(t.note)li.append(el('div','mn','“'+t.note+'”'));
    const row=el('div','btns');const b=el('button','btn sm','Put back (counter-notice)');b.type='button';
    b.onclick=async()=>{
      if(b.dataset.sure!=='1'){b.dataset.sure='1';b.textContent='Tap again to put it back';return;}
      b.disabled=true;
      const {error}=await supabase.rpc('mod_copyright_restore',{p_kind:t.kind,p_target:t.target});
      if(error){toast('Couldn’t do that: '+error.message);b.disabled=false;return;}
      li.remove();if(!ul.children.length)m.textContent='No copyright takedowns in the last 120 days.';
      toast('Put back and the strike is cleared. A removed photo doesn’t come back; the poster can add it again.',5000);refresh();markup.reload();};
    row.append(b);li.append(row);ul.append(li);
  }
}
$('#acctMod').addEventListener('click',openMod);

/* ---------- admin vs standard users ---------- */
async function renderRole(){
  await loadAdmin();
  $('#acctRole').textContent=isAdmin?' (admin)':'';
  if(isAdmin)renderAdmins();
}
async function renderAdmins(){
  const ul=$('#adminsList'),msg=$('#adminsMsg');
  const {data,error}=await supabase.rpc('admin_list');
  ul.replaceChildren();
  if(error){msg.textContent='Couldn’t load the admin list: '+error.message;return;}
  for(const a of data){
    const li=el('li');li.append(el('span',null,(a.display_name?a.display_name+' · ':'')+a.email+(a.me?' (you)':'')));
    if(!a.me){const x=el('button','link','Make standard');x.type='button';
      x.onclick=async()=>{
        if(x.dataset.sure!=='1'){x.dataset.sure='1';x.textContent='Tap again to remove admin';return;}
        x.disabled=true;const {error}=await supabase.rpc('admin_set',{p_email:a.email,make_admin:false});
        if(error){msg.textContent=error.message;x.disabled=false;return;}
        msg.textContent=a.email+' is a standard user now.';renderAdmins();};
      li.append(x);}
    ul.append(li);
  }
}
$('#adminAdd').addEventListener('submit',async e=>{
  e.preventDefault();const inp=$('#adminEmail'),msg=$('#adminsMsg'),email=inp.value.trim();
  if(!email)return;
  const b=e.target.querySelector('button');b.disabled=true;
  const {error}=await supabase.rpc('admin_set',{p_email:email,make_admin:true});
  b.disabled=false;
  if(error){msg.textContent=error.message;return;}
  inp.value='';msg.textContent=email+' is an admin now. They may need to reopen the app.';renderAdmins();
});

/* ---------- confirm / dispute ---------- */
let myVotes=new Map();
async function loadVotes(){
  myVotes=new Map();if(!user)return;
  const {data}=await supabase.from('report_votes').select('reading_id,kind').eq('user_id',user.id);
  for(const v of data||[])myVotes.set(v.reading_id,v.kind);
}
async function vote(r,kind,batch=false){
  if(r.user===user.id){toast('You can’t confirm your own report.');return;}
  const had=myVotes.get(r.id),id=r.id;
  const {error}=had===kind
    ?await supabase.from('report_votes').delete().eq('reading_id',id).eq('user_id',user.id)
    :await supabase.from('report_votes').upsert({reading_id:id,user_id:user.id,kind});
  if(error){toast(errText(error,'Could not save that: '),5000);return;}
  if(had===kind)myVotes.delete(id);else myVotes.set(id,kind);
  await refresh();
  const nr=reports.find(x=>x.id===id);if(nr&&popFor)showPop(nr,false);if(nr&&popFor)pop.focus({preventScroll:true});
  toast(had===kind?'Removed your vote.':kind==='confirm'?(batch?'Thanks for vouching. That batch now counts normally.':'Thanks for confirming.'):'Thanks. If others agree, it will count less or be hidden.');
}

async function deleteReading(r){
  const {error}=await supabase.from('readings').delete().eq('id',r.id);
  if(error){toast('Could not delete it: '+error.message);return;}
  if(r.photo)supabase.storage.from('photos').remove([r.photo]);
  hidePop();unfoldAfterPin();await refresh();giveBack();toast('Your report was deleted.');
}

/* ---------- "Notify me" alerts (phone notifications through Web Push) ---------- */
const VAPID=import.meta.env.VITE_VAPID_PUBLIC_KEY;
let alertLake=null,myAlerts=[];
const b64u=s=>{const p='='.repeat((4-s.length%4)%4),b=atob((s+p).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(b,c=>c.charCodeAt(0));};
const isIOS=/iPhone|iPad|iPod/.test(navigator.userAgent),standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone;
function pushNote(){
  if(native.isNative)return 'We’ll ask to send notifications when you save.';
  if(isIOS&&!standalone)return 'On iPhone, notifications only work after you add IceBuddy to your Home Screen: tap Share, then “Add to Home Screen”, and open it from there.';
  if(!('PushManager' in window))return 'This browser can’t show notifications. Try Chrome or Safari on your phone.';
  if(Notification.permission==='denied')return 'Notifications are blocked for IceBuddy. Allow them in your browser’s site settings, then save the alert again.';
  return 'We’ll ask to send notifications when you save.';
}
function withTimeout(p,ms,msg){return Promise.race([p,new Promise((_,rej)=>setTimeout(()=>rej(new Error(msg)),ms))]);}
async function ensurePush(){
  if(native.isNative)return native.registerPush(supabase,user.id);
  if(!('serviceWorker' in navigator)||!('PushManager' in window))throw new Error(pushNote());
  if(isIOS&&!standalone)throw new Error(pushNote());
  const perm=await Notification.requestPermission();
  if(perm!=='granted')throw new Error('Notifications are not allowed, so the alert could not be set. Allow them in your browser’s site settings and try again.');
  if(!VAPID)throw new Error('Notifications aren’t set up on this site yet.');
  const slow='Your phone didn’t finish turning on notifications. Check your connection and try again.';
  const reg=await withTimeout(navigator.serviceWorker.ready,8000,slow);
  let sub;
  try{sub=await reg.pushManager.getSubscription()||await withTimeout(reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64u(VAPID)}),15000,slow);}
  catch(e){throw new Error(e.message===slow?slow:'Notifications couldn’t be turned on for this device, so the alert wasn’t saved. Check that your browser and phone allow them for IceBuddy, then try again.');}
  const j=sub.toJSON();
  const {error}=await supabase.from('push_subscriptions').upsert({endpoint:j.endpoint,user_id:user.id,p256dh:j.keys.p256dh,auth:j.keys.auth});
  if(error)throw new Error('Could not register this phone for notifications: '+error.message);
}
function setAlertLake(l){alertLake=l;$('#alertLakeQ').value=l?label(l)+(l.county?' · '+l.county:''):'';alertHits(false);}
function alertHits(open){$('#alertLakeHits').hidden=!open;const q=$('#alertLakeQ');q.setAttribute('aria-expanded',String(open));if(!open)q.removeAttribute('aria-activedescendant');}
function openAlert(l){
  needUser('Sign in to get ice alerts',()=>{
    setAlertLake(l||(selected?lakes.get(selected):null)||null);
    $('#alertMsg').textContent='';$('#alertNote').textContent=pushNote();
    if($('#authDlg').open)$('#authDlg').close();
    $('#alertDlg').showModal();if(!alertLake)setTimeout(()=>{$('#alertLakeQ').focus();},50);
    tips.show('alerts',tipHost('alerts'));
  });
}
$('#alertsBtn').addEventListener('click',()=>openAlert(null));
$('#acctNewAlert').addEventListener('click',()=>openAlert(null));
/* The alert's lake box works like a drop-down: open it for every lake, main ones first, or type to narrow it down. */
let alertFill=null;
function alertOpen(q=''){
  const ul=$('#alertLakeHits'),all=allLakes(INDEX.values()),hits=q?search(q):[...all.main,...all.rest];
  ul._seen?.disconnect();ul.replaceChildren();ul.scrollTop=0;
  $('#alertLakeQ').removeAttribute('aria-activedescendant');alertHits(true);
  if(!hits.length){const li=el('li','none',`No Minnesota lake matches “${q}”.`);li.setAttribute('role','option');li.setAttribute('aria-disabled','true');ul.append(li);return;}
  const head=t=>()=>{const li=el('li','sec none',t);li.setAttribute('role','presentation');return li;};
  const rows=hits.map((ix,i)=>()=>{const li=el('li'),s=el('small',null,[ix.county,acresTxt(ix.acres)].filter(Boolean).join(' · '));
    li.append(el('span',null,label(ix)),s);if(q&&isMain(ix))li.append(el('span','flag main','Main lake'));
    li.id='alertHit'+i;li.setAttribute('role','option');li.setAttribute('aria-selected','false');li.setAttribute('aria-setsize',hits.length);li.setAttribute('aria-posinset',i+1);
    li.onclick=e=>{e.preventDefault();setAlertLake(lakeInfo(ix.id));};   // the list sits in the box's label, which would click the box again
    return li;});
  if(!q){rows.splice(all.main.length,0,head('All other lakes, A to Z'));rows.unshift(head('Main lakes'));}
  alertFill=fillList(ul,rows,{more:()=>{const li=el('li','none','Loading more lakes…');li.setAttribute('role','presentation');return li;}});
}
$('#alertLakeQ').addEventListener('input',e=>{alertLake=null;alertOpen(e.target.value.trim());});
$('#alertLakeQ').addEventListener('click',e=>{if($('#alertLakeHits').hidden){e.target.select();alertOpen(alertLake?'':e.target.value.trim());}});
// Tapping a lake keeps the keyboard in the box; tapping anywhere else closes the list.
$('#alertLakeHits').addEventListener('mousedown',e=>e.preventDefault());
$('#alertLakeQ').addEventListener('blur',()=>{alertHits(false);if(alertLake)setAlertLake(alertLake);});
/* Arrow keys move through the matches, Enter picks one, Escape closes the list (not the dialog). */
$('#alertLakeQ').addEventListener('keydown',e=>{
  const ul=$('#alertLakeHits');
  if(ul.hidden){if(e.key==='ArrowDown'){e.preventDefault();alertOpen(alertLake?'':e.target.value.trim());}return;}
  if(e.key==='ArrowDown'&&ul.querySelector('[role=option]:nth-last-child(-n+3)[aria-selected=true]'))alertFill?.more();
  const items=[...ul.querySelectorAll('[role=option]:not([aria-disabled])')];if(!items.length)return;
  let i=items.findIndex(x=>x.getAttribute('aria-selected')==='true');
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();i=e.key==='ArrowDown'?(i+1)%items.length:(i<=0?items.length:i)-1;
    items.forEach((x,k)=>x.setAttribute('aria-selected',String(k===i)));items[i].scrollIntoView({block:'nearest'});e.target.setAttribute('aria-activedescendant',items[i].id);}
  else if(e.key==='Enter'){e.preventDefault();items[Math.max(0,i)].click();}
  else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();alertHits(false);}
});
$('#alertSave').addEventListener('click',async()=>{
  const msg=$('#alertMsg'),inches=parseFloat($('#alertIn').value);
  if(!alertLake){msg.textContent='Pick a lake first.';return;}
  if(!(inches>=0&&inches<=60)){msg.textContent='Enter inches from 0 to 60.';return;}
  $('#alertSave').disabled=true;msg.textContent='Saving…';
  try{
    await ensurePush();
    const {error}=await supabase.from('alerts').insert({lake_id:alertLake.id,metric:$('#alertMetric').value,op:$('#alertOp').value,inches:Math.round(inches*2)/2});
    if(error)throw new Error(error.message);
    msg.textContent='';$('#alertDlg').close();toast(`Alert saved for ${label(alertLake)}.`);await loadAlerts();
  }catch(e){msg.textContent=e.message;}
  finally{$('#alertSave').disabled=false;}
});
async function loadAlerts(){
  if(!user){myAlerts=[];return;}
  const {data}=await supabase.from('alerts').select('id,lake_id,metric,op,inches').order('created_at');
  myAlerts=data||[];renderAlertList();
}
function renderAlertList(){
  const ul=$('#acctAlerts');ul.replaceChildren();
  if(!myAlerts.length){ul.append(el('li','empty','No alerts yet. Open a lake and tap “Notify me”.'));return;}
  for(const a of myAlerts){
    const l=lakeInfo(a.lake_id,{name:INDEX.get(a.lake_id)?.name});
    const li=el('li',null,`${label(l)}: ${a.metric==='average'?'average':'any report'} ${a.op==='gte'?'>':'<'} ${fmt(+a.inches)} in`);
    const x=el('button','link','Delete');x.type='button';x.setAttribute('aria-label',`Delete the ${label(l)} alert`);
    x.onclick=async()=>{if(!sure(x,'Tap again to delete'))return;x.disabled=true;
      const {error}=await supabase.from('alerts').delete().eq('id',a.id);
      if(error){$('#acctMsg').textContent='Could not delete that alert. Check your connection and try again.';x.disabled=false;return;}
      $('#acctMsg').textContent='Alert deleted.';await loadAlerts();};
    li.append(x);ul.append(li);
  }
}
const tip=$('#tip');
map.on('mousemove',e=>{
  const f=map.queryRenderedFeatures(e.point,{layers:['water']})[0];
  map.getCanvas().style.cursor=adding?'':f?'pointer':'';
  if(!f||matchMedia('(hover: none)').matches){tip.hidden=true;return;}
  const l=lakes.get(f.properties.id)||INDEX.get(f.properties.id)||{name:f.properties.name,acres:f.properties.acres};
  tip.replaceChildren(el('b',null,label(l)),el('span',null,' · '+[l.county,acresTxt(l.acres)].filter(Boolean).join(' · ')+(l.avg==null?'':varies(l)?` · ${rangeIn(l.min,l.max)}, varies a lot`:` · ${fmt(l.avg)} in avg`)));
  tip.style.left=e.point.x+'px';tip.style.top=e.point.y+'px';tip.hidden=false;
});
map.getCanvas().addEventListener('mouseleave',()=>tip.hidden=true);
$('#zin').onclick=()=>map.zoomIn();$('#zout').onclick=()=>map.zoomOut();
$('#satBtn').onclick=()=>setSatellite(!satellite);
window.icebuddyMap=map;

$('#dateMode').addEventListener('change',async e=>{setRange(e.target.value);hidePop();await refresh();
  if(isHist()&&!reported().length)toast('No ice reports in those dates.');});
for(const id of ['#dFrom','#dTo'])$(id).addEventListener('change',async()=>{setRange('custom');hidePop();await refresh();
  if(!reported().length)toast('No ice reports in those dates.');});

/* ---------- start ---------- */
async function refresh(opts){
  for(const l of lakes.values())l.avg=null;
  await loadReports(opts);stats();
  await loadGeoms(reported());
  syncStates();renderList();draw();
}
let ready;const mapLoaded=new Promise(r=>ready=r);function mapReady(){ready();}
/* Who's signed in. An expired sign-in needs the network to refresh, and the library keeps trying for about 30 seconds,
   which left the app blank out on the ice. After 5 seconds (or at once with no signal) use the account saved on this phone. */
function savedUser(){try{return JSON.parse(localStorage.getItem(supabase.auth.storageKey)||'null')?.user||null;}catch(e){return null;}}
user=navigator.onLine?await Promise.race([supabase.auth.getSession().then(({data,error})=>data.session?.user??(error?savedUser():null)),
  new Promise(r=>setTimeout(()=>r(savedUser()),5000))]):savedUser();
const linkQ=new URLSearchParams(location.search+'&'+location.hash.slice(1));
if(linkQ.has('code')||linkQ.has('error_description')){
  const {data:{session}}=await supabase.auth.getSession();
  if(!session)setTimeout(()=>toast('Sign-in couldn’t finish because it opened in a different browser than IceBuddy. Go back to IceBuddy and sign in with the code from the email.',8000),800);
  history.replaceState(null,'',location.pathname+(linkQ.get('lake')?'?lake='+encodeURIComponent(linkQ.get('lake')):''));
}
setRange('now');
const account=()=>Promise.all([loadProfile().then(loadAlerts),loadVotes(),loadAdmin()]).then(renderAuth);
renderAuth();
// The list shows as soon as the reports are in, without waiting for the map or the account.
if(navigator.onLine)account().catch(e=>console.warn('account',e));else window.addEventListener('online',()=>account().catch(()=>{}),{once:true});
await loadReports();stats();renderList();showQueued();
await mapLoaded;
await loadGeoms(reported());
syncStates();renderList();draw();sendQueued();
// a notification or a shared link opens ?lake=<id>, a shared report adds &r=<report id>,
// and a friend's private markup link adds &mk=<token>
const deepQ=new URLSearchParams(location.search),deep=deepQ.get('lake'),deepR=deepQ.get('r'),deepMk=deepQ.get('mk');
if(deep&&/^[a-z]{2,8}:[A-Za-z0-9]+$/.test(deep)){history.replaceState(null,'',location.pathname);
  await selectLake(deep,true);
  if(deepR&&/^[A-Za-z0-9-]{1,64}$/.test(deepR)){
    const r=reports.find(x=>String(x.id)===deepR);
    if(r)goToReport(r);
    else setTimeout(()=>toast('That report is older than 30 days or was removed, so it isn’t on the map now. Here are the latest reports for this lake.',6000),1600);}
  if(markup.validToken(deepMk)){
    const got=await markup.addShare(deepMk);
    if(!got)setTimeout(()=>toast('That private markup link was turned off, or there’s nothing on it yet.',6000),1600);
    else{const go=()=>{map.fitBounds([[got.bbox[0],got.bbox[1]],[got.bbox[2],got.bbox[3]]],{padding:{top:80,bottom:wide()?80:innerHeight*0.3,...sides()},maxZoom:14,duration:900});
        map.once('moveend',()=>{if(map.getZoom()<10.5)map.easeTo({zoom:10.5,duration:500});if(!wide())setSheet('min',false);});};
      map.isMoving()?map.once('moveend',go):go();
      toast(got.mine?'This is your own private markup link. Friends who open it see what you see here.'
        :`Showing ${got.n} private ${got.n===1?'item':'items'} ${got.by||'a friend'} sent you. It stays on your map on this device until they stop sharing or you remove it.`,7000);}}}
// First visit: the map's tips, once the safety note is out of the way. (A shared link that opens a lake shows that lake's tips instead.)
{const mapTips=()=>{if(!selected)tips.show('map');};
  if($('#safetyDlg').open)$('#safetyDlg').addEventListener('close',mapTips,{once:true});else mapTips();}
setInterval(()=>{if(!document.hidden)refresh({delta:true});},120000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh({delta:true});});
if('serviceWorker' in navigator&&import.meta.env.PROD&&!native.isNative)navigator.serviceWorker.register(import.meta.env.BASE_URL+'sw.js').catch(()=>{});

