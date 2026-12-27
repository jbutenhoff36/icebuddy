import http from 'http';import fs from 'fs';import path from 'path';import zlib from 'zlib';import readline from 'readline';
const DIST=process.env.DIST||process.cwd()+'/dist',UID='11111111-1111-4111-8111-111111111111',O='22222222-2222-4222-8222-222222222222';
const geo=new Map();
await new Promise(r=>{const rl=readline.createInterface({input:fs.createReadStream(process.cwd()+'/data/mn/lake_outlines.geojsonl.gz').pipe(zlib.createGunzip())});rl.on('line',l=>{try{const f=JSON.parse(l);geo.set(f.properties.id,f);}catch{}});rl.on('close',r);});
const now=Date.now();let n=0;
const R=(lake,name,inches,h,lon,lat,x={})=>({id:'aaaaaaaa-0000-4000-8000-'+String(++n).padStart(12,'0'),lake_id:lake,user_id:O,inches,snow_inches:1,ice:'clear',note:null,observed_at:new Date(now-h*36e5).toISOString(),lon,lat,photo_path:null,display_name:'Dale',flag:null,confirms:0,disputes:0,hidden_at:null,edited_at:null,video_url:null,updated_at:new Date(now-h*36e5).toISOString(),...x});
let rows=[
R('mn:u164709','',4,14,-94.590462,48.7171937),R('mn:04003500','',12,5,-94.5311,48.15615,{note:'Smooth ice, light snow. Walked out 300 yards.',confirms:2}),R('mn:04003500','',11.5,20,-94.5256,48.1555),
R('mn:04003500','',3,30,-94.5456,48.1455,{note:'Thin by the river mouth',user_id:UID,display_name:'Test'}),R('mn:31089800','',6,50,-94.16766,47.83859),
R('mn:39000200','',15,8,-94.8761,49.0339,{ice:'white'}),R('mn:39000200','',14,28,-94.8021,48.93106),R('mn:39000200','',2,33,-94.8496,49.1486,{disputes:1}),
R('mn:16000100','',6,60,-91.77046,46.86174),R('mn:18002000','',10,40,-93.8491,46.3088),R('mn:11014700','',9,70,-94.2251,47.4329,{flag:'outlier'}),R('mn:11020300','',8,90,-94.3636,47.1241),R('mn:31092600','',14,100,-94.306,47.4515)];
rows.sort((a,b)=>b.observed_at.localeCompare(a.observed_at));
if(process.env.LONG==='1'){for(let i=0;i<6;i++)rows.push(R('mn:04003500','',7+i,100+i*20,-94.5311+i*.004,48.15615));for(const r of rows){r.note=(r.note||'')+' Walked out from the public access past the pressure ridge and drilled every hundred yards or so, thinner near the point where the current runs.';r.display_name='Bartholomew Featherstonehaugh III';}}if(process.env.NONE==='1')rows=[];
let alerts=[],votes=[],log=[];
const user={id:UID,aud:'authenticated',role:'authenticated',email:'tester@example.com',app_metadata:{},user_metadata:{},created_at:new Date(now-9e8).toISOString()};
const mk=(id,kind,g,x)=>({id,lake_id:'mn:04003500',kind,name:null,note:null,vehicle:null,visibility:'public',status:'open',closed_reason:null,official:false,verified_at:new Date(now-5*36e5).toISOString(),updated_at:new Date(now-5*36e5).toISOString(),mine:false,by_name:'West Shore Resort',by_trusted:true,goods:1,problems:0,geojson:g,...x});
const markups=[mk('bbbbbbbb-0000-4000-8000-000000000001','road',{type:'LineString',coordinates:[[-94.53,48.150],[-94.55,48.16],[-94.60,48.165],[-94.66,48.17]]},{name:'Main road',vehicle:'atv',official:true}),mk('bbbbbbbb-0000-4000-8000-000000000002','hazard',{type:'Point',coordinates:[-94.5456,48.1465]},{name:'Open water'})];
const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*','access-control-expose-headers':'*'};
http.createServer((q,s)=>{let b='';q.on('data',d=>b+=d);q.on('end',()=>{
 const u=new URL(q.url,'http://x'),p=u.pathname;const J=(o,c=200)=>{s.writeHead(c,{...cors,'content-type':'application/json'});s.end(o===undefined?'':JSON.stringify(o));};
 if(q.method==='OPTIONS')return J({});
 let B={};try{B=JSON.parse(b||'{}')}catch{}
 if(p==='/__log')return J(log);if(p==='/__reset'){log=[];return J([]);}
 if(q.method!=='GET'&&(!p.includes('/rpc/')||/mod_act|admin_(set|decide)/.test(p)))log.push({m:q.method,p:p+u.search,B});
 const single=(q.headers.accept||'').includes('pgrst.object');
 if(p==='/auth/v1/user')return J(user);if(p==='/auth/v1/otp')return J({});if(p==='/auth/v1/logout')return J({},204);
 if(p==='/auth/v1/token'||p==='/auth/v1/verify')return J({access_token:'x.y.z',refresh_token:'r',expires_in:3600,token_type:'bearer',user});
 if(p==='/rest/v1/rpc/lake_outlines')return J(B.ids.filter(i=>geo.has(i)).map(i=>({id:i,geojson:geo.get(i).geometry})));
 if(p==='/rest/v1/rpc/markups_in')return J(markups);if(p==='/rest/v1/rpc/shared_markups')return J([]);if(p==='/rest/v1/rpc/my_markup_suggestions')return J([]);
 if(p==='/rest/v1/rpc/is_admin')return J(process.env.ADMIN==='1');if(p==='/rest/v1/rpc/my_resort_status')return J('none');
 if(p==='/rest/v1/rpc/lake_at')return J([{id:'mn:04003500',name:'Red Lake',county:'Beltrami'}]);
 if(process.env.ADMIN==='1'){
 if(p==='/rest/v1/rpc/admin_list')return J([{email:'tester@example.com',display_name:'Test',me:true},{email:'a.very.long.address.for.testing@longcompanyname.example.com',display_name:'Bartholomew Featherstonehaugh',me:false}]);
 if(p==='/rest/v1/rpc/mod_queue')return J([{kind:'reading',target:'r1',flags:3,reasons:'wrong, offensive',hidden:false,summary:'Red Lake, 40 inches by Dale',notes:'This is nowhere near right, there is open water at this spot today.',photo_path:null,lon:-94.53,lat:48.15},{kind:'name',target:'n1',flags:1,reasons:'offensive',hidden:true,summary:'Rude name',notes:null,photo_path:null,lon:null}]);
 if(p==='/rest/v1/rpc/admin_resort_requests')return J([{id:'q1',status:'pending',business:'West Shore Resort and Family Campground of Upper Red Lake',contact:'Pat Example',display_name:'Pat',email:'pat@westshore.example.com',phone:'218-555-0100',website:'westshore.example.com/a/very/long/path/that/keeps/going',shoutout_url:'https://facebook.example.com/post/1234567890',lakes:'Upper Red, Lower Red',note:'We plow roads all winter.',created_at:new Date(now-2e8).toISOString(),decided_at:null,markup_count:4},{id:'q2',status:'approved',business:'Arnesons',contact:'Lee',display_name:null,email:'lee@example.com',phone:null,website:null,shoutout_url:null,lakes:null,note:null,created_at:new Date(now-9e8).toISOString(),decided_at:new Date(now-8e8).toISOString(),markup_count:1}]);
}
if(process.env.FAIL==='1'&&p==='/rest/v1/readings_history')return J({message:'boom'},500);
if(p.startsWith('/rest/v1/rpc/'))return J([]);
 if(p==='/rest/v1/readings_history'&&process.env.FAIL==='1')return J({message:'boom'},500);if(p==='/rest/v1/readings_history')return J(u.searchParams.has('updated_at')?[]:rows);
 if(p==='/rest/v1/readings'){if(q.method==='POST'){const m=/POINT\((\S+) (\S+)\)/.exec(B.location);rows.unshift(R(B.lake_id,'',B.inches,0,+m[1],+m[2],{...B,user_id:UID,display_name:'Test',location:undefined}));return J(undefined,201);}
  if(q.method==='DELETE'){const id=u.searchParams.get('id').slice(3);rows=rows.filter(r=>r.id!==id);return J(undefined,204);} return J([{id:1}]);}
 if(p==='/rest/v1/profiles')return J(single?{display_name:'Test',asked_name:true}:[{display_name:'Test',asked_name:true}]);
 if(p==='/rest/v1/alerts'){if(q.method==='POST')alerts.push({id:'a'+alerts.length,...B});if(q.method==='DELETE')alerts=alerts.filter(a=>'eq.'+a.id!==u.searchParams.get('id'));return J(q.method==='GET'?alerts:undefined,q.method==='GET'?200:201);}
 if(p.startsWith('/storage/'))return J({Key:'photos/x',Id:'x'});
 return J(q.method==='GET'?(single?null:[]):undefined,q.method==='GET'?200:201);});}).listen(+process.env.API||54999);
const T={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
http.createServer((q,s)=>{let p=decodeURIComponent(new URL(q.url,'http://x').pathname);if(p.endsWith('/'))p+='index.html';let f=path.join(DIST,p);if(!fs.existsSync(f))f=path.join(DIST,p+'.html');if(!fs.existsSync(f)){s.writeHead(404);return s.end();}
 const st=fs.statSync(f),h={'content-type':T[path.extname(f)]||'application/octet-stream','accept-ranges':'bytes','cache-control':'no-cache'};const m=/bytes=(\d+)-(\d*)/.exec(q.headers.range||'');
 if(m){const a=+m[1],e=Math.min(m[2]?+m[2]:st.size-1,st.size-1);s.writeHead(206,{...h,'content-range':`bytes ${a}-${e}/${st.size}`,'content-length':e-a+1});return fs.createReadStream(f,{start:a,end:e}).pipe(s);}
 if(/gzip/.test(q.headers['accept-encoding']||'')&&/\.(html|js|css|json|svg)$/.test(f)){s.writeHead(200,{...h,'content-encoding':'gzip'});return fs.createReadStream(f).pipe(zlib.createGzip()).pipe(s);}
 s.writeHead(200,{...h,'content-length':st.size});fs.createReadStream(f).pipe(s);}).listen(+process.env.WEB||5199);
console.log('up',geo.size);
