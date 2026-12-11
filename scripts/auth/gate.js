// ==== HQ ACCOUNTS (scripts/auth/gate.js, injected by scripts/auth/inject.py) ====
// Every HQ page needs a signed-in account. Total HQ owns sign-in; each sport site keeps its own
// session cookie, handed over from Total HQ with a one-time pass. Accounts live in the hq-accounts
// D1 database (binding ACCOUNTS). The lock is on for preview links, and on the real domains once GATE = "on".
// everyone agrees again when the Terms change in a way that matters
const HQA_TERMS_AT = Date.parse("2026-12-06T18:00:00Z");
function hqaAgreed(me) { return !!me.terms_at && me.terms_at >= HQA_TERMS_AT; }
const HQA_SITES = ["total-hq", "slam-hq", "slapshot-hq", "touchdown-hq", "futbol-hq", "moonshot-hq"];
const HQA_DAYS = 90;
const HQA_OPEN = /^\/(?:(?:nba|nhl|nfl|soccer|mlb)\/(?=favicon|apple-touch-icon))?(guide|privacy|terms|agree|login|signup|forgot|logout|unsubscribe|auth\/.*|og[^/]*\.png|favicon(-\d+x\d+)?\.(png|ico)|apple-touch-icon(-\d+x\d+)?(-precomposed)?\.png|email-logo\.png|robots\.txt|registry\.json)$/;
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
      // signed in: every page (terms, privacy, how HQ works…) wears the account's theme, even if this browser's cookie is older
      if (site === "total-hq" && request.method === "GET" && hqaCookies(request).hq_s && /text\/html/.test(res.headers.get("Content-Type") || "")) {
        const html = await res.text();
        const me = html.includes("})(null);</script>") ? await hqaSession(request, env).catch(() => null) : null, th = me && hqaPrefs(me).theme;
        res = new Response(th ? html.replace("})(null);</script>", () => "})(" + JSON.stringify(th) + ");</script>") : html, res);
      }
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
      // members who haven't agreed to the latest Terms see the same scroll-through box new sign-ups see
      if (!hqaAgreed(me)) {
        const back = site === "total-hq" ? url.pathname + url.search : url.href;
        return hqaRedirect(hqaTotal(url, site) + "/agree?next=" + encodeURIComponent(back));
      }
      let res = await app.fetch(request, env, ctx);
      if (res.status === 200 && (res.headers.get("Content-Type") || "").includes("text/html")) res = await hqaDecorate(res, me, url, site, request);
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
// ---------- themes: Slate for everyone at first (signed out too), or Match my device, Slate, Black or Light, picked in Preferences behind the gear ----------
const HQA_THEMES = [["auto", "Match my device"], ["slate", "Slate"], ["black", "Black"], ["light", "Light"]];
const hqaTheme = v => HQA_THEMES.some(x => x[0] === v) && v !== "auto" ? String(v) : "";
const HQA_THEME_CSS = `<style id="hq-theme">
html[data-hqt=slate]{--void:#0f141b;--lift:rgba(255,255,255,.04);--rule:rgba(255,255,255,.09);--paper:#e6edf3;--mute:#8b949e}
html[data-hqt=black]{--bg:#08090C;--panel:#111317;--panel2:#17191e;--card:#141619;--line:rgba(255,255,255,.08)}
html[data-hqt=light]{color-scheme:light;--void:#D9DFE7;--paper:#141B25;--mute:#4E5968;--dim:#8792A0;--rule:rgba(20,27,37,.22);--lift:rgba(255,255,255,.7);--open:#0B7A5C;
--bg:#D9DFE7;--panel:#FFFFFF;--panel2:#E4E9EF;--card:#FFFFFF;--ink:#141B25;--line:#AFBACA;--faint:#4E5968;--fringe:#4E5968;--long:#7D8898;--strong:#0B7A5C;--turf:#0B7A5C}
html[data-hqt=light] body{background:#D9DFE7;color:#141B25}
html[data-hqt=light] #plbar .pl-head,html[data-hqt=light] #plbar .pl-box,html[data-hqt=light] #plbar .pl-box .pl-head,html[data-hqt=light] #plbar .pl-toast{background:#fff;color:#141B25}html[data-hqt=light] #plbar .pl-head,html[data-hqt=light] #plbar .pl-box,html[data-hqt=light] #plbar .pl-toast{border:1.5px solid #0B7A5C;box-shadow:0 10px 30px rgba(20,27,37,.22)}html[data-hqt=light] #plbar .pl-box .pl-head{border:0;box-shadow:none}html[data-hqt=light] #plbar .pl-head .pl-grab{background:#AFBACA}html[data-hqt=light] #plbar .pl-head b,html[data-hqt=light] #plbar .pl-leg a,html[data-hqt=light] #plbar .pl-link{color:#0B7A5C}html[data-hqt=light] #plbar .pl-bk.on{background:rgba(11,122,92,.10);border-color:#0B7A5C}html[data-hqt=light] #plbar .pl-go,html[data-hqt=light] #plbar .pl-chip.on{background:#0B7A5C;border-color:#0B7A5C;color:#fff}html[data-hqt=light] #plbar .pl-save{color:#fff}html[data-hqt=light] #parlay > .pl,html[data-hqt=light] #parlay.open .pl-top{background:#fff}html[data-hqt=light] #parlay > .pl{border:1.5px solid #0B7A5C;box-shadow:0 10px 30px rgba(20,27,37,.22)}html[data-hqt=light] #parlay .pl-grab{background:#AFBACA}html[data-hqt=light] #parlay > .pl.lost,html[data-hqt=light] #parlay.open > .pl.lost .pl-top{background:#FFF1F1}html[data-hqt=light] #parlay > .pl.lost{border-color:#C24141}html[data-hqt=light] .pl-bk.on{background:rgba(11,122,92,.10);border-color:#0B7A5C}html[data-hqt=light] .lv.fn{background:#3a3f48;color:#E6EDF3}html[data-hqt=light] .gm .pr .a:not(.fav),html[data-hqt=light] .gm .pr .h:not(.fav){background:#8E9AAB}html[data-hqt=light] .gm .pr .d:not(.fav){background:#BCC5D0}html[data-hqt=light] #plbar .pl-no,html[data-hqt=light] #plbar .pl-warn{color:#A15C00}
html[data-hqt=light] button,html[data-hqt=light] .chip,html[data-hqt=light] .pos,html[data-hqt=light] .tab,html[data-hqt=light] .pl-add,html[data-hqt=light] .bk{border-color:#AFBACA}
html[data-hqt=light] .navbtn,html[data-hqt=light] .sportwrap button,html[data-hqt=light] .sportwrap>a{background:#fff!important;border:1.5px solid #8E9AAB!important;color:#141B25!important;box-shadow:0 1px 2px rgba(20,27,37,.12)}
html[data-hqt=light] .posrow .pos{background:#fff!important;border:1.5px solid #8E9AAB!important;color:#2A3441!important}
html[data-hqt=light] .lane .st:has(.chev),html[data-hqt=light] .fin-row{background:#fff;border:1.5px solid #8E9AAB;border-radius:999px;padding:6px 10px 6px 12px;color:#141B25!important;box-shadow:0 1px 2px rgba(20,27,37,.12)}
html[data-hqt=light] .lane .st:has(.chev) .chev{color:#0B7A5C}
html[data-hqt=light] .posrow .pos.on{background:#141B25!important;border-color:#141B25!important;color:#fff!important}
html[data-hqt=black] body{background:#08090C}
html[data-hqt=slate] body{background:#0f141b}
html[data-hqt=light] #app .row.scored,html[data-hqt=light] #app .row.scored.open{background:linear-gradient(180deg,rgba(11,122,92,.17),rgba(11,122,92,.10)),var(--panel);box-shadow:inset 5px 0 0 #0B7A5C,inset 0 0 0 1.5px rgba(11,122,92,.45),0 1px 2px rgba(24,32,43,.06)}
html[data-hqt=light] #app .tdtag{background:#0B7A5C;color:#fff;box-shadow:none}
html[data-hqt=light] #app .bk.lv .lv-v.hit,html[data-hqt=light] #app .bk.lv .lv-v.hit b,html[data-hqt=light] #app .lg-c.hit .lg-v,html[data-hqt=light] #app .lu-starting,html[data-hqt=light] #app .bb-num,html[data-hqt=light] #app .bk.lv .lv-chip.hit,html[data-hqt=light] #app .bk.lv .lv-ic.hit{color:#0B7A5C}
html[data-hqt=light] #app .bk.lv .lv-chip.hit{background:rgba(11,122,92,.10)}
html[data-hqt=light] .hq-me{background:#18202B;color:#F6F8FB}
html[data-hqt=light] #app .row{background:var(--panel);box-shadow:inset 0 0 0 1px var(--line),0 1px 2px rgba(24,32,43,.05)}html[data-hqt=light] #app .row.open{box-shadow:inset 0 0 0 1px #AEB8C5,0 6px 18px rgba(24,32,43,.10)}
html[data-hqt=light] #hq-live button{border-color:rgba(24,32,43,.16);background:#F6F8FB;color:#18202B}html[data-hqt=light] #hq-live button span,html[data-hqt=light] #hq-live button i{color:#5A6574}
</style>`;
// set before the page paints so it never flashes the wrong colors; Match my device follows the device as it switches
const hqaThemeScript = t => `<script>(function(t){var d=document.documentElement,q=matchMedia("(prefers-color-scheme: light)");
if(t===null){var m=/(?:^|; )hq_t=([a-z]*)/.exec(document.cookie);t=m?m[1]:"slate";}else document.cookie="hq_t="+t+"; Path=/; Max-Age=31536000; Secure; SameSite=Lax";
function s(){var v=t&&t!=="auto"?t:(q.matches?"light":"slate");d.setAttribute("data-hqt",v);var c={slate:"#0f141b",black:"#08090C",light:"#D9DFE7"}[v],e=document.querySelector('meta[name="theme-color"]');if(e)e.content=c;}
s();if((!t||t==="auto")&&q.addEventListener)q.addEventListener("change",s);window.HQ_THEME=function(v){t=v;document.cookie="hq_t="+v+"; Path=/; Max-Age=31536000; Secure; SameSite=Lax";s();if((!v||v==="auto")&&q.addEventListener)q.addEventListener("change",s);};document.addEventListener("DOMContentLoaded",s);})(${t == null ? "null" : JSON.stringify(t)});</script>`;
const HQA_THEME_JS = t => hqaThemeScript(t) + HQA_THEME_CSS;
const HQA_BOOKS = { FD: "FanDuel", DK: "DraftKings", FAN: "Fanatics", HR: "Hard Rock", MGM: "BetMGM", CZR: "Caesars", B365: "bet365", CIR: "Circa", BR: "BetRivers", TSB: "theScore Bet", KAL: "Kalshi", POLY: "Polymarket", NOV: "Novig", PX: "ProphetX" };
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
    theme: hqaTheme(p.theme),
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
  if (typeof body.theme === "string") p.theme = hqaTheme(body.theme);
  await env.ACCOUNTS.prepare("UPDATE users SET prefs = ? WHERE id = ?").bind(JSON.stringify(p), me.id).run();
  return new Response("{}", { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
// tapping your picture opens a small menu: your account, your preferences, sign out (boards and the account pages share it)
const HQA_MENU = `<script>(function(){var base=HQ_ME.a.split("/account")[0];
function close(){var m=document.getElementById("hq-mm");if(m)m.remove();}
document.addEventListener("click",function(ev){var a=ev.target.closest&&ev.target.closest(".hq-me");var m=document.getElementById("hq-mm");
  if(m&&!ev.target.closest("#hq-mm")){close();if(!a)return;ev.preventDefault();return;}if(!a)return;ev.preventDefault();
  document.querySelectorAll(".sportmenu.open").forEach(function(x){x.classList.remove("open");});
  m=document.createElement("div");m.id="hq-mm";m.setAttribute("role","menu");
  m.innerHTML='<a role="menuitem" href="'+HQ_ME.a+'">My account</a><a role="menuitem" href="'+base+'/account/settings">Preferences</a><form method="post" action="'+base+'/logout"><button role="menuitem" type="submit"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>Sign out</button></form>';
  document.body.appendChild(m);var r=a.getBoundingClientRect();m.style.top=(r.bottom+8+scrollY)+"px";m.style.right=Math.max(12,innerWidth-r.right)+"px";});
document.addEventListener("keydown",function(e){if(e.key==="Escape")close();});
// the boards' HQ button stops its click from bubbling, so catch it on the way down: one menu open at a time
document.addEventListener("click",function(ev){if(ev.target.closest&&ev.target.closest("#btn-sports"))close();},true);
})();</script><style>#hq-mm{position:absolute;z-index:9995;min-width:200px;padding:6px;border-radius:14px;background:#161b22;border:1px solid rgba(255,255,255,.12);box-shadow:0 14px 34px rgba(0,0,0,.5);font:600 15px/1.2 system-ui,sans-serif}
#hq-mm a,#hq-mm button{display:block;width:100%;text-align:left;padding:12px 14px;border:0;border-radius:10px;background:none;color:#e6edf3;font:inherit;text-decoration:none;cursor:pointer}
#hq-mm a:hover,#hq-mm button:hover,#hq-mm a:focus-visible,#hq-mm button:focus-visible{background:rgba(255,255,255,.07)}#hq-mm form{margin:8px 0 0;padding-top:8px;border-top:1px solid rgba(255,255,255,.14)}#hq-mm button{display:flex;align-items:center;gap:8px;color:#8b949e;font-weight:500;font-size:14px}
html[data-hqt=black] #hq-mm{background:#111317}html[data-hqt=light] #hq-mm{background:#fff;border-color:#AFBACA;box-shadow:0 14px 34px rgba(20,27,37,.2)}
html[data-hqt=light] #hq-mm a{color:#141B25}html[data-hqt=light] #hq-mm a:hover{background:#EEF1F5}html[data-hqt=light] #hq-mm form{border-color:#D5DCE4}html[data-hqt=light] #hq-mm button{color:#4E5968}</style></style>`;
// BetRivers and BetMGM run a site per state: book links follow the state Cloudflare says the visitor is in (used, never stored).
// No state (VPN, outside the US): the links stay as they are. A state the book isn't in: its main page
const HQA_BR_ST = ["az", "co", "ia", "il", "in", "la", "md", "mi", "nj", "ny", "oh", "pa", "va", "wv"];
const HQA_MGM_ST = ["az", "co", "ia", "il", "in", "ks", "ky", "la", "ma", "md", "mi", "nc", "nj", "ny", "oh", "pa", "tn", "va", "wv", "wy"];
function hqaStateJs(request) {
  const cf = (request && request.cf) || {}, st = cf.country === "US" && /^[A-Z]{2}$/.test(cf.regionCode || "") ? cf.regionCode.toLowerCase() : "";
  if (!st) return "";
  return `<script>(function(){var st="${st}",br=${JSON.stringify(HQA_BR_ST)},mgm=${JSON.stringify(HQA_MGM_ST)};
function fix(h){var u;try{u=new URL(h,location.href);}catch(e){return h;}var n=u.hostname;
if(/^([a-z]{2}\.|www\.)?betrivers\.com$/.test(n)){if(br.indexOf(st)>=0){u.hostname=st+".betrivers.com";return u.href;}return "https://www.betrivers.com/";}
if(/^sports\.([a-z]{2}\.)?betmgm\.com$/.test(n)){u.hostname=mgm.indexOf(st)>=0?"sports."+st+".betmgm.com":"sports.betmgm.com";return u.href;}
return h;}
window.HQ_BKFIX=fix;
document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(!a)return;var h=fix(a.href);if(h!==a.href)a.href=h;},true);
var op=window.open;window.open=function(h){var a=[].slice.call(arguments);if(typeof h==="string")a[0]=fix(h);return op.apply(window,a);};})();</script>`;
}
async function hqaDecorate(res, me, url, site, request) {
  const p = hqaPrefs(me), acct = hqaTotal(url, site) + "/account";
  const who = JSON.stringify({ id: me.id, n: (me.username || me.email || "?").trim().charAt(0).toUpperCase(), p, a: acct,
    ph: me.photo_v ? hqaTotal(url, site) + "/u/" + me.id + ".jpg?v=" + me.photo_v : "",
    live: HQA_LIVE_SPORT[site] || "",
    lf: (HQA_LIVE_SPORT[site] === "all" ? ["nba", "nhl", "nfl", "soccer"] : HQA_LIVE_SPORT[site] ? [HQA_LIVE_SPORT[site]] : []).map(s => hqaTotal(url, site) + "/live/" + s) }).replace(/</g, "\\u003c");
  // before the page's own scripts: each account keeps its own betslip on a shared device (another account's is set aside, not shown), and the account's My books go where the boards read them, changes there flowing back
  const head = HQA_THEME_JS(p.theme) + HQA_TZ_JS(p.tz) + hqaStateJs(request) + `<script>window.HQ_ME=${who};(function(){try{var k="hq.parlay",b=HQ_ME.p.books,ls=window.localStorage,set=Storage.prototype.setItem;
var w=ls.getItem(k+".who"),id=HQ_ME.id;if(w&&w!==id){var cur=ls.getItem(k);if(cur!==null)set.call(ls,k+"@"+w,cur);var mine=ls.getItem(k+"@"+id);if(mine!==null){set.call(ls,k,mine);ls.removeItem(k+"@"+id);}else ls.removeItem(k);}if(w!==id)set.call(ls,k+".who",id);
if(b){var s=JSON.parse(ls.getItem(k)||"{}");if(Array.isArray(s))s={u:0,legs:s};if(JSON.stringify(s.my||[])!==JSON.stringify(b)){s.my=b;set.call(ls,k,JSON.stringify(s));}}
var last=JSON.stringify(b||[]);Storage.prototype.setItem=function(key,v){set.apply(this,arguments);if(key!==k)return;try{var m=JSON.stringify(JSON.parse(v).my||[]);
if(m!==last){last=m;fetch("/auth/prefs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({books:JSON.parse(m)})});}}catch(e){}};}catch(e){}})();</script>`;
  // the badge sits at the end of each site's top bar; boards redraw that bar, so it's put back whenever it goes missing
  const tail = `<style>.hq-me{display:inline-flex;align-items:center;justify-content:center;flex:none;width:34px;height:34px;border-radius:50%;background:var(--paper,#EDEAE3);color:var(--void,#08090C);
font:700 15px/1 system-ui,sans-serif;text-decoration:none;margin-left:8px;align-self:center}.hq-me{overflow:hidden}.bar h1{flex-wrap:nowrap!important;white-space:nowrap}.hq-me img{width:100%;height:100%;object-fit:cover;display:block}.hq-me:focus-visible{outline:2px solid #EDEAE3;outline-offset:2px}</style>
<script>(function(){function put(){if(document.querySelector(".hq-me"))return;var a=document.createElement("a");a.className="hq-me";a.href=HQ_ME.a;if(HQ_ME.ph){var im=document.createElement("img");im.src=HQ_ME.ph;im.alt="";a.appendChild(im);}else a.textContent=HQ_ME.n;a.title="Your account";a.setAttribute("aria-label","Your account");
place(a);}
function place(a){var t=document.querySelector('#btn-refresh[aria-label="Refresh"]')||document.querySelector(".hero #btn-results");if(t){t.insertAdjacentElement("afterend",a);return;}
var r=document.querySelector("[data-hqme]");if(r){a.style.marginLeft="0";r.appendChild(a);return;}
var nb=document.querySelector(".hero .navbar");if(nb){nb.appendChild(a);return;}
var h=document.querySelector("header h1");if(!h)return;h.parentNode.style.position="relative";a.style.position="absolute";a.style.right="0";
a.style.top=(h.offsetTop+h.offsetHeight/2-17)+"px";h.insertAdjacentElement("afterend",a);}
put();new MutationObserver(put).observe(document.body,{childList:true,subtree:true});
})();</script>${HQA_MENU}
`;
  // once per device, members who haven't picked a theme hear that they can
  const note = p.theme ? "" : `<style>#hq-thn{position:fixed;left:12px;right:12px;bottom:calc(14px + env(safe-area-inset-bottom));z-index:9000;max-width:420px;margin:0 auto;display:flex;align-items:center;gap:12px;padding:12px 12px 12px 16px;border-radius:14px;background:#EDEAE3;color:#08090C;font:500 14px/1.35 system-ui,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.45)}
#hq-thn p{margin:0;flex:1}#hq-thn a{flex:none;font-weight:700;color:#08090C}#hq-thn button{flex:none;width:32px;height:32px;border:0;border-radius:50%;background:rgba(0,0,0,.08);color:#08090C;font-size:15px;cursor:pointer}
html[data-hqt=light] #hq-thn{background:#18202B;color:#F6F8FB}html[data-hqt=light] #hq-thn a,html[data-hqt=light] #hq-thn button{color:#F6F8FB}html[data-hqt=light] #hq-thn button{background:rgba(255,255,255,.12)}</style>
<script>(function(){try{if(localStorage.getItem("hq.thn"))return;}catch(e){return;}var d=document.createElement("div");d.id="hq-thn";d.setAttribute("role","status");
d.innerHTML='<p>New: pick your theme, Slate, Black, Light or Match my device.</p><a href="'+HQ_ME.a.split("/account")[0]+'/account/settings#theme">Choose</a><button type="button" aria-label="Close">✕</button>';
function done(){try{localStorage.setItem("hq.thn","1");}catch(e){}d.remove();}d.querySelector("button").onclick=done;d.querySelector("a").addEventListener("click",done);
setTimeout(function(){document.body.appendChild(d);},1200);})();</script>`;
  let html = await res.text();
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => m + head) : head + html;
  const all = tail + note + HQA_INFO + (HQA_LIVE_SPORT[site] ? HQA_LIVE : "") + (HQA_I18N_SITES[site] ? HQA_I18N() : "");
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
  t.innerHTML="<p><b>Book</b> is the chance the odds imply, with the sportsbook’s cut removed. <b>HQ</b> is our model’s chance.</p><p>When HQ’s is higher by 5 points or more, we tag it as an edge.</p>"+(typeof GKIND!=="undefined"&&GKIND==="soccer"?"<p>When a book offers the under, you’ll see both sides.</p>":"");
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
#hql-sheet .hql-h{display:block;position:sticky;top:-14px;background:#0f141b;padding:6px 0 8px;margin-top:-6px;z-index:1}
#hql-sheet .hql-hr{display:flex;justify-content:space-between;align-items:center;gap:10px}
#hql-sheet .hql-age{margin:2px 0 0;color:#8b949e;font-size:12px;display:flex;align-items:center;gap:6px}
#hql-sheet .hql-age i{width:6px;height:6px;border-radius:50%;background:#2fb35f}
#hql-sheet .hql-tabs{display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;margin:10px -16px 0;padding:0 16px}
#hql-sheet .hql-tabs::-webkit-scrollbar{display:none}
#hql-sheet .hql-tab{flex:none;min-height:36px;padding:0 14px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:none;color:#e6edf3;font:600 13px system-ui,sans-serif;cursor:pointer}
#hql-sheet .hql-tab.on{background:#e6edf3;border-color:#e6edf3;color:#0f141b}
#hql-sheet h4{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
#hql-sheet h4 span{text-transform:none;letter-spacing:0;font-size:12px;font-weight:500;color:#8b949e;text-align:right}
#hql-sheet .hql-r em.hql-tk{display:block;font-style:normal;color:#8b949e;font-size:12.5px;margin-top:2px;text-align:left}
#hql-sheet .hql-r .hql-tk b{color:#e6edf3;font-size:12.5px;text-align:left}#hql-sheet .hql-r .hql-tk b.g{color:#3fb950}
#hql-sheet .hql-gl{display:flex;gap:8px;padding:2px 0 6px}#hql-sheet .hql-gl .pl-add.hql-chip,#hql-sheet .hql-gl .hql-lk{flex:1}
#hql-sheet .hql-lk{flex:none;min-width:74px;height:52px;border-radius:12px;border:1px solid rgba(255,255,255,.07);display:flex;flex-direction:column;align-items:center;justify-content:center;color:#6e7681;font:600 15px/1.15 system-ui,sans-serif}
#hql-sheet .hql-lk span{font-size:11.5px}#hql-sheet .hql-lk i{font-style:normal;font-size:10.5px}
#hql-sheet .hql-ft{margin-top:18px;padding-top:12px;border-top:1px solid rgba(255,255,255,.06)}
/* the sheet wears the member's theme: Black and Light here, Slate is its own colors */
html[data-hqt=black] #hql-sheet .hql-p,html[data-hqt=black] #hql-sheet .hql-h{background:#08090C;color:#EDEAE3}
html[data-hqt=black] #hql-sheet .hql-p{border-color:rgba(237,234,227,.12)}
html[data-hqt=black] #hql-sheet .hql-n,html[data-hqt=black] #hql-sheet h4,html[data-hqt=black] #hql-sheet h4 span,html[data-hqt=black] #hql-sheet .hql-age,html[data-hqt=black] #hql-sheet .hql-r small,html[data-hqt=black] #hql-sheet .hql-r em.hql-tk,html[data-hqt=black] #hql-sheet .hql-chip span,html[data-hqt=black] #hql-sheet .hql-chip i{color:#8A909A}
html[data-hqt=black] #hql-sheet .hql-r .hql-tk b,html[data-hqt=black] #hql-sheet .hql-x,html[data-hqt=black] #hql-sheet .hql-tab,html[data-hqt=black] #hql-sheet .pl-add{color:#EDEAE3}
html[data-hqt=black] #hql-sheet .hql-tab.on{background:#EDEAE3;border-color:#EDEAE3;color:#08090C}
html[data-hqt=black] #hql-sheet .pl-add.on{background:#2fb35f;border-color:#2fb35f;color:#fff}
html[data-hqt=black] #hql-sheet .hql-chip.on span,html[data-hqt=black] #hql-sheet .hql-chip.on i{color:#eafff1}
html[data-hqt=light] #hql-sheet .hql-p,html[data-hqt=light] #hql-sheet .hql-h{background:#F6F8FB;color:#18202B}
html[data-hqt=light] #hql-sheet .hql-p{border-color:rgba(24,32,43,.14)}
html[data-hqt=light] #hql-sheet .hql-n,html[data-hqt=light] #hql-sheet h4,html[data-hqt=light] #hql-sheet h4 span,html[data-hqt=light] #hql-sheet .hql-age,html[data-hqt=light] #hql-sheet .hql-r small,html[data-hqt=light] #hql-sheet .hql-r em.hql-tk,html[data-hqt=light] #hql-sheet .hql-chip span,html[data-hqt=light] #hql-sheet .hql-chip i{color:#5A6574}
html[data-hqt=light] #hql-sheet .hql-r .hql-tk b,html[data-hqt=light] #hql-sheet .hql-x,html[data-hqt=light] #hql-sheet .hql-tab,html[data-hqt=light] #hql-sheet .pl-add{color:#18202B}
html[data-hqt=light] #hql-sheet .hql-tab.on{background:#18202B;border-color:#18202B;color:#F6F8FB}
html[data-hqt=light] #hql-sheet .pl-add.on{background:#0B7A5C;border-color:#0B7A5C;color:#fff}
html[data-hqt=light] #hql-sheet .hql-chip.on span,html[data-hqt=light] #hql-sheet .hql-chip.on i{color:#eafff1}
html[data-hqt=light] #hql-sheet *{border-color:rgba(24,32,43,.12)}
html[data-hqt=light] #hql-sheet .pl-add{background:rgba(24,32,43,.04);border-color:rgba(24,32,43,.18)}
html[data-hqt=light] #hql-sheet .hql-tab.on{color:#F6F8FB}html[data-hqt=light] #hql-sheet .hql-r .hql-tk b.g{color:#0B7A5C}html[data-hqt=light] #hql-sheet .hql-lk{color:#8C96A3}
html[data-hqt=light] #hql-sheet{background:rgba(24,32,43,.35)}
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
var SP=HQ_ME.live,FEEDS=HQ_ME.lf||[],EV=[],FT={},ALL=SP==="all",SN={nba:"Slam",nhl:"Slapshot",nfl:"Touchdown",soccer:"Futbol"},SL={nba:"NBA",nhl:"NHL",nfl:"NFL",soccer:"Soccer"},AT=0,OPEN=null,BN={DK:"DraftKings",FD:"FanDuel",MGM:"BetMGM",CZR:"Caesars",B365:"bet365",CIR:"Circa",FAN:"Fanatics",ESPN:"ESPN Bet",BR:"BetRivers",TSB:"theScore Bet",HR:"Hard Rock",KAL:"Kalshi",POLY:"Polymarket",NOV:"Novig",PX:"ProphetX"};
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
  // the slip can drop a leg (its ✕, Clear, Undo) while this panel is up: every board and Total save the slip through plSave,
  // so redraw after each save and the ✓ follows the slip
  if(!sheet.hooked&&typeof window.plSave==="function"){sheet.hooked=1;var ps=window.plSave;window.plSave=function(){var r=ps.apply(this,arguments);setTimeout(function(){if(OPEN!=null)sheet();cards();},0);return r;};}
  var s=document.getElementById("hql-sheet");
  if(OPEN==null){if(s)s.remove();document.body.style.overflow="";return;}
  var e=EV.filter(function(x){return x.id===OPEN;})[0];
  if(!e){OPEN=null;sheet();return;}
  if(!s){s=document.createElement("div");s.id="hql-sheet";s.setAttribute("role","dialog");s.setAttribute("aria-modal","true");document.body.appendChild(s);
    s.addEventListener("click",function(ev){var tg=ev.target.closest&&ev.target.closest(".hql-tab");if(tg){TAB[OPEN]=tg.dataset.t;sheet();return;}var mo=ev.target.closest&&ev.target.closest(".hql-more");if(mo){MORE[mo.dataset.more]=1;sheet();return;}if(ev.target===s||ev.target.closest(".hql-x")){OPEN=null;sheet();}});document.body.style.overflow="hidden";}
  // one tab per market: game lines, then each prop the books have up for this game
  var tabs=[];if(e.rows.some(function(r){return GL.indexOf(r.m)>=0;}))tabs.push("lines");
  Object.keys(W).forEach(function(m){if(e.rows.some(function(r){return r.m===m&&(r.z||best(r));}))tabs.push(m);});
  var tb=TAB[e.id];if(tabs.indexOf(tb)<0)tb=TAB[e.id]=tabs[0];
  var body=!tb?"":tb==="lines"?glines(e):props(e,tb);
  var y=s.querySelector(".hql-p")&&s.dataset.t===tb?s.querySelector(".hql-p").scrollTop:0;s.dataset.t=tb||"";
  s.innerHTML='<div class="hql-p"><div class="hql-h"><div class="hql-hr"><b>'+esc(gscore(e))+'<span>'+(e.clk?esc(e.clk):'LIVE')+'</span></b><button class="hql-x" aria-label="Close">✕</button></div>'
    +'<p class="hql-age"><i></i><span id="hql-age">'+age(e)+'</span></p>'
    +(tabs.length?'<div class="hql-tabs" role="tablist">'+tabs.map(function(m){return '<button class="hql-tab'+(m===tb?' on':'')+'" role="tab" aria-selected="'+(m===tb)+'" data-t="'+esc(m)+'">'+esc(m==="lines"?"Game lines":TL[m]||W[m])+'</button>';}).join("")+'</div>':'')+'</div>'
    +(body||'<p class="hql-n">No book is taking bets on this game right now. Check back in a minute.</p>')
    +'<p class="hql-n hql-ft">Live prices and stats aren’t instant and can run 30 seconds or more behind. Confirm the price with your sportsbook before you place a bet.</p></div>';
  s.querySelector(".hql-p").scrollTop=y;
  var on=s.querySelector(".hql-tab.on");if(on&&on.scrollIntoView)on.parentNode.scrollLeft=on.offsetLeft-on.parentNode.offsetWidth/2+on.offsetWidth/2;
}
var GL=["spreads","totals","h2h","both_teams_to_score"],TAB={};
var TL={player_points:"Points",player_rebounds:"Rebounds",player_assists:"Assists",player_threes:"Threes",player_points_rebounds_assists:"Pts+Reb+Ast",player_goals:"Goals",player_shots_on_goal:"Shots on goal",
player_anytime_td:"Anytime TD",player_pass_yds:"Passing yds",player_rush_yds:"Rushing yds",player_reception_yds:"Receiving yds",player_receptions:"Receptions",anytime_goal_scorer:"Anytime scorer",player_shots_on_target:"Shots on target"};
var UN={player_points:"pts",player_rebounds:"reb",player_assists:"ast",player_threes:"threes",player_points_rebounds_assists:"PRA",player_goals:"goals",player_shots_on_goal:"SOG",
player_pass_yds:"yds",player_rush_yds:"yds",player_reception_yds:"yds",player_receptions:"rec",player_shots_on_target:"SOT"};
// how fresh this game's prices are, ticking while the panel is open
function age(e){var a=FT[e.sp];if(!a)return "Prices updating";var s=Math.max(0,Math.round((Date.now()-a)/1000));return s<60?"Prices "+s+"s ago":"Prices "+Math.floor(s/60)+"m ago";}
// a locked line: no price, just why
function lock(word,why){return '<span class="hql-lk"><span>'+esc(word)+'</span>—<i>'+esc(why)+'</i></span>';}
function offw(e){return e.sp==="soccer"?"subbed off":"out of the game";}
// soccer and hockey lines read as a count to reach (2+ SOT, his 1/2 so far); basketball and football keep the book's number (28.5 pts, 22/28.5)
function lineTx(r,e){return e.sp==="soccer"||e.sp==="nhl"?(Math.floor(r.pt)+1)+"+":String(r.pt);}
function needTx(r,e){return e.sp==="soccer"||e.sp==="nhl"?Math.floor(r.pt)+1:r.pt;}
function track(e,r){
  if(r.c==null)return "";var u=UN[r.m]||"",x=r.m==="player_shots_on_target"&&r.c2!=null?" · "+r.c2+(r.c2===1?" shot":" shots"):"";
  var hit=r.z==="hit",n=Math.floor(r.pt)+1-r.c;
  return '<em class="hql-tk"><b'+(hit?' class="g"':'')+'>'+r.c+'/'+needTx(r,e)+'</b> '+esc(u)+x+' · '+(hit?"cleared":r.z==="off"?offw(e):"needs "+n)+'</em>';}
// a player tab: over and under per player and line, shortest price first; cleared, subbed-off and out players sink to the bottom, locked
function props(e,m){
  var rs=e.rows.filter(function(r){return r.m===m;}),yes=!rs.some(function(r){return r.pt!=null&&r.m!=="player_anytime_td"&&r.m!=="anytime_goal_scorer";});
  var pp={},order=[];
  rs.forEach(function(r){if(yes&&r.s!=="yes"&&r.s!=="over")return;if(!yes&&r.s!=="over"&&r.s!=="under")return;
    var k=r.d.toLowerCase()+"|"+(yes?"":r.pt),c=pp[k];if(!c){c=pp[k]={};order.push(k);}var sd=yes?"over":r.s,cur=c[sd];
    if(r.z){c.z=r.z;c.lk=r;return;}var bk=best(r);if(!bk)return;if(!cur||dec(r.p[bk])>dec(cur.p[best(cur)]))c[sd]=r;});
  order=order.filter(function(k){var c=pp[k];return c.z||c.over||c.under;});
  var ov=function(c){if(c.z)return 1e3+(c.z==="hit"?0:1);if(c.over)return dec(c.over.p[best(c.over)]);var u=c.under&&dec(c.under.p[best(c.under)]);return u>1?1/(1-1/u):99;};
  order.sort(function(a,b){return ov(pp[a])-ov(pp[b]);});
  if(!order.length)return "";
  return '<h4>'+esc(TL[m]||W[m])+'<span>lowest price first</span></h4>'+order.map(function(k){var c=pp[k],r=c.lk||c.over||c.under,tk;
    if(yes){tk=r.c==null?"":'<em class="hql-tk">'+(c.z==="hit"?'<b class="g">'+(m==="player_anytime_td"?"Scored a TD":"Scored")+'</b>':c.z==="off"?offw(e).charAt(0).toUpperCase()+offw(e).slice(1):m==="player_anytime_td"?"No TD yet":"No goal yet")+'</em>';
      return '<div class="hql-r"><span>'+esc(r.d)+tk+'</span><div class="hql-ou">'+(c.z?lock("Yes",c.z==="hit"?"settled":"off"):chip(e,c.over,"Yes"))+'</div></div>';}
    return '<div class="hql-r'+(c.z?' hql-done':'')+'"><span>'+esc(r.d)+'<small>'+esc(lineTx(r,e)+" "+(UN[m]||W[m]))+'</small>'+track(e,c.z?c.lk:r)+'</span><div class="hql-ou">'
      +(c.z?lock("Over",c.z==="hit"?"settled":"off"):(c.over?chip(e,c.over,"Over"):"")+(c.under?chip(e,c.under,"Under"):""))+'</div></div>';}).join("");
}
// game lines: each market with where it stands right now, then its prices
function glines(e){
  var sc=e.sc,H=e.hk||e.h,A=e.ak||e.a,soc=e.sp==="soccer";
  var gl=[["h2h",soc?"Result":"Moneyline",function(r){return r.s==="draw"?"Draw":team(e,r);}],["totals",soc?"Total goals":"Total",function(r){return (r.s==="under"?"Under ":"Over ")+r.pt;}],
    ["spreads",soc?"Handicap":"Spread",function(r){return team(e,r)+" "+pt(r.pt);}],["both_teams_to_score","Both teams to score",function(r){return r.s==="no"?"No":"Yes";}]];
  return gl.map(function(g){var side={},lk=null;e.rows.forEach(function(r){if(r.m!==g[0])return;if(r.z){lk=r;return;}var bk=best(r);if(!bk)return;var c=side[r.s];if(!c||dec(r.p[bk])>dec(c.p[best(c)]))side[r.s]=r;});
    var ks=["away","home","draw","over","under","yes","no"].filter(function(s){return side[s];});if(!ks.length&&!lk)return "";
    if(soc)ks.sort(function(a,b){return ["home","draw","away","over","under","yes","no"].indexOf(a)-["home","draw","away","over","under","yes","no"].indexOf(b);});
    var r0=side[ks[0]]||lk,st="";
    if(sc){var a=sc[0],h=sc[1],tot=a+h;
      if(g[0]==="h2h")st=h===a?(soc?"Level ":"Tied ")+(soc?h+"–"+a:a+"–"+h):(h>a?H:A)+(soc?" leading "+Math.max(h,a)+"–"+Math.min(h,a):" lead by "+Math.abs(h-a));
      else if(g[0]==="totals"&&r0.pt!=null){var need=Math.floor(r0.pt)+1-tot;st=lk?"Over "+lk.pt+" cleared":tot+" so far · over needs "+need+" more";}
      else if(g[0]==="spreads"){var hr=side.home||(lk&&lk.s==="home"?lk:null),ar=side.away;var hp=hr?hr.pt:ar?-ar.pt:null;if(hp!=null){var mg=h-a+hp;st=mg===0?"On the number":(mg>0?H+" "+pt(hp):A+" "+pt(-hp))+" covering";}}
      else if(g[0]==="both_teams_to_score")st=lk?"Both have scored":h>0?A+" yet to score":a>0?H+" yet to score":"Neither has scored";}
    return '<h4>'+esc(g[1])+(st?'<span>'+esc(st)+'</span>':'')+'</h4><div class="hql-gl">'+ks.map(function(s){return chip(e,side[s],esc(g[2](side[s])));}).join("")
      +(lk?lock(g[2](lk),"settled"):"")+'</div>';}).join("");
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
    got[sp]=((d&&d.events)||[]).map(function(e){e.sp=sp;return e;});if(d&&d.at)FT[sp]=d.at;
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
setInterval(function(){var g=document.getElementById("hql-age"),e=OPEN!=null&&EV.filter(function(x){return x.id===OPEN;})[0];if(g&&e){var v=age(e);if(g.textContent!==v)g.textContent=v;}},1000);
var CT=null;new MutationObserver(function(){if(!EV.length)return;if(!document.getElementById("hq-live"))strip();clearTimeout(CT);CT=setTimeout(cards,80);}).observe(document.body,{childList:true,subtree:true});
})();</script>`;
// ==== /HQ ACCOUNTS ====
