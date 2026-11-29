// ==== HQ ACCOUNTS (scripts/auth/gate.js, injected by scripts/auth/inject.py) ====
// Every HQ page needs a signed-in account. Total HQ owns sign-in; each sport site keeps its own
// session cookie, handed over from Total HQ with a one-time pass. Accounts live in the hq-accounts
// D1 database (binding ACCOUNTS). The lock is on for preview links, and on the real domains once GATE = "on".
const HQA_SITES = ["total-hq", "slam-hq", "slapshot-hq", "touchdown-hq", "futbol-hq", "moonshot-hq"];
const HQA_DAYS = 90;
const HQA_OPEN = /^\/(guide|privacy|login|signup|forgot|logout|unsubscribe|auth\/.*|og[^/]*\.png|favicon\.(png|ico)|apple-touch-icon\.png|email-logo\.png|robots\.txt|registry\.json)$/;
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
    "SELECT u.id, u.email, u.method, u.opt_in, u.admin, u.free_until, u.prefs, u.pw_hash IS NOT NULL has_pw, u.created_at, u.name, u.first_name, u.last_name, u.username, u.photo_v, s.token_hash, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?"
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
      if (url.pathname === "/auth/optin" && request.method === "POST") return hqaOptIn(request, env, url);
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
      if (!me.first_name || !me.last_name || !me.username) {
        const back = site === "total-hq" ? url.pathname + url.search : url.href;
        return hqaRedirect(hqaTotal(url, site) + "/setup?next=" + encodeURIComponent(back));
      }
      let res = await app.fetch(request, env, ctx);
      if (res.status === 200 && (res.headers.get("Content-Type") || "").includes("text/html")) res = await hqaDecorate(res, me, url, site, env);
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
// time zones people can pick in settings; Automatic (blank) follows the phone
const HQA_TZS = [["Pacific/Honolulu", "Honolulu"], ["America/Anchorage", "Anchorage"], ["America/Los_Angeles", "Los Angeles · Pacific"], ["America/Phoenix", "Phoenix"],
  ["America/Denver", "Denver · Mountain"], ["America/Chicago", "Chicago · Central"], ["America/New_York", "New York · Eastern"], ["America/Halifax", "Halifax"],
  ["America/Mexico_City", "Mexico City"], ["America/Bogota", "Bogotá"], ["America/Lima", "Lima"], ["America/Santiago", "Santiago"], ["America/Argentina/Buenos_Aires", "Buenos Aires"],
  ["America/Sao_Paulo", "São Paulo"], ["Europe/London", "London"], ["Europe/Dublin", "Dublin"], ["Europe/Lisbon", "Lisbon"], ["Europe/Madrid", "Madrid"], ["Europe/Paris", "Paris"],
  ["Europe/Berlin", "Berlin"], ["Europe/Amsterdam", "Amsterdam"], ["Europe/Rome", "Rome"], ["Europe/Warsaw", "Warsaw"], ["Europe/Athens", "Athens"], ["Europe/Istanbul", "Istanbul"],
  ["Europe/Moscow", "Moscow"], ["Africa/Lagos", "Lagos"], ["Africa/Johannesburg", "Johannesburg"], ["Africa/Cairo", "Cairo"], ["Asia/Riyadh", "Riyadh"], ["Asia/Dubai", "Dubai"],
  ["Asia/Karachi", "Karachi"], ["Asia/Kolkata", "India"], ["Asia/Bangkok", "Bangkok"], ["Asia/Singapore", "Singapore"], ["Asia/Manila", "Manila"], ["Asia/Shanghai", "China"],
  ["Asia/Seoul", "Seoul"], ["Asia/Tokyo", "Tokyo"], ["Australia/Perth", "Perth"], ["Australia/Adelaide", "Adelaide"], ["Australia/Brisbane", "Brisbane"],
  ["Australia/Sydney", "Sydney · Melbourne"], ["Pacific/Auckland", "Auckland"]];
// a picked time zone wins over the phone's: every date and time the page shows without naming a zone uses it
const HQA_TZ_JS = tz => tz ? `<script>(function(z){try{new Intl.DateTimeFormat("en",{timeZone:z});}catch(e){return;}
var D=Date.prototype;["toLocaleString","toLocaleDateString","toLocaleTimeString"].forEach(function(k){var f=D[k];D[k]=function(l,o){o=Object.assign({},o||{});if(!o.timeZone)o.timeZone=z;return f.call(this,l,o);};});
var I=Intl.DateTimeFormat;function W(l,o){o=Object.assign({},o||{});if(!o.timeZone)o.timeZone=z;return new I(l,o);}W.prototype=I.prototype;W.supportedLocalesOf=I.supportedLocalesOf;Intl.DateTimeFormat=W;})(${JSON.stringify(tz)});</script>` : "";
const HQA_BOOKS = { FD: "FanDuel", DK: "DraftKings", FAN: "Fanatics", HR: "Hard Rock", MGM: "BetMGM", BR: "BetRivers", KAL: "Kalshi", POLY: "Polymarket", NOV: "Novig", PX: "ProphetX" };
function hqaPrefs(me) {
  let p = {};
  try { p = JSON.parse(me.prefs || "{}") || {}; } catch (e) {}
  return {
    books: Array.isArray(p.books) ? p.books.filter(b => HQA_BOOKS[b]) : null,
    home: ["nfl", "nhl", "nba", "soc", "mlb"].includes(p.home) ? p.home : "",
    fin: !!p.fin,
    fmt: p.fmt === "dec" ? "dec" : "us",
    lang: HQA_LANGS.some(l => l[0] === p.lang) ? p.lang : "",
    tz: HQA_TZS.some(z => z[0] === p.tz) ? p.tz : "",
    seen: /^[A-Za-z0-9]{10}$/.test(p.seen || "") ? p.seen : "",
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
  if (/^[A-Za-z0-9]{10}$/.test(body.seen || "")) p.seen = body.seen;
  await env.ACCOUNTS.prepare("UPDATE users SET prefs = ? WHERE id = ?").bind(JSON.stringify(p), me.id).run();
  return new Response("{}", { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
// "What's new" on every board: the latest update email, for two weeks, until it's closed (and a way to opt in to the emails)
let HQA_NEWS = null, HQA_NEWS_AT = 0;
async function hqaLatestNews(env) {
  if (Date.now() - HQA_NEWS_AT < 5 * 60e3) return HQA_NEWS;
  HQA_NEWS_AT = Date.now();
  try {
    HQA_NEWS = await env.ACCOUNTS.prepare("SELECT id, subject, sent_at FROM news WHERE status = 'sent' AND sent_at > ? ORDER BY sent_at DESC LIMIT 1").bind(Date.now() - 14 * 864e5).first();
  } catch (e) { HQA_NEWS = null; }
  return HQA_NEWS;
}
async function hqaOptIn(request, env, url) {
  if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403 });
  const me = await hqaSession(request, env);
  if (!me) return new Response("Signed out", { status: 401 });
  await env.ACCOUNTS.prepare("UPDATE users SET opt_in = 1 WHERE id = ?").bind(me.id).run();
  return new Response("{}", { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
const HQA_NEWS_BAR = `<style>#hq-new{max-width:760px;margin:10px auto 0;padding:0 16px;font:14px/1.4 system-ui,-apple-system,sans-serif}
#hq-new .c{position:relative;display:flex;align-items:center;gap:10px 12px;flex-wrap:wrap;background:#22252C;border:1px solid rgba(227,179,65,.35);border-radius:14px;padding:12px 42px 12px 14px;color:#EDEAE3}
#hq-new .t{font-weight:800;font-size:11px;letter-spacing:.12em;color:#17191E;background:#E3B341;border-radius:6px;padding:4px 7px;flex:none}
#hq-new a.s{flex:1;min-width:180px;color:#EDEAE3;text-decoration:none;font-weight:600}#hq-new a.s span{color:#E3B341;white-space:nowrap}
#hq-new button{font:inherit;cursor:pointer;border-radius:10px}#hq-new .o{background:#EDEAE3;color:#17191E;border:0;font-weight:700;padding:9px 12px}
#hq-new .x{position:absolute;top:8px;right:8px;background:none;border:0;color:#8A909A;font-size:18px;padding:6px 8px;line-height:1}#hq-new .done{color:#4ADE80;font-weight:600}</style>
<script>(function(){var n=HQ_ME.nw;if(!n)return;function put(){if(document.getElementById("hq-new"))return;
var d=document.createElement("div");d.id="hq-new";d.innerHTML='<div class="c"><span class="t">NEW</span><a class="s" href="'+n.u+'">'+n.s.replace(/[<&]/g,"")+' <span>Read it</span></a>'
+(HQ_ME.oi?'':'<button class="o" type="button">Get update emails</button>')+'<button class="x" type="button" aria-label="Close">✕</button></div>';
document.body.insertBefore(d,document.body.firstChild);
var o=d.querySelector(".o");if(o)o.onclick=function(){fetch("/auth/optin",{method:"POST"}).then(function(r){if(r.ok){o.outerHTML='<span class="done">You\u2019re in</span>';HQ_ME.oi=1;}});};
d.querySelector(".x").onclick=function(){d.remove();HQ_ME.nw=null;fetch("/auth/prefs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({seen:n.id})});};}
put();})();</script>`;
async function hqaDecorate(res, me, url, site, env) {
  const p = hqaPrefs(me), acct = hqaTotal(url, site) + "/account";
  const nw = env ? await hqaLatestNews(env) : null, news = nw && nw.id !== p.seen ? { id: nw.id, s: nw.subject, u: hqaTotal(url, site) + "/news/" + nw.id } : null;
  const who = JSON.stringify({ n: (me.username || me.email || "?").trim().charAt(0).toUpperCase(), p, a: acct,
    ph: me.photo_v ? hqaTotal(url, site) + "/u/" + me.id + ".jpg?v=" + me.photo_v : "",
    live: HQA_LIVE_SPORT[site] || "", nw: news, oi: me.opt_in ? 1 : 0,
    lf: (HQA_LIVE_SPORT[site] === "all" ? ["nba", "nhl", "nfl", "soccer"] : HQA_LIVE_SPORT[site] ? [HQA_LIVE_SPORT[site]] : []).map(s => hqaTotal(url, site) + "/live/" + s) }).replace(/</g, "\\u003c");
  // before the page's own scripts: the account's My books go where the boards read them, and changes there flow back
  const head = HQA_TZ_JS(p.tz) + `<script>window.HQ_ME=${who};(function(){try{var k="hq.parlay",b=HQ_ME.p.books,ls=window.localStorage,set=Storage.prototype.setItem;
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
  const all = tail + HQA_NEWS_BAR + (HQA_LIVE_SPORT[site] ? HQA_LIVE : "") + (HQA_I18N_SITES[site] ? HQA_I18N() : "");
  html = html.includes("</body>") ? html.replace("</body>", () => all + "</body>") : html + all;
  const out = new Response(html, res);
  out.headers.delete("Content-Length");
  return out;
}
// ---------- live lines on the sport boards: a strip of games under way, each opening its in-game prices ----------
const HQA_LIVE_SPORT = { "slam-hq": "nba", "slapshot-hq": "nhl", "touchdown-hq": "nfl", "futbol-hq": "soccer", "total-hq": "all" };
const HQA_LIVE = `<style>
#hq-live{margin:12px 0 4px;display:flex;gap:8px;align-items:center;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch}
#hq-live::-webkit-scrollbar{display:none}
#hq-live .hql-t{flex:none;font:700 11px/1 system-ui,sans-serif;letter-spacing:.12em;color:#FF4D3D;display:flex;align-items:center;gap:6px}
#hq-live .hql-t i{width:7px;height:7px;border-radius:50%;background:#FF4D3D;animation:hqlp 1.6s ease-in-out infinite}
@keyframes hqlp{50%{opacity:.35}}@media (prefers-reduced-motion:reduce){#hq-live .hql-t i{animation:none}}
#hq-live button{flex:none;min-height:36px;padding:0 12px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.04);color:#e6edf3;font:600 13px system-ui,sans-serif;cursor:pointer}
#hql-sheet{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center}
#hql-sheet .hql-p{width:100%;max-width:560px;max-height:86vh;overflow:auto;background:#0f141b;border:1px solid rgba(255,255,255,.1);border-radius:18px 18px 0 0;padding:14px 16px 28px;color:#e6edf3;font:14px/1.4 system-ui,sans-serif}
#hql-sheet .hql-h{display:flex;justify-content:space-between;align-items:center;gap:10px;position:sticky;top:-14px;background:#0f141b;padding:6px 0 10px;margin-top:-6px}
#hql-sheet .hql-h b{font-size:18px}#hql-sheet .hql-h b span{color:#FF4D3D;font-size:11px;letter-spacing:.12em;margin-left:8px;vertical-align:middle}
#hql-sheet .hql-x{width:40px;height:40px;border-radius:50%;border:1px solid rgba(255,255,255,.14);background:none;color:#e6edf3;font-size:18px;cursor:pointer}
#hql-sheet .hql-n{color:#8b949e;font-size:12.5px;margin:0 0 6px}
#hql-sheet h4{margin:16px 0 4px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#8b949e}
#hql-sheet .hql-r{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid rgba(255,255,255,.06)}
#hql-sheet .hql-r>span{flex:1;min-width:0}
#hql-sheet .hql-r em{font-style:normal;color:#8b949e;font-size:12px;margin-left:6px}
#hql-sheet .hql-r b{font-variant-numeric:tabular-nums;white-space:nowrap}
#hql-sheet .pl-add{flex:none}
.hql-c .hql-tag{background:#d63a30;color:#fff;font:700 10px/1 system-ui,sans-serif;letter-spacing:.08em;padding:2px 5px;border-radius:4px;margin-right:6px;vertical-align:1px}
.bk.lv.hql-hide{display:none}
</style>
<script>(function(){
var SP=HQ_ME.live,FEEDS=HQ_ME.lf||[],EV=[],ALL=SP==="all",SN={nba:"Slam",nhl:"Slapshot",nfl:"Touchdown",soccer:"Futbol"},SL={nba:"NBA",nhl:"NHL",nfl:"NFL",soccer:"Soccer"},AT=0,OPEN=null,BN={DK:"DraftKings",FD:"FanDuel",MGM:"BetMGM",CZR:"Caesars",FAN:"Fanatics",ESPN:"ESPN Bet",BR:"BetRivers",HR:"Hard Rock",KAL:"Kalshi",POLY:"Polymarket",NOV:"Novig",PX:"ProphetX"};
var W={player_points:"points",player_rebounds:"rebounds",player_assists:"assists",player_threes:"threes",player_points_rebounds_assists:"pts+reb+ast",
player_goals:"goals",player_shots_on_goal:"shots on goal",player_anytime_td:"anytime TD",player_pass_yds:"pass yds",player_rush_yds:"rush yds",
player_reception_yds:"rec yds",player_receptions:"receptions",anytime_goal_scorer:"to score",player_shots_on_target:"shots on target"};

function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function dec(p){return p>0?1+p/100:1+100/-p;}
function px(p){try{if(typeof gPrice==="function")return gPrice(p);}catch(e){}return p>0?"+"+p:String(p);}
function mine(){try{return typeof PLMY!=="undefined"&&PLMY.length?PLMY:null;}catch(e){return null;}}
// best price at the books you use; if none of them has this live line, the best price anywhere
function best(r){var my=mine(),b=null,any=null;for(var k in r.p){if(!any||dec(r.p[k])>dec(r.p[any]))any=k;if(my&&my.indexOf(k)<0)continue;if(!b||dec(r.p[k])>dec(r.p[b]))b=k;}return b||any;}
function gname(e){return (e.ak||e.a)+" @ "+(e.hk||e.h);}
function team(e,r){return r.s==="home"?(e.hk||e.h):r.s==="away"?(e.ak||e.a):r.s==="draw"?"Draw":r.n;}
function pt(v){return v>0?"+"+v:String(v);}
function label(e,r){
  if(r.m==="h2h")return r.s==="draw"?"Draw":team(e,r)+" to win";
  if(r.m==="spreads")return team(e,r)+" "+pt(r.pt);
  if(r.m==="totals")return (r.s==="under"?"Under ":"Over ")+r.pt+" total";
  if(r.m==="both_teams_to_score")return "Both teams to score: "+(r.s==="no"?"No":"Yes");
  if(!W[r.m]||!r.d)return null;
  if(r.pt==null||r.m==="player_anytime_td"||r.m==="anytime_goal_scorer")return r.s==="no"||r.s==="under"?null:r.d+" "+(r.m==="player_goals"?"to score":W[r.m]);
  return r.d+" "+(r.s==="under"?"u":"o")+r.pt+" "+W[r.m];
}
function leg(e,r,lb,bk){
  var site=ALL||typeof PSITE==="undefined"?SN[e.sp]||"HQ":PSITE,g=gname(e),pr=r.p,imp=1/dec(pr[bk]);
  var a={},my=mine();for(var k in pr){if(!my||my.indexOf(k)>=0||k===bk)a[k]=pr[k];}
  return {i:site+"|"+g+"|"+lb+"|live",s:site,g:g,l:lb+" (live)",p:pr[bk],b:bk,a:a,u:e.lk||{},x:r.x||{},o:Math.round(1000*imp)/1000,k:Math.round(1000*imp)/1000,lv:1};
}
function row(e,r){
  var lb=label(e,r);if(!lb)return "";var bk=best(r);if(!bk)return "";
  var l=leg(e,r,lb,bk),on=false;try{on=PL.some(function(x){return x.i===l.i;});}catch(x){}
  return '<div class="hql-r"><span>'+esc(lb)+'</span><b>'+px(r.p[bk])+'<em>'+esc(BN[bk]||bk)+'</em></b><button class="pl-add'+(on?" on":"")+'" data-leg="'+encodeURIComponent(JSON.stringify(l))+'" aria-label="Add to parlay">'+(on?"✓":"+")+'</button></div>';
}
function sheet(){
  var s=document.getElementById("hql-sheet");
  if(OPEN==null){if(s)s.remove();document.body.style.overflow="";return;}
  var e=EV.filter(function(x){return x.id===OPEN;})[0];
  if(!e){OPEN=null;sheet();return;}
  if(!s){s=document.createElement("div");s.id="hql-sheet";s.setAttribute("role","dialog");s.setAttribute("aria-modal","true");document.body.appendChild(s);
    s.addEventListener("click",function(ev){if(ev.target===s||ev.target.closest(".hql-x")){OPEN=null;sheet();}});document.body.style.overflow="hidden";}
  var groups=[["Game lines",["h2h","spreads","totals","both_teams_to_score"]]];
  Object.keys(W).forEach(function(m){groups.push([W[m].charAt(0).toUpperCase()+W[m].slice(1),[m]]);});
  var body=groups.map(function(gr){
    var rs=e.rows.filter(function(r){return gr[1].indexOf(r.m)>=0;}).sort(function(a,b){return gr[1].indexOf(a.m)-gr[1].indexOf(b.m)||String(a.d).localeCompare(b.d)||(a.pt||0)-(b.pt||0)||String(a.s).localeCompare(b.s);});
    var h=rs.map(function(r){return row(e,r);}).join("");return h?"<h4>"+esc(gr[0])+"</h4>"+h:"";}).join("");
  var y=s.querySelector(".hql-p")?s.querySelector(".hql-p").scrollTop:0;
  s.innerHTML='<div class="hql-p"><div class="hql-h"><b>'+esc(gname(e))+'<span>LIVE</span></b><button class="hql-x" aria-label="Close">✕</button></div>'
    +'<p class="hql-n">In-game prices, updated every 30 seconds. Our 0–100 scores are for pregame, so live picks show the book’s price only.</p>'
    +(body||'<p class="hql-n">No book is taking bets on this game right now. Check back in a minute.</p>')+'</div>';
  s.querySelector(".hql-p").scrollTop=y;
}
function strip(){
  var el=document.getElementById("hq-live");
  if(!EV.length){if(el)el.remove();return;}
  var hd=document.querySelector("header");if(!hd)return;
  if(!el){el=document.createElement("div");el.id="hq-live";el.addEventListener("click",function(ev){var b=ev.target.closest("button[data-e]");if(b){OPEN=b.dataset.e;sheet();}});}
  if(el.previousElementSibling!==hd)hd.insertAdjacentElement("afterend",el);
  var h='<span class="hql-t"><i></i>LIVE</span>'+EV.map(function(e){return '<button data-e="'+esc(e.id)+'">'+(ALL?'<i style="font-style:normal;color:#8b949e;margin-right:6px">'+SL[e.sp]+'</i>':'')+esc(gname(e))+'</button>';}).join("");
  if(el.innerHTML!==h)el.innerHTML=h;
}
// on a player's card, once his game starts: his live line for the stat being viewed, with a + like before the game
var MK={nhl:{G:"player_goals",P:"player_points",S:"player_shots_on_goal"},nba:{PTS:"player_points",REB:"player_rebounds",AST:"player_assists",PRA:"player_points_rebounds_assists","3PM":"player_threes"},
nfl:{TD:"player_anytime_td",PYD:"player_pass_yds",CYD:"player_reception_yds",RYD:"player_rush_yds",REC:"player_receptions"},soccer:{G:"anytime_goal_scorer",T:"player_shots_on_target"}};
function nk(s){return String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z]/g,"");}
function find(name,m){var n=nk(name),hit=null;EV.forEach(function(e){e.rows.forEach(function(r){if(r.m!==m||nk(r.d)!==n||r.s==="under"||r.s==="no")return;var c={e:e,r:r};if(!hit||rank(c)<rank(hit))hit=c;});});return hit;}
// the most likely line first (1+ before 2+), then the better price
function rank(c){var pt=c.r.pt==null?0.5:c.r.pt,top=0;for(var k in c.r.p)top=Math.max(top,dec(c.r.p[k]));return pt*1000-top;}
function cards(){
  if(ALL||typeof LVROW==="undefined")return;var st;try{st=F.stat;}catch(x){return;}
  var m=(MK[SP]||{})[st];
  document.querySelectorAll(".bk.lv[data-lv]").forEach(function(el){
    var nx=el.nextElementSibling,old=nx&&nx.classList.contains("hql-c")?nx:null,r=LVROW[el.dataset.lv],h="";
    if(m&&r&&!el.classList.contains("fin")){var f=find(r.p.name||r.p.n,m);
      if(f){var lb=label(f.e,f.r),bk=lb&&best(f.r);if(bk){var l=leg(f.e,f.r,lb,bk),on=false;try{on=PL.some(function(x){return x.i===l.i;});}catch(x){}
        h='<button class="pl-add'+(on?" on":"")+'" data-leg="'+encodeURIComponent(JSON.stringify(l))+'" aria-label="Add to parlay">'+(on?"✓":"+")+'</button><span class="hql-tag">LIVE</span>'+esc(lb.replace(f.r.d+" ",""))+' · '+px(f.r.p[bk])+' <em>'+esc(bk)+'</em>';}}}
    // the card's own "game started, can't be added" note gives way to the live line
    el.classList.toggle("hql-hide",!!h&&/can.t be added/.test(el.textContent));
    if(!h){if(old)old.remove();return;}
    if(!old){old=document.createElement("div");old.className="bk hql-c";el.insertAdjacentElement("afterend",old);}
    if(old.innerHTML!==h)old.innerHTML=h;
  });
}
function pull(){
  if(document.hidden)return;
  Promise.all(FEEDS.map(function(u){var sp=u.split("/live/")[1];return fetch(u,{credentials:"omit"}).then(function(r){return r.json();}).then(function(d){return ((d&&d.events)||[]).map(function(e){e.sp=sp;return e;});}).catch(function(){return [];});}))
    .then(function(l){EV=[].concat.apply([],l);strip();cards();if(OPEN!=null)sheet();});
}
document.addEventListener("click",function(ev){var b=ev.target.closest&&ev.target.closest("#hql-sheet .pl-add");if(!b)return;
  // Total HQ's slip has no shared + handler, so the panel adds and removes legs itself there
  if(ALL){try{var l=JSON.parse(decodeURIComponent(b.dataset.leg));if(PL.some(function(x){return x.i===l.i;}))PL=PL.filter(function(x){return x.i!==l.i;});else PL.push(l);plSave(PL);if(typeof renderParlay==="function")renderParlay();}catch(x){}}
  setTimeout(sheet,0);});
document.addEventListener("visibilitychange",function(){if(!document.hidden)pull();});
pull();setInterval(pull,30000);
var CT=null;new MutationObserver(function(){if(!EV.length)return;if(!document.getElementById("hq-live"))strip();clearTimeout(CT);CT=setTimeout(cards,80);}).observe(document.body,{childList:true,subtree:true});
})();</script>`;
// ==== /HQ ACCOUNTS ====
