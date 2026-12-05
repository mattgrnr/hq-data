// ==== HQ PROFILES (scripts/auth/profile.js, Total HQ only, injected by scripts/auth/inject.py) ====
// Name, username (the public handle, and a second way to sign in) and an optional photo. Photos are 256px JPEGs made in the browser,
// stored in D1 and served from /u/<user id>.jpg.
const HQP_RESERVED = /^(admin|administrator|root|support|help|total|totalhq|total_hq|hq|staff|mod|moderator|system|null|undefined|me|you|login|signup|account|groups)$/;

function hqpName(s, max) { return String(s || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max); }
// kept exactly as typed (YBT stays YBT); lookups and uniqueness ignore case, so nobody can register a lookalike
function hqpUser(s) { return String(s || "").trim().replace(/^@/, ""); }
// a starting username from the email: "katieingram9@gmail.com" -> "katieingram9"
function hqpSuggest(me) {
  const s = String((me && me.email) || "").split("@")[0].replace(/[^A-Za-z0-9_.]/g, "").replace(/^[._]+|[._]+$/g, "").slice(0, 20);
  return s.length >= 3 && !/relay|privaterelay/i.test(String(me && me.email)) ? s : "";
}
function hqpUserProblem(u) {
  u = String(u || "").toLowerCase();
  if (u.includes("@")) return "Use a username, not your email address.";
  if (u.length < 3 || u.length > 20) return "Usernames are 3 to 20 characters.";
  if (!/^[a-z0-9_.]+$/.test(u)) return "Usernames can use letters, numbers, underscores and periods.";
  if (/^[._]|[._]$|\.\./.test(u)) return "A username can't start or end with a period or underscore.";
  if (HQP_RESERVED.test(u)) return "That username isn't available.";
  if (hqpBad(u)) return "That username isn't allowed. Pick another.";
  return "";
}
// what a person is called around HQ when they haven't picked something else
function hqpShort(me) { return me.username || ""; }   // the public handle: never the real name

// names nobody else should have to see: slurs and explicit words, after undoing look-alike swaps (0 for o, 1 for i, and so on).
// The list is encoded so it doesn't read as a wall of slurs in the source; "ok" holds normal words that contain one by accident.
const HQP_BAD = JSON.parse(atob("eyJiIjogWyJjcDQiLCAiZmFwIiwgImN1bSIsICJmdWsiLCAiZmFnIiwgImtrayIsICJ4eHgiLCAiZHlrZSIsICJjbGl0IiwgImZ1Y2siLCAid2FuayIsICJtaWxmIiwgImFudXMiLCAiY29vbiIsICJkaWNrIiwgIm5pZ2EiLCAiamFwcyIsICJiZHNtIiwgImRhZ28iLCAiaG9tbyIsICJzZXh5IiwgInRob3QiLCAiaXNpcyIsICIxNDg4IiwgImt5a2UiLCAidHdhdCIsICJwYWtpIiwgImhlaWwiLCAic3BheiIsICJudWRlIiwgImdvb2siLCAicGVkbyIsICJuaWdyIiwgIm5hemkiLCAia2lrZSIsICJsb2xpIiwgIm5pZ2ciLCAidGl0cyIsICJzaGl0IiwgInBvcm4iLCAiY3VudCIsICJjb2NrIiwgIm5zZnciLCAicHV0YSIsICJzbHV0IiwgImppenoiLCAicHV0byIsICJib29iIiwgImJpdGNoIiwgImRpbGRvIiwgImluanVuIiwgInB1c3N5IiwgImZhZ290IiwgImJvbmVyIiwgInNsYXZlIiwgInNrYW5rIiwgInBlbmlzIiwgImppaGFkIiwgImNoaW5rIiwgInZlcmdhIiwgIm5lZ3JvIiwgImhvcm55IiwgImx5bmNoIiwgIndob3JlIiwgImh5bWllIiwgInNwaWNrIiwgInNxdWF3IiwgImxlc2JvIiwgInNlbWVuIiwgImFyeWFuIiwgImdyb3BlIiwgInB1YmljIiwgInJldGFyZCIsICJlamFjdWwiLCAiZmV0aXNoIiwgInRlc3RpYyIsICJmZWxsYXQiLCAicmFwaW5nIiwgInZhZ2luYSIsICJpbmNlc3QiLCAiaGVudGFpIiwgInJpbWpvYiIsICJjdW5uaWwiLCAiYmVhbmVyIiwgInJhcGlzdCIsICJtaWVyZGEiLCAib3JnYXNtIiwgInRyYW5ueSIsICJob29rZXIiLCAiZmFnZ290IiwgInRpdGpvYiIsICJoaXRsZXIiLCAiY2hpbmdhIiwgIm1vbGVzdCIsICJ3ZXRiYWNrIiwgInNjcm90dW0iLCAiamlnYWJvbyIsICJyYWdoZWFkIiwgImphY2tvZmYiLCAibWFzdHVyYiIsICJsYWR5Ym95IiwgInBlbmRlam8iLCAiYXNzaG9sZSIsICJoYW5kam9iIiwgInRhcmJhYnkiLCAiYmFzdGFyZCIsICJyZWRza2luIiwgInpvb3BoaWwiLCAiamVya29mZiIsICJzaGVtYWxlIiwgIm5lZ3JvaWQiLCAiYm9sbG9jayIsICJibG93am9iIiwgInRpdHRpZXMiLCAiYm9uZGFnZSIsICJidWtrYWtlIiwgIm51dHNhY2siLCAiY3JlYW1waWUiLCAiZ2Vub2NpZGUiLCAic2llZ2hlaWwiLCAib25seWZhbnMiLCAiYmFsbHNhY2siLCAiYmVhc3RpYWwiLCAiZ2FuZ2JhbmciLCAic2FuZG5pZ2ciLCAiZ29sbGl3b2ciLCAiamlnZ2Fib28iLCAiY2hpbmFtYW4iLCAiYXJzZWhvbGUiLCAic29kb21pdGUiLCAic2V4c2xhdmUiLCAic2xhbnRleWUiLCAiZXJlY3Rpb24iLCAicHJvc3RpdHV0IiwgImNoaWxkcG9ybiIsICJ0ZXJyb3Jpc3QiLCAidGhyZWVzb21lIiwgIm1vbmdvbG9pZCIsICJ0b3dlbGhlYWQiLCAibWFzc3Nob290IiwgImhhbGZicmVlZCIsICJuZWNyb3BoaWwiLCAiZG91Y2hlYmFnIiwgIndoaXRlcHJpZGUiLCAiemlwcGVyaGVhZCIsICJ3aGl0ZXBvd2VyIiwgImRlZXB0aHJvYXQiLCAic2FuZG1vbmtleSIsICJzY2hvb2xzaG9vdCIsICJjYW1lbGpvY2tleSIsICJqdW5nbGVidW5ueSIsICJwb3JjaG1vbmtleSIsICJraWxseW91cnNlbGYiLCAid2hpdGVzdXByZW1hYyJdLCAib2siOiBbImFjY3VtIiwgImFuYWx5c3QiLCAiYXJ5YW5hIiwgImJvbmVyYXkiLCAiY2lyY3VtIiwgImNvY2twaXQiLCAiY29ja3JlbGwiLCAiY29ja3RhaWwiLCAiY29jb29uIiwgImN1Y3VtYmVyIiwgImN1bWJlciIsICJjdW1taW5nIiwgImRpY2tlbnMiLCAiZGlja2Vyc29uIiwgImRpY2tleSIsICJkaWNrc29uIiwgImRvY3VtZW50IiwgImZhZ2FuIiwgImZhZ2luIiwgImhhbmNvY2siLCAiaG9tZW93bmVyIiwgImhvbWVyIiwgImhvbW9nZW4iLCAibHluY2hidXJnIiwgIm5hemlyIiwgInBlYWNvY2siLCAicGVuaXN0b25lIiwgInJhY2Nvb24iLCAic2N1bnRob3JwZSIsICJzaGlpdGFrZSIsICJzaGl0YWtlIiwgInNsYXZpYyIsICJzbGF2b25pYyIsICJ0aXRzd29ydGgiLCAidHljb29uIl0sICJleGFjdCI6IFsic2hpdGExMjMiXX0="));
function hqpBad(s) {
  const lk = { "0": "o", "1": "i", "!": "i", "|": "i", "3": "e", "4": "a", "@": "a", "5": "s", "$": "s", "7": "t", "6": "g", "8": "b", "9": "g" };
  if (HQP_BAD.exact.includes(String(s || "").trim().toLowerCase())) return false;   // names MG has OK'd by hand
  let x = String(s || "").toLowerCase().replace(/[01!|34@5$6789]/g, c => lk[c]).replace(/[^a-z]/g, "");
  for (const w of HQP_BAD.ok) x = x.split(w).join("");
  return HQP_BAD.b.some(w => x.includes(w));
}

// a photo from the browser: a JPEG data URL, kept under about 200 KB
function hqpPhoto(v) {
  const s = String(v || "");
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(s);
  if (!m || m[1].length > 270000) return null;
  try { const b = atob(m[1].slice(0, 8)); if (b.charCodeAt(0) !== 0xff || b.charCodeAt(1) !== 0xd8) return null; } catch (e) { return null; }
  return m[1];
}
async function hqpServePhoto(env, id) {
  const row = await env.ACCOUNTS.prepare("SELECT data FROM photos WHERE user_id = ?").bind(id).first();
  if (!row) return new Response("Not found", { status: 404 });
  const bytes = Uint8Array.from(atob(row.data), c => c.charCodeAt(0));
  return new Response(bytes, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" } });
}

// name, username and photo from a form; returns an error message, or "" once saved
async function hqpSave(env, me, f, photoToo) {
  const first = hqpName(f.get("first"), 40), last = hqpName(f.get("last"), 40), username = hqpUser(f.get("handle") ?? f.get("username"));
  if (!first || !last) return "Add your first and last name.";
  const bad = hqpUserProblem(username);
  if (bad) return bad;
  const db = env.ACCOUNTS;
  const taken = await db.prepare("SELECT id FROM users WHERE lower(username) = lower(?) AND id != ?").bind(username, me.id).first();
  if (taken) return "That username is taken. Try another.";
  const st = [db.prepare("UPDATE users SET name = ?, first_name = ?, last_name = ?, username = ? WHERE id = ?").bind(first + " " + last, first, last, username, me.id)];
  if (photoToo) {
    const ph = hqpPhoto(f.get("photo")), now = Date.now();
    if (ph) st.push(db.prepare("INSERT OR REPLACE INTO photos (user_id, data, updated_at) VALUES (?, ?, ?)").bind(me.id, ph, now),
      db.prepare("UPDATE users SET photo_v = ? WHERE id = ?").bind(now, me.id));
    else if (f.get("nophoto") === "yes") st.push(db.prepare("DELETE FROM photos WHERE user_id = ?").bind(me.id),
      db.prepare("UPDATE users SET photo_v = NULL WHERE id = ?").bind(me.id));
  }
  try { await db.batch(st); } catch (e) { return "That username is taken. Try another."; }
  return "";
}

// the fields, shared by the setup step and the account page
function hqpFields(v, me, locked) {
  const pic = me.photo_v ? `/u/${me.id}.jpg?v=${me.photo_v}` : "";
  const init = hqaEsc((v.username || me.email || "?").trim().charAt(0).toUpperCase());
  return `<div class="nm2"><div><label class="f" for="pfirst">First name</label>
  <input id="pfirst" type="text" name="first" maxlength="40" autocomplete="given-name" required value="${hqaEsc(v.first || "")}"></div>
  <div><label class="f" for="plast">Last name</label>
  <input id="plast" type="text" name="last" maxlength="40" autocomplete="family-name" required value="${hqaEsc(v.last || "")}"></div></div>
  ${locked ? `<label class="f" style="margin-top:12px">Username</label>
  <div class="ulock"><span>@${hqaEsc(v.username || "")}</span><button type="button" id="uedit">Edit</button></div>` : `<label class="f" for="puser" style="margin-top:12px">Username <span style="color:var(--dim)">(what people in your groups see, and you can sign in with it)</span></label>
  <input id="puser" type="text" name="handle" maxlength="40" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${hqaEsc(v.username || hqpSuggest(me))}">
  <p class="fine" id="puhint" style="margin-top:6px" aria-live="polite"></p>
  <script>(function(){ var i=document.getElementById('puser'), h=document.getElementById('puhint'), t=null;
    // phones like to drop the email address in here: keep the part before the @, and say so, instead of a cryptic error
    function tidy(){ var v=i.value; if(/^.+@/.test(v)){ i.value=v.split('@')[0].replace(/[^A-Za-z0-9_.]/g,'').slice(0,20); h.className='fine'; h.textContent='A username can’t be an email address, so we kept the part before the @. Change it if you like.'; return true; } return false; }
    function check(){ clearTimeout(t); var v=i.value.trim().replace(/^@/,''); i.setCustomValidity('');
      if(!v){ h.textContent=''; return; }
      t=setTimeout(function(){ fetch('/account/username-check?u='+encodeURIComponent(v),{credentials:'same-origin'}).then(function(r){return r.json();}).then(function(j){
        if(i.value.trim().replace(/^@/,'')!==v) return; h.className='fine '+(j.ok?'ucheck-ok':'ucheck-bad'); h.textContent=j.ok?'@'+v+' is available':j.msg; i.setCustomValidity(j.ok?'':j.msg); }).catch(function(){}); },300); }
    i.addEventListener('input',function(){ var cut=tidy(); if(!cut) check(); else setTimeout(check,1200); });
    i.addEventListener('invalid',function(){ if(!i.value) i.setCustomValidity('Pick a username: 3 to 20 letters, numbers, _ or .'); });
    if(tidy()) setTimeout(check,1200); else if(i.value) check(); })();</script>
  <style>.ucheck-ok{color:var(--open)}.ucheck-bad{color:var(--hq)}</style>`}
  <label class="f" style="margin-top:14px">Profile photo <span style="color:var(--dim)">(optional)</span></label>
  <div class="phrow"><span class="phwrap"><span class="phav" id="phav">${pic ? `<img src="${pic}" alt="">` : init}</span>
  <button type="button" class="phx" id="phx" aria-label="Remove photo"${pic ? "" : " hidden"}>✕</button></span>
  <label class="btn phbtn"><input type="file" accept="image/*" id="phfile" hidden><span id="phlbl">${pic ? "Change photo" : "Add a photo"}</span></label></div>
  <input type="hidden" name="photo" id="phdata"><input type="hidden" name="nophoto" id="phno">
  <p class="fine" id="phmsg" style="margin-top:8px" hidden></p>
<style>.phrow{display:flex;align-items:center;gap:14px;flex-wrap:wrap}.phwrap{position:relative;flex:none}.phav{width:56px;height:56px;border-radius:50%;background:var(--paper);color:#000;display:grid;place-items:center;
font:700 22px 'Space Grotesk',system-ui,sans-serif;overflow:hidden}.phav img{width:100%;height:100%;object-fit:cover}.phbtn{width:auto;padding:0 16px;margin:0;min-height:44px}
.phx{position:absolute;top:-8px;right:-10px;width:30px;height:30px;border-radius:50%;border:2px solid var(--void);background:#2a2f37;color:var(--paper);font-size:13px;line-height:1;display:grid;place-items:center;cursor:pointer;padding:0}
.phx[hidden]{display:none}.phx:focus-visible{outline:2px solid var(--paper);outline-offset:1px}.nm2{display:grid;grid-template-columns:1fr 1fr;gap:10px}</style>
<script>(function(){var f=document.getElementById("phfile"),d=document.getElementById("phdata"),no=document.getElementById("phno"),av=document.getElementById("phav"),
x=document.getElementById("phx"),lbl=document.getElementById("phlbl"),msg=document.getElementById("phmsg"),saved=${JSON.stringify(pic)},init=${JSON.stringify(init)};
function show(src,note){av.innerHTML=src?'<img alt="" src="'+src+'">':init;x.hidden=!src;lbl.textContent=src?"Change photo":"Add a photo";msg.hidden=!note;msg.textContent=note||"";}
x.onclick=function(){if(d.value){d.value="";show(no.value?"":saved,"");}else{no.value="yes";show("",saved?"Your photo comes off when you press the button below.":"");}};
f.onchange=function(){var file=f.files&&f.files[0];if(!file)return;var img=new Image(),u=URL.createObjectURL(file);
img.onload=function(){var s=Math.min(img.naturalWidth,img.naturalHeight),c=document.createElement("canvas");c.width=c.height=256;
c.getContext("2d").drawImage(img,(img.naturalWidth-s)/2,(img.naturalHeight-s)/2,s,s,0,0,256,256);URL.revokeObjectURL(u);f.value="";
d.value=c.toDataURL("image/jpeg",.85);no.value="";show(d.value,"Looks good. It saves when you press the button below.");};
img.onerror=function(){f.value="";msg.hidden=false;msg.textContent="That file isn't a photo we can read. Try a JPEG or PNG.";};img.src=u;};})();</script>`;
}

// ---------- the setup step everyone passes through once ----------
function hqpSetupPage(me, next, v, error) {
  return hqaPage("Finish setting up · Total HQ", `
<h1>FINISH <span>SETTING UP</span></h1>
<p class="lede">Add your first and last name and pick a username. From now on you can sign in with your username or your email.</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/setup">
  <input type="hidden" name="next" value="${hqaEsc(next)}">
  ${hqpFields(v, me)}
  <label class="f" style="margin-top:16px">Theme <span style="color:var(--dim)">(change it any time in your account)</span></label>
  ${hqaThemePick(v.theme || "", false)}
  <button class="btn go" type="submit">Finish setup</button>
</form>
<p class="fine">Your name and email stay private. Only people in your groups see your username and photo. <a href="/privacy">Privacy</a></p>`);
}
async function hqpSetup(request, env, url) {
  const me = await hqaSession(request, env);
  const next = request.method === "POST" ? null : url.searchParams.get("next") || "/";
  if (!me) return hqaRedirect("/login?next=" + encodeURIComponent("/setup?next=" + encodeURIComponent(next || "/")));
  if (request.method !== "POST") {
    if (me.first_name && me.last_name && me.username) return hqaRedirect(hqaSafeNext(next, url));
    return hqaHtml(hqpSetupPage(me, next, { first: me.first_name, last: me.last_name, username: me.username, theme: hqaPrefs(me).theme || hqaTheme(hqaCookies(request).hq_t) }));
  }
  const f = await hqaForm(request), to = String(f.get("next") || "/");
  const theme = hqaTheme(f.get("theme"));
  const err = await hqpSave(env, me, f, true);
  if (err) return hqaHtml(hqpSetupPage(me, to, { first: f.get("first"), last: f.get("last"), username: f.get("handle") ?? f.get("username"), theme }, err), 400);
  // the theme picked here goes with the account; the cookie paints the next page in it straight away
  const pr = hqaPrefs(me); pr.theme = theme;
  await env.ACCOUNTS.prepare("UPDATE users SET prefs = ? WHERE id = ?").bind(JSON.stringify(pr), me.id).run();
  return hqaRedirect(hqaSafeNext(to, url), ["hq_t=" + theme + "; Path=/; Max-Age=31536000; Secure; SameSite=Lax"]);
}
// ---------- the one email asking existing members to finish setting up ----------
async function hqpSetupMail(env, url) {
  const db = env.ACCOUNTS;
  const left = (await db.prepare("SELECT id, email FROM users WHERE (first_name IS NULL OR last_name IS NULL OR username IS NULL) AND setup_mailed IS NULL AND (pw_hash IS NOT NULL OR google_sub IS NOT NULL OR apple_sub IS NOT NULL) LIMIT 100").all()).results;
  if (!left.length) return { sent: 0, failed: 0 };
  const link = url.origin + "/setup";
  const text = "We've added usernames to Total HQ, and you can add a profile photo too if you'd like.\n\nTake a minute to finish setting up your account: add your first and last name and pick a username. After that you can sign in with your username or your email.\n\nFinish setup: " + link + "\n\nYour name and email stay private. Only people in your groups see your username and photo.\n\nQuestions? Just reply, or email support@total-hq.com.";
  const html = `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#111;max-width:520px">
<p>We've added usernames to Total HQ, and you can add a profile photo too if you'd like.</p>
<p>Take a minute to finish setting up your account: add your first and last name and pick a username. After that you can sign in with your username or your email.</p>
<p><a href="${link}" style="display:inline-block;background:#FF4D3D;color:#fff;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:10px">Finish setup</a></p>
<p style="color:#555;font-size:14px">Your name and email stay private. Only people in your groups see your username and photo.</p>
<p style="color:#555;font-size:14px">Questions? Just reply, or email support@total-hq.com.</p></div>`;
  const r = await fetch("https://api.resend.com/emails/batch", {
    method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(left.map(u => ({ from: "YBT at Total HQ <ybt@total-hq.com>", reply_to: "support@total-hq.com", to: [u.email],
      subject: "Finish setting up your Total HQ account", text, html }))),
  }).catch(() => null);
  if (!r || !r.ok) return { sent: 0, failed: left.length };
  const now = Date.now();
  await db.batch(left.map(u => db.prepare("UPDATE users SET setup_mailed = ? WHERE id = ?").bind(now, u.id)));
  return { sent: left.length, failed: 0 };
}
// the cron sends the reminder once, a day and a half after this code first runs live, so it never needs a button
async function hqpSetupCron(env) {
  if (!env.ACCOUNTS || !env.RESEND_API_KEY) return;
  const db = env.ACCOUNTS, now = Date.now();
  await db.prepare("CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)").run();
  await db.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('profiles_live', ?)").bind(String(now)).run();
  const live = +(await db.prepare("SELECT v FROM settings WHERE k = 'profiles_live'").first()).v;
  if (now < live + 36 * 3600e3 || now > live + 7 * 864e5) return;
  await hqpSetupMail(env, new URL("https://total-hq.com/"));
}
// ==== /HQ PROFILES ====
