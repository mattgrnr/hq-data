// ==== HQ LEAVING (scripts/auth/leaving.js, Total HQ only, injected by scripts/auth/inject.py) ====
// Deleting an account: proved with the 2-step code, the password or a fresh sign-in; groups they own are handed on
// or deleted; the account is switched off at once and erased after 30 days unless they sign back in and keep it.
const HQD_DAYS = 30;

async function hqdReady(env) {
  if (hqdReady.done) return;
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS leaving (user_id TEXT PRIMARY KEY, delete_at INTEGER NOT NULL, asked_at INTEGER NOT NULL)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS restore (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, next TEXT, expires_at INTEGER NOT NULL)"),
  ]);
  hqdReady.done = true;
}
async function hqdLeaving(env, uid) {
  await hqdReady(env);
  return env.ACCOUNTS.prepare("SELECT delete_at FROM leaving WHERE user_id = ?").bind(uid).first();
}
function hqdDay(ms) { return new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Chicago" }); }
async function hqdMail(env, to, subject, text) {
  if (!env.RESEND_API_KEY) return;
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: "Total HQ <noreply@total-hq.com>", to: [to], subject, text }),
  }).catch(() => null);
}

// ---------- signing in to an account that's on its way out: keep it, or leave it be ----------
async function hqdHold(env, userId, next, cookies) {
  const tok = hqaToken();
  await env.ACCOUNTS.prepare("INSERT INTO restore (token_hash, user_id, next, expires_at) VALUES (?, ?, ?, ?)").bind(await hqaHash(tok), userId, next || "/", Date.now() + 15 * HQA_MIN).run();
  return hqaRedirect("/auth/restore", [...(cookies || []), hqaCookie("hq_r", tok, 900)]);
}
async function hqdRestore(request, env, url) {
  await hqdReady(env);
  const db = env.ACCOUNTS, tok = hqaCookies(request).hq_r, now = Date.now();
  const r = tok ? await db.prepare("SELECT r.*, l.delete_at FROM restore r JOIN leaving l ON l.user_id = r.user_id WHERE r.token_hash = ? AND r.expires_at > ?").bind(await hqaHash(tok), now).first() : null;
  if (!r) return hqaLogin(url, "/", "That sign-in timed out. Sign in again.");
  if (request.method !== "POST") return hqaHtml(hqaPage("Keep your account? · Total HQ", `
<h1>KEEP YOUR <span>ACCOUNT?</span></h1>
<p class="lede">Your account is set to be deleted on <b>${hqaEsc(hqdDay(r.delete_at))}</b>. Keep it and everything comes back as it was.</p>
<form method="post" action="/auth/restore"><button class="btn go" type="submit">Keep my account</button></form>
<a class="btn quiet" href="/login">No, let it be deleted</a>
<p class="fine">Groups you handed to someone else stay theirs. You’re still a member.</p>`));
  await db.batch([
    db.prepare("DELETE FROM leaving WHERE user_id = ?").bind(r.user_id),
    db.prepare("DELETE FROM restore WHERE user_id = ? OR expires_at < ?").bind(r.user_id, now),
  ]);
  return hqaContinue(env, url, r.user_id, r.next, [hqaCookie("hq_r", "", 0), ...await hqaStartSession(env, r.user_id, "total-hq")]);
}

// ---------- the delete page ----------
async function hqdOwned(env, uid) {
  const { results } = await env.ACCOUNTS.prepare("SELECT g.id, g.name FROM groups g WHERE g.owner_id = ? ORDER BY g.created_at").bind(uid).all().catch(() => ({ results: [] }));
  const out = [];
  for (const g of results || []) {
    const { results: others } = await env.ACCOUNTS.prepare(
      "SELECT m.user_id, COALESCE(u.username, m.name) name FROM members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND m.user_id != ? AND NOT EXISTS (SELECT 1 FROM leaving l WHERE l.user_id = m.user_id) ORDER BY m.joined_at"
    ).bind(g.id, uid).all();
    out.push({ ...g, others: others || [] });
  }
  return out;
}
// what proves it's really them: the 2-step code, else the password, else a sign-in from the last 10 minutes
function hqdProof(me) {
  if (me.totp) return "code";
  if (me.has_pw) return "password";
  return Date.now() - (me.expires_at - HQA_DAYS * 864e5) < 10 * HQA_MIN ? "fresh" : "stale";
}
function hqdPage(me, owned, member, error) {
  const now = Date.now(), proof = hqdProof(me);
  const plan = me.free_until >= HQA_FOREVER ? "Your lifetime membership"
    : me.free_until > now ? `Your membership, free until ${hqdDay(me.free_until)}` : "";
  const lose = [plan, "Your favorites, settings and photo", member ? `Your place in ${member} group${member === 1 ? "" : "s"} and their leaderboards` : ""].filter(Boolean);
  const groups = owned.map(g => g.others.length ? `
  <label class="f" for="g_${g.id}">Hand <b>${hqaEsc(g.name)}</b> to</label>
  <select id="g_${g.id}" name="g_${g.id}">${g.others.map((o, i) => `<option value="${hqaEsc(o.user_id)}"${i ? "" : " selected"}>${hqaEsc(o.name)}</option>`).join("")}<option value="delete">Nobody, delete the group</option></select>`
    : `<p class="fine" style="margin:8px 0">${hqaEsc(g.name)} has no other members, so it will be deleted.</p>`).join("");
  return hqaPage("Delete your account · Total HQ", `
<div class="top"><a href="/account">← Your account</a><span></span></div>
<h1>DELETE YOUR <span>ACCOUNT</span></h1>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<p class="lede">Your account is switched off right away and deleted for good after ${HQD_DAYS} days. Sign back in before then to keep it.</p>
<h2>You’ll lose</h2>
<ul style="margin:8px 0 0;padding-left:20px;color:var(--dim);line-height:1.6">${lose.map(x => `<li>${hqaEsc(x)}</li>`).join("")}</ul>
<p class="fine" style="margin:8px 0 0">Deleting doesn’t refund any time or payment left on your membership.</p>
<h2>Not ready to leave?</h2>
<p class="prose" style="margin:6px 0 0">Getting too many emails? <a href="/account#updates">Turn off updates</a>. Taking a break? Just <a href="/account#security">sign out</a> and come back any time. Something not working? <a href="/support">Tell us</a>.</p>
<style>summary::-webkit-details-marker{display:none}.danger{margin-top:12px;padding:14px;border:1px solid rgba(255,77,61,.35);border-radius:12px;background:rgba(255,77,61,.08);font-size:14px;line-height:1.45}.danger .row{display:flex;gap:10px;margin-top:12px}.danger .row .btn{min-height:44px;font-size:15px}</style>
<details style="margin-top:26px"${error ? " open" : ""}>
<summary class="btn quiet" style="list-style:none;cursor:pointer;color:var(--dim)">I still want to delete my account</summary>
<div style="margin-top:10px">
${proof === "stale" ? `<p class="prose" style="margin:0 0 8px">For your security, sign in again to delete your account.</p>
<form method="post" action="/account/delete/reauth"><button class="btn" type="submit">Sign in again</button></form>` : `
<form method="post" action="/account/delete">
${owned.length ? `<h2 style="margin-top:6px">Groups you own</h2>${groups}` : ""}
${proof === "code" ? `<label class="f" for="dcode" style="margin-top:12px">Code from your authenticator app</label>
  <input id="dcode" class="code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="11" required style="letter-spacing:.2em">`
  : proof === "password" ? `<label class="f" for="dpw" style="margin-top:12px">Your password</label>
  <input id="dpw" type="password" name="password" autocomplete="current-password" required>` : ""}
  <label class="check" style="margin-top:12px"><input type="checkbox" name="sure" value="yes" required><span>I understand my account will be deleted for good after ${HQD_DAYS} days</span></label>
  <button class="btn quiet" type="button" id="dgo" style="color:var(--hq)">Delete my account</button>
  <div class="danger" id="dsure" hidden role="alertdialog" aria-labelledby="dq"><b id="dq">Are you sure?</b> Your account switches off now and is deleted for good on ${hqaEsc(hqdDay(now + HQD_DAYS * 864e5))}.
    <div class="row"><button class="btn" type="button" id="dno">Cancel</button><button class="btn go" type="submit">Yes, delete it</button></div></div>
</form>
<script>(function(){ var f=document.querySelector('form[action="/account/delete"]'), go=document.getElementById('dgo'), box=document.getElementById('dsure');
  go.onclick=function(){ if (!f.reportValidity()) return; box.hidden=false; go.hidden=true; document.getElementById('dno').focus(); };
  document.getElementById('dno').onclick=function(){ box.hidden=true; go.hidden=false; go.focus(); }; })();</script>`}
</div>
</details>`);
}
async function hqdDelete(request, env, url, path, me) {
  await hqdReady(env); await hqgSchema(env);
  const db = env.ACCOUNTS, now = Date.now();
  if (me.admin) return hqaHtml(hqaAccountPage(me, null, "The admin account can't be deleted.", "security"), 403);
  if (path === "/account/delete/reauth" && request.method === "POST") {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(me.token_hash).run();
    return hqaRedirect("/login?next=" + encodeURIComponent("/account/delete"), [hqaCookie("hq_s", "", 0)]);
  }
  const owned = await hqdOwned(env, me.id);
  const member = ((await db.prepare("SELECT COUNT(*) n FROM members WHERE user_id = ?").bind(me.id).first().catch(() => null)) || {}).n || 0;
  if (request.method !== "POST") return hqaHtml(hqdPage(me, owned, member));
  const f = await hqaForm(request), proof = hqdProof(me), fail = msg => hqaHtml(hqdPage(me, owned, member, msg), 400);
  if (f.get("sure") !== "yes") return fail("Tick the box to confirm.");
  if (proof === "stale") return hqaHtml(hqdPage(me, owned, member), 400);
  if (proof === "code") {
    const r = await hqtCheck(env, me.id, f.get("code"));
    if (r !== "ok") return fail(r === "locked" ? "Too many wrong codes. Try again in 15 minutes." : "That code isn't right.");
  }
  if (proof === "password") {
    const row = await db.prepare("SELECT pw_hash FROM users WHERE id = ?").bind(me.id).first();
    if (!row || !(await hqaPwCheck(String(f.get("password") || ""), row.pw_hash))) return fail("That password isn't right.");
  }
  // groups first: handed to the member they picked, or deleted with everything in them
  for (const g of owned) {
    const to = String(f.get("g_" + g.id) || "");
    const heir = g.others.find(o => o.user_id === to);
    if (heir) {
      await db.prepare("UPDATE groups SET owner_id = ? WHERE id = ? AND owner_id = ?").bind(heir.user_id, g.id, me.id).run();
      const u = await db.prepare("SELECT email FROM users WHERE id = ?").bind(heir.user_id).first();
      if (u) await hqdMail(env, u.email, "You now own " + g.name + " on Total HQ",
        "The owner of " + g.name + " left Total HQ and handed the group to you. You can now invite people, remove members or reset the invite link under Manage in the group.\n\nThe leaderboard and posts carry on as before.");
    } else {
      await db.batch([
        db.prepare("DELETE FROM tails WHERE post_id IN (SELECT id FROM posts WHERE group_id = ?)").bind(g.id),
        db.prepare("DELETE FROM posts WHERE group_id = ?").bind(g.id),
        db.prepare("DELETE FROM members WHERE group_id = ?").bind(g.id),
        db.prepare("DELETE FROM groups WHERE id = ?").bind(g.id),
      ]);
    }
  }
  const at = now + HQD_DAYS * 864e5;
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO leaving (user_id, delete_at, asked_at) VALUES (?, ?, ?)").bind(me.id, at, now),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(me.id),
  ]);
  await hqdMail(env, me.email, "Your Total HQ account will be deleted on " + hqdDay(at),
    "You asked to delete your Total HQ account. It's switched off now and will be deleted for good on " + hqdDay(at) + ".\n\nChanged your mind? Sign in before then and choose Keep my account.\n\nIf you didn't ask for this, sign in now to keep your account and change your password, then email support@total-hq.com.");
  return hqaHtml(hqaPage("Account deleted · Total HQ", `<h1>ACCOUNT <span>DELETED</span></h1>
<p class="lede">Your account is switched off and will be deleted for good on <b>${hqaEsc(hqdDay(at))}</b>. Changed your mind? Sign in before then to keep it.</p>
<a class="btn" href="/login">Back to sign-in</a>`), 200, [hqaCookie("hq_s", "", 0)]);
}

// ---------- every account past its 30 days, erased (daily) ----------
async function hqdErase(env, u) {
  const db = env.ACCOUNTS;
  await hqgForget(env, u.id);
  await hqtReady(env); await hqmReady(env);
  await hqaConfirmReady(db); await hqeReady(db);
  await db.batch([
    db.prepare("DELETE FROM totp WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM totp_move WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM mfa WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM restore WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM confirms WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM confirm_sent WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM email_changes WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM visits WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM handoffs WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM codes WHERE email = ?").bind(u.email),
    db.prepare("DELETE FROM setup WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM attempts WHERE email = ?").bind(u.email),
    db.prepare("DELETE FROM photos WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM admin_notes WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM suspended WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM users WHERE id = ? AND admin = 0").bind(u.id),
    db.prepare("DELETE FROM leaving WHERE user_id = ?").bind(u.id),
  ]);
}
async function hqdCron(env) {
  if (!env.ACCOUNTS) return;
  await hqdReady(env);
  const { results } = await env.ACCOUNTS.prepare("SELECT u.id, u.email FROM leaving l JOIN users u ON u.id = l.user_id WHERE l.delete_at < ? LIMIT 50").bind(Date.now()).all();
  for (const u of results || []) await hqdErase(env, u);
}
// ==== /HQ LEAVING ====
