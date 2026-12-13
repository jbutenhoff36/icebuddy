/* Video links on ice reports. Only links to YouTube, TikTok, Facebook and Instagram are accepted:
   people already post ice videos there, the sites host them for free, and they run their own moderation.
   The database checks the same rule (supabase/migrations/20261212_video_links.sql), so this is a
   friendly first check, not the only one. Reports with a bad link can still be flagged like any other. */
const HOSTS=[['youtube.com','YouTube'],['youtu.be','YouTube'],['tiktok.com','TikTok'],['facebook.com','Facebook'],['fb.watch','Facebook'],['instagram.com','Instagram']];
export const MAX_LEN=300;
/* Returns {url, site} for a link we accept, {error} for one we don't, or {} when the box is empty. */
export function checkVideo(raw){
  let s=(raw||'').trim();
  if(!s)return {};
  if(!/^[a-z][a-z0-9+.-]*:\/\//i.test(s))s='https://'+s;   // people paste "youtu.be/..." without the https
  let u;try{u=new URL(s);}catch{return {error:'That doesn’t look like a web link. Copy the link from the video’s Share button.'};}
  if(u.protocol==='http:')u.protocol='https:';
  if(u.protocol!=='https:'||u.username||u.password||u.port)return {error:'That link can’t be used. Copy the link from the video’s Share button.'};
  const host=u.hostname.toLowerCase().replace(/\.$/,'');u.hostname=host;
  const hit=HOSTS.find(([h])=>host===h||host.endsWith('.'+h));
  if(!hit)return {error:'Only YouTube, TikTok, Facebook and Instagram links work for now.'};
  const url=u.href;
  if(url.length>MAX_LEN)return {error:'That link is too long. Use the short link from the video’s Share button.'};
  return {url,site:hit[1]};
}
