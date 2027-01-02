const crypto = require("crypto");

const COOKIE = "bruz_ig_session";
const STATE_COOKIE = "bruz_ig_state";
const GRAPH_VERSION = "v26.0";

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
  const parts = (value || "").split(".");
  if (parts.length !== 3) throw new Error("Session yaroqsiz.");
  const [iv, tag, encrypted] = parts.map(v => Buffer.from(v, "base64url"));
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
  const { IG_APP_ID, IG_APP_SECRET, IG_REDIRECT_URI, IG_CONFIG_ID } = process.env;
  if (!IG_APP_ID || !IG_APP_SECRET || !IG_REDIRECT_URI || !IG_CONFIG_ID) {
    throw new Error("Vercel’da IG_APP_ID, IG_APP_SECRET, IG_REDIRECT_URI va IG_CONFIG_ID sozlanishi kerak.");
  }
  return { id: IG_APP_ID, secret: IG_APP_SECRET, redirectUri: IG_REDIRECT_URI, configId: IG_CONFIG_ID };
}
async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const message = data.error?.message || data.error_description || data.message || "Meta API so‘rovi bajarilmadi.";
    throw new Error(message);
  }
  return data;
}
async function graphGet(path, params, token) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${path}`);
  for (const [key, value] of Object.entries(params || {})) url.searchParams.set(key, value);
  url.searchParams.set("access_token", token);
  return readJson(await fetch(url));
}
async function login(req, res) {
  const c = config();
  const state = crypto.randomBytes(24).toString("hex");
  setCookie(res, STATE_COOKIE, state, 600);
  const url = new URL("https://www.facebook.com/" + GRAPH_VERSION + "/dialog/oauth");
  url.search = new URLSearchParams({
    client_id: c.id,
    config_id: c.configId,
    redirect_uri: c.redirectUri,
    response_type: "code",
    override_default_response_type: "true",
    display: "popup",
    prompt: "login",
    state
  }).toString();
  redirect(res, url.toString());
}
async function callback(req, res) {
  const c = config();
  const jar = cookies(req);
  const state = String(req.query.state || "");
  if (!state || !jar[STATE_COOKIE] || state !== jar[STATE_COOKIE]) {
    return json(res, 400, { error: "Xavfsizlik tekshiruvi muvaffaqiyatsiz. Qayta urinib ko‘ring." });
  }
  clearCookie(res, STATE_COOKIE);
  if (req.query.error) {
    const reason = String(req.query.error_description || req.query.error).slice(0, 180);
    return redirect(res, "/?ig=error&reason=" + encodeURIComponent(reason));
  }
  const code = String(req.query.code || "");
  if (!code) return redirect(res, "/?ig=cancelled");

  const tokenUrl = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`);
  tokenUrl.search = new URLSearchParams({
    client_id: c.id,
    client_secret: c.secret,
    redirect_uri: c.redirectUri,
    code
  }).toString();
  const tokenData = await readJson(await fetch(tokenUrl));
  if (!tokenData.access_token) throw new Error("Meta access token qaytarmadi.");

  const accountsData = await graphGet("me/assigned_instagram_accounts", {
    fields: "id,username,account_type"
  }, tokenData.access_token);
  const account = accountsData.data?.[0];
  if (!account?.id) {
    throw new Error("Instagram akkaunti topilmadi. Configuration ichida Instagram professional akkauntingiz aktiv tanlanganini tekshiring.");
  }

  const expiresIn = Number(tokenData.expires_in || 0);
  const expiresAt = expiresIn > 0 ? Date.now() + expiresIn * 1000 : null;
  const session = seal({
    user_id: account.id,
    username: account.username || "Instagram",
    account_type: account.account_type || "Professional",
    access_token: tokenData.access_token,
    expires_at: expiresAt
  });
  setCookie(res, COOKIE, session, expiresIn > 0 ? Math.min(expiresIn, 31536000) : 31536000);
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
        if (session.expires_at && session.expires_at <= Date.now()) {
          clearCookie(res, COOKIE);
          return json(res, 200, { connected: false });
        }
        return json(res, 200, {
          connected: true,
          username: session.username,
          account_type: session.account_type,
          user_id: session.user_id
        });
      } catch (_) {
        clearCookie(res, COOKIE);
        return json(res, 200, { connected: false });
      }
    }
    if (action === "logout" && req.method === "POST") {
      clearCookie(res, COOKIE);
      return json(res, 200, { disconnected: true });
    }
    return json(res, 404, { error: "Noma’lum Instagram API amali." });
  } catch (error) {
    console.error("Instagram OAuth error:", error);
    return json(res, 500, { error: error.message || "Instagram ulanishida xatolik." });
  }
};
