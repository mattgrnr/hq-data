// ==== HQ SIGN-IN (scripts/auth/total.js, Total HQ only, injected by scripts/auth/inject.py) ====
// Sign in with Apple, Google, or an email and password (stored only as a salted PBKDF2 hash).
// Secrets MG sets on the total-hq Worker: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, APPLE_SERVICES_ID,
// APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY, RESEND_API_KEY, TOTP_KEY. Admins are marked in the database (users.admin = 1)
// and need 2-step sign-in (scripts/auth/twofa.js) to open /admin once TOTP_KEY is set.
const HQA_MIN = 60e3;
const HQA_FOREVER = 253402300799000;   // free_until for lifetime members (the last day of 9999)

function hqaEsc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }
function hqaHtml(body, status, cookies) {
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  for (const c of cookies || []) headers.append("Set-Cookie", c);
  return new Response(body, { status: status || 200, headers });
}
function hqaB64url(s) { return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function hqaJwtBody(jwt) {
  try {
    const p = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(decodeURIComponent(escape(atob(p + "=".repeat((4 - p.length % 4) % 4)))));
  } catch (e) { return null; }
}
// a sign-in may only send people on to one of the HQ sites (or their matching preview links)
function hqaSafeNext(next, url) {
  if (!next) return "/";
  if (next.startsWith("/") && !next.startsWith("//")) return next;
  try {
    const n = new URL(next), h = url.hostname;
    if (n.protocol !== "https:") return "/";
    if (h.endsWith(".workers.dev")) {
      const i = h.indexOf("total-hq.");
      const pre = h.slice(0, i), post = h.slice(i + 9);
      if (HQA_SITES.some(s => n.hostname === pre + s + "." + post)) return n.href;
    } else if (HQA_SITES.some(s => n.hostname === s + ".com" || n.hostname === "www." + s + ".com")) {
      return n.href;
    }
  } catch (e) {}
  return "/";
}
// after sign-in: straight back to the page they wanted, carrying the sign-in to a sport site if needed
async function hqaContinue(env, url, userId, next, cookies) {
  const to = hqaSafeNext(next, url);
  if (to.startsWith("/")) return hqaRedirect(to, cookies);
  const t = new URL(to);
  if (t.origin === url.origin) return hqaRedirect(t.pathname + t.search, cookies);
  const code = hqaToken();
  await env.ACCOUNTS.prepare("INSERT INTO handoffs (code_hash, user_id, origin, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await hqaHash(code), userId, t.origin, Date.now() + HQA_MIN).run();
  return hqaRedirect(t.origin + "/auth/handoff?code=" + code + "&next=" + encodeURIComponent(t.pathname + t.search), cookies);
}
// a person Apple, Google or an email code has vouched for: existing account, or the 21+ step
async function hqaSignedIn(env, url, who, next) {
  const db = env.ACCOUNTS, email = (who.email || "").toLowerCase();
  let user = null;
  if (who.method === "apple") user = await db.prepare("SELECT id FROM users WHERE apple_sub = ?").bind(who.sub).first();
  if (who.method === "google") user = await db.prepare("SELECT id FROM users WHERE google_sub = ?").bind(who.sub).first();
  if (!user && email) {
    user = await db.prepare("SELECT id, email_ok, apple_sub, google_sub FROM users WHERE email = ?").bind(email).first();
    // this email's account already belongs to a different Google (or Apple) account: never swap one for the other
    if (user && who.method !== "email" && user[who.method + "_sub"] && user[who.method + "_sub"] !== who.sub) {
      const name = who.method === "google" ? "Google" : "Apple";
      return hqaLogin(url, next, `The HQ account for this email is linked to a different ${name} account. Sign in with that one, or with an email code.`);
    }
    if (user) {
      const st = [who.method === "email" ? db.prepare("UPDATE users SET email_ok = 1 WHERE id = ?").bind(user.id)
        : db.prepare("UPDATE users SET email_ok = 1, " + who.method + "_sub = ? WHERE id = ?").bind(who.sub, user.id)];
      // this sign-in just proved the email: a password set by someone who never proved it stops working
      if (!user.email_ok) st.push(db.prepare("UPDATE users SET pw_hash = NULL WHERE id = ?").bind(user.id), db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id));
      await db.batch(st);
    }
  }
  if (user) return hqtFinish(env, url, user.id, next);
  if (!email) return hqaLogin(url, next, "We couldn't get an email address from that sign-in. Try another option.");
  const tok = hqaToken();
  await db.prepare("INSERT INTO pending (token_hash, email, method, sub, next, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(await hqaHash(tok), email, who.method, who.sub || null, next || "/", Date.now() + 15 * HQA_MIN).run();
  return hqaRedirect("/auth/welcome", [hqaCookie("hq_p", tok, 900)]);
}

// ---------- pages ----------
const HQA_CSS = `:root{--void:#08090C;--hq:#FF4D3D;--paper:#EDEAE3;--mute:#8A909A;--dim:#454B55;--rule:rgba(255,255,255,.075);--lift:rgba(255,255,255,.035);--open:#4ADE80}
*{box-sizing:border-box;margin:0;padding:0}
html{background:var(--void)}
body{background:radial-gradient(1300px 680px at 50% -18%,rgba(237,234,227,.075),transparent 64%),var(--void);background-attachment:fixed;
  color:var(--paper);font-family:'Space Grotesk',system-ui,sans-serif;-webkit-font-smoothing:antialiased;min-height:100vh}
.wrap{max-width:440px;margin:0 auto;padding:44px 20px 40px}
.wide{max-width:760px}
@media (min-width:1050px){.wide{max-width:1040px}.adm2{display:grid;grid-template-columns:1fr 1fr;column-gap:40px;align-items:start}}
a{color:inherit}
h1{font-family:'Big Shoulders Display',sans-serif;font-weight:800;font-size:clamp(52px,15vw,76px);line-height:.9;letter-spacing:.005em}
h1 span{color:var(--hq)}
h2{font-family:'Big Shoulders Display',sans-serif;font-weight:700;font-size:28px;line-height:1.05;margin:30px 0 10px}
.lede{margin:14px 0 26px;color:var(--mute);font-size:15px;line-height:1.55}
.lede b{color:var(--paper);font-weight:500}
.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:50px;border-radius:12px;font:600 16px 'Space Grotesk',system-ui,sans-serif;
  text-decoration:none;cursor:pointer;border:1px solid var(--rule);background:var(--lift);color:var(--paper);margin-top:10px}
.btn:hover{border-color:rgba(255,255,255,.22)}
.btn:focus-visible,input:focus-visible{outline:2px solid var(--paper);outline-offset:2px}
.btn.apple{background:var(--paper);color:#000;border-color:var(--paper)}
.btn.go{background:var(--hq);color:#fff;border-color:var(--hq)}
.btn.quiet{background:none;color:var(--mute);min-height:40px;font-weight:500;font-size:14px}
.btn[disabled]{opacity:.45;cursor:default}
.or{display:flex;align-items:center;gap:12px;color:var(--dim);font-size:12px;margin:22px 0 12px}
.or:before,.or:after{content:"";flex:1;height:1px;background:var(--rule)}
label.f{display:block;font-size:13px;color:var(--mute);margin-bottom:6px}
input[type=email],input[type=text],input[type=password]{width:100%;height:50px;border-radius:12px;border:1px solid var(--rule);background:var(--lift);color:var(--paper);
  font:500 16px 'Space Grotesk',system-ui,sans-serif;padding:0 14px}
textarea{width:100%;min-height:110px;border-radius:12px;border:1px solid var(--rule);background:var(--lift);color:var(--paper);font:500 16px/1.45 'Space Grotesk',system-ui,sans-serif;padding:12px 14px;resize:vertical;-webkit-appearance:none;appearance:none}
input.code{font-size:26px;letter-spacing:.35em;text-align:center}
.pw{position:relative}
.pw input{padding-right:48px}
.pw .eye{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:42px;height:42px;display:grid;place-items:center;border:0;border-radius:10px;background:none;color:var(--mute);cursor:pointer}
.pw .eye:hover{color:var(--paper)}
.pw .eye:focus-visible{outline:2px solid var(--paper);outline-offset:0}
.check{display:flex;gap:12px;align-items:flex-start;padding:14px;border:1px solid var(--rule);border-radius:12px;margin-top:10px;cursor:pointer;font-size:15px;line-height:1.45}
.check input{width:20px;height:20px;margin-top:1px;accent-color:var(--hq);flex:none}
.check small{display:block;color:var(--mute);font-size:13px}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip input{position:absolute;opacity:0}
.chip span{display:inline-block;padding:9px 14px;border-radius:99px;border:1px solid var(--rule);background:var(--lift);font-size:14px;cursor:pointer}
.chip input:checked+span{background:var(--paper);color:#000;border-color:var(--paper)}
.chip input:focus-visible+span{outline:2px solid var(--paper);outline-offset:2px}
select{width:100%;height:50px;border-radius:12px;border:1px solid var(--rule);background:var(--lift);color:var(--paper);font:500 16px 'Space Grotesk',system-ui,sans-serif;padding:0 12px}
.note{margin-top:14px;padding:12px 14px;border-radius:12px;background:rgba(255,77,61,.1);border:1px solid rgba(255,77,61,.35);font-size:14px;line-height:1.45}
.note.ok{background:rgba(74,222,128,.08);border-color:rgba(74,222,128,.35)}
.fine{margin-top:26px;color:var(--mute);font-size:12.5px;line-height:1.55}
.fine a{color:var(--paper)}
.prose p,.prose li{color:var(--mute);font-size:15px;line-height:1.6;margin-top:8px}
.prose ul{padding-left:18px}
.prose b{color:var(--paper);font-weight:500}
dl.me{display:grid;grid-template-columns:auto 1fr;gap:10px 18px;margin:20px 0;font-size:15px}
dl.me dt{color:var(--mute)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:18px}
.stat{padding:14px;border:1px solid var(--rule);border-radius:12px;background:var(--lift)}
.stat b{display:block;font-family:'Big Shoulders Display',sans-serif;font-size:40px;line-height:1}
.stat span{color:var(--mute);font-size:13px}
table{width:100%;border-collapse:collapse;margin-top:10px;font-size:14px;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:8px 6px;border-bottom:1px solid var(--rule)}
th:first-child,td:first-child{text-align:left}
th{color:var(--mute);font-weight:500;font-size:12.5px}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:22px;font-size:13px;color:var(--mute)}
.top a{text-decoration:none}.top a:hover{color:var(--paper)}`;

function hqaPage(title, body, wide, head) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${HQA_THEME_JS(null)}
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${hqaEsc(title)}</title><meta name="theme-color" content="#08090C"><meta name="robots" content="noindex">
<link rel="icon" type="image/png" sizes="64x64" href="data:image/png;base64,${FAVICON}"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=hq2">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@600;700;800&family=Space+Grotesk:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>${HQA_CSS}</style>${head || ""}</head><body><main class="wrap${wide ? " wide" : ""}">${body}</main>${HQA_EYE}${HQA_I18N()}</body></html>`;
}
// an eye on every password box: tap to see what you typed, tap again to hide it
const HQA_EYE = `<script>(function(){
var open='<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
var shut='<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 3l18 18M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
document.querySelectorAll('input[type=password]').forEach(function(i){
  var w=document.createElement('div'); w.className='pw'; i.parentNode.insertBefore(w,i); w.appendChild(i);
  var b=document.createElement('button'); b.type='button'; b.className='eye'; b.innerHTML=open; b.setAttribute('aria-label','Show password'); w.appendChild(b);
  b.onclick=function(){ var show=i.type==='password'; i.type=show?'text':'password'; b.innerHTML=show?shut:open; b.setAttribute('aria-label',show?'Hide password':'Show password'); i.focus(); };
});})();</script>`;
// signed out, the page follows the phone; this picks another language on this device, and a new account keeps the pick
const HQA_PICK = `<span style="position:relative;display:inline-flex;align-items:center;gap:4px;border:1px solid var(--rule);border-radius:999px;padding:1px 8px;color:var(--paper);font-size:12px;line-height:1.5;white-space:nowrap;vertical-align:middle">
<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>
<span id="hqlangname" translate="no"></span><svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>
<select id="hqlang" aria-label="Language" style="position:absolute;inset:0;width:100%;opacity:0;font-size:16px;cursor:pointer">${[["", "Automatic · your device's language"], ...HQA_LANGS].map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></span>
<script>(function(){var s=document.getElementById("hqlang"),m=/(?:^|; )hq_lang=([a-z]{2})/.exec(document.cookie),ok=${JSON.stringify(HQA_LANGS.map(l => l[0]))};if(m)s.value=m[1];
var c=s.value||(navigator.language||"en").slice(0,2).toLowerCase();document.getElementById("hqlangname").textContent=(ok.indexOf(c)<0?"en":c).toUpperCase();
s.onchange=function(){document.cookie="hq_lang="+s.value+"; Path=/; Max-Age="+(s.value?31536000:0)+"; Secure; SameSite=Lax";location.reload();};})();</script>`;
// the language and theme picked while signed out, for a new account's settings
function hqaPickedLang(request) {
  const c = hqaCookies(request), o = {};
  if (HQA_LANGS.some(x => x[0] === c.hq_lang)) o.lang = c.hq_lang;
  // a new account keeps the look it had signed out: Slate unless they switched it
  if (c.hq_t !== "auto") o.theme = hqaTheme(c.hq_t) || "slate";
  return Object.keys(o).length ? JSON.stringify(o) : null;
}
const HQA_FINE_TEXT = `<p class="fine">21+ only. By continuing you agree to our <a href="/terms">terms</a> and <a href="/privacy">privacy policy</a>. Gambling problem? Call <a href="tel:18004264537">1-800-GAMBLER</a>.</p>`;
// sign-in has its own spot for the picker; the other signed-out pages put it at the end of the fine print
const HQA_FINE = HQA_FINE_TEXT.replace("</a>.</p>", () => "</a>. " + HQA_PICK + "</p>");

// the Apple button only shows once its keys are set up, so nobody taps a dead end
let HQA_APPLE = false;

// signed out on the home page: a look at today's biggest edges beside the sign-in, side by side on wide screens
async function hqaLanding(url, error, email, form, next) {
  let pf = null;
  try { const r = await fetch(RAW + "proof/yesterday.json?v=" + Math.floor(Date.now() / 60000)); if (r.ok) pf = await r.json(); } catch (e) {}
  const pct = v => Math.round(100 * v) + "%", px = p => (p > 0 ? "+" : "") + p;
  const yday = new Date(Date.now() - 864e5).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const day = pf ? new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(new Date(pf.day + "T12:00:00Z")) : "";
  const rows = (pf ? pf.hits.slice(0, 5) : []).map(l => `<div class="tz"><div><b>${hqaEsc(l.l)}</b><span>${hqaEsc(l.s)} · ${hqaEsc(l.g || "")}${l.o != null ? ` · HQ ${pct(l.o)} vs book ${pct(l.k)}` : ""}</span></div><div class="tz-p">${px(l.p)}<em>${hqaEsc(l.b)}</em><i>Hit</i></div></div>`).join("");
  const page = hqaLogin(url, next || "/", error, email);
  const html = await page.text();
  const tiles = `<div class="tz-b">${[["Slapshot HQ","NHL"],["Slam HQ","NBA"],["Futbol HQ","Soccer"],["Touchdown HQ","NFL"],["Moonshot HQ","MLB"]].map(([n]) => `<span>${n}</span>`).join("")}</div>`;
  const taste = `<section class="taste" aria-label="A look at today's board">
${pf ? `<div class="tz-h">${pf.day === yday ? "Yesterday's biggest edges" : day + "'s biggest edges"}</div>` : ""}
<div class="tz-l" aria-hidden="true">${rows || ""}</div>
<div class="tz-b">${[["Slapshot HQ","NHL"],["Slam HQ","NBA"],["Futbol HQ","Soccer"],["Touchdown HQ","NFL"],["Moonshot HQ","MLB"]].map(([n]) => `<span>${n}</span>`).join("")}</div></section>`;
  const css = `<style>.wrap.land{max-width:560px}.land-g{gap:14px}.tz-m{margin-top:0}.tz{padding:10px 0}.tz-cta .lede{margin-top:4px}.land-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:26px}.land-top h1{margin:0}.land-th{flex:none;width:44px;height:44px;border-radius:50%;border:1px solid var(--rule);background:var(--lift);color:var(--paper);display:grid;place-items:center;cursor:pointer}.land-th .mo{display:none}html[data-hqt=light] .land-th .mo{display:block}html[data-hqt=light] .land-th .su{display:none}html[data-hqt=light] .land-th{border-color:#AFBACA;background:#fff}.land-g{display:grid;gap:26px}
.tz-h{font:700 26px/1.05 'Big Shoulders Display',sans-serif}.tz-s{font-size:13px;color:var(--mute);margin:4px 0 10px}.tz-h{margin-bottom:8px}
.taste .tz-b,.tz-cb{display:none}.land-side{display:none}.tz-cta .btn{margin-top:10px}.tz-l .tz:nth-child(n+4){display:none}.tz-l{pointer-events:none;user-select:none;-webkit-mask-image:linear-gradient(180deg,#000 72%,transparent);mask-image:linear-gradient(180deg,#000 72%,transparent)}
.tz{display:grid;grid-template-columns:1fr auto;gap:12px;align-items:center;padding:12px 0;border-bottom:1px solid var(--rule)}
.tz b{display:block;font-weight:600;font-size:15px}.tz span{display:block;font-size:12.5px;color:var(--mute);margin-top:3px}
.tz-p{text-align:right;font-weight:700;font-variant-numeric:tabular-nums}.tz-p em{display:block;font-style:normal;font-weight:400;font-size:11px;color:var(--mute)}
.tz-p i{display:inline-block;margin-top:4px;font-style:normal;font-size:12px;padding:2px 7px;border-radius:6px;background:var(--open);color:#0c1a10}
.tz-n{margin:8px 0 0;font-size:13.5px;color:var(--mute)}
.tz-b{display:flex;flex-wrap:wrap;align-items:center;gap:4px 0;margin-top:22px}.tz-b span{font:700 19px 'Big Shoulders Display',sans-serif;color:var(--mute);white-space:nowrap}.tz-b span+span::before{content:'·';margin:0 10px;color:var(--dim)}.tz-m{flex-wrap:nowrap;justify-content:space-between;gap:8px}.tz-m span{font-size:clamp(11px,3.1vw,19px)}.tz-m span+span::before{content:none}
@media (min-width:700px) and (max-width:1099px) and (min-height:501px),(min-width:700px) and (max-width:1099px) and (hover:hover){.wrap.land{padding:32px 24px;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;justify-content:center}.land-g{gap:20px!important;grid-template-columns:1fr 1fr!important}.land-top h1{font-size:84px!important}.land-side,.taste{padding:20px!important}.tz b{font-size:14px}.tz span{font-size:11.5px}.taste .tz-b{flex-wrap:nowrap;justify-content:space-between;gap:8px}.taste .tz-b span{font-size:clamp(12px,1.5vw,16px)}.taste .tz-b span+span::before{content:none}}
@media (max-width:699px),(max-height:500px) and (hover:none){.land.err .land-side{display:block;order:-1}.land.err .tz-cta{display:none!important}.land.err{padding-bottom:40px}.land:not(.err) .tz-m{display:none}.tz-cta .tz-cb{display:flex;grid-column:1/-1;margin:0 0 2px;flex-wrap:nowrap;justify-content:space-between;gap:8px}.tz-cb span{font-size:clamp(11px,3.1vw,17px)}.tz-cb span+span::before{content:none}.land-th{width:40px;height:40px}.land-side,.tz-cta>.lede,.tz-cta>.fine{display:none}.wrap.land{padding-bottom:180px}
.tz-cta{position:fixed;left:0;right:0;bottom:0;z-index:20;display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:12px max(16px,calc((100vw - 560px) / 2)) calc(12px + env(safe-area-inset-bottom));background:var(--void);border-top:1px solid var(--rule)}
.tz-cta .btn{margin:0}.tz-cta .tz-f{grid-column:1/-1;margin:2px 0 0;font-size:11.5px;color:var(--mute);text-align:center}.tz-cta .tz-f a{color:var(--mute)}
.taste .tz-b{display:none}.tz-m{margin-top:6px}.tz-l{-webkit-mask-image:none;mask-image:none}.tz-l .tz:nth-child(n+4){display:grid}}
@media (min-width:700px) and (min-height:501px),(min-width:700px) and (hover:hover){.wrap.land{max-width:1100px;padding-top:56px}.land-g{gap:64px}.tz{padding:12px 0}.land-top h1{font-size:116px}.land-top{margin-bottom:32px}.land-g{grid-template-columns:1fr 1.2fr;gap:64px;align-items:start}.land-side{order:-1}.land-g{align-items:stretch}.land-side,.taste{padding:26px;border:1px solid var(--rule);border-radius:18px;background:var(--lift)}.taste{display:flex;flex-direction:column}.taste .tz-l{flex:1;display:flex;flex-direction:column;justify-content:space-between}.taste .tz-b{margin-top:18px}
.tz-l{-webkit-mask-image:none;mask-image:none}.tz-l .tz:nth-child(n+4){display:grid}.taste .tz-b{display:flex}.tz-m,.tz-cta{display:none!important}.land-side{display:block}}
html[data-hqt=light] .tz-p i{background:#0B7A5C;color:#fff}</style>`;
  const m = /<main class="wrap">([\s\S]*)<\/main>/.exec(html);
  if (!m) return hqaHtml(html);
  const h1 = "<h1>TOTAL <span>HQ</span></h1>", side = m[1].replace(h1, "");
  const out = html.replace(m[0], () => `<main class="wrap land${error || form ? " err" : ""}"><div class="land-top">${h1}<button type="button" class="land-th" id="landth" aria-label="Switch light or dark"><svg class="mo" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg><svg class="su" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.2M12 19.8V22M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2 12h2.2M19.8 12H22M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/></svg></button></div>
<script>document.getElementById("landth").onclick=function(){var l=document.documentElement.getAttribute("data-hqt")==="light";if(window.HQ_THEME)HQ_THEME(l?"slate":"light");};</script><div class="land-g">${taste}<div class="land-side">${side}</div>${tiles.replace('class="tz-b"', 'class="tz-b tz-m"')}<div class="tz-cta">${tiles.replace('class="tz-b"', 'class="tz-b tz-cb"')}<p class="lede">Sign in to use the boards. New here? <a href="/guide" style="color:var(--paper);white-space:nowrap">See how HQ works<span aria-hidden="true"> →</span></a></p><a class="btn go" href="/login?e=1">Sign in</a><a class="btn" href="/signup">Create account</a><p class="tz-f">21+ only · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="tel:18004264537">1-800-GAMBLER</a></p></div></div></main>`).replace("</head>", () => css + "</head>");
  return hqaHtml(out);
}
function hqaBack(url, next, error, email) { return (next || "/") === "/" ? hqaLanding(url, error, email) : hqaLogin(url, next, error, email); }
function hqaLogin(url, next, error, email) {
  const n = encodeURIComponent(next || "/");
  return hqaHtml(hqaPage("Sign in · Total HQ", `
<h1>TOTAL <span>HQ</span></h1>
<p class="lede">Sign in to use the boards. New here? <a href="/guide" style="color:var(--paper);white-space:nowrap">See how HQ works<span aria-hidden="true"> →</span></a></p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
${HQA_APPLE ? `<a class="btn apple" href="/auth/apple?next=${n}">Continue with Apple</a>` : ""}
<a class="btn" href="/auth/google?next=${n}">Continue with Google</a>
<div class="or">or</div>
<form method="post" action="/auth/password">
  <input type="hidden" name="next" value="${hqaEsc(next || "/")}">
  <label class="f" for="email">Email or username</label>
  <input id="email" type="text" name="email" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${hqaEsc(email || "")}">
  <label class="f" for="pw" style="margin-top:12px">Password</label>
  <input id="pw" type="password" name="password" autocomplete="current-password" required>
  <button class="btn go" type="submit">Sign in</button>
</form>
<a class="btn" href="/signup?next=${n}">Create an account</a>
<p class="fine" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span><a href="/forgot">Forgot your password?</a> · <a href="/support?topic=signin">Can't sign in?</a></span>${HQA_PICK}</p>
${HQA_FINE_TEXT}`), error ? 400 : 200);
}

function hqaCodePage(email, next, error, shown) {
  return hqaHtml(hqaPage("Check your email · Total HQ", `
<h1>CHECK YOUR <span>EMAIL</span></h1>
<p class="lede">We sent a six-digit code to <b>${hqaEsc(email)}</b>. It works for 10 minutes.</p>
${shown ? `<p class="note ok">Preview only, because email isn't connected yet. Your code is <b>${shown}</b>.</p>` : ""}
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/auth/email/verify">
  <input type="hidden" name="email" value="${hqaEsc(email)}"><input type="hidden" name="next" value="${hqaEsc(next)}">
  <label class="f" for="code">Code</label>
  <input id="code" class="code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus>
  <button class="btn go" type="submit">Sign in</button>
</form>
<a class="btn quiet" href="/login?next=${encodeURIComponent(next)}">Use a different email</a>`), error ? 400 : 200);
}

// ---------- email codes ----------
async function hqaForm(request) {
  try { return await request.formData(); } catch (e) { return new FormData(); }
}
async function hqaEmailStart(request, env, url) {
  const f = await hqaForm(request);
  const email = String(f.get("email") || "").trim().toLowerCase(), next = String(f.get("next") || "/");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return hqaBack(url, next, "That email address doesn't look right.");
  const preview = !hqaMailOn(env) && url.hostname.endsWith(".workers.dev");
  if (!hqaMailOn(env) && !preview) return hqaBack(url, next, "Email sign-in isn't switched on yet. Use Apple or Google for now.");
  const now = Date.now(), db = env.ACCOUNTS;
  const prev = await db.prepare("SELECT sent, window_start FROM codes WHERE email = ?").bind(email).first();
  const fresh = !prev || now - prev.window_start > 3600e3;
  if (!fresh && prev.sent >= 5) return hqaBack(url, next, "Too many codes for this email in the last hour. Try again later, or use Apple or Google.");
  const code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
  await db.prepare("INSERT OR REPLACE INTO codes (email, code_hash, expires_at, tries, sent, window_start) VALUES (?, ?, ?, 0, ?, ?)")
    .bind(email, await hqaHash(email + ":" + code), now + 10 * HQA_MIN, fresh ? 1 : prev.sent + 1, fresh ? now : prev.window_start).run();
  if (preview) return hqaCodePage(email, next, "", code);
  const sent = await hqaMail(env, email, "Your Total HQ code: " + code, { title: "Your sign-in code", code,
    after: ["It works for 10 minutes. If you didn't ask for this, you can ignore this email."] });
  if (!sent) return hqaBack(url, next, "We couldn't send the email just now. Try again in a minute, or use Apple or Google.");
  return hqaCodePage(email, next);
}
async function hqaEmailVerify(request, env, url) {
  const f = await hqaForm(request);
  const email = String(f.get("email") || "").trim().toLowerCase(), next = String(f.get("next") || "/"), code = String(f.get("code") || "").trim();
  const db = env.ACCOUNTS, row = await db.prepare("SELECT code_hash, expires_at, tries FROM codes WHERE email = ?").bind(email).first();
  if (!row || row.expires_at < Date.now() || row.tries >= 5) return hqaCodePage(email, next, "That code has expired. Go back and get a new one.");
  if (row.code_hash !== await hqaHash(email + ":" + code)) {
    await db.prepare("UPDATE codes SET tries = tries + 1 WHERE email = ?").bind(email).run();
    return hqaCodePage(email, next, "That code isn't right. Check the email and try again.");
  }
  await db.prepare("UPDATE codes SET expires_at = 0 WHERE email = ?").bind(email).run();
  return hqaSignedIn(env, url, { method: "email", email }, next);
}

// ---------- Google ----------
// PKCE ties the code Google returns to this browser; the nonce ties the ID token to this sign-in
async function hqaGoogleStart(env, url) {
  const next = url.searchParams.get("next") || "/";
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return hqaBack(url, next, "Google sign-in isn't switched on yet. Use another option for now.");
  const state = hqaToken(), nonce = hqaToken(), verifier = hqaToken() + hqaToken();
  const challenge = hqaB64url(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))));
  const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: url.origin + "/auth/google/callback", response_type: "code",
    scope: "openid email", state, nonce, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account" });
  return hqaRedirect("https://accounts.google.com/o/oauth2/v2/auth?" + q, [hqaCookie("hq_o", [state, nonce, verifier, next].join("|"), 600)]);
}
async function hqaGoogleBack(request, env, url) {
  const [state, nonce, verifier, ...rest] = (hqaCookies(request).hq_o || "").split("|"), next = rest.join("|") || "/";
  const fail = () => { const res = hqaLogin(url, next, "Google sign-in didn't finish. Try again."); res.headers.append("Set-Cookie", hqaCookie("hq_o", "", 0)); return res; };
  if (!state || !nonce || !verifier || url.searchParams.get("state") !== state || !url.searchParams.get("code")) return fail();
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: url.searchParams.get("code"), client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: url.origin + "/auth/google/callback", grant_type: "authorization_code", code_verifier: verifier }),
  }).catch(() => null);
  const id = r && r.ok ? hqaJwtBody((await r.json()).id_token || "") : null;
  // straight from Google over TLS, so its signature needn't be checked; what it says still must match this sign-in
  if (!id || !id.sub || id.email_verified !== true || id.nonce !== nonce || id.aud !== env.GOOGLE_CLIENT_ID
    || (id.iss !== "https://accounts.google.com" && id.iss !== "accounts.google.com") || !(id.exp * 1000 > Date.now())) return fail();
  const res = await hqaSignedIn(env, url, { method: "google", sub: id.sub, email: id.email }, next);
  res.headers.append("Set-Cookie", hqaCookie("hq_o", "", 0));
  return res;
}

// ---------- Apple ----------
// Apple's client secret is a short-lived token signed with the private key from the developer account
async function hqaAppleSecret(env) {
  const pem = env.APPLE_PRIVATE_KEY.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const head = hqaB64url(JSON.stringify({ alg: "ES256", kid: env.APPLE_KEY_ID }));
  const body = hqaB64url(JSON.stringify({ iss: env.APPLE_TEAM_ID, iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: env.APPLE_SERVICES_ID }));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head + "." + body));
  return head + "." + body + "." + hqaB64url(String.fromCharCode(...new Uint8Array(sig)));
}
async function hqaAppleStart(env, url) {
  const next = url.searchParams.get("next") || "/";
  if (!env.APPLE_SERVICES_ID || !env.APPLE_TEAM_ID || !env.APPLE_KEY_ID || !env.APPLE_PRIVATE_KEY) return hqaBack(url, next, "Apple sign-in isn't switched on yet. Use another option for now.");
  const state = hqaToken();
  const q = new URLSearchParams({ client_id: env.APPLE_SERVICES_ID, redirect_uri: url.origin + "/auth/apple/callback", response_type: "code",
    response_mode: "form_post", scope: "email", state });
  // Apple posts back from its own site, so this cookie has to travel on a cross-site request
  return hqaRedirect("https://appleid.apple.com/auth/authorize?" + q, [hqaCookie("hq_o", state + "|" + next, 600, "None")]);
}
async function hqaAppleBack(request, env, url) {
  const f = await hqaForm(request);
  const [state, ...rest] = (hqaCookies(request).hq_o || "").split("|"), next = rest.join("|") || "/";
  if (!state || f.get("state") !== state || !f.get("code")) return hqaLogin(url, next, "Apple sign-in didn't finish. Try again.");
  const r = await fetch("https://appleid.apple.com/auth/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: f.get("code"), client_id: env.APPLE_SERVICES_ID, client_secret: await hqaAppleSecret(env),
      redirect_uri: url.origin + "/auth/apple/callback", grant_type: "authorization_code" }),
  }).catch(() => null);
  const id = r && r.ok ? hqaJwtBody((await r.json()).id_token || "") : null;
  if (!id || !id.sub) return hqaLogin(url, next, "Apple sign-in didn't finish. Try again.");
  const res = await hqaSignedIn(env, url, { method: "apple", sub: id.sub, email: id.email }, next);
  res.headers.append("Set-Cookie", hqaCookie("hq_o", "", 0, "None"));
  return res;
}

// ---------- new account: the 21+ step ----------
async function hqaWelcome(request, env, url) {
  const tok = hqaCookies(request).hq_p, db = env.ACCOUNTS;
  const p = tok ? await db.prepare("SELECT * FROM pending WHERE token_hash = ? AND expires_at > ?").bind(await hqaHash(tok), Date.now()).first() : null;
  if (!p) return hqaRedirect("/login");
  if (request.method === "POST") {
    const f = await hqaForm(request);
    if (f.get("age") !== "yes") return hqaHtml(hqaWelcomePage(p, "You need to be 21 or older to use HQ."), 400);
    if (f.get("terms") !== "yes") return hqaHtml(hqaWelcomePage(p, "Scroll through the terms and tick I agree to continue."), 400);
    const id = hqaToken().slice(0, 16), now = Date.now();
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO users (id, email, method, apple_sub, google_sub, opt_in, age_ok, created_at, last_seen, terms_at, prefs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, p.email, p.method, p.method === "apple" ? p.sub : null, p.method === "google" ? p.sub : null, f.get("updates") === "yes" ? 1 : 0, now, now, now, now, hqaPickedLang(request)),
      db.prepare("DELETE FROM pending WHERE token_hash = ? OR expires_at < ?").bind(p.token_hash, now),
    ]);
    const user = await db.prepare("SELECT id FROM users WHERE email = ?").bind(p.email).first();
    if (user.id !== id) {
      // someone made an account for this email in the meantime: link through the usual checks instead of walking in
      const res = await hqaSignedIn(env, url, { method: p.method, sub: p.sub, email: p.email }, p.next);
      res.headers.append("Set-Cookie", hqaCookie("hq_p", "", 0));
      return res;
    }
    const cookies = await hqaStartSession(env, user.id, "total-hq");
    cookies.push(hqaCookie("hq_p", "", 0));
    return hqaContinue(env, url, user.id, p.next, cookies);
  }
  return hqaHtml(hqaWelcomePage(p));
}
function hqaWelcomePage(p, error) {
  return hqaPage("Welcome · Total HQ", `
<h1>ONE MORE <span>STEP</span></h1>
<p class="lede">You're creating an account for <b>${hqaEsc(p.email)}</b>.</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/auth/welcome">
  <label class="check"><input type="checkbox" name="age" value="yes" required><span>I'm 21 or older</span></label>
  ${hqaTermsBox()}
  <label class="check"><input type="checkbox" name="updates" value="yes"><span>Send me occasional updates<small>New features and sports. No spam, and you can turn it off anytime.</small></span></label>
  <button class="btn go" type="submit">Create account</button>
</form>
<a class="btn quiet" href="/login">Cancel</a>
${HQA_FINE}`);
}


// ---------- terms of use ----------
const HQA_TERMS_SHORT = `<p><b>Total HQ Terms of Use, in short</b></p>
<p><b>1. Information, not advice.</b> Scores, chances and picks on HQ are estimates from our models. They are not betting, financial or legal advice, and they are never a guarantee.</p>
<p><b>2. We don't take bets.</b> Any bet you place is with a sportsbook or prediction market you choose. It is your decision and your risk.</p>
<p><b>3. You're 21 or older</b>, and betting is legal where you are.</p>
<p><b>4. HQ isn't liable for your losses</b>, or for wrong prices, errors, delays or outages, on HQ or at any book. Prices move, so check them before you bet.</p>
<p><b>5. Play it straight.</b> No abuse, cheating or scraping, and keep group posts decent. We can remove posts or accounts that break these rules.</p>
<p><b>6. Bet responsibly.</b> Gambling problem? Call 1-800-GAMBLER.</p>
<p><b>7. Legal claims.</b> Any legal claims are handled one person at a time, under the full Terms.</p>
<p><a href="/terms" target="_blank" style="color:inherit;text-decoration:underline">The full Terms are at total-hq.com/terms.</a></p>`;
// a short box they scroll through; I agree wakes up once they reach the bottom
function hqaTermsBox() {
  return `<div class="terms" id="terms" tabindex="0" aria-label="Terms of Use">${HQA_TERMS_SHORT}</div>
<label class="check" id="agreelab" style="opacity:.5"><input type="checkbox" name="terms" value="yes" id="agree" required disabled><span>I agree to the <a href="/terms" target="_blank">Terms of Use</a><small id="agreehint">Scroll to the end of the terms to agree.</small></span></label>
<style>.terms{max-height:min(46vh,360px);overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;margin-top:12px;padding:14px 16px;border:1px solid var(--rule);border-radius:12px;background:var(--lift);font-size:13.5px;line-height:1.5;color:var(--mute)}.terms p{margin:0 0 9px}.terms b{color:var(--paper)}</style>
<style>form:has(#terms){touch-action:manipulation}</style><script>(function(){ var t=document.getElementById('terms'), c=document.getElementById('agree'), l=document.getElementById('agreelab'), h=document.getElementById('agreehint');
  function check(){ if (t.scrollTop + t.clientHeight >= t.scrollHeight - 6) { c.disabled=false; l.style.opacity=1; h.style.display='none'; t.removeEventListener('scroll', check); } }
  t.addEventListener('scroll', check); check(); })();</script>`;
}
function hqaAgreePage(next, error, again) {
  return hqaPage("Terms of Use · Total HQ", `
<h1>BEFORE YOU <span>CONTINUE</span></h1>
<p class="lede">${again ? "We updated the Terms of Use. Give them a scroll, then tick I agree to keep going." : "We added Terms of Use. Give them a scroll, then tick I agree to keep going."}</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/agree"><input type="hidden" name="next" value="${hqaEsc(next)}">
${hqaTermsBox()}
  <button class="btn go" type="submit">Continue</button>
</form>
${HQA_FINE}`);
}
async function hqaAgree(request, env, url) {
  const me = await hqaSession(request, env);
  // preview links only: the page can be looked at without signing in (agreeing still needs an account)
  if (!me && request.method !== "POST" && url.hostname.endsWith(".workers.dev")) return hqaHtml(hqaAgreePage("/"));
  if (!me) return hqaRedirect("/login");
  if (request.method !== "POST") return hqaHtml(hqaAgreePage(url.searchParams.get("next") || "/", null, !!me.terms_at));
  const f = await hqaForm(request), next = String(f.get("next") || "/");
  if (f.get("terms") !== "yes") return hqaHtml(hqaAgreePage(next, "Scroll through the terms and tick I agree to continue.", !!me.terms_at), 400);
  await env.ACCOUNTS.prepare("UPDATE users SET terms_at = ? WHERE id = ?").bind(Date.now(), me.id).run();
  return hqaRedirect(hqaSafeNext(next, url));
}

// ---------- one address: every board under total-hq.com ----------
// total-hq.com/nba is Slam HQ, /nhl Slapshot, /nfl Touchdown, /soccer Futbol, /mlb Moonshot. Total passes the request to that
// board's own Worker (a service binding) with the path trimmed, then points the page's links and data calls back under the path.
// One address means one sign-in: the cookie is total-hq.com's, so no hop between sites.
const HQM_BOARDS = { nba: ["SLAM", "slam-hq.com", "X-Slam"], nhl: ["SLAPSHOT", "slapshot-hq.com", "X-Slapshot"], nfl: ["TOUCHDOWN", "touchdown-hq.com", "X-Touchdown"], soccer: ["FUTBOL", "futbol-hq.com", "X-Futbol"], mlb: ["MOONSHOT", "moonshot-hq.com", "X-Moonshot"] };
const HQM_HOSTS = { "slam-hq.com": "nba", "slapshot-hq.com": "nhl", "touchdown-hq.com": "nfl", "futbol-hq.com": "soccer", "soccer-hq.com": "soccer", "moonshot-hq.com": "mlb" };
// a board's own data calls; everything else that starts with / (sign-in, account, groups, the live feed) is Total's already
const HQM_OWN = /^\/(board|inj|history|slate|profiles|og\.png|i18n|api\/|meteo\/|savant\/|live(?=$|\?))/;
function hqmLinks(html, base, origin) {
  // links to the old board addresses (and to Total) come home to this address, each board at its path
  html = html.replace(/https?:\/\/(?:www\.)?(slam|slapshot|touchdown|futbol|soccer|moonshot)-hq\.com(\/[^"'\s<>)`]*)?/g, (m, s, rest) => origin + "/" + HQM_HOSTS[s + "-hq.com"] + (rest && rest !== "/" ? rest : ""));
  html = html.replace(/https:\/\/(?:www\.)?total-hq\.com/g, origin);
  // the board's own root-relative links and calls go under its path
  html = html.replace(/((?:href|src|action)=["'])\/(?!\/)([^"']*)/g, (m, a, rest) => {
    const p = "/" + rest;
    if (Object.keys(HQM_BOARDS).some(k => p === "/" + k || p.startsWith("/" + k + "/") || p.startsWith("/" + k + "?"))) return m;
    return HQM_OWN.test(p) || p === "/" || /^\/(favicon|apple-touch-icon)/.test(p) ? a + base + (p === "/" ? "" : p) : m;
  });
  const fix = `<script>(function(){var B=${JSON.stringify(base)},R=${HQM_OWN.toString()},f=window.fetch;window.fetch=function(u,o){if(typeof u==="string"&&R.test(u))u=B+u;return f.call(this,u,o);};})();</script>`;
  return html.replace(/<head[^>]*>/i, m => m + fix);
}
// Total's own pages: every link to an old board address points at its path here instead
async function hqmHome(res, url) {
  if (!(res.headers.get("Content-Type") || "").includes("text/html")) return res;
  const html = (await res.text()).replace(/https?:\/\/(?:www\.)?(slam|slapshot|touchdown|futbol|soccer|moonshot)-hq\.com(\/[^"'\s<>)`]*)?/g, (m, s, rest) => url.origin + "/" + HQM_HOSTS[s + "-hq.com"] + (rest && rest !== "/" ? rest : ""));
  const h = new Headers(res.headers); h.delete("Content-Length");
  return new Response(html, { status: res.status, statusText: res.statusText, headers: h });
}
async function hqmBoard(request, env, url, key, me) {
  const [bind, host, mark] = HQM_BOARDS[key], svc = env[bind];
  if (!svc) return new Response("Not found", { status: 404 });
  const rest = url.pathname.slice(key.length + 1) || "/";
  const fwd = new Request("https://" + host + rest + url.search, request);
  // the board only serves its data to its own pages: a call from a page on this address counts as one
  const o = request.headers.get("Origin") || "", r = request.headers.get("Referer") || "";
  if (o === url.origin || r.startsWith(url.origin + "/")) fwd.headers.set(mark, "1");
  // tells the board this came through Total, so its old-address redirect leaves it alone
  fwd.headers.set("X-HQ-Via", "total");
  const res = await svc.fetch(fwd);
  const loc = res.headers.get("Location");
  if (loc && res.status >= 300 && res.status < 400) {
    const h = new Headers(res.headers); h.set("Location", hqmLinks('href="' + loc + '"', "/" + key, url.origin).slice(6, -1)); return new Response(null, { status: res.status, headers: h });
  }
  if (!(res.headers.get("Content-Type") || "").includes("text/html")) return res;
  const h = new Headers(res.headers); h.delete("Content-Length");
  // every board shares as Total HQ: that's where a shared board link lands
  const html = hqmLinks(await res.text(), "/" + key, url.origin).replace(/(<meta (?:property="og:image"|name="twitter:image") content=")[^"]*"/g, "$1" + url.origin + '/og.png"');
  return new Response(html, { status: res.status, headers: h });
}
// ---------- account, sign out, delete ----------
// the theme picker: a small preview of each, and tapping one shows it on the page straight away
function hqaThemePick(cur, submit, row) {
  const sw = { auto: ["#E8ECF1", "#0f141b"], slate: ["#0f141b"], black: ["#08090C"], light: ["#E8ECF1"] };
  cur = cur || "auto";
  return `<style>.thp{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:12px 0 4px}.thp label{display:block;border:1.5px solid var(--rule);border-radius:12px;padding:8px 8px 9px;cursor:pointer;font:600 14px/1.2 'Space Grotesk',system-ui,sans-serif;text-align:center}
.thp input{position:absolute;opacity:0;pointer-events:none}.thp input:checked+label{border-color:var(--open)}.thp input:focus-visible+label{outline:2px solid var(--paper);outline-offset:2px}
.thp .sw{display:flex;height:38px;border-radius:7px;overflow:hidden;margin-bottom:7px;border:1px solid rgba(128,128,128,.3)}.thp .sw i{flex:1;display:flex;flex-direction:column;justify-content:flex-end;gap:3px;padding:5px}
.thp .sw b{display:block;height:4px;border-radius:2px;width:70%}.thp .sw b+b{width:45%}${row ? ".thp{grid-template-columns:repeat(4,1fr);gap:8px;margin:14px 0 0}.thp label{padding:6px 3px 8px;font-size:12px;letter-spacing:-.01em;text-wrap:balance}.thp .sw{height:30px;margin-bottom:6px}" : ""}</style>
<div class="thp" role="radiogroup" aria-label="Theme">${HQA_THEMES.map(([k, v], i) => `<input type="radio" id="th${i}" name="theme" value="${k}"${cur === k ? " checked" : ""} onchange="${submit ? "this.form.submit()" : `document.documentElement.setAttribute('data-hqt',this.value==='auto'?(matchMedia('(prefers-color-scheme: light)').matches?'light':'slate'):this.value)`}">
<label for="th${i}"><span class="sw" aria-hidden="true">${sw[k].map(c => `<i style="background:${c}"><b style="background:${c === "#E8ECF1" ? "#CDD5DF" : "rgba(255,255,255,.16)"}"></b><b style="background:${c === "#E8ECF1" ? "#18202B" : "#e6edf3"}"></b></i>`).join("")}</span>${v}</label>`).join("")}</div>`;
}
// your picture at the top right, opening the same menu as on the boards
function hqaMeButton(me) {
  const pic = me.photo_v ? `<img src="/u/${me.id}.jpg?v=${me.photo_v}" alt="">` : hqaEsc((me.username || me.email || "?").trim().charAt(0).toUpperCase());
  return `<a class="hq-me" href="/account" title="Your account" aria-label="Your account">${pic}</a>
<style>.top .hq-me{display:inline-flex;align-items:center;justify-content:center;flex:none;width:40px;height:40px;border-radius:50%;overflow:hidden;background:var(--paper,#EDEAE3);color:var(--void,#08090C);font:700 16px/1 system-ui,sans-serif;text-decoration:none}
.top .hq-me img{width:100%;height:100%;object-fit:cover;display:block}.top .hq-me:hover{color:var(--void,#08090C)}</style>
<script>window.HQ_ME={a:"/account"};</script>${HQA_MENU}`;
}
function hqaAccountPage(me, note, error, open, view) {
  const p = hqaPrefs(me);
  // two pages from one set of cards: Settings (how HQ looks and behaves) behind the gear, Account (who you are) behind the picture
  const SET = ["theme", "region", "betting", "notify"], S = view === "settings" || SET.includes(open);
  const day = ms => new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Chicago" });
  const name = [me.first_name, me.last_name].filter(Boolean).join(" ");
  const plan = me.free_until >= HQA_FOREVER ? "Premium for life" : me.free_until > Date.now() ? "Premium until " + day(me.free_until) : "No plan yet";
  const lang = (HQA_LANGS.find(l => l[0] === p.lang) || [])[1], tz = (HQA_TZS.find(z => z[0] === p.tz) || [])[1];
  // one line under each card's title, so you can see your settings without opening anything; each piece is its own span so it translates
  const sub = (...xs) => xs.filter(Boolean).map(x => `<span>${hqaEsc(x)}</span>`).join(" · ");
  const card = (k, title, line, body) => SET.includes(k) !== S ? "" : `<details class="set" id="${k}"${open === k ? " open" : ""}><summary><span class="st">${title}</span><span class="ss">${line}</span><i aria-hidden="true"></i></summary><div class="in">${body}</div></details>`;
  return hqaPage(S ? "Preferences · Total HQ" : "Your account · Total HQ", `<script>window.HQ_LANG=${JSON.stringify(p.lang || "")}</script>${hqaThemeScript(p.theme)}<script>document.addEventListener("DOMContentLoaded",function(){var d=location.hash&&document.getElementById(location.hash.slice(1));if(d&&d.tagName==="DETAILS"){d.open=true;d.scrollIntoView();}});</script>${S ? `<script>addEventListener("DOMContentLoaded",function(){if(matchMedia("(min-width:1050px)").matches)document.querySelectorAll("details.set").forEach(function(d){d.open=true;});});</script>` : ""}
<style>
.set [hidden]{display:none!important}
.set{border:1px solid var(--rule);border-radius:14px;background:var(--lift);margin-top:12px}
.set summary{list-style:none;cursor:pointer;padding:16px 44px 16px 16px;position:relative;display:block}
.set summary::-webkit-details-marker{display:none}
.set .st{display:block;font:700 22px/1.05 'Big Shoulders Display',sans-serif}
.set .ss{display:block;margin-top:5px;font-size:13px;color:var(--mute);line-height:1.4}
.set summary i{position:absolute;right:18px;top:50%;width:9px;height:9px;border-right:2px solid var(--mute);border-bottom:2px solid var(--mute);transform:translateY(-70%) rotate(45deg);transition:transform .15s}
.set[open] summary i{transform:translateY(-30%) rotate(-135deg)}
.set .in{padding:2px 16px 18px;border-top:1px solid var(--rule)}
.set.ap{display:block;padding:16px}
.set.lk{display:block;padding:16px 44px 16px 16px;position:relative;color:var(--paper);text-decoration:none}
.set.lk i{position:absolute;right:20px;top:50%;width:9px;height:9px;border-right:2px solid var(--mute);border-bottom:2px solid var(--mute);transform:translateY(-50%) rotate(-45deg)}
.set .in>form:first-child,.set .in>dl:first-child{margin-top:14px}
.set dl.me{margin:14px 0 4px}
.set h3{font:600 15px 'Space Grotesk',system-ui,sans-serif;margin:22px 0 8px}
.danger{margin-top:12px;padding:14px;border:1px solid rgba(255,77,61,.35);border-radius:12px;background:rgba(255,77,61,.08);font-size:14px;line-height:1.45}
.danger .row{display:flex;gap:10px;margin-top:12px}.danger .row .btn{min-height:44px;font-size:15px}
@media (prefers-reduced-motion:reduce){.set summary i{transition:none}}
.acct-c{display:contents}
@media (min-width:1050px){main.wrap:has(.acct-g){max-width:1040px;padding-top:56px}.acct-g{display:grid;grid-template-columns:1fr 1fr;column-gap:18px;align-items:start}.acct-c{display:block}.acct-c>.set{margin:0 0 18px;display:block}main.wrap:has(.acct-g) h1{margin-bottom:28px}}
</style>
<div class="top"><a href="/">← Total HQ</a><span style="display:flex;align-items:center;gap:14px">${me.admin ? `<a href="/admin">Admin Dashboard</a>` : ""}${hqaMeButton(me)}</span></div>
<script>addEventListener("DOMContentLoaded",function(){ var d=location.hash&&document.getElementById(location.hash.slice(1)); if(d&&d.tagName==="DETAILS") d.open=true; });</script>
${S ? `<h1>YOUR <span>PREFERENCES</span></h1>` : `<h1>YOUR <span>ACCOUNT</span></h1>`}
${note ? `<p class="note ok">${hqaEsc(note)}</p>` : ""}
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<div class="acct-g"><div class="acct-c">${card("profile", "Profile", sub(name || null, me.username ? "@" + me.username : "Pick a username"), `
<dl class="me"><dt>Email</dt><dd>${hqaEsc(me.email)}</dd><dt>Member since</dt><dd>${day(me.created_at)}</dd></dl>
<form method="post" action="/account/profile" id="profilef">
  ${hqpFields({ first: me.first_name, last: me.last_name, username: me.username }, me, true)}
  <button class="btn go" type="submit">Save profile</button>
</form>
<form method="post" action="/account/username" id="userf" hidden>
  <label class="f" for="nuser">New username</label>
  <input id="nuser" type="text" name="username" maxlength="20" minlength="3" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" pattern="@?[A-Za-z0-9_.]{3,20}" required value="${hqaEsc(me.username || "")}">
  <p class="fine" id="ucheck" style="margin-top:6px" aria-live="polite"></p>
  ${me.has_pw ? `<label class="f" for="ucur" style="margin-top:10px">Your password <span style="color:var(--dim)">(to confirm it’s you)</span></label>
  <input id="ucur" type="password" name="current" autocomplete="current-password" required>` : `<label class="f" for="ucur" style="margin-top:10px">Your email <span style="color:var(--dim)">(to confirm it’s you)</span></label>
  <input id="ucur" type="email" name="confirm" autocomplete="off" autocapitalize="none" spellcheck="false" required>`}
  <div class="urow"><button class="btn" type="button" id="uno">Cancel</button><button class="btn go" type="submit" id="usave" disabled>Save username</button></div>
</form>
<style>.ulock{display:flex;align-items:center;justify-content:space-between;height:50px;padding:0 6px 0 14px;border:1px solid var(--rule);border-radius:12px;background:var(--lift);font:500 16px 'Space Grotesk',system-ui,sans-serif}
.ulock button{border:0;background:none;color:var(--paper);font:600 14px 'Space Grotesk',system-ui,sans-serif;padding:10px 12px;border-radius:9px;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
#userf{margin-top:14px;padding:14px;border:1px solid var(--rule);border-radius:12px}.urow{display:flex;gap:10px;margin-top:12px}.urow .btn{margin:0}
.ucheck-ok{color:var(--open)}.ucheck-bad{color:var(--hq)}</style>
<script>(function(){ var pf=document.getElementById('profilef'), uf=document.getElementById('userf'), inp=document.getElementById('nuser'), msg=document.getElementById('ucheck'), save=document.getElementById('usave'), cur=${JSON.stringify(me.username || "")}, t=null;
  function open(o){ uf.hidden=!o; document.querySelector('.ulock').hidden=o; if(o){ inp.focus(); inp.select(); check(); } }
  document.getElementById('uedit').onclick=function(){ open(true); };
  document.getElementById('uno').onclick=function(){ inp.value=cur; open(false); };
  function check(){ clearTimeout(t); var v=inp.value.trim().replace(/^@/,''); save.disabled=true;
    if(!v || v===cur){ msg.textContent=''; return; }
    t=setTimeout(function(){ fetch('/account/username-check?u='+encodeURIComponent(v)).then(function(r){return r.json();}).then(function(j){
      if(inp.value.trim().replace(/^@/,'')!==v) return;
      msg.className='fine '+(j.ok?'ucheck-ok':'ucheck-bad'); msg.textContent=j.ok?'@'+v+' is available':j.msg; save.disabled=!j.ok; }).catch(function(){ save.disabled=false; }); },250); }
  inp.addEventListener('input',check); })();</script>`)}
${S ? `<section class="set ap" id="theme"><span class="st">Appearance</span><span class="ss">Match my device follows your device: Light by day, Slate at night.</span>
<form method="post" action="/account/prefs"><input type="hidden" name="part" value="theme">${hqaThemePick(p.theme, true, true)}</form></section>` : ""}
${card("betting", "Betting", sub((p.books || []).length ? p.books.map(k => HQA_BOOKS[k]).join(", ") : "Every book", p.fmt === "dec" ? "Decimal odds" : "American odds"), `
<form method="post" action="/account/prefs"><input type="hidden" name="part" value="betting">
  <label class="f">My books <span style="color:var(--dim)">(betslips price only these; none ticked = every book)</span></label>
  ${[["Sportsbooks", ["FD", "DK", "FAN", "HR", "MGM", "CZR", "B365", "BR", "TSB", "CIR"]], ["Prediction markets", ["KAL", "POLY", "NOV", "PX"]]].map(([h, ks]) => `<div style="margin:10px 0 6px;font-size:13px;color:var(--dim)">${h}</div>
  <div class="chips">${ks.map(k => `<label class="chip"><input type="checkbox" name="books" value="${k}"${(p.books || []).includes(k) ? " checked" : ""}><span>${HQA_BOOKS[k]}</span></label>`).join("")}</div>`).join("")}
  <label class="f" style="margin-top:14px">Odds format</label>
  <div class="chips"><label class="chip"><input type="radio" name="fmt" value="us"${p.fmt !== "dec" ? " checked" : ""}><span>American · +150</span></label><label class="chip"><input type="radio" name="fmt" value="dec"${p.fmt === "dec" ? " checked" : ""}><span>Decimal · 2.50</span></label></div>
  <label class="f" for="home" style="margin-top:14px">Home sport <span style="color:var(--dim)">(listed first on Total HQ)</span></label>
  <select id="home" name="home">${[["", "No favorite"], ["nfl", "NFL · Touchdown"], ["nhl", "NHL · Slapshot"], ["nba", "NBA · Slam"], ["soc", "Soccer · Futbol"], ["mlb", "MLB · Moonshot"]]
    .map(([k, v]) => `<option value="${k}"${p.home === k ? " selected" : ""}>${v}</option>`).join("")}</select>
  <label class="check"><input type="checkbox" name="fin" value="yes"${p.fin ? " checked" : ""}><span>Show finished games<small>Open the finished games and started players instead of folding them away.</small></span></label>
  <button class="btn go" type="submit">Save betting settings</button>
</form>`)}
${card("plan", "Subscription", sub(plan), `
<dl class="me"><dt>Plan</dt><dd>${hqaEsc(plan)}</dd><dt>Member since</dt><dd>${day(me.created_at)}</dd></dl>
<p class="lede" style="margin:8px 0 0;font-size:14px">Plan changes and billing will live here.</p>`)}
${S ? `</div><div class="acct-c">` : ""}${card("notify", "Notifications", sub(me.opt_in ? "Update emails on" : "Update emails off"), `
<p class="lede" style="margin:14px 0 4px;font-size:14px">Occasional emails when something big lands on HQ. Never more than that.</p>
<p class="fine" style="margin:0 0 10px">Push alerts on your phone are coming with the HQ app.</p>
<form method="post" action="/account/updates"><input type="hidden" name="on" value="${me.opt_in ? "0" : "1"}">
  <button class="btn${me.opt_in ? "" : " go"}" type="submit">${me.opt_in ? "Stop update emails" : "Send me occasional updates"}</button></form>`)}
${card("region", "Language & region", sub(lang || "Automatic language", tz || "Automatic time zone"), `
<form method="post" action="/account/prefs"><input type="hidden" name="part" value="region">
  <label class="f" for="lang">Language</label>
  <select id="lang" name="lang" onchange="this.form.submit()">${[["", "Automatic · your device's language"], ...HQA_LANGS]
    .map(([k, v]) => `<option value="${k}"${p.lang === k ? " selected" : ""}>${v}</option>`).join("")}</select>
  <label class="f" for="tz" style="margin-top:14px">Time zone <span style="color:var(--dim)">(game times and group posts)</span></label>
  <select id="tz" name="tz" onchange="this.form.submit()">${[["", "Automatic · your device's time zone"], ...HQA_TZS.map(([k, v]) => [k, v + " (" + hqaOffset(k) + ")"])]
    .map(([k, v]) => `<option value="${k}"${p.tz === k ? " selected" : ""}>${hqaEsc(v)}</option>`).join("")}</select>
</form>`)}
${card("security", "Security", sub("Email", "Password", me.totp ? "2-step on" : "2-step off", "Sign out"), `
${me.email_ok ? "" : `<p class="note" style="margin:14px 0 4px">Your email isn't confirmed yet. Confirm it so the account stays yours.</p>
<form method="post" action="/account/confirm"><button class="btn" type="submit">Send confirmation email</button></form>`}
<h3>Email</h3>
<p class="lede" style="margin:0 0 6px;font-size:14px;word-break:break-all">${hqaEsc(me.email)}${me.email_ok ? "" : " (not confirmed)"}</p>
<a class="btn" href="/account/email">Change email</a>
<h3>${me.has_pw ? "Change password" : "Add a password"}</h3>
<form method="post" action="/account/password">
  <input type="email" name="email" value="${hqaEsc(me.email)}" autocomplete="username" hidden>
  ${me.has_pw ? `<label class="f" for="cur">Current password</label><input id="cur" type="password" name="current" autocomplete="current-password" required>` : ""}
  <label class="f" for="npw" style="margin-top:12px">New password <span style="color:var(--dim)">(10+ characters)</span></label>
  <input id="npw" type="password" name="password" autocomplete="new-password" minlength="10" required>
  <label class="f" for="npw2" style="margin-top:12px">New password again</label>
  <input id="npw2" type="password" name="again" autocomplete="new-password" minlength="10" required>
  <button class="btn" type="submit">Save password</button>
</form>
<h3 style="display:flex;align-items:center;gap:10px">2-step sign-in <span style="font:700 12px/1 'Space Grotesk',system-ui,sans-serif;letter-spacing:.08em;padding:5px 10px;border-radius:999px;${me.totp ? "background:#163a22;color:#6EE7A0;border:1px solid #2f7a4a" : "background:var(--lift);color:var(--dim);border:1px solid var(--rule)"}">${me.totp ? "ON" : "OFF"}</span></h3>
<p class="lede" style="margin:0 0 6px;font-size:14px">${me.totp ? "Signing in also asks for a code from your authenticator app." : "Turn it on to also ask for a code from an authenticator app when you sign in."}</p>
<a class="btn" href="/account/2fa">${me.totp ? "Manage 2-step sign-in" : "Turn on 2-step sign-in"}</a>
<h3>Sign out</h3>
<form method="post" action="/logout"><button class="btn" type="submit">Sign out everywhere</button></form>
${me.admin ? "" : `<p class="fine" style="margin:18px 0 0;text-align:center"><a href="/account/delete" style="color:var(--dim)">Delete account</a></p>`}
`)}
${S ? "" : `</div><div class="acct-c"><a class="set lk" href="/account/settings"><span class="st">Preferences</span><span class="ss">Theme, language, time zone, your books and notifications</span><i aria-hidden="true"></i></a>`}
${card("help", "Help", sub("Contact support", "How HQ works"), `
<p class="lede" style="margin:14px 0 6px;font-size:14px">Something not working, or a question about your membership? We reply by email.</p>
<a class="btn" href="/support">Contact support</a>
<a class="btn quiet" href="/guide">See how HQ works</a>
`)}</div></div>`);
}
// "GMT-6" for a zone, right now
function hqaOffset(z) {
  try { return (new Intl.DateTimeFormat("en-US", { timeZone: z, timeZoneName: "shortOffset" }).formatToParts(new Date()).find(x => x.type === "timeZoneName") || {}).value || ""; } catch (e) { return ""; }
}
async function hqaAccount(request, env, url, path) {
  const me = await hqaSession(request, env);
  if (!me) return hqaRedirect("/login?next=" + encodeURIComponent(path));
  const db = env.ACCOUNTS;
  me.totp = await hqtOn(env, me.id);
  me.email_ok = (await db.prepare("SELECT email_ok FROM users WHERE id = ?").bind(me.id).first()).email_ok;
  if (path === "/account/confirm" && request.method === "POST") {
    if (me.email_ok) return hqaHtml(hqaAccountPage(me, "Your email is already confirmed.", null, "security"));
    if (!(await hqaIpOk(env, request, "confirm", 5, 60))) return hqaHtml(hqaAccountPage(me, null, HQA_IP_BUSY, "security"), 429);
    await hqaSendConfirm(env, url, me.id, me.email);
    return hqaHtml(hqaAccountPage(me, "Sent. Check " + me.email + " for the link.", null, "security"));
  }
  if (path === "/account/2fa" || path.startsWith("/account/2fa/")) return hqtAccount(request, env, url, path, me);
  if (path === "/account/delete" || path === "/account/delete/reauth") return hqdDelete(request, env, url, path, me);
  if (path === "/account/email" || path === "/account/email/reauth") return hqeAccount(request, env, url, path, me);
  if (path === "/account/updates" && request.method === "POST") {
    const on = (await hqaForm(request)).get("on") === "1" ? 1 : 0;
    await db.prepare("UPDATE users SET opt_in = ? WHERE id = ?").bind(on, me.id).run();
    return hqaHtml(hqaAccountPage({ ...me, opt_in: on }, on ? "You'll get occasional updates." : "Update emails are off.", null, "notify"));
  }
  if (path === "/account/password" && request.method === "POST") return hqaChangePassword(request, env, url, me);
  if (path === "/account/username-check") {
    const u = hqpUser(url.searchParams.get("u")), bad = hqpUserProblem(u);
    const taken = !bad && await db.prepare("SELECT 1 FROM users WHERE lower(username) = lower(?) AND id != ?").bind(u, me.id).first();
    return new Response(JSON.stringify({ ok: !bad && !taken, msg: bad || (taken ? "That username is taken. Try another." : "") }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }
  if (path === "/account/username" && request.method === "POST") {
    // changing the name people sign in with and see in groups: they prove it's them first
    const f = await hqaForm(request), u = hqpUser(f.get("username"));
    const row = await db.prepare("SELECT pw_hash FROM users WHERE id = ?").bind(me.id).first();
    const proved = row.pw_hash ? await hqaPwCheck(String(f.get("current") || ""), row.pw_hash) : String(f.get("confirm") || "").trim().toLowerCase() === String(me.email || "").toLowerCase();
    if (!proved) return hqaHtml(hqaAccountPage(me, "", row.pw_hash ? "Your password isn't right, so your username wasn't changed." : "That email doesn't match your account, so your username wasn't changed.", "profile"), 400);
    const bad = hqpUserProblem(u);
    if (bad) return hqaHtml(hqaAccountPage(me, "", bad, "profile"), 400);
    if (u === me.username) return hqaHtml(hqaAccountPage(me, null, null, "profile"));
    if (await db.prepare("SELECT 1 FROM users WHERE lower(username) = lower(?) AND id != ?").bind(u, me.id).first()) return hqaHtml(hqaAccountPage(me, "", "That username is taken. Try another.", "profile"), 400);
    try { await db.prepare("UPDATE users SET username = ? WHERE id = ?").bind(u, me.id).run(); }
    catch (e) { return hqaHtml(hqaAccountPage(me, "", "That username is taken. Try another.", "profile"), 400); }
    return hqaHtml(hqaAccountPage({ ...me, username: u }, "Username changed to @" + u + ".", null, "profile"));
  }
  if (path === "/account/profile" && request.method === "POST") {
    const pf = await hqaForm(request);
    // the username only changes through its own Edit, with a password check
    pf.set("username", me.username || "");
    const err = await hqpSave(env, me, pf, true);
    if (err) return hqaHtml(hqaAccountPage(me, "", err, "profile"), 400);
    return hqaHtml(hqaAccountPage(await hqaSession(request, env), "Profile saved.", null, "profile"));
  }
  if (path === "/account/prefs" && request.method === "POST") {
    const f = await hqaForm(request), p = hqaPrefs(me), part = String(f.get("part") || "");
    // each card saves only its own settings
    if (part === "theme") p.theme = hqaTheme(f.get("theme"));
    else if (part !== "region") {
      p.books = f.getAll("books").map(String).filter(b => HQA_BOOKS[b]);
      p.home = ["nfl", "nhl", "nba", "soc", "mlb"].includes(String(f.get("home"))) ? String(f.get("home")) : "";
      p.fin = f.get("fin") === "yes";
      p.fmt = f.get("fmt") === "dec" ? "dec" : "us";
    }
    if (part !== "betting" && part !== "theme") {
      p.lang = HQA_LANGS.some(l => l[0] === f.get("lang")) ? String(f.get("lang")) : "";
      p.tz = HQA_TZS.some(z => z[0] === f.get("tz")) ? String(f.get("tz")) : "";
    }
    await db.prepare("UPDATE users SET prefs = ? WHERE id = ?").bind(JSON.stringify(p), me.id).run();
    return hqaHtml(hqaAccountPage({ ...me, prefs: JSON.stringify(p) }, null, null, part === "region" || part === "theme" ? part : "betting", "settings"));
  }
  if (path === "/account/settings") return hqaHtml(hqaAccountPage(me, null, null, url.hash ? null : null, "settings"));
  return hqaHtml(hqaAccountPage(me));
}

// ---------- privacy ----------
// the full Terms of Use; sign-up shows the short version (HQA_TERMS_SHORT) in a scroll box
const HQA_TERMS = hqaPage("Terms of Use · Total HQ", `
<div class="top"><a href="/">← Total HQ</a><span>Updated December 11, 2026</span></div>
<h1>TERMS OF <span>USE</span></h1>
<p class="lede">The Terms of Use are in English, the version that counts. Sign-up shows a short summary in your language.</p>
<div class="prose" translate="no">
<p>These terms are an agreement between you and TOTAL HQ LLC, an Illinois limited liability company ("we" or "us"), which operates total-hq.com. They cover Total HQ and every HQ board (Touchdown, Slapshot, Slam, Futbol and Moonshot), together "HQ". By creating an account or using HQ, you agree to them.</p>
<h2>What HQ is</h2>
<p>HQ is a sports information tool. Our models score players and games and estimate how likely things are to happen, and we show prices from sportsbooks and prediction markets side by side so you can make more informed picks.</p>
<p>HQ is <b>not a sportsbook</b>. We don't take bets, hold money, set odds or pay out winnings. Any bet you place is between you and the book or market you choose, under their rules.</p>
<h2>No guarantees</h2>
<p>Scores, chances, edges, picks and projections are estimates. They can be wrong, and past results don't predict future ones. Nothing on HQ is betting, financial, tax or legal advice. Prices, lines and availability come from third parties, can be late or wrong, and change fast, so always check the price at the book before you bet.</p>
<h2>Who can use HQ</h2>
<p>You must be 21 or older and allowed to bet where you are. It is up to you to follow the laws that apply to you. Don't use HQ anywhere sports betting is illegal.</p>
<h2>Your bets, your responsibility</h2>
<p>Every decision to bet, and how much, is yours. Only bet what you can afford to lose. If gambling stops being fun, call 1-800-GAMBLER, set limits with your book, or take a break.</p>
<h2>Limits on our liability</h2>
<p>HQ is provided "as is" and "as available", without warranties of any kind. To the fullest extent the law allows, we, HQ and our owners are not liable for any losses or damages that come from using HQ or relying on anything it shows, including betting losses, missed bets, wrong prices, errors, delays or outages, and never for indirect, special or punitive damages or lost profits. If we are ever found liable anyway, our total liability is limited to what you paid HQ in the 12 months before the claim, or $50 if you paid nothing.</p>
<p>You agree to cover us, HQ and our owners for any claims, losses or costs, including reasonable legal fees, that come from your bets, your use of HQ, or your breaking these terms.</p>
<h2>Your account</h2>
<p>Keep your sign-in to yourself; you are responsible for what happens on your account. One person per account.</p>
<h2>Groups and what you post</h2>
<p>What you post in a group (slips, notes, your username and photo) is seen by that group's members. Keep it legal and decent: no harassment, hate, spam or other people's private information. You own what you post, and you let HQ show it to the group. We can remove posts. A group's owner can remove posts in their group and remove members.</p>
<h2>Fair use</h2>
<p>Don't copy, scrape or resell HQ's data or pages, try to break into accounts or systems, or overload the sites. We can suspend or close accounts that break these terms.</p>
<h2>What's ours, and what isn't</h2>
<p>HQ's scores, models, data, pages and design, and the TOTAL HQ name and logos (a U.S. trademark application for TOTAL HQ is pending), belong to TOTAL HQ LLC. Using HQ doesn't give you any rights to them beyond using the sites yourself.</p>
<p>Team, league, player, sportsbook and prediction market names and marks belong to their owners and appear only to identify them. HQ is not affiliated with, endorsed by or sponsored by any league, team, player, sportsbook or prediction market.</p>
<p>Links to books and markets take you to sites we don't run. Their own terms and privacy rules apply there, and we aren't responsible for them.</p>
<h2>Plans and payments</h2>
<p>Some features need a paid plan. Before you pay, we show the price, how often you're billed and how to cancel.</p>
<p>Plans renew automatically at the end of each billing period until you cancel. You can cancel any time from your account page. You keep the plan until the end of the period you paid for, and you won't be charged again.</p>
<p>Payments aren't refundable, including for partly used periods, except where the law requires a refund. If a price changes, we'll tell you before it applies to your next renewal, so you can cancel first.</p>
<h2>Disputes</h2>
<p>The laws of the State of Illinois govern these terms and any dispute about HQ, without regard to conflict-of-law rules. Any dispute will be heard only in the state or federal courts located in Illinois, and you and we agree to their jurisdiction. Either side may instead bring a claim in small claims court if it qualifies.</p>
<p>To the fullest extent the law allows, claims must be brought individually, not as a plaintiff or class member in any class, collective or representative action, and you and we each give up the right to a jury trial.</p>
<p>Any claim about HQ must be brought within one year after it arises, or it is barred.</p>
<h2>Changes</h2>
<p>We may update these terms. If the change matters, we'll ask you to agree again before you keep using HQ. The date at the top shows the latest version.</p>
<h2>Ending your account</h2>
<p>You can delete your account any time from the bottom of <a href="/account">your account</a> page. It's switched off right away and deleted for good after 30 days; sign back in before then to keep it. See the <a href="/privacy">privacy page</a> for what we keep and what we delete.</p>
<p>We can suspend or close any account, or change or stop any part of HQ, at any time.</p>
<h2>General</h2>
<p>These terms and the <a href="/privacy">privacy page</a> are the whole agreement between you and us about HQ. If any part can't be enforced, the rest still applies. If we don't enforce a part right away, we haven't given it up. You can't transfer your account or these terms. We can transfer them to whoever runs HQ, including a company we form or control, and they keep applying.</p>
<h2>Questions</h2>
<p>Email <a href="mailto:support@total-hq.com">support@total-hq.com</a>.</p>
</div>
${HQA_FINE}`);
const HQA_PRIVACY = hqaPage("Privacy · Total HQ", `
<div class="top"><a href="/">← Total HQ</a><span>Updated November 28, 2026</span></div>
<h1>PRIVACY</h1>
<div class="prose">
<p>HQ keeps as little about you as it can. Here's all of it, in plain words.</p>
<h2>What we keep</h2>
<ul>
<li><b>Your first and last name.</b> They stay private. No other member ever sees them; only HQ staff can.</li>
<li><b>Your username.</b> It's the name people in your groups see, and a second way to sign in. Nobody outside your groups sees it.</li>
<li><b>A profile photo, if you add one.</b> People in your groups see the name you use there (your username unless you change it) and your photo. Anyone with the direct link to your photo can open it, so only add one you're happy to share.</li>
<li><b>Your email address</b>, so you have an account. If you sign in with Apple and choose to hide your email, we only get Apple's relay address.</li>
<li><b>How you signed in</b> (Apple, Google or email and password) and the account ID Apple or Google gives us, so you can sign in again.</li>
<li><b>Your password, scrambled.</b> We store a one-way hash made with a random salt, never the password itself. Nobody at HQ can read it.</li>
<li><b>When you joined and when you last visited</b>, and <b>which HQ sites you opened each day</b>. That's how we count how many people use each board.</li>
<li><b>Whether you want update emails.</b> It's off unless you tick the box.</li>
</ul>
<h2>What we don't keep</h2>
<ul>
<li>No payment details, no sportsbook logins, no location.</li>
<li>No ad trackers. We don't sell or share your information with anyone.</li>
</ul>
<h2>Cookies</h2>
<p>Each HQ site sets one cookie that keeps you signed in for 90 days, plus a small one that stops us counting the same visit twice in a day. Nothing else.</p>
<h2>Emails</h2>
<p>We email you when you ask to reset your password. We only send anything else if you asked for updates, and every update has a way to stop them.</p>
<h2>Support requests</h2>
<p>When you contact support we keep your email, the topic and the messages so we can help. Requests we've closed are deleted after a year.</p>
<h2>Deleting your account</h2>
<p>Delete your account from the bottom of <a href="/account">your account</a> page. It's switched off and hidden from everyone right away, then your account, photo and visit history are erased after 30 days. Sign back in before then if you change your mind.</p>
<h2>Age</h2>
<p>HQ is for people 21 and older. Gambling problem? Call <a href="tel:18004264537">1-800-GAMBLER</a>.</p>
<h2>Questions</h2>
<p>Email <a href="mailto:support@total-hq.com">support@total-hq.com</a>.</p>
</div>`);

// ---------- admin: who's using HQ ----------
async function hqaAdmin(request, env, url) {
  const me = await hqaSession(request, env);
  if (!me) return hqaRedirect("/login?next=/admin");
  if (!me.admin) return new Response("Not found", { status: 404 });
  const db = env.ACCOUNTS, now = Date.now(), today = hqaDay(now), path = url.pathname;
  const mm = /^\/admin\/m\/([A-Za-z0-9_-]{6,40})(?:\/([a-z]+))?$/.exec(path);
  if (mm) return hqmMember(request, env, url, me, mm[1], mm[2]);
  if (path === "/admin/log") return hqmLogPage(env);
  if (path === "/admin/support" || path.startsWith("/admin/support/")) return hqsAdmin(request, env, url, me, path);
  let note = "", link = null;
  if (request.method === "POST" && path === "/admin/add") {
    const f = await hqaForm(request), email = String(f.get("email") || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) note = "That email address doesn't look right.";
    else {
      // an invited member: the admin vouches for the email; they confirm 21+ when they set their password
      await db.prepare("INSERT INTO users (id, email, method, opt_in, age_ok, created_at, last_seen, free_until, email_ok) VALUES (?, ?, 'invite', 0, 0, ?, ?, ?, 1) ON CONFLICT(email) DO UPDATE SET free_until = COALESCE(excluded.free_until, free_until)")
        .bind(hqaToken().slice(0, 16), email, now, now, f.get("free") === "life" ? HQA_FOREVER : f.get("free") === "yes" ? now + 365 * 864e5 : null).run();
      const u = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
      link = { email, url: await hqaMakeLink(env, url, u.id, 24 * 7) };
      await hqmLog(env, me, u.id, "add", f.get("free") === "life" ? "Lifetime" : f.get("free") === "yes" ? "Free for a year" : "Basic");
    }
  }
  if (request.method === "POST" && path === "/admin/welcome") {
    if (!hqaMailOn(env)) note = "Email isn't connected, so nothing was sent.";
    else {
      // everyone made ahead of time who hasn't got in yet and hasn't had this email: each gets their own 7-day link
      const waiting = (await db.prepare("SELECT id, email, free_until FROM users WHERE pw_hash IS NULL AND google_sub IS NULL AND apple_sub IS NULL AND welcomed IS NULL LIMIT 90").all()).results;
      let sent = 0;
      for (const u of waiting) {
        if (await hqaWelcome1(env, url, u)) {
          await db.prepare("UPDATE users SET welcomed = ? WHERE id = ?").bind(Date.now(), u.id).run();
          sent++;
        }
        await new Promise(r => setTimeout(r, 600));    // Resend allows two emails a second
      }
      note = "Sent " + sent + " welcome email" + (sent === 1 ? "" : "s") + (sent < waiting.length ? " · " + (waiting.length - sent) + " failed, press again to retry them" : "") + ".";
      await hqmLog(env, me, null, "welcome", sent + " sent");
    }
  }
  if (request.method === "POST" && path === "/admin/2fa-off") {
    const u = await hqtAdminReset(env, String((await hqaForm(request)).get("id") || ""));
    if (u) await hqmLog(env, me, u.id, "twofa");
    note = u ? "2-step sign-in is off for " + u.email + ". They've been signed out and emailed." : "That can't be done for this account.";
  }
  if (request.method === "POST" && path === "/admin/link") {
    const u = await db.prepare("SELECT id, email FROM users WHERE id = ?").bind(String((await hqaForm(request)).get("id") || "")).first();
    if (u) { link = { email: u.email, url: await hqaMakeLink(env, url, u.id, 24 * 7) }; await hqmLog(env, me, u.id, "link"); }
  }
  if (path !== "/admin") return hqmMembers(env, url, note, link);
  await hqtReady(env); await hqdReady(env);
  const since = d => hqaDay(now - d * 864e5);
  const [tot, wk, act, opt, methods, signups, daily, sites, nosetup, tomail] = await db.batch([
    db.prepare("SELECT COUNT(*) n FROM users"),
    db.prepare("SELECT COUNT(*) n FROM users WHERE created_at > ?").bind(now - 7 * 864e5),
    db.prepare("SELECT COUNT(DISTINCT user_id) n FROM visits WHERE day = ?").bind(today),
    db.prepare("SELECT COUNT(*) n FROM users WHERE opt_in = 1"),
    db.prepare("SELECT method, COUNT(*) n FROM users GROUP BY method"),
    db.prepare("SELECT date((created_at - 21600000) / 1000, 'unixepoch') day, COUNT(*) n FROM users WHERE created_at > ? GROUP BY day").bind(now - 14 * 864e5),
    db.prepare("SELECT day, COUNT(DISTINCT user_id) n FROM visits WHERE day >= ? GROUP BY day").bind(since(13)),
    db.prepare("SELECT site, SUM(day = ?) today, COUNT(DISTINCT CASE WHEN day >= ? THEN user_id END) week FROM visits WHERE day >= ? GROUP BY site").bind(today, since(6), since(29)),
    db.prepare("SELECT COUNT(*) n FROM users WHERE first_name IS NULL OR last_name IS NULL OR username IS NULL"),
    db.prepare("SELECT COUNT(*) n FROM users WHERE (first_name IS NULL OR last_name IS NULL OR username IS NULL) AND setup_mailed IS NULL AND (pw_hash IS NOT NULL OR google_sub IS NOT NULL OR apple_sub IS NOT NULL)"),
  ]);
  const n = r => (r.results[0] || {}).n || 0;
  const by = (r, k) => Object.fromEntries(r.results.map(x => [x[k], x]));
  const su = by(signups, "day"), da = by(daily, "day"), st = by(sites, "site");
  const days = Array.from({ length: 14 }, (_, i) => since(i));
  const name = { "total-hq": "Total HQ", "slam-hq": "Slam", "slapshot-hq": "Slapshot", "touchdown-hq": "Touchdown", "futbol-hq": "Futbol", "moonshot-hq": "Moonshot" };
  const how = Object.fromEntries(methods.results.map(x => [x.method, x.n]));
  return hqmShell(env, "Overview", "overview", `
<h1>WHO'S <span>IN</span></h1>
<form method="get" action="/admin/members" style="margin-top:6px">${hqmSearch("", "Find a member")}</form>
<div class="stats">
  <div class="stat"><b>${n(tot)}</b><span>accounts</span></div>
  <div class="stat"><b>${n(wk)}</b><span>new in the last 7 days</span></div>
  <div class="stat"><b>${n(act)}</b><span>active today</span></div>
  <div class="stat"><b>${n(opt)}</b><span>want updates</span></div>
</div>
<p class="lede" style="margin-top:14px">Signed up with Apple ${how.apple || 0} · Google ${how.google || 0} · password ${how.password || 0} · invited ${(how.invite || 0) + (how.email || 0)}</p>
<div class="adm2"><div><h2>By site</h2>
<table><thead><tr><th>Site</th><th>Today</th><th>Last 7 days</th></tr></thead><tbody>
${HQA_SITES.map(s => `<tr><td>${name[s]}</td><td>${(st[s] || {}).today || 0}</td><td>${(st[s] || {}).week || 0}</td></tr>`).join("")}
</tbody></table></div>
<div><h2>Last 14 days</h2>
<table><thead><tr><th>Day</th><th>New accounts</th><th>Active people</th></tr></thead><tbody>
${days.map(d => `<tr><td>${new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })}</td><td>${(su[d] || {}).n || 0}</td><td>${(da[d] || {}).n || 0}</td></tr>`).join("")}
</tbody></table></div></div>
<h2>Finish setup</h2>
<p class="lede" style="margin:0 0 6px">${n(nosetup)} of ${n(tot)} members still need a first and last name and a username. They're asked for both the next time they open a board.</p>
<p class="lede" style="margin:0">${n(tomail) ? "A reminder email goes out by itself a day and a half after this launch, once to each of the " + n(tomail) + " who still haven't finished." : "Everyone who needed the reminder email has had it."}</p>
<h2>What's new emails</h2>
<p class="lede" style="margin:0 0 6px">Tell members about new features. Drafts wait for you to read, edit and send.</p>
<a class="btn" href="/admin/news">Open what's new emails</a>`);
}

// ---------- passwords ----------
// PBKDF2-SHA256, 100,000 rounds (the most Workers allow), a fresh 16-byte salt per password
// passwords: Argon2id at OWASP's settings (19 MiB, 2 passes); older PBKDF2 hashes still check and are upgraded at sign-in
const HQA_ARGON = { m: 19456, t: 2, p: 1 };
function hqaArgon(pw, salt, o) {
  return hqaHex(__hqArgon.argon2id(new TextEncoder().encode(pw), salt, { m: o.m, t: o.t, p: o.p, dkLen: 32 }));
}
async function hqaPwHash(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `argon2id$m=${HQA_ARGON.m},t=${HQA_ARGON.t},p=${HQA_ARGON.p}$` + hqaHex(salt) + "$" + hqaArgon(pw, salt, HQA_ARGON);
}
async function hqaPbkdf2(pw, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  return hqaHex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256));
}
async function hqaPwCheck(pw, stored) {
  const [kind, params, saltHex, want] = String(stored || "").split("$");
  if (!saltHex || !want) return false;
  const salt = Uint8Array.from(saltHex.match(/../g), h => parseInt(h, 16));
  let got;
  if (kind === "argon2id") {
    const o = Object.fromEntries(params.split(",").map(x => x.split("=")).map(([k, v]) => [k, +v]));
    got = hqaArgon(pw, salt, o);
  } else if (kind === "pbkdf2" && params === "100000") got = await hqaPbkdf2(pw, salt);
  else return false;
  let diff = got.length ^ want.length;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}
// sign-in limits per network, on top of the per-account ones: a few tries are normal, hundreds are a script
// Cloudflare Turnstile on the signed-out forms that send email: most people never see it, scripts can't get past it
let HQA_TS = "";
function hqaTsBox() {
  return HQA_TS ? `<div class="cf-turnstile" data-sitekey="${hqaEsc(HQA_TS)}" data-theme="dark" data-size="flexible" data-appearance="interaction-only" style="margin-top:16px"></div>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : "";
}
async function hqaHuman(env, request, f, url) {
  if (!env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) return true;
  const tok = String(f.get("cf-turnstile-response") || "");
  if (!tok || tok.length > 2048) return false;
  const body = new FormData();
  body.append("secret", env.TURNSTILE_SECRET);
  body.append("response", tok);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) body.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body }).catch(() => null);
  // if Cloudflare can't be reached, the rate limits still stand, so people aren't locked out
  if (!r || !r.ok) return true;
  const out = await r.json().catch(() => null);
  return !!(out && out.success && out.hostname === url.hostname);
}
const HQA_TS_FAIL = "We couldn't confirm you're a person. Wait for the check above the button to finish, then try again.";
async function hqaIpOk(env, request, kind, max, mins) {
  const ip = request.headers.get("CF-Connecting-IP");
  return !ip || hqaKeyOk(env, kind + ":" + ip, max, mins);
}
// the same counter for anything else worth capping, like reset emails to one address
async function hqaKeyOk(env, k, max, mins) {
  const db = env.ACCOUNTS, now = Date.now();
  if (!hqaIpOk.ready) { await db.prepare("CREATE TABLE IF NOT EXISTS ip_limits (k TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL)").run(); hqaIpOk.ready = true; }
  const row = await db.prepare("INSERT INTO ip_limits (k, window_start, n) VALUES (?, ?, 1) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN ? - window_start >= ? THEN 1 ELSE n + 1 END, window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END RETURNING n")
    .bind(k, now, now, mins * HQA_MIN, now, mins * HQA_MIN, now).first();
  return !row || row.n <= max;
}
async function hqaIpCron(env) {
  if (!env.ACCOUNTS) return;
  await env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS ip_limits (k TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL)").run();
  const now = Date.now();
  // expired sign-ins and links aren't any use to anyone, so they don't stay in the database
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare("DELETE FROM ip_limits WHERE window_start < ?").bind(now - 864e5),
    env.ACCOUNTS.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.ACCOUNTS.prepare("DELETE FROM setup WHERE expires_at < ?").bind(now),
  ]);
}
const HQA_IP_BUSY = "Too many attempts from this network. Wait a few minutes and try again.";
function hqaPwProblem(pw, again) {
  if (pw.length < 10) return "Use at least 10 characters.";
  if (pw.length > 200) return "That password is too long.";
  if (again != null && pw !== again) return "The two passwords don't match.";
  return "";
}
async function hqaPassword(request, env, url) {
  const f = await hqaForm(request), db = env.ACCOUNTS, now = Date.now();
  const typed = String(f.get("email") || "").trim().toLowerCase(), pw = String(f.get("password") || ""), next = String(f.get("next") || "/");
  // a username signs in the same as the email it belongs to (and shares its lockout)
  const byName = /.@/.test(typed) ? null : await db.prepare("SELECT email FROM users WHERE lower(username) = lower(?)").bind(hqpUser(typed)).first();
  const email = byName ? byName.email : typed;
  const lock = await db.prepare("SELECT fails, locked_until FROM attempts WHERE email = ?").bind(email).first();
  if (lock && lock.locked_until > now) return hqaBack(url, next, "Too many wrong passwords. Try again in 15 minutes, or reset your password.", typed);
  const u = await db.prepare("SELECT id, pw_hash FROM users WHERE email = ?").bind(email).first();
  if (u && !u.pw_hash) return hqaBack(url, next, "This account doesn't have a password yet. Tap Create an account with this email to set one, or use Apple or Google.", typed);
  // no such account still costs a full hash, so the reply time doesn't give away who has one
  if (!u) await hqaPwHash(pw);
  if (!u || !(await hqaPwCheck(pw, u.pw_hash))) {
    const fails = (lock ? lock.fails : 0) + 1;
    await db.prepare("INSERT OR REPLACE INTO attempts (email, fails, locked_until) VALUES (?, ?, ?)").bind(email, fails >= 5 ? 0 : fails, fails >= 5 ? now + 15 * HQA_MIN : 0).run();
    return hqaBack(url, next, /.@/.test(typed) ? "That email and password don't match." : "That username and password don't match.", typed);
  }
  await db.prepare("DELETE FROM attempts WHERE email = ?").bind(email).run();
  if (!u.pw_hash.startsWith("argon2id$")) await db.prepare("UPDATE users SET pw_hash = ? WHERE id = ?").bind(await hqaPwHash(pw), u.id).run();
  return hqtFinish(env, url, u.id, next);
}

function hqaSignupPage(next, error, email) {
  return hqaPage("Create an account · Total HQ", `
<h1>JOIN <span>HQ</span></h1>
<p class="lede">It takes a minute.</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/signup">
  <input type="hidden" name="next" value="${hqaEsc(next)}">
  <label class="f" for="email">Email</label>
  <input id="email" type="email" name="email" autocomplete="email" inputmode="email" required value="${hqaEsc(email || "")}">
  <label class="f" for="pw" style="margin-top:12px">Password <span style="color:var(--dim)">(10+ characters)</span></label>
  <input id="pw" type="password" name="password" autocomplete="new-password" minlength="10" required>
  <label class="f" for="pw2" style="margin-top:12px">Password again</label>
  <input id="pw2" type="password" name="again" autocomplete="new-password" minlength="10" required>
  <label class="check"><input type="checkbox" name="age" value="yes" required><span>I'm 21 or older</span></label>
  ${hqaTermsBox()}
  <label class="check"><input type="checkbox" name="updates" value="yes"><span>Send me occasional updates<small>New features and sports. No spam, and you can turn it off anytime.</small></span></label>
  ${hqaTsBox()}
  <button class="btn go" type="submit">Create account</button>
</form>
<a class="btn quiet" href="/login?next=${encodeURIComponent(next)}">I already have an account</a>
${HQA_FINE}`);
}
async function hqaSignup(request, env, url) {
  if (request.method !== "POST") return hqaHtml(hqaSignupPage(url.searchParams.get("next") || "/"));
  const f = await hqaForm(request), db = env.ACCOUNTS, now = Date.now();
  const email = String(f.get("email") || "").trim().toLowerCase(), pw = String(f.get("password") || ""), next = String(f.get("next") || "/");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return hqaHtml(hqaSignupPage(next, "That email address doesn't look right.", email), 400);
  if (!(await hqaHuman(env, request, f, url))) return hqaHtml(hqaSignupPage(next, HQA_TS_FAIL, email), 400);
  const bad = hqaPwProblem(pw, String(f.get("again") || ""));
  if (bad) return hqaHtml(hqaSignupPage(next, bad, email), 400);
  if (f.get("age") !== "yes") return hqaHtml(hqaSignupPage(next, "You need to be 21 or older to use HQ.", email), 400);
  if (f.get("terms") !== "yes") return hqaHtml(hqaSignupPage(next, "Scroll through the terms and tick I agree to continue.", email), 400);
  const had = await db.prepare("SELECT id, pw_hash IS NULL AND apple_sub IS NULL AND google_sub IS NULL waiting FROM users WHERE email = ?").bind(email).first();
  if (had && had.waiting) {
    // an account made for them ahead of time (free year and all): only whoever opens the emailed link can claim it
    await db.prepare("UPDATE users SET opt_in = ?, terms_at = ?, prefs = COALESCE(prefs, ?) WHERE id = ?").bind(f.get("updates") === "yes" ? 1 : 0, now, hqaPickedLang(request), had.id).run();
    await hqaMail(env, email, "Finish setting up your Total HQ account", { title: "Your account is waiting",
      paras: ["An account is ready for you on Total HQ. Set your password to sign in."], button: { label: "Set your password", url: await hqaMakeLink(env, url, had.id, 24) },
      after: ["The link works once, for 24 hours. If you didn't ask for this, you can ignore this email."] });
    return hqaHtml(hqaPage("Check your email · Total HQ", `<h1>CHECK YOUR <span>EMAIL</span></h1>
<p class="lede">There's already an account waiting for <b>${hqaEsc(email)}</b>. We sent a link there to finish setting it up.</p><a class="btn" href="/login">Back to sign-in</a>`));
  }
  if (had) return hqaLogin(url, next, "There's already an account for this email. Sign in, or reset the password.", email);
  const id = hqaToken().slice(0, 16);
  // nobody has proved they own this inbox yet (email_ok = 0) until Apple, Google, an admin or an emailed link does
  await db.prepare("INSERT INTO users (id, email, method, opt_in, age_ok, created_at, last_seen, pw_hash, email_ok, terms_at, prefs) VALUES (?, ?, 'password', ?, ?, ?, ?, ?, 0, ?, ?)")
    .bind(id, email, f.get("updates") === "yes" ? 1 : 0, now, now, now, await hqaPwHash(pw), now, hqaPickedLang(request)).run();
  await hqaSendConfirm(env, url, id, email);
  return hqaContinue(env, url, id, next, await hqaStartSession(env, id, "total-hq"));
}

// account emails, dark like the boards and the what's-new emails, with a plain-text twin for mail apps that want it.
// o: { title, paras, code, quote, button: { label, url }, after, foot: { text, label, url } }
function hqaEmailParts(o) {
  const p = s => hqaEsc(s).replace(/\n/g, "<br>");
  const foot = o.foot || { text: "This address doesn't take replies.", label: "Contact support", url: "https://total-hq.com/support" };
  const text = [o.title, ...(o.paras || []), o.code || "", o.quote ? o.quote.replace(/^/gm, "> ") : "", o.button ? o.button.label + ": " + o.button.url : "",
    ...(o.after || []), foot.text + (foot.url ? " " + foot.label + ": " + foot.url : "")].filter(Boolean).join("\n\n");
  const html = `<!doctype html><html><head><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"></head>
<body style="margin:0;padding:0;background:#17191E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#17191E" style="background:#17191E"><tr><td align="center" style="padding:28px 18px 36px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px"><tr><td style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:16px;line-height:1.6;color:#ECE8E0">
<div style="text-align:center;margin:0 0 24px"><img src="https://total-hq.com/email-logo.png" width="96" alt="Total HQ" style="display:inline-block;border:0;width:96px;height:auto"></div>
<p style="margin:0 0 10px;font-size:20px;font-weight:700;color:#ECE8E0">${p(o.title)}</p>
${(o.paras || []).map(x => `<p style="margin:0 0 14px;color:#C9C5BD">${p(x)}</p>`).join("")}
${o.code ? `<p style="margin:6px 0 18px;font-size:34px;font-weight:700;letter-spacing:8px;color:#ECE8E0">${p(o.code)}</p>` : ""}
${o.quote ? `<p style="margin:0 0 16px;padding:12px 14px;border-left:3px solid #2C2E35;background:#1E2027;color:#ECE8E0">${p(o.quote)}</p>` : ""}
${o.button ? `<p style="margin:22px 0"><a href="${hqaEsc(o.button.url)}" style="display:inline-block;background:#FF4D3D;color:#fff;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:10px">${p(o.button.label)}</a></p>` : ""}
${(o.after || []).map(x => `<p style="margin:0 0 10px;color:#8A909A;font-size:14px">${p(x)}</p>`).join("")}
<p style="margin:26px 0 0;padding-top:14px;border-top:1px solid #2C2E35;color:#7D7A73;font-size:12.5px">${p(foot.text)}${foot.url ? ` <a href="${hqaEsc(foot.url)}" style="color:#ECE8E0">${p(foot.label)}</a>` : ""}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { text, html };
}
async function hqaMail(env, to, subject, o, from, replyTo) {
  return hqaSend(env, { from: from || "Total HQ <noreply@total-hq.com>", to: [to], ...(replyTo ? { reply_to: replyTo } : {}), subject,
    ...(typeof o === "string" ? { text: o } : hqaEmailParts(o)) });
}
// every email goes out through Cloudflare's own sending (the EMAIL binding); Resend only catches one Cloudflare refuses
function hqaMailOn(env) { return !!(env.EMAIL || env.RESEND_API_KEY); }
// Cloudflare sends from mail.total-hq.com, so iCloud keeps total-hq.com itself; replies still go to the plain addresses
function hqaAddr(s) {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(s || ""), cf = e => e.replace(/@total-hq\.com$/i, "@mail.total-hq.com");
  return m ? { name: m[1], email: cf(m[2]) } : cf(s);
}
// Workers Paid includes 3,000 Cloudflare emails a month; past a safe margin under that, the rest of the month goes through Resend
const HQA_CF_MONTH = 2900;
async function hqaCfRoom(env) {
  if (!env.ACCOUNTS) return true;
  const db = env.ACCOUNTS, k = "cf_mail_" + new Date().toISOString().slice(0, 7);
  if (!hqaCfRoom.ready) { await db.prepare("CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)").run(); hqaCfRoom.ready = true; }
  const row = await db.prepare("SELECT v FROM settings WHERE k = ?").bind(k).first();
  return !row || +row.v < HQA_CF_MONTH;
}
async function hqaCfCount(env) {
  if (!env.ACCOUNTS) return;
  const k = "cf_mail_" + new Date().toISOString().slice(0, 7);
  await env.ACCOUNTS.prepare("INSERT INTO settings (k, v) VALUES (?, '1') ON CONFLICT(k) DO UPDATE SET v = CAST(v AS INTEGER) + 1").bind(k).run();
}
async function hqaSend(env, m) {
  if (env.EMAIL && await hqaCfRoom(env).catch(() => true)) {
    const msg = { from: hqaAddr(m.from), to: m.to, subject: m.subject, ...(m.text ? { text: m.text } : {}), ...(m.html ? { html: m.html } : {}),
      ...(m.reply_to ? { replyTo: m.reply_to } : {}) };
    try { await env.EMAIL.send(m.headers ? { ...msg, headers: m.headers } : msg); await hqaCfCount(env).catch(() => {}); return true; }
    catch (e) {
      if (m.headers && (!e.code || e.code === "E_VALIDATION_ERROR")) { try { await env.EMAIL.send(msg); await hqaCfCount(env).catch(() => {}); return true; } catch (e2) {} }
    }
  }
  if (!env.RESEND_API_KEY) return false;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify(m),
  }).catch(() => null);
  return !!(r && r.ok);
}
// a one-off check of Cloudflare sending, asked for by setting mail_test in settings; goes to the admin only, never through Resend
async function hqaMailTest(env) {
  if (!env.ACCOUNTS || !env.EMAIL) return;
  const db = env.ACCOUNTS;
  await db.prepare("CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)").run();
  const del = await db.prepare("DELETE FROM settings WHERE k = 'mail_test'").run();
  if (!del.meta || !del.meta.changes) return;
  const me = await db.prepare("SELECT email FROM users WHERE admin = 1 ORDER BY created_at LIMIT 1").first();
  let out = "no admin";
  if (me) {
    try {
      const r = await env.EMAIL.send({ from: hqaAddr("Total HQ <noreply@total-hq.com>"), to: me.email, replyTo: "support@total-hq.com",
        subject: "Total HQ email test", text: "This came through Cloudflare's own sending, from mail.total-hq.com. No Resend involved.\n\nIf it's in your inbox (not junk), every Total HQ email is on Cloudflare now." });
      out = "sent " + (r && r.messageId || ""); await hqaCfCount(env).catch(() => {});
    } catch (e) { out = "failed " + (e.code || "") + " " + (e.message || e); }
  }
  await db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('mail_test_result', ?)").bind(new Date().toISOString() + " " + out).run();
}
// confirming an email: until then, whoever later proves that inbox (Google, Apple, an email code) wins the account
async function hqaConfirmReady(db) {
  if (hqaConfirmReady.done) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS confirms (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS confirm_sent (user_id TEXT PRIMARY KEY, at INTEGER NOT NULL)"),
  ]);
  hqaConfirmReady.done = true;
}
async function hqaSendConfirm(env, url, userId, email) {
  const db = env.ACCOUNTS, tok = hqaToken(), now = Date.now();
  await hqaConfirmReady(db);
  await db.batch([
    db.prepare("INSERT INTO confirms (token_hash, user_id, email, expires_at) VALUES (?, ?, ?, ?)").bind(await hqaHash(tok), userId, email, now + 7 * 864e5),
    db.prepare("INSERT OR REPLACE INTO confirm_sent (user_id, at) VALUES (?, ?)").bind(userId, now),
  ]);
  return hqaMail(env, email, "Confirm your email for Total HQ", { title: "Confirm your email",
    paras: ["Confirming keeps your Total HQ account yours: it's how we know you own this address."], button: { label: "Confirm email", url: url.origin + "/auth/confirm?t=" + tok },
    after: ["The link works for 7 days. If you didn't make a Total HQ account, you can ignore this email."] });
}
// password accounts that never confirmed get one confirmation email each, at most 40 a day so other emails keep flowing
async function hqaConfirmCron(env) {
  if (!env.ACCOUNTS || !hqaMailOn(env)) return;
  const db = env.ACCOUNTS, now = Date.now();
  await hqaConfirmReady(db);
  const today = (await db.prepare("SELECT COUNT(*) n FROM confirm_sent WHERE at > ?").bind(now - 864e5).first()).n;
  if (today >= 40) return;
  const { results } = await db.prepare("SELECT u.id, u.email FROM users u WHERE u.email_ok = 0 AND u.pw_hash IS NOT NULL AND NOT EXISTS (SELECT 1 FROM confirm_sent c WHERE c.user_id = u.id) ORDER BY u.created_at LIMIT ?").bind(40 - today).all();
  for (const u of results || []) await hqaSendConfirm(env, new URL("https://total-hq.com"), u.id, u.email);
}
async function hqaConfirm(env, url) {
  const db = env.ACCOUNTS, t = url.searchParams.get("t") || "", now = Date.now();
  await hqaConfirmReady(db);
  const c = t ? await db.prepare("SELECT c.user_id, c.email FROM confirms c JOIN users u ON u.id = c.user_id AND u.email = c.email WHERE c.token_hash = ? AND c.expires_at > ?").bind(await hqaHash(t), now).first() : null;
  if (!c) return hqaHtml(hqaPage("Link expired · Total HQ", `<h1>LINK <span>EXPIRED</span></h1><p class="lede">That link doesn't work anymore. Sign in and send a new one from your account's Security section.</p><a class="btn" href="/login">Sign in</a>`), 404);
  await db.batch([
    db.prepare("UPDATE users SET email_ok = 1 WHERE id = ?").bind(c.user_id),
    db.prepare("DELETE FROM confirms WHERE user_id = ? OR expires_at < ?").bind(c.user_id, now),
  ]);
  return hqaHtml(hqaPage("Email confirmed · Total HQ", `<h1>EMAIL <span>CONFIRMED</span></h1><p class="lede">Thanks. <b>${hqaEsc(c.email)}</b> is confirmed.</p><a class="btn go" href="/">Go to HQ</a>`));
}

// one-time links to set (or reset) a password: 7 days from the admin page, 30 minutes by email
async function hqaMakeLink(env, url, userId, hours) {
  const tok = hqaToken();
  // a fresh reset link replaces any older one, so only the newest email works
  if (hours < 1) await env.ACCOUNTS.prepare("DELETE FROM setup WHERE user_id = ?").bind(userId).run();
  await env.ACCOUNTS.prepare("INSERT INTO setup (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await hqaHash(tok), userId, Date.now() + hours * 3600e3).run();
  return url.origin + "/auth/setup?t=" + tok;
}
function hqaSetupPage(t, u, error) {
  return hqaPage("Set your password · Total HQ", `
<h1>SET YOUR <span>PASSWORD</span></h1>
<p class="lede">For <b>${hqaEsc(u.email)}</b>. You'll use it with your email to sign in.</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/auth/setup">
  <input type="hidden" name="t" value="${hqaEsc(t)}">
  <input type="email" name="email" value="${hqaEsc(u.email)}" autocomplete="username" hidden>
  <label class="f" for="pw">New password <span style="color:var(--dim)">(10+ characters)</span></label>
  <input id="pw" type="password" name="password" autocomplete="new-password" minlength="10" required autofocus>
  <label class="f" for="pw2" style="margin-top:12px">Password again</label>
  <input id="pw2" type="password" name="again" autocomplete="new-password" minlength="10" required>
  ${u.age_ok ? "" : `<label class="check"><input type="checkbox" name="age" value="yes" required><span>I'm 21 or older</span></label>`}
  <button class="btn go" type="submit">Save password</button>
</form>`);
}
async function hqaSetup(request, env, url) {
  const db = env.ACCOUNTS, post = request.method === "POST", f = post ? await hqaForm(request) : null;
  const t = String(post ? f.get("t") || "" : url.searchParams.get("t") || "");
  const row = t ? await db.prepare("SELECT u.id, u.email, u.age_ok, s.token_hash FROM setup s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?")
    .bind(await hqaHash(t), Date.now()).first() : null;
  if (!row) return hqaLogin(url, "/", "That link has expired or was already used. Ask for a new one.");
  if (!post) return hqaHtml(hqaSetupPage(t, row));
  const pw = String(f.get("password") || ""), bad = hqaPwProblem(pw, String(f.get("again") || ""));
  if (bad) return hqaHtml(hqaSetupPage(t, row, bad), 400);
  if (!row.age_ok && f.get("age") !== "yes") return hqaHtml(hqaSetupPage(t, row, "You need to be 21 or older to use HQ."), 400);
  const now = Date.now();
  // the link reached this person, so the email is theirs; every other sign-in on the account ends
  await db.batch([
    db.prepare("UPDATE users SET pw_hash = ?, email_ok = 1, age_ok = CASE WHEN age_ok = 0 THEN ? ELSE age_ok END WHERE id = ?").bind(await hqaPwHash(pw), now, row.id),
    db.prepare("DELETE FROM setup WHERE user_id = ? OR expires_at < ?").bind(row.id, now),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(row.id),
    db.prepare("DELETE FROM attempts WHERE email = ?").bind(row.email),
  ]);
  // a reset link proves the inbox, not the phone: 2-step still asks for its code
  return hqtFinish(env, url, row.id, "/");
}

async function hqaForgot(request, env, url) {
  const page = (msg, ok) => hqaHtml(hqaPage("Reset your password · Total HQ", `
<h1>RESET YOUR <span>PASSWORD</span></h1>
${msg ? `<p class="note${ok ? " ok" : ""}">${msg}</p>` : `<p class="lede">Enter your account email and we'll send you a link to set a new password.</p>`}
${ok ? "" : `<form method="post" action="/forgot"><label class="f" for="email">Email</label>
<input id="email" type="email" name="email" autocomplete="email" inputmode="email" required>
${hqaTsBox()}
<button class="btn go" type="submit">Send reset link</button></form>`}
<a class="btn quiet" href="/login">Back to sign-in</a>`));
  if (!hqaMailOn(env)) return page(`Reset emails aren't switched on yet. Email <a href="mailto:support@total-hq.com">support@total-hq.com</a> from your account's address and we'll send you a reset link. If you signed up with Apple or Google, just use that button.`);
  if (request.method !== "POST") return page();
  const f = await hqaForm(request), email = String(f.get("email") || "").trim().toLowerCase();
  if (!(await hqaHuman(env, request, f, url))) return page(HQA_TS_FAIL);
  const u = await env.ACCOUNTS.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  // at most 3 reset emails an hour to one address, so nobody can flood someone's inbox from this page
  if (u && await hqaKeyOk(env, "reset:" + email, 3, 60)) {
    const link = await hqaMakeLink(env, url, u.id, 0.5);
    await hqaMail(env, email, "Reset your Total HQ password", { title: "Reset your password",
      paras: ["Tap below to set a new Total HQ password."], button: { label: "Set a new password", url: link },
      after: ["The link works for 30 minutes. If you didn't ask for this, ignore this email and your password stays the same."] });
  }
  // the same answer either way, so this page can't be used to find out who has an account
  return page("If there's an account for that email, a reset link is on its way. Check your inbox.", true);
}

async function hqaChangePassword(request, env, url, me) {
  const f = await hqaForm(request), db = env.ACCOUNTS;
  const row = await db.prepare("SELECT pw_hash FROM users WHERE id = ?").bind(me.id).first();
  if (row.pw_hash && !(await hqaPwCheck(String(f.get("current") || ""), row.pw_hash))) return hqaHtml(hqaAccountPage(me, "", "Your current password isn't right.", "security"), 400);
  const pw = String(f.get("password") || ""), bad = hqaPwProblem(pw, String(f.get("again") || ""));
  if (bad) return hqaHtml(hqaAccountPage(me, "", bad, "security"), 400);
  await db.batch([
    db.prepare("UPDATE users SET pw_hash = ? WHERE id = ?").bind(await hqaPwHash(pw), me.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").bind(me.id, me.token_hash),
  ]);
  return hqaHtml(hqaAccountPage({ ...me, has_pw: 1 }, "Password saved. Other devices were signed out.", null, "security"));
}


// one welcome email: their free time, and a 7-day link to set a password
// accounts made ahead of time get their welcome on the next cron run, once each
async function hqaWelcomeCron(env) {
  if (!env.ACCOUNTS || !hqaMailOn(env)) return;
  const db = env.ACCOUNTS, url = new URL("https://total-hq.com/");
  const waiting = (await db.prepare("SELECT id, email, free_until FROM users WHERE pw_hash IS NULL AND google_sub IS NULL AND apple_sub IS NULL AND welcomed IS NULL LIMIT 20").all()).results || [];
  for (const u of waiting) {
    if (await hqaWelcome1(env, url, u)) await db.prepare("UPDATE users SET welcomed = ? WHERE id = ?").bind(Date.now(), u.id).run();
    await new Promise(r => setTimeout(r, 600));
  }
}
async function hqaWelcome1(env, url, u) {
  const link = await hqaMakeLink(env, url, u.id, 24 * 7);
  const term = u.free_until >= HQA_FOREVER ? "for life" : u.free_until > Date.now() ? "for a year" : "";
  return hqaSend(env, {
      from: "YBT at Total HQ <ybt@total-hq.com>", reply_to: "support@total-hq.com", to: [u.email], subject: "Your Total HQ access is ready",
      text: (term ? "You've got free Total HQ access " + term + ", on us.\n\n" : "Your Total HQ account is ready.\n\n")
        + "Set your password to get in (the link works for 7 days):\n" + link
        + "\n\nTotal HQ scores every sport's player props and game lines from 0 to 100 and finds the best price across your books.\n\nQuestions? Just reply, or email support@total-hq.com.",
      html: `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#111;max-width:520px">
<p>${term ? "You've got free Total HQ access <b>" + term + "</b>, on us." : "Your Total HQ account is ready."}</p>
<p><a href="${link}" style="display:inline-block;background:#FF4D3D;color:#fff;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:10px">Set my password</a></p>
<p style="color:#555;font-size:14px">The link works for 7 days.</p>
<p>Total HQ scores every sport's player props and game lines from 0 to 100 and finds the best price across your books.</p>
<p style="color:#555;font-size:14px">Questions? Just reply, or email support@total-hq.com.</p></div>`,
  });
}

// ---------- routes ----------
async function hqaAuth(request, env, ctx, url) {
  const path = url.pathname, post = request.method === "POST";
  HQA_APPLE = !!(env.APPLE_SERVICES_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY);
  HQA_TS = env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET ? env.TURNSTILE_SITE_KEY : "";
  const live = /^\/live\/(nhl|nba|nfl|soccer)$/.exec(path);
  if (live && request.method === "GET") return hqlFeed(env, ctx, live[1]);
  // forms only count when they come from this site (Apple's callback is the one cross-site post)
  if (post && path !== "/auth/apple/callback" && request.headers.get("Origin") !== url.origin) {
    if (/^\/(auth|account|logout|signup|forgot|admin|groups|join|setup)/.test(path)) return new Response("Forbidden", { status: 403 });
  }
  if (path === "/login") {
    const next = url.searchParams.get("next") || "/";
    const me = await hqaSession(request, env);
    if (me) return hqaContinue(env, url, me.id, next);
    // the home page, even with a link's tracking tags on it (Facebook's fbclid, utm_…), gets the landing, not the bare sign-in
    const home = /^\/(\?|$)/.test(next) && !/[?&](?!fbclid|utm_|gclid|ttclid|igshid|mc_)[^=&]+=/.test(next.slice(1));
    // any shared link gets the full landing on every device, and signing in still lands them where the link pointed
    return hqaLanding(url, null, null, url.searchParams.has("e"), home ? "/" : next);
  }
  if (path === "/privacy") return hqaHtml(HQA_PRIVACY);
  if (path === "/setup") return hqpSetup(request, env, url);
  const pic = /^\/u\/([0-9a-f]{16})\.jpg$/.exec(path);
  if (pic) return hqpServePhoto(env, pic[1]);
  if (post && (path === "/auth/password" || path === "/auth/email" || path === "/signup" || path === "/forgot" || path === "/auth/2fa")) {
    const lim = path === "/auth/password" || path === "/auth/2fa" ? [30, 15] : path === "/auth/email" ? [10, 60] : [5, 60];
    if (!(await hqaIpOk(env, request, path.slice(1).replace("/", "-"), lim[0], lim[1]))) return hqaLogin(url, "/", HQA_IP_BUSY);
  }
  if (path === "/auth/email" && post) return hqaEmailStart(request, env, url);
  if (path === "/auth/email/verify" && post) return hqaEmailVerify(request, env, url);
  if (path === "/auth/google") return hqaGoogleStart(env, url);
  if (path === "/auth/google/callback") return hqaGoogleBack(request, env, url);
  if (path === "/auth/apple") return hqaAppleStart(env, url);
  if (path === "/auth/apple/callback" && post) return hqaAppleBack(request, env, url);
  if (path === "/auth/welcome") return hqaWelcome(request, env, url);
  if (path === "/auth/2fa") return hqtPrompt(request, env, url);
  if (path === "/auth/restore") return hqdRestore(request, env, url);
  if (path === "/auth/confirm") return hqaConfirm(env, url);
  if (path === "/auth/email-change") return hqeConfirm(env, url);
  if (path === "/support" || path.startsWith("/support/")) { const r = await hqsPublic(request, env, url, path); if (r) return r; }
  if (path === "/auth/password" && post) return hqaPassword(request, env, url);
  if (path === "/auth/setup") return hqaSetup(request, env, url);
  if (path === "/signup") return hqaSignup(request, env, url);
  const bm = /^\/(nba|nhl|nfl|soccer|mlb)(?=\/|$)/.exec(path);
  if (bm && env[HQM_BOARDS[bm[1]][0]]) {
    // the same checks Total's own pages get: signed in, set up, terms agreed
    const page = (request.method === "GET" || request.method === "HEAD") && (request.headers.get("Accept") || "").includes("text/html");
    const me = await hqaSession(request, env);
    if (page && !HQA_OPEN.test(path) && !HQA_BOTS.test(request.headers.get("User-Agent") || "")) {
      if (!me) return hqaRedirect("/login?next=" + encodeURIComponent(path + url.search));
      if (!me.first_name || !me.last_name || !me.username) return hqaRedirect("/setup?next=" + encodeURIComponent(path + url.search));
      if (!hqaAgreed(me)) return hqaRedirect("/agree?next=" + encodeURIComponent(path + url.search));
    }
    return hqmBoard(request, env, url, bm[1], me);
  }
  if (path === "/agree") return hqaAgree(request, env, url);
  const ogi = /^\/og-invite\/([A-Z0-9]{10})\.png$/.exec(path);
  if (ogi) return hqgInviteImageRoute(env, ogi[1]);
  if (path === "/terms") return hqaHtml(HQA_TERMS);
  if (path === "/forgot") return hqaForgot(request, env, url);
  if (path === "/account" || path.startsWith("/account/")) return hqaAccount(request, env, url, path);
  if (env.TOTP_KEY && (path === "/admin" || path.startsWith("/admin/"))) {
    // the admin account opens the admin pages only with 2-step sign-in on
    const me = await hqaSession(request, env);
    if (me && me.admin && !(await hqtOn(env, me.id))) return hqaRedirect("/account/2fa?next=" + encodeURIComponent("/admin"));
  }
  if (path === "/admin/news" || path.startsWith("/admin/news/")) return hqnAdmin(request, env, url);
  if (path === "/unsubscribe") return hqnUnsub(request, env, url);
  if (path === "/admin" || path.startsWith("/admin/")) return hqaAdmin(request, env, url);
  if (path === "/groups" || path.startsWith("/groups/") || path.startsWith("/join/")) {
    const me = await hqaSession(request, env);
    if (me && (!me.first_name || !me.last_name || !me.username) && !post) return hqaRedirect("/setup?next=" + encodeURIComponent(path + url.search));
    if (me && !hqaAgreed(me) && !post) return hqaRedirect("/agree?next=" + encodeURIComponent(path + url.search));
    return hqgRoute(request, env, url);
  }
  if (path === "/logout") {
    const me = await hqaSession(request, env);
    if (me && post) await env.ACCOUNTS.prepare("DELETE FROM sessions WHERE user_id = ?").bind(me.id).run();
    return hqaRedirect("/login", [hqaCookie("hq_s", "", 0)]);
  }
  return null;
}
// ==== /HQ SIGN-IN ====
