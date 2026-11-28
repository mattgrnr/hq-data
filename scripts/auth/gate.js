// ==== HQ ACCOUNTS (scripts/auth/gate.js, injected by scripts/auth/inject.py) ====
// Every HQ page needs a signed-in account. Total HQ owns sign-in; each sport site keeps its own
// session cookie, handed over from Total HQ with a one-time pass. Accounts live in the hq-accounts
// D1 database (binding ACCOUNTS). The lock is on for preview links, and on the real domains once GATE = "on".
const HQA_SITES = ["total-hq", "slam-hq", "slapshot-hq", "touchdown-hq", "futbol-hq", "moonshot-hq"];
const HQA_DAYS = 90;
const HQA_OPEN = /^\/(guide|privacy|login|signup|forgot|logout|unsubscribe|auth\/.*|og[^/]*\.png|favicon\.(png|ico)|apple-touch-icon\.png|robots\.txt|registry\.json)$/;
// link previews (X, iMessage, Slack, Discord...) still see each page's title and image
const HQA_BOTS = /bot\b|crawler|spider|facebookexternalhit|twitterbot|slackbot|discordbot|whatsapp|telegrambot|linkedinbot|embedly|pinterest|skypeuripreview/i;

function hqaHex(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""); }
async function hqaHash(s) { return hqaHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))); }
function hqaToken() { return hqaHex(crypto.getRandomValues(new Uint8Array(24))); }
function hqaCookies(request) {
  const out = {};
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function hqaCookie(name, value, maxAge, sameSite) {
  return name + "=" + encodeURIComponent(value) + "; Path=/; Max-Age=" + maxAge + "; HttpOnly; Secure; SameSite=" + (sameSite || "Lax");
}
function hqaDay(t) { return new Date(t - 6 * 3600e3).toISOString().slice(0, 10); }   // Central-ish day
function hqaOn(url, env) { return env.GATE === "on" || url.hostname.endsWith(".workers.dev"); }
// where Total HQ lives for this host: the matching preview link, or total-hq.com
function hqaTotal(url, site) {
  const h = url.hostname;
  if (h.endsWith(".workers.dev")) {
    const i = h.indexOf(site + ".");
    if (i >= 0) return "https://" + h.slice(0, i) + "total-hq." + h.slice(i + site.length + 1);
  }
  return "https://total-hq.com";
}
function hqaRedirect(to, cookies) {
  const headers = new Headers({ Location: to, "Cache-Control": "no-store" });
  for (const c of cookies || []) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
}
// the signed-in account for this request, or null
async function hqaSession(request, env) {
  const tok = hqaCookies(request).hq_s;
  if (!tok || !env.ACCOUNTS) return null;
  return await env.ACCOUNTS.prepare(
    "SELECT u.id, u.email, u.method, u.opt_in, u.admin, u.free_until, u.prefs, u.pw_hash IS NOT NULL has_pw, u.created_at, u.name, u.nick, u.username, u.photo_v, s.token_hash, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?"
  ).bind(await hqaHash(tok), Date.now()).first();
}
async function hqaStartSession(env, userId, site) {
  const tok = hqaToken(), now = Date.now();
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare("INSERT INTO sessions (token_hash, user_id, site, expires_at) VALUES (?, ?, ?, ?)").bind(await hqaHash(tok), userId, site, now + HQA_DAYS * 864e5),
    env.ACCOUNTS.prepare("INSERT OR IGNORE INTO visits (user_id, site, day) VALUES (?, ?, ?)").bind(userId, site, hqaDay(now)),
    env.ACCOUNTS.prepare("UPDATE users SET last_seen = ? WHERE id = ?").bind(now, userId),
  ]);
  return [hqaCookie("hq_s", tok, HQA_DAYS * 86400), hqaCookie("hq_v", hqaDay(now), 86400)];
}

// a sport site picking up the pass Total HQ just made for it
async function hqaHandoff(url, env, site) {
  const code = url.searchParams.get("code") || "";
  let next = url.searchParams.get("next") || "/";
  if (!next.startsWith("/") || next.startsWith("//")) next = "/";
  const h = await hqaHash(code);
  const row = await env.ACCOUNTS.prepare("SELECT user_id, origin, expires_at FROM handoffs WHERE code_hash = ?").bind(h).first();
  await env.ACCOUNTS.prepare("DELETE FROM handoffs WHERE code_hash = ? OR expires_at < ?").bind(h, Date.now()).run();
  if (!row || row.origin !== url.origin || row.expires_at < Date.now()) {
    return hqaRedirect(hqaTotal(url, site) + "/login?next=" + encodeURIComponent(url.origin + next));
  }
  return hqaRedirect(next, await hqaStartSession(env, row.user_id, site));
}

// Wraps a site's Worker: sign-in pages on Total HQ, the lock everywhere, and a daily visit count.
// every response: HTTPS only, never shown inside another site's frame, no sniffing, and other sites learn only which HQ site a visitor came from
const HQA_HEADERS = { "Strict-Transport-Security": "max-age=31536000", "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin", "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" };
function hqaHarden(res) {
  if (res.status === 101 || res.webSocket) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(HQA_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}
function hqaWrap(app, site, auth) {
  const inner = hqaGate(app, site, auth);
  return {
    ...inner,
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      // plain http never gets a page: everything moves to https first, before any cookie or form is involved
      if (url.protocol === "http:" && url.hostname !== "localhost" && !url.hostname.startsWith("127.")) {
        url.protocol = "https:";
        return hqaHarden(new Response(null, { status: 301, headers: { Location: url.href } }));
      }
      return hqaHarden(await inner.fetch(request, env, ctx));
    },
  };
}
function hqaGate(app, site, auth) {
  return {
    ...app,
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      if (!env.ACCOUNTS || !hqaOn(url, env)) return app.fetch(request, env, ctx);
      // Futbol's other names (soccer-hq.com, www.) forward to futbol-hq.com first, then sign-in happens there
      if (site === "futbol-hq" && (url.hostname === "soccer-hq.com" || url.hostname.startsWith("www."))) return app.fetch(request, env, ctx);
      if (url.pathname === "/auth/handoff" && site !== "total-hq") return hqaHandoff(url, env, site);
      if (url.pathname === "/auth/prefs" && request.method === "POST") return hqaSavePrefs(request, env, url);
      if (auth) {
        const r = await auth(request, env, ctx, url);
        if (r) return r;
      }
      const page = (request.method === "GET" || request.method === "HEAD") && (request.headers.get("Accept") || "").includes("text/html");
      if (!page || HQA_OPEN.test(url.pathname) || HQA_BOTS.test(request.headers.get("User-Agent") || "")) return app.fetch(request, env, ctx);

      const me = await hqaSession(request, env);
      if (!me) {
        const back = site === "total-hq" ? url.pathname + url.search : url.href;
        return hqaRedirect(hqaTotal(url, site) + "/login?next=" + encodeURIComponent(back));
      }
      // every account needs a name and a username: anyone missing one finishes setting up before the boards
      if (!me.name || !me.username) {
        const back = site === "total-hq" ? url.pathname + url.search : url.href;
        return hqaRedirect(hqaTotal(url, site) + "/setup?next=" + encodeURIComponent(back));
      }
      let res = await app.fetch(request, env, ctx);
      if (res.status === 200 && (res.headers.get("Content-Type") || "").includes("text/html")) res = await hqaDecorate(res, me, url, site);
      const today = hqaDay(Date.now());
      if (hqaCookies(request).hq_v === today) return res;
      // once a day per site: count the visit and push the 90-day sign-in out again
      const now = Date.now();
      ctx.waitUntil(env.ACCOUNTS.batch([
        env.ACCOUNTS.prepare("INSERT OR IGNORE INTO visits (user_id, site, day) VALUES (?, ?, ?)").bind(me.id, site, today),
        env.ACCOUNTS.prepare("UPDATE users SET last_seen = ? WHERE id = ?").bind(now, me.id),
        env.ACCOUNTS.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").bind(now + HQA_DAYS * 864e5, me.token_hash),
      ]));
      const out = new Response(res.body, res);
      out.headers.append("Set-Cookie", hqaCookie("hq_s", hqaCookies(request).hq_s, HQA_DAYS * 86400));
      out.headers.append("Set-Cookie", hqaCookie("hq_v", today, 86400));
      return out;
    },
  };
}
// ---------- signed-in extras on every page: the account badge and the person's preferences ----------
const HQA_BOOKS = { FD: "FanDuel", DK: "DraftKings", FAN: "Fanatics", HR: "Hard Rock", MGM: "BetMGM", BR: "BetRivers" };
function hqaPrefs(me) {
  let p = {};
  try { p = JSON.parse(me.prefs || "{}") || {}; } catch (e) {}
  return {
    books: Array.isArray(p.books) ? p.books.filter(b => HQA_BOOKS[b]) : null,
    home: ["nfl", "nhl", "nba", "soc", "mlb"].includes(p.home) ? p.home : "",
    fin: !!p.fin,
    fmt: p.fmt === "dec" ? "dec" : "us",
  };
}
// My books changed on a board: keep the account's copy in step (same-site posts only)
async function hqaSavePrefs(request, env, url) {
  if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403 });
  const me = await hqaSession(request, env);
  if (!me) return new Response("Signed out", { status: 401 });
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const p = hqaPrefs(me);
  if (Array.isArray(body.books)) p.books = body.books.filter(b => HQA_BOOKS[b]);
  await env.ACCOUNTS.prepare("UPDATE users SET prefs = ? WHERE id = ?").bind(JSON.stringify(p), me.id).run();
  return new Response("{}", { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
async function hqaDecorate(res, me, url, site) {
  const p = hqaPrefs(me), acct = hqaTotal(url, site) + "/account";
  const who = JSON.stringify({ n: (me.nick || me.name || me.email || "?").trim().charAt(0).toUpperCase(), p, a: acct,
    ph: me.photo_v ? hqaTotal(url, site) + "/u/" + me.id + ".jpg?v=" + me.photo_v : "" }).replace(/</g, "\\u003c");
  // before the page's own scripts: the account's My books go where the boards read them, and changes there flow back
  const head = `<script>window.HQ_ME=${who};(function(){try{var k="hq.parlay",b=HQ_ME.p.books,ls=window.localStorage,set=Storage.prototype.setItem;
if(b){var s=JSON.parse(ls.getItem(k)||"{}");if(Array.isArray(s))s={u:0,legs:s};if(JSON.stringify(s.my||[])!==JSON.stringify(b)){s.my=b;set.call(ls,k,JSON.stringify(s));}}
var last=JSON.stringify(b||[]);Storage.prototype.setItem=function(key,v){set.apply(this,arguments);if(key!==k)return;try{var m=JSON.stringify(JSON.parse(v).my||[]);
if(m!==last){last=m;fetch("/auth/prefs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({books:JSON.parse(m)})});}}catch(e){}};}catch(e){}})();</script>`;
  // the badge sits at the end of each site's top bar; boards redraw that bar, so it's put back whenever it goes missing
  const tail = `<style>.hq-me{display:inline-flex;align-items:center;justify-content:center;flex:none;width:34px;height:34px;border-radius:50%;background:#EDEAE3;color:#08090C;
font:700 15px/1 system-ui,sans-serif;text-decoration:none;margin-left:8px;align-self:center}.hq-me{overflow:hidden}.hq-me img{width:100%;height:100%;object-fit:cover;display:block}.hq-me:focus-visible{outline:2px solid #EDEAE3;outline-offset:2px}</style>
<script>(function(){function put(){if(document.querySelector(".hq-me"))return;var a=document.createElement("a");a.className="hq-me";a.href=HQ_ME.a;if(HQ_ME.ph){var im=document.createElement("img");im.src=HQ_ME.ph;im.alt="";a.appendChild(im);}else a.textContent=HQ_ME.n;a.title="Your account";a.setAttribute("aria-label","Your account");
var t=document.getElementById("btn-refresh");if(t){t.insertAdjacentElement("afterend",a);return;}
var h=document.querySelector("header h1");if(!h)return;h.parentNode.style.position="relative";a.style.position="absolute";a.style.right="0";
a.style.top=(h.offsetTop+h.offsetHeight/2-17)+"px";h.insertAdjacentElement("afterend",a);}
put();new MutationObserver(put).observe(document.body,{childList:true,subtree:true});})();</script>`;
  let html = await res.text();
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => m + head) : head + html;
  html = html.includes("</body>") ? html.replace("</body>", tail + "</body>") : html + tail;
  const out = new Response(html, res);
  out.headers.delete("Content-Length");
  return out;
}
// ==== /HQ ACCOUNTS ====
