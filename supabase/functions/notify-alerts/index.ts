// Sends "Notify me" phone notifications when a new reading matches someone's alert.
// Called only by the database trigger on readings (it sends a shared secret kept in private.settings).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const APP_URL = "https://icebuddy.onrender.com/";
let cfg: { secret: string } | null = null;

async function setting(k: string) {
  const { data, error } = await db.rpc("private_setting", { k });
  if (error) throw error;
  return data as string;
}
async function config() {
  if (cfg) return cfg;
  const [secret, pub, priv] = await Promise.all([setting("hook_secret"), setting("vapid_public"), setting("vapid_private")]);
  webpush.setVapidDetails("mailto:alerts@icebuddy.onrender.com", pub, priv);
  cfg = { secret };
  return cfg;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
type Row = { inches: number; observed_at: string; flag: string | null; confirms: number; disputes: number };
// Same trust weights as the app (src/main.js TRUST).
function trust(r: Row) {
  if (r.disputes >= 3 && r.disputes > r.confirms) return 0;
  if (r.confirms > r.disputes) return 1.25;
  if (r.flag) return 0.25;
  if (r.disputes > r.confirms) return 0.5;
  return 1;
}
// Same weighting as the app (src/main.js keepH/stats): an older report fades next to newer ones,
// thin readings fastest, since thin ice grows fastest.
const keepH = (inches: number) => Math.min(96, Math.max(12, 6.7 * inches));
// Only a newer report at least about as thick replaces an older one (a thin report after thick ice is
// most likely a bad reading or a local thin spot).
function average(rows: Row[]) {
  if (!rows.length) return null;
  const rs = rows.map((r) => ({ t: Date.parse(r.observed_at), h: Number(r.inches), tr: trust(r), conf: r.confirms > r.disputes, w: 0 }));
  let sw = 0, s = 0;
  for (const r of rs) {
    let sup = r.t;
    for (const o of rs) if (o.t > sup && o.h >= r.h - 1) sup = o.t;
    r.w = Math.exp(-(sup - r.t) / 3.6e6 / keepH(r.h)) * r.tr;
    sw += r.w; s += r.w * r.h;
  }
  if (!sw) return null;
  // A lone thin report after thicker ones counts x0.25 unless confirmed or several agree (as in the app).
  const a1 = s / sw, g = Math.max(3, 0.3 * a1);
  const low = rs.filter((r) => a1 - r.h >= g && !r.conf && r.w > 0.05 && rs.some((o) => o.t < r.t && o.h - r.h >= g));
  if (low.length && low.length <= Math.max(1, Math.floor(rs.filter((r) => r.w > 0.05).length / 4))) {
    sw = 0; s = 0;
    for (const r of rs) { const w = r.w * (low.includes(r) ? 0.25 : 1); sw += w; s += w * r.h; }
  }
  return Math.round((s / sw) * 2) / 2;
}
// "gte" / "lte" are the stored names; the app shows them as "greater than" / "less than", so compare strictly.
const meets = (v: number | null, op: string, t: number) => v != null && (op === "gte" ? v > t : v < t);
const fmt = (v: number) => (Math.round(v * 2) / 2).toString();

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const { secret } = await config();
  if (req.headers.get("x-hook-secret") !== secret) return json(401, { error: "unauthorized" });
  const { reading_id } = await req.json().catch(() => ({}));
  if (typeof reading_id !== "string") return json(400, { error: "reading_id required" });

  const { data: r } = await db.from("readings").select("id,lake_id,inches,user_id,observed_at,flag").eq("id", reading_id).single();
  if (!r) return json(404, { error: "no such reading" });
  const [{ data: lake }, { data: recent }, { data: alerts }] = await Promise.all([
    db.from("lakes").select("name").eq("id", r.lake_id).single(),
    db.from("readings").select("id,inches,observed_at,flag,confirms,disputes").eq("lake_id", r.lake_id).is("hidden_at", null).gt("observed_at", new Date(Date.now() - 30 * 864e5).toISOString()),
    db.from("alerts").select("id,user_id,metric,op,inches,last_sent_at").eq("lake_id", r.lake_id).eq("active", true),
  ]);
  const name = lake?.name || "a lake you follow";
  const after = average(recent ?? []);
  const before = average((recent ?? []).filter((x) => x.id !== r.id));
  let sent = 0;
  for (const a of alerts ?? []) {
    const t = Number(a.inches);
    let body = "";
    if (a.metric === "any") {
      if (a.user_id === r.user_id) continue; // a "new report" alert about your own report is just noise
      const cool = a.last_sent_at && Date.now() - Date.parse(a.last_sent_at) < 6 * 3.6e6;
      // unconfirmed outliers and batch reports don't trigger "any report" alerts
      if (cool || r.flag || !meets(Number(r.inches), a.op, t)) continue;
      body = `New report on ${name}: ${fmt(Number(r.inches))} in of ice.`;
    } else {
      // only when the average crosses the line, not on every report while it stays there
      if (!meets(after, a.op, t) || meets(before, a.op, t)) continue;
      body = `${name} now averages ${fmt(after!)} in of ice (your alert: ${a.op === "gte" ? "greater than" : "less than"} ${fmt(t)} in).`;
    }
    const { data: subs } = await db.from("push_subscriptions").select("endpoint,p256dh,auth").eq("user_id", a.user_id);
    const payload = JSON.stringify({ title: "IceBuddy", body, url: `${APP_URL}?lake=${encodeURIComponent(r.lake_id)}`, tag: `lake-${r.lake_id}` });
    for (const s of subs ?? []) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 6 * 3600 });
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
        else console.error("push failed", code);
      }
    }
    await db.from("alerts").update({ last_sent_at: new Date().toISOString() }).eq("id", a.id);
  }
  return json(200, { sent });
});
