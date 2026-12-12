// Native push for the store apps. A phone from the Android app is stored in push_subscriptions as
// endpoint "fcm:<token>" and one from the iPhone app as "apns:<token>" (src/native.js); web browsers keep
// their Web Push endpoint. This sends to the native ones.
//
// Edge Function secrets it reads (Supabase > Edge Functions > Secrets). Leave them unset until the apps exist;
// native phones are then skipped and web push keeps working.
//   FCM_SERVICE_ACCOUNT  the Firebase service-account JSON (Firebase console > Project settings > Service accounts)
//   APNS_KEY             the .p8 key text from Apple (Certificates, Identifiers & Profiles > Keys, with Apple Push)
//   APNS_KEY_ID          that key's 10-character ID
//   APNS_TEAM_ID         the Apple developer team ID
//   APNS_TOPIC           the app's bundle ID, com.northernlogic.icebuddy

export type Note = { title: string; body: string; url: string; tag?: string; ttl?: number };
/** "sent", "gone" (the phone uninstalled the app or turned alerts off: delete the row), or "failed". */
export type Result = "sent" | "gone" | "failed" | "skipped";

export const isNative = (endpoint: string) => endpoint.startsWith("fcm:") || endpoint.startsWith("apns:");

export async function sendNative(endpoint: string, n: Note): Promise<Result> {
  try {
    if (endpoint.startsWith("fcm:")) return await sendFcm(endpoint.slice(4), n);
    if (endpoint.startsWith("apns:")) return await sendApns(endpoint.slice(5), n);
  } catch (e) {
    console.error("native push failed", (e as Error).message);
    return "failed";
  }
  return "skipped";
}

/* ---------- shared JWT helpers ---------- */
const b64url = (b: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof b === "string" ? new TextEncoder().encode(b) : new Uint8Array(b);
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const pemBytes = (pem: string) => {
  const raw = atob(pem.replace(/\\n/g, "\n").replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
async function jwt(header: object, claims: object, key: CryptoKey, alg: AlgorithmIdentifier | EcdsaParams) {
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = await crypto.subtle.sign(alg, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${b64url(sig)}`;
}

/* ---------- Android: Firebase Cloud Messaging (HTTP v1) ---------- */
let fcm: { project: string; token: string; exp: number } | null = null;
async function fcmAuth() {
  if (fcm && fcm.exp > Date.now() + 60_000) return fcm;
  const raw = Deno.env.get("FCM_SERVICE_ACCOUNT");
  if (!raw) return null;
  const sa = JSON.parse(raw);
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(sa.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const assertion = await jwt({ alg: "RS256", typ: "JWT" }, {
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }, key, { name: "RSASSA-PKCS1-v1_5" });
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("FCM auth " + r.status + " " + (j.error_description || j.error || ""));
  fcm = { project: sa.project_id, token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return fcm;
}
async function sendFcm(token: string, n: Note): Promise<Result> {
  const a = await fcmAuth();
  if (!a) return "skipped";
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${a.project}/messages:send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${a.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message: {
      token,
      notification: { title: n.title, body: n.body },
      data: { url: n.url },
      android: { ttl: `${n.ttl ?? 21600}s`, priority: "HIGH", notification: { tag: n.tag, color: "#1F5F8B" } },
    } }),
  });
  if (r.ok) return "sent";
  const t = await r.text();
  if (r.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(t)) return "gone";
  console.error("FCM", r.status, t.slice(0, 300));
  return "failed";
}

/* ---------- iPhone: Apple Push Notification service ---------- */
let apns: { jwt: string; at: number } | null = null;
async function apnsJwt() {
  // Apple wants a fresh token at most once every 20 minutes and no older than an hour.
  if (apns && Date.now() - apns.at < 40 * 60_000) return apns.jwt;
  const p8 = Deno.env.get("APNS_KEY"), kid = Deno.env.get("APNS_KEY_ID"), iss = Deno.env.get("APNS_TEAM_ID");
  if (!p8 || !kid || !iss) return null;
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(p8), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const t = await jwt({ alg: "ES256", kid }, { iss, iat: Math.floor(Date.now() / 1000) }, key, { name: "ECDSA", hash: "SHA-256" });
  apns = { jwt: t, at: Date.now() };
  return t;
}
async function sendApns(token: string, n: Note): Promise<Result> {
  const auth = await apnsJwt(), topic = Deno.env.get("APNS_TOPIC");
  if (!auth || !topic) return "skipped";
  const body = JSON.stringify({ aps: { alert: { title: n.title, body: n.body }, sound: "default", "thread-id": n.tag }, url: n.url });
  const headers: Record<string, string> = {
    authorization: `bearer ${auth}`, "apns-topic": topic, "apns-push-type": "alert", "apns-priority": "10",
    "apns-expiration": String(Math.floor(Date.now() / 1000) + (n.ttl ?? 21600)),
  };
  if (n.tag) headers["apns-collapse-id"] = n.tag.slice(0, 64);
  // App Store and TestFlight builds use the production service; builds run from Xcode use the sandbox.
  for (const host of ["api.push.apple.com", "api.sandbox.push.apple.com"]) {
    const r = await fetch(`https://${host}/3/device/${token}`, { method: "POST", headers, body });
    if (r.ok) return "sent";
    const reason = (await r.json().catch(() => ({}))).reason || "";
    if (r.status === 410 || reason === "Unregistered") return "gone";
    if (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic") continue;
    console.error("APNs", host, r.status, reason);
    return "failed";
  }
  return "gone";
}
