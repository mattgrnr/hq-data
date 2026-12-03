// ==== HQ ACCOUNTS (scripts/auth/gate.js, injected by scripts/auth/inject.py) ====
// Every HQ page needs a signed-in account. Total HQ owns sign-in; each sport site keeps its own
// session cookie, handed over from Total HQ with a one-time pass. Accounts live in the hq-accounts
// D1 database (binding ACCOUNTS). The lock is on for preview links, and on the real domains once GATE = "on".
const HQA_SITES = ["total-hq", "slam-hq", "slapshot-hq", "touchdown-hq", "futbol-hq", "moonshot-hq"];
const HQA_DAYS = 90;
const HQA_OPEN = /^\/(guide|privacy|terms|agree|login|signup|forgot|logout|unsubscribe|auth\/.*|og[^/]*\.png|favicon\.(png|ico)|apple-touch-icon\.png|email-logo\.png|robots\.txt|registry\.json)$/;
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
// Premium: a plan that's still running (lifetime included). Preview links can be switched with ?as=free / ?as=premium to compare.
function hqaPrem(me, request, url) {
  if (url.hostname.endsWith(".workers.dev") && ["free", "guest"].includes(hqaCookies(request).hq_as)) return false;
  return !!me && me.free_until > Date.now();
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
    "SELECT u.id, u.email, u.method, u.opt_in, u.admin, u.free_until, u.prefs, u.pw_hash IS NOT NULL has_pw, u.created_at, u.name, u.first_name, u.last_name, u.username, u.photo_v, u.terms_at, s.token_hash, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?"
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
// the old board addresses: everything now lives at total-hq.com/<sport>, so each old domain sends its visitors there,
// keeping the rest of the link (path and query) so old bookmarks and shared links land in the same spot
const HQA_MOVED = { "slam-hq": "nba", "slapshot-hq": "nhl", "touchdown-hq": "nfl", "futbol-hq": "soccer", "moonshot-hq": "mlb" };
function hqaMoved(url, site, request) {
  const key = HQA_MOVED[site];
  if (!key || request.headers.get("X-HQ-Via") === "total") return null;
  const h = url.hostname.replace(/^www\./, "");
  if (h !== site + ".com" && !(site === "futbol-hq" && h === "soccer-hq.com")) return null;
  return new Response(null, { status: 301, headers: { Location: "https://total-hq.com/" + key + (url.pathname === "/" ? "" : url.pathname) + url.search, "Cache-Control": "public, max-age=3600" } });
}
function hqaWrap(app, site, auth) {
  const inner = hqaGate(app, site, auth);
  return {
    ...inner,
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      const moved = hqaMoved(url, site, request);
      if (moved) return moved;
      // plain http never gets a page: everything moves to https first, before any cookie or form is involved
      if (url.protocol === "http:" && url.hostname !== "localhost" && !url.hostname.startsWith("127.")) {
        url.protocol = "https:";
        return hqaHarden(new Response(null, { status: 301, headers: { Location: url.href } }));
      }
      let res = await inner.fetch(request, env, ctx);
      // one address: once Total can reach the boards, its pages send people to total-hq.com/nba and friends
      if (site === "total-hq" && env.SLAM && typeof hqmHome === "function" && !/^\/(nba|nhl|nfl|soccer|mlb)(\/|$)/.test(url.pathname)) res = await hqmHome(res, url);
      return hqaHarden(res);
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
      const as = url.hostname.endsWith(".workers.dev") && url.searchParams.get("as");
      if (as === "free" || as === "premium" || as === "guest") {
        url.searchParams.delete("as");
        return hqaRedirect(url.pathname + url.search, [hqaCookie("hq_as", as, 30 * 86400)]);
      }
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
      if (!me.first_name || !me.last_name || !me.username) {
        const back = site === "total-hq" ? url.pathname + url.search : url.href;
        return hqaRedirect(hqaTotal(url, site) + "/setup?next=" + encodeURIComponent(back));
      }
      // members from before the Terms existed agree once, the same scroll-through box new sign-ups see
      if (!me.terms_at) {
        const back = site === "total-hq" ? url.pathname + url.search : url.href;
        return hqaRedirect(hqaTotal(url, site) + "/agree?next=" + encodeURIComponent(back));
      }
      me.prem = hqaPrem(me, request, url);
      me.preview = url.hostname.endsWith(".workers.dev");
      // preview only: see the page as someone who hasn't signed up yet
      me.guest = me.preview && hqaCookies(request).hq_as === "guest";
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
const HQA_BOOKS = { FD: "FanDuel", DK: "DraftKings", FAN: "Fanatics", HR: "Hard Rock", MGM: "BetMGM", CZR: "Caesars", B365: "bet365", CIR: "Circa", BR: "BetRivers", KAL: "Kalshi", POLY: "Polymarket", NOV: "Novig", PX: "ProphetX" };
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
  const who = JSON.stringify({ n: (me.username || me.email || "?").trim().charAt(0).toUpperCase(), p, a: acct,
    ph: me.photo_v ? hqaTotal(url, site) + "/u/" + me.id + ".jpg?v=" + me.photo_v : "",
    live: HQA_LIVE_SPORT[site] || "", pr: !!me.prem, g: !!me.guest, su: hqaTotal(url, site) + "/login",
    lf: (HQA_LIVE_SPORT[site] === "all" ? ["nba", "nhl", "nfl", "soccer"] : HQA_LIVE_SPORT[site] ? [HQA_LIVE_SPORT[site]] : []).map(s => hqaTotal(url, site) + "/live/" + s) }).replace(/</g, "\\u003c");
  // before the page's own scripts: the account's My books go where the boards read them, and changes there flow back
  const head = HQA_TZ_JS(p.tz) + `<script>window.HQ_ME=${who};(function(){try{var k="hq.parlay",b=HQ_ME.p.books,ls=window.localStorage,set=Storage.prototype.setItem;
if(b){var s=JSON.parse(ls.getItem(k)||"{}");if(Array.isArray(s))s={u:0,legs:s};if(JSON.stringify(s.my||[])!==JSON.stringify(b)){s.my=b;set.call(ls,k,JSON.stringify(s));}}
var last=JSON.stringify(b||[]);Storage.prototype.setItem=function(key,v){set.apply(this,arguments);if(key!==k)return;try{var m=JSON.stringify(JSON.parse(v).my||[]);
if(m!==last){last=m;fetch("/auth/prefs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({books:JSON.parse(m)})});}}catch(e){}};}catch(e){}})();</script>`;
  // the badge sits at the end of each site's top bar; boards redraw that bar, so it's put back whenever it goes missing
  const tail = `<style>.hq-me{display:inline-flex;align-items:center;justify-content:center;flex:none;width:34px;height:34px;border-radius:50%;background:#EDEAE3;color:#08090C;
font:700 15px/1 system-ui,sans-serif;text-decoration:none;margin-left:8px;align-self:center}.hq-me{overflow:hidden}.hq-me img{width:100%;height:100%;object-fit:cover;display:block}.hq-me:focus-visible{outline:2px solid #EDEAE3;outline-offset:2px}</style>
<style>.hq-me.hq-su{width:auto;padding:0 14px;border-radius:999px;background:#FF4D3D;color:#fff;font:700 13px/1 system-ui,sans-serif;white-space:nowrap}</style><script>(function(){function put(){if(document.querySelector(".hq-me"))return;var a=document.createElement("a");a.className="hq-me";a.href=HQ_ME.a;if(HQ_ME.g){a.className="hq-me hq-su";a.href=HQ_ME.su;a.textContent="Join";}else if(HQ_ME.ph){var im=document.createElement("img");im.src=HQ_ME.ph;im.alt="";a.appendChild(im);}else a.textContent=HQ_ME.n;if(!HQ_ME.g){a.title="Your account";a.setAttribute("aria-label","Your account");}
var t=document.getElementById("btn-refresh");if(t){t.insertAdjacentElement("afterend",a);return;}
var r=document.querySelector("[data-hqme]");if(r){a.style.marginLeft="0";r.appendChild(a);return;}
var h=document.querySelector("header h1");if(!h)return;h.parentNode.style.position="relative";a.style.position="absolute";a.style.right="0";
a.style.top=(h.offsetTop+h.offsetHeight/2-17)+"px";h.insertAdjacentElement("afterend",a);}
put();new MutationObserver(put).observe(document.body,{childList:true,subtree:true});})();</script>`;
  let html = await res.text();
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => m + head) : head + html;
  const all = tail + HQA_INFO + (me.prem ? "" : HQA_PLAN) + (me.preview ? HQA_PREVIEW(me.prem, me.guest) : "") + (HQA_LIVE_SPORT[site] ? HQA_LIVE : "") + (HQA_I18N_SITES[site] ? HQA_I18N() : "");
  html = html.includes("</body>") ? html.replace("</body>", () => all + "</body>") : html + all;
  const out = new Response(html, res);
  out.headers.delete("Content-Length");
  return out;
}
// ---------- the info button next to Book / Ours on a pick: a bubble pointing at it that says what the two numbers mean ----------
const HQA_INFO = `<style>
.hq-i{display:inline-flex;width:16px;height:16px;margin:0 0 0 5px;padding:0;border:0;background:none;color:var(--mute,#8b93a1);vertical-align:-3px;cursor:pointer;position:relative}
.hq-i::after{content:"";position:absolute;inset:-10px}
.hq-i::before{content:"";width:16px;height:16px;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill-rule='evenodd' d='M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0zm0 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z'/%3E%3Ccircle cx='8' cy='4.9' r='1.1'/%3E%3Crect x='7.1' y='7' width='1.8' height='5' rx='.9'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill-rule='evenodd' d='M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0zm0 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z'/%3E%3Ccircle cx='8' cy='4.9' r='1.1'/%3E%3Crect x='7.1' y='7' width='1.8' height='5' rx='.9'/%3E%3C/svg%3E") center/contain no-repeat}
.hq-i.on{color:#f4f1ea;background:#f4f1ea;border-radius:50%}.hq-i.on::before{background:#15181d;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='4.9' r='1.1'/%3E%3Crect x='7.1' y='7' width='1.8' height='5' rx='.9'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='4.9' r='1.1'/%3E%3Crect x='7.1' y='7' width='1.8' height='5' rx='.9'/%3E%3C/svg%3E") center/contain no-repeat}
#hq-tip{position:absolute;z-index:9990;width:270px;max-width:calc(100vw - 24px);padding:12px 14px;border-radius:14px;background:#f4f1ea;color:#15181d;font:500 13px/1.45 system-ui,sans-serif;text-align:left;box-shadow:0 12px 30px rgba(0,0,0,.55)}
#hq-tip::before{content:"";position:absolute;top:-7px;left:var(--ax,24px);width:14px;height:14px;background:#f4f1ea;transform:rotate(45deg);border-radius:2px}
#hq-tip.up::before{top:auto;bottom:-7px}
#hq-tip p{margin:0}#hq-tip p+p{margin-top:6px;color:#4a515b;font-size:12px}#hq-tip b{color:#000}
</style><script>(function(){
var cur=null;
function close(){var t=document.getElementById("hq-tip");if(t)t.remove();if(cur)cur.classList.remove("on");cur=null;}
function open(b){close();cur=b;b.classList.add("on");
  var t=document.createElement("div");t.id="hq-tip";t.setAttribute("role","tooltip");
  t.innerHTML="<p><b>Book</b> is the chance the odds imply, with the sportsbook’s cut removed. <b>Ours</b> is our model’s chance.</p><p>When ours is higher, that’s an edge.</p>";
  document.body.appendChild(t);
  var r=b.getBoundingClientRect(),w=t.offsetWidth,L=Math.min(Math.max(12,r.left-26),innerWidth-w-12),up=r.bottom+12+t.offsetHeight>innerHeight-90;
  t.style.left=(L+scrollX)+"px";t.style.top=(up?r.top-12-t.offsetHeight:r.bottom+12)+scrollY+"px";
  t.classList.toggle("up",up);t.style.setProperty("--ax",(r.left+r.width/2-L-7)+"px");}
// tap the button to open or close it; tap anywhere else, or scroll, to close it
document.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest(".hq-i");
  if(b){e.preventDefault();e.stopPropagation();if(cur===b)close();else open(b);return;}
  if(cur&&!(e.target.closest&&e.target.closest("#hq-tip")))close();},true);
addEventListener("scroll",function(){if(cur)close();},{passive:true});
})();</script>`;
// ---------- what a member without Premium sees: the top five per stat, the scores and the results; the rest asks them to upgrade ----------
const HQA_PLAN = `<style>
.hq-lk{filter:blur(5px);opacity:.5;pointer-events:none;user-select:none}.hq-hd{display:none!important}
html.hq-free .controls,html.hq-free .star,html.hq-free .favhead{display:none!important}
.hq-up{margin:14px 0;padding:18px 16px;border-radius:14px;border:1px solid rgba(255,77,61,.4);background:rgba(255,77,61,.07);color:#e6edf3;font:15px/1.45 system-ui,sans-serif}
.hq-up b{display:block;font-size:18px;margin-bottom:4px}.hq-up p{margin:0 0 12px;color:#aab4c0}
.hq-up a,.hqu-p a,.hqu-p button{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border-radius:999px;background:#FF4D3D;color:#fff;font:700 15px system-ui,sans-serif;text-decoration:none;border:0;cursor:pointer}
#hq-upsheet{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center}
.hqu-p{width:100%;max-width:520px;background:#0f141b;border:1px solid rgba(255,255,255,.1);border-radius:18px 18px 0 0;padding:20px 18px 30px;color:#e6edf3;font:15px/1.45 system-ui,sans-serif}
.hqu-p b{display:block;font-size:19px;margin-bottom:6px}.hqu-p p{margin:0 0 16px;color:#aab4c0}.hqu-p div{display:flex;gap:10px;flex-wrap:wrap}
.hqu-p button.no{background:transparent;color:#e6edf3;border:1px solid rgba(255,255,255,.2)}
html.hq-free .bst-more{display:none!important}
html.hq-free .pl-add,html.hq-free .bst-add{font-size:0!important;opacity:.75}
html.hq-free .pl-add::after,html.hq-free .bst-add::after{content:"";display:block;width:13px;height:13px;margin:auto;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M7 10V7a5 5 0 0 1 10 0v3h1a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1zm2 0h6V7a3 3 0 0 0-6 0z'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M7 10V7a5 5 0 0 1 10 0v3h1a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1zm2 0h6V7a3 3 0 0 0-6 0z'/%3E%3C/svg%3E") center/contain no-repeat}
.hqu-p .pl-o{display:flex;justify-content:space-between;align-items:center;width:100%;margin:0 0 10px;padding:14px 16px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:transparent;color:#e6edf3;font:15px/1.3 system-ui,sans-serif;text-align:left;cursor:pointer}
.hqu-p .pl-o.on{border-color:#FF4D3D;background:rgba(255,77,61,.08)}.hqu-p .pl-o small{display:block;color:#aab4c0;font-size:13px;margin-top:2px}
.hqu-p .pl-o s{color:#7d8794;margin-right:6px;font-size:14px}.hqu-p .pl-o em{font-style:normal;font-weight:700;font-size:17px}
.hqu-p .pl-tag{display:inline-block;margin-left:6px;padding:2px 8px;border-radius:999px;background:#2ecc71;color:#08130c;font-size:11px;font-weight:700;vertical-align:2px}
.hqu-p .pl-go{width:100%;justify-content:center;margin-top:4px}.hqu-p .pl-fine{margin:10px 0 0;font-size:12.5px;color:#7d8794;text-align:center}
</style><script>(function(){
document.documentElement.classList.add("hq-free");
// one offer everywhere: the 7-day trial, with the founding price shown against the regular one
var go=HQ_ME.g?HQ_ME.su:HQ_ME.a+"#plan",TRY="Start 7-day trial";
var WHY={board:["See the whole board","Premium opens every player on every board, with our chance next to the book’s."],
best:["See every best bet","Premium shows every edge across every sport, ready to add to your betslip."],
card:["Player cards are Premium","Every player’s projection, matchup, recent form and prices from your books."],
slip:["The Betslip builder is Premium","Build a parlay, compare its price across sportsbooks and prediction markets, and load it into your book."],
live:["Live odds are Premium","In-game prices from your books while the game is on. Live scores stay open to everyone."]};
function sheet(k){var w=WHY[k],d=document.createElement("div");d.id="hq-upsheet";
d.innerHTML='<div class="hqu-p" role="dialog" aria-modal="true"><b></b><p></p>'
+'<button type="button" class="pl-o on" data-p="year"><span>Yearly<span class="pl-tag">Founding price</span><small>$6.67 a month, billed yearly</small></span><span><s>$119.99</s><em>$79.99</em></span></button>'
+'<button type="button" class="pl-o" data-p="month"><span>Monthly<small>Billed monthly</small></span><span><s>$14.99</s><em>$9.99</em></span></button>'
+'<a class="pl-go" href="'+go+'?plan=year">'+TRY+'</a><p class="pl-fine">We’ll email you before the trial ends. The founding price stays yours as long as you’re subscribed.</p>'
+'<div><button class="no" type="button" style="margin:6px auto 0">Not now</button></div></div>';
d.querySelector("b").textContent=w[0];d.querySelector("p").textContent=w[1];
d.onclick=function(e){var o=e.target.closest(".pl-o");if(o){d.querySelectorAll(".pl-o").forEach(function(x){x.classList.toggle("on",x===o);});d.querySelector(".pl-go").href=go+"?plan="+o.dataset.p;return;}
if(e.target===d||e.target.closest(".no"))d.remove();};document.body.appendChild(d);}
document.addEventListener("click",function(e){var t=e.target;if(!t.closest||t.closest("#hq-upsheet"))return;
var u=t.closest(".hq-up a"),k=u?u.dataset.k:t.closest(".pl-add,#pl-toggle,.bst-add")?"slip":t.closest("#hq-live button")?"live":t.closest(".row[data-i] .rowtop")?"card":null;
if(!k)return;e.preventDefault();e.stopPropagation();sheet(k);},true);
// the first top rows stay open, the next three show blurred, the rest are hidden; one card sits where the lock starts
function gate(rows,top,id,k,text,at){var up=null;
rows.forEach(function(r,n){var i=at?at(r):n;r.classList.toggle("hq-lk",i>=top);r.classList.toggle("hq-hd",i>=top+3);r.classList.remove("open");if(i===top&&!up&&!r.closest(".st-list"))up=r;});
var old=document.getElementById(id);if(up&&old&&old.nextElementSibling===up)return;if(old)old.remove();if(!up)return;
var c=document.createElement("div");c.className="hq-up";c.id=id;
c.innerHTML='<b></b><p></p><a href="'+go+'" data-k="'+k+'">'+TRY+'</a>';c.querySelector("b").textContent=WHY[k][0];c.querySelector("p").textContent=text;
up.parentNode.insertBefore(c,up);}
function mark(){
gate(document.querySelectorAll(".row[data-i]"),3,"hq-up-board","board","You’re seeing the top 3 for this stat. Premium opens every player, full player cards, live odds from your books, the Betslip builder and Groups.",function(r){return +r.getAttribute("data-i");});
gate(document.querySelectorAll("#best .bst-r"),2,"hq-up-best","best","You’re seeing today’s top 2. Premium shows every edge across every sport, ready to add to the Betslip builder.");}
var q=0;function soon(){if(q)return;q=requestAnimationFrame(function(){q=0;mark();});}
mark();new MutationObserver(soon).observe(document.body,{childList:true,subtree:true});})();</script>`;
// preview links only: a pill to flip between the Premium view and the one without a plan
const HQA_PREVIEW = (prem, guest) => `<div id="hq-as" style="position:fixed;left:0;right:0;top:0;z-index:9998;background:#FFD43B;color:#08090C;padding:5px 12px;font:600 12px/1.3 system-ui,sans-serif;text-align:center" translate="no">Preview only · viewing as ${prem ? "Premium" : "not subscribed"} · <a style="color:#08090C;text-decoration:underline" href="?as=${prem ? "guest" : "premium"}">switch to ${prem ? "not subscribed" : "Premium"}</a></div><style>body{margin-top:26px!important}</style>`;
// ---------- live lines on the sport boards: a strip of games under way, each opening its in-game prices ----------
const HQA_LIVE_SPORT = { "slam-hq": "nba", "slapshot-hq": "nhl", "touchdown-hq": "nfl", "futbol-hq": "soccer", "total-hq": "all" };
const HQA_LIVE = `<style>
#hq-live{margin:12px 0 4px;display:flex;gap:8px;align-items:center;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch}
#hq-live::-webkit-scrollbar{display:none}
#hq-live .hql-t{flex:none;font:700 11px/1 system-ui,sans-serif;letter-spacing:.12em;color:#FF4D3D;display:flex;align-items:center;gap:6px}
#hq-live .hql-t i{width:7px;height:7px;border-radius:50%;background:#FF4D3D;animation:hqlp 1.6s ease-in-out infinite}
@keyframes hqlp{50%{opacity:.35}}@media (prefers-reduced-motion:reduce){#hq-live .hql-t i{animation:none}}
#hq-live button{flex:none;min-height:36px;padding:0 12px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.04);color:#e6edf3;font:600 13px system-ui,sans-serif;cursor:pointer}
/* your betslip stays in view over the live lines, so what you add shows up right away */
body:has(#hql-sheet) #plbar,body:has(#hql-sheet) #parlay{z-index:10000}
body:has(#plbar.on) #hql-sheet .hql-p,body:has(#parlay > .pl) #hql-sheet .hql-p{padding-bottom:120px}
#hql-sheet{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center}
#hql-sheet .hql-p{width:100%;max-width:560px;max-height:86vh;overflow:auto;background:#0f141b;border:1px solid rgba(255,255,255,.1);border-radius:18px 18px 0 0;padding:14px 16px 28px;color:#e6edf3;font:14px/1.4 system-ui,sans-serif}
#hql-sheet .hql-h{display:flex;justify-content:space-between;align-items:center;gap:10px;position:sticky;top:-14px;background:#0f141b;padding:6px 0 10px;margin-top:-6px}
#hql-sheet .hql-h b{font-size:18px}#hql-sheet .hql-h b span{color:#FF4D3D;font-size:11px;letter-spacing:.12em;margin-left:8px;vertical-align:middle}
#hql-sheet .hql-x{width:40px;height:40px;border-radius:50%;border:1px solid rgba(255,255,255,.14);background:none;color:#e6edf3;font-size:18px;cursor:pointer}
#hql-sheet .hql-n{color:#8b949e;font-size:12.5px;margin:0 0 6px}
#hql-sheet h4{margin:16px 0 4px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#8b949e}
#hql-sheet .hql-r{display:flex;align-items:center;gap:12px;min-height:56px;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.06)}
#hql-sheet .hql-r>span{flex:1;min-width:0}
#hql-sheet .hql-r em{display:block;font-style:normal;color:#8b949e;font-size:11.5px;text-align:right}
#hql-sheet .hql-r small{display:block;color:#8b949e;font-size:12.5px;margin-top:1px}
#hql-sheet .hql-r b{font-variant-numeric:tabular-nums;white-space:nowrap;font-size:15px;text-align:right}
#hql-sheet .pl-add{flex:none;width:44px;height:44px;border-radius:50%;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#e6edf3;font:600 22px/1 system-ui,sans-serif;display:grid;place-items:center;cursor:pointer;padding:0}
#hql-sheet .pl-add.on{background:#2fb35f;border-color:#2fb35f;color:#fff}
#hql-sheet .hql-ou{display:flex;gap:8px;flex:none}
#hql-sheet .pl-add.hql-chip{width:auto;min-width:74px;height:52px;border-radius:12px;padding:4px 8px;font:600 15px/1.15 system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;font-variant-numeric:tabular-nums}
#hql-sheet .hql-chip span{font-size:11.5px;color:#8b949e;font-weight:600}#hql-sheet .hql-chip i{font-style:normal;font-size:10.5px;color:#8b949e}
#hql-sheet .hql-chip.on span,#hql-sheet .hql-chip.on i{color:#eafff1}
#hql-sheet .hql-more{width:100%;min-height:44px;margin-top:6px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:none;color:#e6edf3;font:600 13px system-ui,sans-serif;cursor:pointer}
.hql-c .hql-tag{background:#d63a30;color:#fff;font:700 10px/1 system-ui,sans-serif;letter-spacing:.08em;padding:2px 5px;border-radius:4px;margin-right:6px;vertical-align:1px}
.bk.lv.hql-hide{display:none}
</style>
<script>(function(){
var SP=HQ_ME.live,FEEDS=HQ_ME.lf||[],EV=[],ALL=SP==="all",SN={nba:"Slam",nhl:"Slapshot",nfl:"Touchdown",soccer:"Futbol"},SL={nba:"NBA",nhl:"NHL",nfl:"NFL",soccer:"Soccer"},AT=0,OPEN=null,BN={DK:"DraftKings",FD:"FanDuel",MGM:"BetMGM",CZR:"Caesars",B365:"bet365",CIR:"Circa",FAN:"Fanatics",ESPN:"ESPN Bet",BR:"BetRivers",HR:"Hard Rock",KAL:"Kalshi",POLY:"Polymarket",NOV:"Novig",PX:"ProphetX"};
var W={player_points:"points",player_rebounds:"rebounds",player_assists:"assists",player_threes:"threes",player_points_rebounds_assists:"pts+reb+ast",
player_goals:"goals",player_shots_on_goal:"shots on goal",player_anytime_td:"anytime TD",player_pass_yds:"pass yds",player_rush_yds:"rush yds",
player_reception_yds:"rec yds",player_receptions:"receptions",anytime_goal_scorer:"to score",player_shots_on_target:"shots on target"};

function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function dec(p){return p>0?1+p/100:1+100/-p;}
function px(p){try{if(typeof gPrice==="function")return gPrice(p);}catch(e){}return p>0?"+"+p:String(p);}
function mine(){try{return typeof PLMY!=="undefined"&&PLMY.length?PLMY:null;}catch(e){return null;}}
// best price at the books you use; if none of them has this live line, the best price anywhere
function best(r){var my=mine(),b=null,any=null;for(var k in r.p){if(!any||dec(r.p[k])>dec(r.p[any]))any=k;if(my&&my.indexOf(k)<0)continue;if(!b||dec(r.p[k])>dec(r.p[b]))b=k;}return b||any;}
function gname(e){return e.sp==="soccer"?(e.hk||e.h)+" v "+(e.ak||e.a):(e.ak||e.a)+" @ "+(e.hk||e.h);}
// "DEN 54 @ 50 DET" once the score is in
// soccer reads home first (Chelsea 0 – 1 Palace); US sports read away at home (DEN 54 – 50 DET)
function gscore(e,hn,an){var h=hn||e.hk||e.h,a=an||e.ak||e.a;return !e.sc?gname(e):e.sp==="soccer"?h+" "+e.sc[1]+" – "+e.sc[0]+" "+a:a+" "+e.sc[0]+" – "+e.sc[1]+" "+h;}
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
  var top=lb,sub="";if(r.d&&lb.indexOf(r.d+" ")===0){top=r.d;sub=lb.slice(r.d.length+1);}
  return '<div class="hql-r"><span>'+esc(top)+(sub?'<small>'+esc(sub)+'</small>':'')+'</span><b>'+px(r.p[bk])+'<em>'+esc(BN[bk]||bk)+'</em></b><button class="pl-add'+(on?" on":"")+'" data-leg="'+encodeURIComponent(JSON.stringify(l))+'" aria-label="Add '+esc(lb)+' to parlay">'+(on?"✓":"+")+'</button></div>';
}
var MORE={};
// a player's over and under on one row: two price buttons, each adds that side to the parlay
function chip(e,r,word){
  var lb=label(e,r),bk=lb&&best(r);if(!bk)return "";
  var l=leg(e,r,lb,bk),on=false;try{on=PL.some(function(x){return x.i===l.i;});}catch(x){}
  return '<button class="pl-add hql-chip'+(on?" on":"")+'" data-leg="'+encodeURIComponent(JSON.stringify(l))+'" aria-label="Add '+esc(lb)+' to parlay"><span>'+(on?"✓ ":"")+word+'</span>'+px(r.p[bk])+'<i>'+esc(bk)+'</i></button>';
}
function pair(e,ov,un){
  var r=ov||un;
  return '<div class="hql-r"><span>'+esc(r.d)+'<small>'+esc(r.pt+" "+W[r.m])+'</small></span><div class="hql-ou">'+(ov?chip(e,ov,"Over"):"")+(un?chip(e,un,"Under"):"")+'</div></div>';
}
// the score (and clock, when the feed has it) on a board's live game cards
window.hqLiveCards=function(){gcards();};
function gcards(){
  document.querySelectorAll(".gc-live[data-h]").forEach(function(b){
    var e=liveFind(b.dataset.h,b.dataset.a),on=!!(e&&e.sc),c=b.parentNode;
    while(c&&!c.querySelector(".gc-teams"))c=c.parentNode;if(!c)return;
    // the score takes the place of the "v" / "@" between the names, in the title's own order; the clock sits by the LIVE tag
    var v=c.querySelector(".gc-teams span"),w=c.querySelector(".gc-when"),k=c.querySelector(".gc-clk");
    if(v){if(v.dataset.o==null)v.dataset.o=v.textContent;
      v.textContent=on?(e.sp==="soccer"?e.sc[1]+" – "+e.sc[0]:e.sc[0]+" – "+e.sc[1]):v.dataset.o;v.classList.toggle("gc-score",on);}
    if(w){if(!k){k=document.createElement("span");k.className="gc-clk";w.insertBefore(k,w.firstChild);}k.textContent=on&&e.clk?e.clk:"";k.hidden=!(on&&e.clk);}});}
// both teams match, else one of them on the same side ("Nottm Forest" vs "Nottingham Forest"): a team only plays one game at a time
function liveFind(h,a){return EV.filter(function(e){return liveSame(h,e.h,e.hk)&&liveSame(a,e.a,e.ak);})[0]||EV.filter(function(e){return liveSame(h,e.h,e.hk)||liveSame(a,e.a,e.ak);})[0];}
function liveSame(x,full,ab){function n(t){return String(t||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();}x=n(x);return !!x&&(x===n(ab)||x===n(full)||n(full).indexOf(x)>=0||x.indexOf(n(full))>=0);}
// a board's game card opens its live lines here: matched by team (DET or "Detroit Pistons", accents ignored)
window.hqLiveOpen=function(home,away){
  var e=liveFind(home,away);
  if(!e)return false;OPEN=e.id;sheet();return true;};
function sheet(){
  var s=document.getElementById("hql-sheet");
  if(OPEN==null){if(s)s.remove();document.body.style.overflow="";return;}
  var e=EV.filter(function(x){return x.id===OPEN;})[0];
  if(!e){OPEN=null;sheet();return;}
  if(!s){s=document.createElement("div");s.id="hql-sheet";s.setAttribute("role","dialog");s.setAttribute("aria-modal","true");document.body.appendChild(s);
    s.addEventListener("click",function(ev){var mo=ev.target.closest&&ev.target.closest(".hql-more");if(mo){MORE[mo.dataset.more]=1;sheet();return;}if(ev.target===s||ev.target.closest(".hql-x")){OPEN=null;sheet();}});document.body.style.overflow="hidden";}
  // game lines first (spread, total, moneyline), then each prop type; every bet shows once, at its best price
  var groups=[["Game lines",["spreads","totals","h2h","both_teams_to_score"]]];
  Object.keys(W).forEach(function(m){groups.push([W[m].charAt(0).toUpperCase()+W[m].slice(1),[m]]);});
  var body=groups.map(function(gr){
    var rs=e.rows.filter(function(r){return gr[1].indexOf(r.m)>=0;}).sort(function(a,b){return gr[1].indexOf(a.m)-gr[1].indexOf(b.m)||String(a.d).localeCompare(b.d)||(a.pt||0)-(b.pt||0)||String(a.s).localeCompare(b.s);});
    if(gr[0]==="Game lines"){
      // spread, total and moneyline: one row each, both sides as price buttons
      var gl=[["spreads","Spread",function(r){return team(e,r)+" "+pt(r.pt);}],["totals","Total",function(r){return (r.s==="under"?"Under ":"Over ")+r.pt;}],["h2h","Moneyline",function(r){return r.s==="draw"?"Draw":team(e,r);}],["both_teams_to_score","Both teams score",function(r){return r.s==="no"?"No":"Yes";}]];
      var out=gl.map(function(g){var side={};rs.forEach(function(r){if(r.m!==g[0])return;var bk=best(r);if(!bk)return;var c=side[r.s];if(!c||dec(r.p[bk])>dec(c.p[best(c)]))side[r.s]=r;});
        var ks=["away","home","draw","over","under","yes","no"].filter(function(s){return side[s];});if(!ks.length)return "";
        return '<div class="hql-r"><span>'+esc(g[1])+'</span><div class="hql-ou">'+ks.map(function(s){return chip(e,side[s],esc(g[2](side[s])));}).join("")+'</div></div>';}).join("");
      return out?"<h4>"+esc(gr[0])+"</h4>"+out:"";
    }
    if(rs.some(function(r){return r.s==="over"||r.s==="under";})){
      // over/under props: one row per player and line, the better price kept when two books post the same side
      var pp={},order=[];
      rs.forEach(function(r){if(r.s!=="over"&&r.s!=="under")return;var k=r.d.toLowerCase()+"|"+r.pt,c=pp[k]||(pp[k]={},order.push(k),pp[k]),bk=best(r);if(!bk)return;
        var cur=c[r.s];if(!cur||dec(r.p[bk])>dec(cur.p[best(cur)]))c[r.s]=r;});
      var keyp=e.id+"|"+gr[0],allp=MORE[keyp],showp=allp?order:order.slice(0,6);
      if(!order.length)return "";
      return "<h4>"+esc(gr[0])+"</h4>"+showp.map(function(k){return pair(e,pp[k].over,pp[k].under);}).join("")
        +(order.length>showp.length?'<button class="hql-more" data-more="'+esc(keyp)+'">Show all '+order.length+'</button>':"");
    }
    var seen={},keep=[];
    rs.forEach(function(r){var lb=label(e,r),bk=lb&&best(r);if(!bk)return;var k=lb.toLowerCase();
      if(seen[k]!=null){if(dec(r.p[bk])>dec(keep[seen[k]].r.p[best(keep[seen[k]].r)]))keep[seen[k]]={r:r};return;}seen[k]=keep.length;keep.push({r:r});});
    if(!keep.length)return "";
    var key=e.id+"|"+gr[0],all=MORE[key]||gr[0]==="Game lines",show=all?keep:keep.slice(0,6);
    return "<h4>"+esc(gr[0])+"</h4>"+show.map(function(x){return row(e,x.r);}).join("")
      +(keep.length>show.length?'<button class="hql-more" data-more="'+esc(key)+'">Show all '+keep.length+'</button>':"");}).join("");
  var y=s.querySelector(".hql-p")?s.querySelector(".hql-p").scrollTop:0;
  s.innerHTML='<div class="hql-p"><div class="hql-h"><b>'+esc(gscore(e))+'<span>'+(e.clk?esc(e.clk):'LIVE')+'</span></b><button class="hql-x" aria-label="Close">✕</button></div>'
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
  var h='<span class="hql-t"><i></i>LIVE</span>'+EV.map(function(e){return '<button data-e="'+esc(e.id)+'">'+(ALL?'<i style="font-style:normal;color:#8b949e;margin-right:6px">'+SL[e.sp]+'</i>':'')+esc(gscore(e))+'</button>';}).join("");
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
var RT=0;
function pull(){
  if(document.hidden)return;
  // each sport shows as soon as its own feed answers, so one slow league never holds up the rest
  var got={};
  FEEDS.forEach(function(u){var sp=u.split("/live/")[1];fetch(u,{credentials:"omit"}).then(function(r){return r.json();}).then(function(d){
    got[sp]=((d&&d.events)||[]).map(function(e){e.sp=sp;return e;});
    EV=[].concat.apply([],FEEDS.map(function(x){var s=x.split("/live/")[1];return got[s]||EV.filter(function(e){return e.sp===s;});}));
    strip();cards();gcards();if(OPEN!=null)sheet();
    // an old copy shows the games right away; a fresh one is on its way, so ask again shortly
    if(d&&d.stale&&!RT)RT=setTimeout(function(){RT=0;pull();},4000);}).catch(function(){});});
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
