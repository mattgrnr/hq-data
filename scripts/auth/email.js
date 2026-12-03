// ==== HQ CHANGE EMAIL (scripts/auth/email.js, Total HQ only, injected by scripts/auth/inject.py) ====
// A member moves their account to a new address: the current one must be confirmed, they prove it's them
// (2-step code, else password, else a recent sign-in), the new one is confirmed by link before anything switches,
// and the old one is told. Google and Apple sign-in carry over: they're tied to those accounts, not the address.

async function hqeReady(db) {
  if (hqeReady.done) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS email_changes (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, new_email TEXT NOT NULL, expires_at INTEGER NOT NULL)").run();
  hqeReady.done = true;
}
function hqeMask(e) { const [a, d] = e.split("@"); return a.slice(0, 1) + "•••@" + d; }
function hqePage(me, error, sent) {
  const proof = hqdProof(me);
  return hqaPage("Change email · Total HQ", `
<div class="top"><a href="/account#security">← Your account</a><span></span></div>
<h1>CHANGE <span>EMAIL</span></h1>
<p class="lede">Your email now is <b>${hqaEsc(me.email)}</b>.</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
${sent ? `<p class="note ok">We sent a link to <b>${hqaEsc(sent)}</b>. Open it to finish. Until then, nothing changes. The link works for 24 hours.</p>`
  : !me.email_ok ? `<p class="prose">Confirm your current email first, so we know the account is yours.</p>
<form method="post" action="/account/confirm"><button class="btn go" type="submit">Send confirmation email</button></form>`
  : proof === "stale" ? `<p class="prose">For your security, sign in again to change your email.</p>
<form method="post" action="/account/email/reauth"><button class="btn" type="submit">Sign in again</button></form>`
  : `<form method="post" action="/account/email">
  <label class="f" for="ne">New email</label>
  <input id="ne" type="email" name="email" autocomplete="email" autocapitalize="none" spellcheck="false" required>
  ${proof === "code" ? `<label class="f" for="ec" style="margin-top:12px">Code from your authenticator app</label>
  <input id="ec" class="code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="11" required style="letter-spacing:.2em">`
  : proof === "password" ? `<label class="f" for="ep" style="margin-top:12px">Your password</label>
  <input id="ep" type="password" name="password" autocomplete="current-password" required>` : ""}
  <button class="btn go" type="submit">Send link to the new email</button>
</form>
<p class="fine">We'll let ${hqaEsc(me.email)} know once it changes. Google and Apple sign-in keep working.</p>`}`);
}
async function hqeAccount(request, env, url, path, me) {
  const db = env.ACCOUNTS;
  await hqeReady(db);
  if (path === "/account/email/reauth" && request.method === "POST") {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(me.token_hash).run();
    return hqaRedirect("/login?next=" + encodeURIComponent("/account/email"), [hqaCookie("hq_s", "", 0)]);
  }
  if (request.method !== "POST") return hqaHtml(hqePage(me));
  if (!me.email_ok || hqdProof(me) === "stale") return hqaHtml(hqePage(me), 400);
  const f = await hqaForm(request), to = String(f.get("email") || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to.length > 200) return hqaHtml(hqePage(me, "That email address doesn't look right."), 400);
  if (to === me.email) return hqaHtml(hqePage(me, "That's already your email."), 400);
  if (!(await hqaIpOk(env, request, "email-change", 5, 60))) return hqaHtml(hqePage(me, HQA_IP_BUSY), 429);
  const proof = hqdProof(me);
  if (proof === "code") {
    const r = await hqtCheck(env, me.id, f.get("code"));
    if (r !== "ok") return hqaHtml(hqePage(me, r === "locked" ? "Too many wrong codes. Try again in 15 minutes." : "That code isn't right."), 400);
  } else if (proof === "password") {
    const row = await db.prepare("SELECT pw_hash FROM users WHERE id = ?").bind(me.id).first();
    if (!row || !(await hqaPwCheck(String(f.get("password") || ""), row.pw_hash))) return hqaHtml(hqePage(me, "That password isn't right."), 400);
  }
  if (await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(to).first()) return hqaHtml(hqePage(me, "That email already has an HQ account. Use a different one."), 400);
  const tok = hqaToken(), now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM email_changes WHERE user_id = ? OR expires_at < ?").bind(me.id, now),
    db.prepare("INSERT INTO email_changes (token_hash, user_id, new_email, expires_at) VALUES (?, ?, ?, ?)").bind(await hqaHash(tok), me.id, to, now + 864e5),
  ]);
  await hqaMail(env, to, "Confirm your new email for Total HQ", { title: "Confirm your new email",
    paras: ["Tap below to move your Total HQ account to this address."], button: { label: "Confirm email", url: url.origin + "/auth/email-change?t=" + tok },
    after: ["The link works for 24 hours. Didn't ask for this? Ignore this email and nothing changes."] });
  return hqaHtml(hqePage(me, null, to));
}
// the link from the new inbox: only now does the account move
async function hqeConfirm(env, url) {
  const db = env.ACCOUNTS, t = url.searchParams.get("t") || "", now = Date.now();
  await hqeReady(db);
  const c = t ? await db.prepare("SELECT c.user_id, c.new_email, u.email old FROM email_changes c JOIN users u ON u.id = c.user_id WHERE c.token_hash = ? AND c.expires_at > ?").bind(await hqaHash(t), now).first() : null;
  const page = (h1, msg, code) => hqaHtml(hqaPage(h1.replace(/<[^>]+>/g, "") + " · Total HQ", `<h1>${h1}</h1><p class="lede">${msg}</p><a class="btn" href="/account">Your account</a>`), code || 200);
  if (!c) return page("LINK <span>EXPIRED</span>", "That link doesn't work anymore. Start the change again from your account.", 404);
  if (await db.prepare("SELECT 1 FROM users WHERE email = ?").bind(c.new_email).first()) {
    await db.prepare("DELETE FROM email_changes WHERE user_id = ?").bind(c.user_id).run();
    return page("ALREADY <span>TAKEN</span>", "Another HQ account uses that email now, so nothing changed.", 409);
  }
  await db.batch([
    db.prepare("UPDATE users SET email = ?, email_ok = 1 WHERE id = ?").bind(c.new_email, c.user_id),
    db.prepare("DELETE FROM email_changes WHERE user_id = ?").bind(c.user_id),
    db.prepare("DELETE FROM confirms WHERE user_id = ?").bind(c.user_id),
    db.prepare("DELETE FROM attempts WHERE email = ?").bind(c.old),
    db.prepare("DELETE FROM codes WHERE email = ?").bind(c.old),
  ]);
  await hqaMail(env, c.old, "Your Total HQ email was changed", { title: "Your email was changed",
    paras: ["The email on your Total HQ account is now " + hqeMask(c.new_email) + ". Sign-in emails go there from now on."],
    button: { label: "This wasn't me", url: "https://total-hq.com/support?topic=signin" }, after: ["If you made this change, there's nothing else to do."] });
  return page("EMAIL <span>CHANGED</span>", `Your account now uses <b>${hqaEsc(c.new_email)}</b>. Use it the next time you sign in with email.`);
}
// ==== /HQ CHANGE EMAIL ====
