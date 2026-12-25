const crypto = require("crypto");

const COOKIE = "bruz_ig_session";
const STATE_COOKIE = "bruz_ig_state";
const SCOPES = ["instagram_business_basic"];

function cookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map(v => v.trim()).filter(Boolean).map(v => {
    const i = v.indexOf("=");
    return [v.slice(0, i), decodeURIComponent(v.slice(i + 1))];
  }));
}
function setCookie(res, name, value, maxAge) {
  const parts = [name + "=" + encodeURIComponent(value), "Path=/", "HttpOnly", "Secure", "SameSite=Lax", "Max-Age=" + maxAge];
  const previous = res.getHeader("Set-Cookie");
  const headers = previous ? (Array.isArray(previous) ? previous : [previous]) : [];
  res.setHeader("Set-Cookie", [...headers, parts.join("; ")]);
}
function clearCookie(res, name) {
  setCookie(res, name, "", 0);
}
function json(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}
function secretKey() {
  const secret = process.env.IG_SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("IG_SESSION_SECRET kamida 32 belgidan iborat bo‘lishi kerak.");
  return crypto.createHash("sha256").update(secret).digest();
}
function seal(data) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(v => v.toString("base64url")).join(".");
}
function unseal(value) {
  const [iv, tag, encrypted] = (value || "").split(".").map(v => Buffer.from(v, "base64url"));
  if (!iv || !tag || !encrypted) throw new Error("Session yaroqsiz.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", secretKey(), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8"));
}
function redirect(res, path) {
  res.statusCode = 302;
  res.setHeader("Location", path);
  res.end();
}
function config() {
  const { IG_APP_ID, IG_APP_SECRET, IG_REDIRECT_URI } = process.env;
  if (!IG_APP_ID || !IG_APP_SECRET || !IG_REDIRECT_URI) throw new Error("Vercel’da IG_APP_ID, IG_APP_SECRET va IG_REDIRECT_URI sozlanishi kerak.");
  return { id: IG_APP_ID, secret: IG_APP_SECRET, redirectUri: IG_REDIRECT_URI };
}
async function login(req, res) {
  const c = config();
  const state = crypto.randomBytes(24).toString("hex");
  setCookie(res, STATE_COOKIE, state, 600);
  const url = new URL("https://www.instagram.com/oauth/authorize");
  url.search = new URLSearchParams({ client_id: c.id, redirect_uri: c.redirectUri, response_type: "code", scope: SCOPES.join(","), state }).toString();
  redirect(res, url.toString());
}
async function callback(req, res) {
  const c = config();
  const jar = cookies(req);
  const state = String(req.query.state || "");
  if (!state || !jar[STATE_COOKIE] || state !== jar[STATE_COOKIE]) return json(res, 400, { error: "Xavfsizlik tekshiruvi muvaffaqiyatsiz. Qayta urinib ko‘ring." });
  clearCookie(res, STATE_COOKIE);
  if (req.query.error) return redirect(res, "/?ig=cancelled");
  const code = String(req.query.code || "").replace(/#_$/, "");
  if (!code) return redirect(res, "/?ig=cancelled");
  const form = new URLSearchParams({ client_id: c.id, client_secret: c.secret, grant_type: "authorization_code", redirect_uri: c.redirectUri, code });
  const shortResponse = await fetch("https://api.instagram.com/oauth/access_token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form });
  const shortData = await shortResponse.json();
  const shortToken = shortData.access_token || shortData.data?.[0]?.access_token;
  const userId = shortData.user_id || shortData.data?.[0]?.user_id;
  if (!shortResponse.ok || !shortToken) throw new Error(shortData.error_message || shortData.error?.message || "Instagram tokenini olish muvaffaqiyatsiz.");
  const longUrl = new URL("https://graph.instagram.com/access_token");
  longUrl.search = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: c.secret, access_token: shortToken }).toString();
  const longResponse = await fetch(longUrl);
  const longData = await longResponse.json();
  if (!longResponse.ok || !longData.access_token) throw new Error(longData.error?.message || "Uzoq muddatli token olinmadi.");
  const profileUrl = new URL("https://graph.instagram.com/me");
  profileUrl.search = new URLSearchParams({ fields: "user_id,username,account_type", access_token: longData.access_token }).toString();
  const profileResponse = await fetch(profileUrl);
  const profile = await profileResponse.json();
  if (!profileResponse.ok || !profile.username) throw new Error(profile.error?.message || "Instagram profilini tasdiqlab bo‘lmadi.");
  const session = seal({ user_id: profile.user_id || userId, username: profile.username, account_type: profile.account_type || "Professional", access_token: longData.access_token, expires_at: Date.now() + Number(longData.expires_in || 5184000) * 1000 });
  setCookie(res, COOKIE, session, Math.min(Number(longData.expires_in || 5184000), 5184000));
  redirect(res, "/?ig=connected");
}
module.exports = async function handler(req, res) {
  try {
    const action = String(req.query.action || "");
    if (action === "login" && req.method === "GET") return await login(req, res);
    if (action === "callback" && req.method === "GET") return await callback(req, res);
    if (action === "status" && req.method === "GET") {
      const token = cookies(req)[COOKIE];
      if (!token) return json(res, 200, { connected: false });
      try {
        const session = unseal(token);
        if (session.expires_at <= Date.now()) { clearCookie(res, COOKIE); return json(res, 200, { connected: false }); }
        return json(res, 200, { connected: true, username: session.username, account_type: session.account_type, user_id: session.user_id });
      } catch (_) { clearCookie(res, COOKIE); return json(res, 200, { connected: false }); }
    }
    if (action === "logout" && req.method === "POST") { clearCookie(res, COOKIE); return json(res, 200, { disconnected: true }); }
    return json(res, 404, { error: "Noma’lum Instagram API amali." });
  } catch (error) {
    console.error("Instagram OAuth error:", error);
    return json(res, 500, { error: error.message || "Instagram ulanishida xatolik." });
  }
};