// Signed-in account actions the browser can't do on its own (deployed with JWT verification on).
//   { action: "test_push" }  sends a test notification to every phone this user turned alerts on for.
//   { action: "delete" }     deletes the user's photos and account. Reports, alerts, phones and the profile go with it (foreign keys cascade).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";
import { isNative, sendNative } from "../_shared/native-push.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const APP_URL = "https://icebuddy.onrender.com/";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

let vapidReady = false;
async function setting(k: string) {
  const { data, error } = await admin.rpc("private_setting", { k });
  if (error) throw error;
  return data as string;
}
async function vapid() {
  if (vapidReady) return;
  const [pub, priv] = await Promise.all([setting("vapid_public"), setting("vapid_private")]);
  webpush.setVapidDetails("mailto:icebuddymn@gmail.com", pub, priv);
  vapidReady = true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: { user }, error: authErr } = await admin.auth.getUser(token);
  if (authErr || !user) return json(401, { error: "Sign in first." });
  const { action } = await req.json().catch(() => ({}));

  if (action === "test_push") {
    await vapid();
    const { data: subs } = await admin.from("push_subscriptions").select("endpoint,p256dh,auth").eq("user_id", user.id);
    if (!subs?.length) return json(200, { sent: 0, phones: 0 });
    const note = { title: "IceBuddy", body: "Test notification: your ice alerts will show up like this.", url: APP_URL, tag: "test", ttl: 600 };
    const payload = JSON.stringify(note);
    let sent = 0;
    for (const s of subs) {
      // phones with the Android or iPhone app
      if (isNative(s.endpoint)) {
        const res = await sendNative(s.endpoint, note);
        if (res === "sent") sent++;
        else if (res === "gone") await admin.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
        continue;
      }
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 600 });
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await admin.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
        else console.error("test push failed", code);
      }
    }
    return json(200, { sent, phones: subs.length });
  }

  if (action === "delete") {
    // Photos live under photos/<user id>/...; remove them first, since storage isn't covered by the cascade.
    for (;;) {
      const { data: files, error } = await admin.storage.from("photos").list(user.id, { limit: 1000 });
      if (error) return json(500, { error: "Could not remove your photos: " + error.message });
      if (!files?.length) break;
      const { error: rmErr } = await admin.storage.from("photos").remove(files.map((f) => `${user.id}/${f.name}`));
      if (rmErr) return json(500, { error: "Could not remove your photos: " + rmErr.message });
      if (files.length < 1000) break;
    }
    const { error } = await admin.auth.admin.deleteUser(user.id);
    if (error) return json(500, { error: "Could not delete the account: " + error.message });
    return json(200, { deleted: true });
  }

  return json(400, { error: "Unknown action." });
});
