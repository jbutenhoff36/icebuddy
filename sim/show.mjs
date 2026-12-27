// Prints small copies of the pictures into the run's log, so they can be read without the download.
import fs from 'fs';import z from 'zlib';
const crcT=[...Array(256)].map((_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});const crc=b=>{let c=~0>>>0;for(const x of b)c=crcT[(c^x)&255]^(c>>>8);return (~c)>>>0;};
const chunk=(t,d)=>{const b=Buffer.alloc(12+d.length);b.writeUInt32BE(d.length,0);b.write(t,4,'latin1');d.copy(b,8);b.writeUInt32BE(crc(b.subarray(4,8+d.length)),8+d.length);return b;};
function small(f,W){const b=fs.readFileSync(f);let i=8,w,h,ct,id=[];while(i<b.length){const l=b.readUInt32BE(i),t=b.toString('latin1',i+4,i+8),d=b.subarray(i+8,i+8+l);if(t==='IHDR'){w=d.readUInt32BE(0);h=d.readUInt32BE(4);ct=d[9];}if(t==='IDAT')id.push(d);i+=12+l;}
 const n=ct===6?4:3,r=z.inflateSync(Buffer.concat(id)),s=w*n,p=Buffer.alloc(s*h);
 for(let y=0;y<h;y++){const ft=r[y*(s+1)];for(let x=0;x<s;x++){const v=r[y*(s+1)+1+x],a=x>=n?p[y*s+x-n]:0,u=y?p[(y-1)*s+x]:0,c=x>=n&&y?p[(y-1)*s+x-n]:0;let q=0;if(ft===1)q=a;else if(ft===2)q=u;else if(ft===3)q=(a+u)>>1;else if(ft===4){const e=a+u-c,A=Math.abs(e-a),B=Math.abs(e-u),C=Math.abs(e-c);q=A<=B&&A<=C?a:B<=C?u:c;}p[y*s+x]=(v+q)&255;}}
 const k=w/W,H=Math.round(h/k),o=Buffer.alloc((W*3+1)*H);
 for(let y=0;y<H;y++){o[y*(W*3+1)]=2;for(let x=0;x<W;x++)for(let c=0;c<3;c++){let t=0,m=0;for(let yy=Math.floor(y*k);yy<Math.min(h,(y+1)*k);yy++)for(let xx=Math.floor(x*k);xx<Math.min(w,(x+1)*k);xx++){t+=p[yy*s+xx*n+c];m++;}o[y*(W*3+1)+1+x*3+c]=Math.round(t/m/8)*8>255?255:Math.round(t/m/8)*8;}}
 for(let y=H-1;y>0;y--)for(let x=1;x<=W*3;x++)o[y*(W*3+1)+x]=(o[y*(W*3+1)+x]-o[(y-1)*(W*3+1)+x])&255;
 const hd=Buffer.alloc(13);hd.writeUInt32BE(W,0);hd.writeUInt32BE(H,4);hd[8]=8;hd[9]=2;return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',hd),chunk('IDAT',z.deflateSync(o,{level:9})),chunk('IEND',Buffer.alloc(0))]);}
for(const f of fs.readdirSync('shots').filter(f=>f.endsWith('.png')).sort())try{const s=small('shots/'+f,412).toString('base64');console.log('PIC-START '+f);for(let i=0;i<s.length;i+=4000)console.log('PIC '+s.slice(i,i+4000));console.log('PIC-END');}catch(e){console.log('no copy of',f,e.message);}
