// ==== HQ 2-STEP SIGN-IN (scripts/auth/twofa.js, Total HQ only, injected by scripts/auth/inject.py) ====
// A 6-digit code from an authenticator app after any sign-in: optional for members, required for admins.
// The app key is stored encrypted with the TOTP_KEY secret on the total-hq Worker; backup codes only as hashes.
const HQT_TRIES = 5;          // wrong codes per sign-in before starting over
const HQT_LOCK = 10;          // wrong codes per account before a 15-minute lock
const HQT_B32 = "abcdefghijklmnopqrstuvwxyz234567";

async function hqtReady(env) {
  if (hqtReady.done) return;
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS totp (user_id TEXT PRIMARY KEY, secret TEXT NOT NULL, on_at INTEGER, last_step INTEGER NOT NULL DEFAULT 0, backup TEXT, fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS mfa (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, next TEXT, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS totp_move (user_id TEXT PRIMARY KEY, secret TEXT NOT NULL, expires_at INTEGER NOT NULL)"),
  ]);
  hqtReady.done = true;
}
async function hqtOn(env, userId) {
  await hqtReady(env);
  return !!(await env.ACCOUNTS.prepare("SELECT 1 FROM totp WHERE user_id = ? AND on_at IS NOT NULL").bind(userId).first());
}

// ---------- the key, sealed ----------
async function hqtKey(env) {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TOTP_KEY), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: new TextEncoder().encode("hq-totp") },
    raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
function hqtBytes(hex) { return Uint8Array.from(hex.match(/../g), h => parseInt(h, 16)); }
// tied to the account, so a sealed key copied onto another account won't open
async function hqtSeal(env, bytes, userId) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(userId) }, await hqtKey(env), bytes);
  return hqaHex(iv) + "." + hqaHex(ct);
}
async function hqtOpen(env, sealed, userId) {
  const [iv, ct] = sealed.split(".");
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: hqtBytes(iv), additionalData: new TextEncoder().encode(userId) }, await hqtKey(env), hqtBytes(ct)));
}
function hqtBase32(bytes) {
  let bits = 0, val = 0, out = "";
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += HQT_B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += HQT_B32[(val << (5 - bits)) & 31];
  return out;
}

// ---------- codes (RFC 6238: SHA-1, 30 seconds, 6 digits, what every authenticator app uses) ----------
async function hqtCode(secret, step) {
  const msg = new Uint8Array(8);
  for (let i = 7, s = step; i >= 0; i--, s = Math.floor(s / 256)) msg[i] = s & 255;
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0");
}
// a code from now, 30 seconds back or 30 ahead, never one already used: the step it matched, or 0
async function hqtMatch(secret, code, last, now) {
  const at = Math.floor((now || Date.now()) / 30e3);
  for (const step of [at - 1, at, at + 1]) {
    if (step > last && await hqtCode(secret, step) === code) return step;
  }
  return 0;
}
function hqtBackupCodes() {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const c = [...crypto.getRandomValues(new Uint8Array(10))].map(b => HQT_B32[b & 31]).join("");
    out.push(c.slice(0, 5) + "-" + c.slice(5));
  }
  return out;
}
async function hqtBackupHashes(userId, codes) {
  return JSON.stringify(await Promise.all(codes.map(c => hqaHash(userId + ":" + c.replace("-", "")))));
}

// a typed code (app or backup) for an account with 2-step on: "ok", "bad" or "locked"
async function hqtCheck(env, userId, input) {
  const db = env.ACCOUNTS, now = Date.now();
  const row = await db.prepare("SELECT secret, last_step, backup, locked_until FROM totp WHERE user_id = ? AND on_at IS NOT NULL").bind(userId).first();
  if (!row) return "bad";
  if (row.locked_until > now) return "locked";
  const typed = String(input || "").replace(/[\s-]/g, "").toLowerCase();
  let ok = false;
  if (/^\d{6}$/.test(typed) && env.TOTP_KEY) {
    const step = await hqtMatch(await hqtOpen(env, row.secret, userId), typed, row.last_step, now);
    // the conditional update stops the same code working twice, even from two taps at once
    if (step) ok = (await db.prepare("UPDATE totp SET last_step = ?, fails = 0 WHERE user_id = ? AND last_step < ?").bind(step, userId, step).run()).meta.changes === 1;
  } else if (/^[a-z2-7]{10}$/.test(typed)) {
    const h = await hqaHash(userId + ":" + typed), list = JSON.parse(row.backup || "[]");
    if (list.includes(h)) ok = (await db.prepare("UPDATE totp SET backup = ?, fails = 0 WHERE user_id = ? AND backup = ?")
      .bind(JSON.stringify(list.filter(x => x !== h)), userId, row.backup).run()).meta.changes === 1;
  }
  if (ok) return "ok";
  await db.prepare("UPDATE totp SET fails = CASE WHEN fails + 1 >= ? THEN 0 ELSE fails + 1 END, locked_until = CASE WHEN fails + 1 >= ? THEN ? ELSE locked_until END WHERE user_id = ?")
    .bind(HQT_LOCK, HQT_LOCK, now + 15 * HQA_MIN, userId).run();
  return "bad";
}

// ---------- every sign-in ends here: straight in, or the code first when 2-step is on ----------
async function hqtFinish(env, url, userId, next, cookies) {
  if (await hqtOn(env, userId)) {
    const tok = hqaToken();
    await env.ACCOUNTS.prepare("INSERT INTO mfa (token_hash, user_id, next, expires_at) VALUES (?, ?, ?, ?)").bind(await hqaHash(tok), userId, next || "/", Date.now() + 10 * HQA_MIN).run();
    return hqaRedirect("/auth/2fa", [...(cookies || []), hqaCookie("hq_m", tok, 600)]);
  }
  return hqtIn(env, url, userId, next, cookies);
}
// signed in for real, unless the account is waiting to be deleted: then it's keep-or-leave first
async function hqtIn(env, url, userId, next, cookies) {
  if (await hqmSuspended(env, userId)) return hqaLogin(url, next, "This account is suspended. Email support@total-hq.com if you think that's a mistake.");
  if (await hqdLeaving(env, userId)) return hqdHold(env, userId, next, cookies);
  return hqaContinue(env, url, userId, next, [...(cookies || []), ...await hqaStartSession(env, userId, "total-hq")]);
}
function hqtPromptPage(error) {
  return hqaPage("Enter your code · Total HQ", `
<h1>ONE MORE <span>CODE</span></h1>
<p class="lede">Open your authenticator app and enter the 6-digit code for <b>Total HQ</b>.</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/auth/2fa">
  <label class="f" for="code">Code</label>
  <input id="code" class="code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" maxlength="11" required autofocus style="letter-spacing:.2em">
  <button class="btn go" type="submit">Sign in</button>
</form>
<p class="fine">Lost your phone? Enter one of your backup codes instead. No backup codes either? Email <a href="mailto:support@total-hq.com">support@total-hq.com</a> from your account's address.</p>
<a class="btn quiet" href="/login">Cancel</a>`);
}
async function hqtPrompt(request, env, url) {
  await hqtReady(env);
  const tok = hqaCookies(request).hq_m, db = env.ACCOUNTS, now = Date.now();
  const p = tok ? await db.prepare("SELECT * FROM mfa WHERE token_hash = ? AND expires_at > ?").bind(await hqaHash(tok), now).first() : null;
  if (!p) return hqaLogin(url, "/", "That sign-in timed out. Sign in again.");
  if (request.method !== "POST") return hqaHtml(hqtPromptPage());
  if (p.tries >= HQT_TRIES) {
    await db.prepare("DELETE FROM mfa WHERE token_hash = ?").bind(p.token_hash).run();
    return hqaLogin(url, p.next, "Too many wrong codes. Sign in again.");
  }
  const res = await hqtCheck(env, p.user_id, (await hqaForm(request)).get("code"));
  if (res === "locked") return hqaHtml(hqtPromptPage("Too many wrong codes on this account. Try again in 15 minutes."), 429);
  if (res !== "ok") {
    await db.prepare("UPDATE mfa SET tries = tries + 1 WHERE token_hash = ?").bind(p.token_hash).run();
    return hqaHtml(hqtPromptPage("That code isn't right. Codes change every 30 seconds, so use the newest one."), 400);
  }
  await db.prepare("DELETE FROM mfa WHERE token_hash = ? OR expires_at < ?").bind(p.token_hash, now).run();
  return hqtIn(env, url, p.user_id, p.next, [hqaCookie("hq_m", "", 0)]);
}

// ---------- turning it on and off (account → Security) ----------
function hqtCodesPage(codes, next) {
  return hqaPage("Backup codes · Total HQ", `
<h1>BACKUP <span>CODES</span></h1>
<p class="lede">Save these somewhere safe, like your password manager. Each one works once, in place of an app code, if you ever lose your phone. <b>They won't be shown again.</b></p>
<pre style="font:600 18px 'IBM Plex Mono',ui-monospace,monospace;line-height:1.8;padding:16px;border:1px solid var(--rule);border-radius:12px;background:var(--lift);text-align:center">${codes.map(hqaEsc).join("\n")}</pre>
<a class="btn go" href="${hqaEsc(next || "/account#security")}">I saved them</a>`);
}
function hqtSetupPage(me, key, next, error, move) {
  return hqaPage("2-step sign-in · Total HQ", `
<div class="top"><a href="/account#security">← Your account</a><span></span></div>
<h1>${move ? "NEW <span>PHONE</span>" : "2-STEP <span>SIGN-IN</span>"}</h1>
${move ? `<p class="lede">Add Total HQ to the authenticator app on your new phone. Until you finish, your old codes keep working.</p>`
  : `${me.admin ? `<p class="note">Admin accounts need 2-step sign-in. Set it up to open the admin page.</p>` : ""}
<p class="lede">After your password, Google or Apple, HQ also asks for a code from an authenticator app.</p>
<p class="fine" style="margin:-6px 0 22px">Any of these work: Microsoft Authenticator, Google Authenticator, Apple Passwords (built into iPhone), Authy, 1Password, Bitwarden.</p>`}
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<p class="prose"><b>1.</b> Copy this key. In your app, add an account, choose to enter a key by hand, and paste it:</p>
<p id="tkey" style="margin-top:12px;font:600 17px/1.7 'IBM Plex Mono',ui-monospace,monospace;letter-spacing:.06em;text-align:center;padding:14px;border:1px solid var(--rule);border-radius:12px;background:var(--lift);user-select:all">${key.match(/.{1,4}/g).map(g => `<span style="display:inline-block;white-space:nowrap;margin:0 .3em">${hqaEsc(g)}</span>`).join("")}</p>
<button class="btn" type="button" onclick="navigator.clipboard.writeText('${hqaEsc(key)}').then(()=>{this.textContent='Copied'})">Copy key</button>
<p class="prose" style="margin-top:18px"><b>2.</b> Enter the 6-digit code the app shows for Total HQ.</p>
<form method="post" action="${move ? "/account/2fa/move/confirm" : "/account/2fa/on"}">
  <input type="hidden" name="next" value="${hqaEsc(next || "")}">
  <input class="code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required aria-label="Code from your app">
  <button class="btn go" type="submit">${move ? "Use this phone" : "Turn on 2-step sign-in"}</button>
</form>`);
}
function hqtManagePage(me, left, note, error) {
  return hqaPage("2-step sign-in · Total HQ", `
<div class="top"><a href="/account#security">← Your account</a><span></span></div>
<h1>2-STEP <span>SIGN-IN</span></h1>
<p class="note ok">2-step sign-in is on. You have ${left} backup code${left === 1 ? "" : "s"} left.</p>
${note ? `<p class="note ok">${hqaEsc(note)}</p>` : ""}
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<h2>New phone</h2>
<form method="post" action="/account/2fa/move">
  <label class="f" for="c0">Code from your old phone, or a backup code</label>
  <input id="c0" class="code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="11" required style="letter-spacing:.2em">
  <button class="btn" type="submit">Move to a new phone</button>
</form>
<h2>New backup codes</h2>
<form method="post" action="/account/2fa/backup">
  <label class="f" for="c1">Code from your app</label>
  <input id="c1" class="code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
  <button class="btn" type="submit">Make new backup codes</button>
</form>
${me.admin ? `<p class="fine">This is the admin account, so 2-step sign-in stays on.</p>` : `<h2>Turn off</h2>
<form method="post" action="/account/2fa/off">
  <label class="f" for="c2">Code from your app or a backup code</label>
  <input id="c2" class="code" type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="11" required style="letter-spacing:.2em">
  <button class="btn quiet" type="submit" style="color:var(--hq)">Turn off 2-step sign-in</button>
</form>`}`);
}
async function hqtAccount(request, env, url, path, me) {
  await hqtReady(env);
  const db = env.ACCOUNTS, post = request.method === "POST";
  const f = post ? await hqaForm(request) : null;
  const next = hqaSafeNext(String((post ? f.get("next") : url.searchParams.get("next")) || "/account#security"), url);
  if (!env.TOTP_KEY) return hqaHtml(hqaAccountPage(me, null, "2-step sign-in isn't switched on yet.", "security"), 503);
  const row = await db.prepare("SELECT secret, on_at, backup FROM totp WHERE user_id = ?").bind(me.id).first();
  if (row && row.on_at) {
    const left = JSON.parse(row.backup || "[]").length;
    if (path === "/account/2fa/backup" && post) {
      const r = await hqtCheck(env, me.id, f.get("code"));
      if (r !== "ok") return hqaHtml(hqtManagePage(me, left, null, r === "locked" ? "Too many wrong codes. Try again in 15 minutes." : "That code isn't right."), 400);
      const codes = hqtBackupCodes();
      await db.prepare("UPDATE totp SET backup = ? WHERE user_id = ?").bind(await hqtBackupHashes(me.id, codes), me.id).run();
      return hqaHtml(hqtCodesPage(codes));
    }
    if (path === "/account/2fa/move" && post) {
      const r = await hqtCheck(env, me.id, f.get("code"));
      if (r !== "ok") return hqaHtml(hqtManagePage(me, JSON.parse((await db.prepare("SELECT backup FROM totp WHERE user_id = ?").bind(me.id).first() || {}).backup || "[]").length, null, r === "locked" ? "Too many wrong codes. Try again in 15 minutes." : "That code isn't right."), 400);
      const fresh = crypto.getRandomValues(new Uint8Array(20));
      await db.prepare("INSERT OR REPLACE INTO totp_move (user_id, secret, expires_at) VALUES (?, ?, ?)").bind(me.id, await hqtSeal(env, fresh, me.id), Date.now() + 30 * HQA_MIN).run();
      return hqaHtml(hqtSetupPage(me, hqtBase32(fresh).toUpperCase(), null, null, true));
    }
    if (path === "/account/2fa/move/confirm" && post) {
      const mv = await db.prepare("SELECT secret FROM totp_move WHERE user_id = ? AND expires_at > ?").bind(me.id, Date.now()).first();
      if (!mv) return hqaHtml(hqtManagePage(me, left, null, "That took too long. Start the move again."), 400);
      const fresh = await hqtOpen(env, mv.secret, me.id), step = await hqtMatch(fresh, String(f.get("code") || "").trim(), 0);
      if (!step) return hqaHtml(hqtSetupPage(me, hqtBase32(fresh).toUpperCase(), null, "That code isn't right. Check the new phone shows Total HQ and use the newest code.", true), 400);
      // the old phone's codes stop here, and any device signed in on them signs in again
      await db.batch([
        db.prepare("UPDATE totp SET secret = ?, last_step = ?, fails = 0, locked_until = 0 WHERE user_id = ?").bind(mv.secret, step, me.id),
        db.prepare("DELETE FROM totp_move WHERE user_id = ?").bind(me.id),
        db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").bind(me.id, me.token_hash),
      ]);
      return hqaHtml(hqtManagePage(me, left, "Moved. Codes from your old phone no longer work."));
    }
    if (path === "/account/2fa/off" && post && !me.admin) {
      const r = await hqtCheck(env, me.id, f.get("code"));
      if (r !== "ok") return hqaHtml(hqtManagePage(me, left, null, r === "locked" ? "Too many wrong codes. Try again in 15 minutes." : "That code isn't right."), 400);
      await db.prepare("DELETE FROM totp WHERE user_id = ?").bind(me.id).run();
      return hqaHtml(hqaAccountPage({ ...me, totp: false }, "2-step sign-in is off.", null, "security"));
    }
    return hqaHtml(hqtManagePage(me, left));
  }
  // not on yet: one key per account until it's confirmed, so a reload doesn't change what's in the app
  let secret;
  if (row) secret = await hqtOpen(env, row.secret, me.id).catch(() => null);
  if (!secret) {
    secret = crypto.getRandomValues(new Uint8Array(20));
    await db.prepare("INSERT OR REPLACE INTO totp (user_id, secret) VALUES (?, ?)").bind(me.id, await hqtSeal(env, secret, me.id)).run();
  }
  const key = hqtBase32(secret).toUpperCase();
  if (path === "/account/2fa/on" && post) {
    const step = await hqtMatch(secret, String(f.get("code") || "").trim(), 0);
    if (!step) return hqaHtml(hqtSetupPage(me, key, next, "That code isn't right. Check the app shows Total HQ and use the newest code."), 400);
    const codes = hqtBackupCodes();
    // on from here: every other device signs in again, this time with a code
    await db.batch([
      db.prepare("UPDATE totp SET on_at = ?, last_step = ?, backup = ?, fails = 0, locked_until = 0 WHERE user_id = ?").bind(Date.now(), step, await hqtBackupHashes(me.id, codes), me.id),
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").bind(me.id, me.token_hash),
    ]);
    return hqaHtml(hqtCodesPage(codes, next));
  }
  return hqaHtml(hqtSetupPage(me, key, next));
}
// support: a member who lost their phone and their backup codes, after they've proved who they are by email.
// Never the admin account; it moves phones itself with a backup code.
async function hqtAdminReset(env, id) {
  await hqtReady(env);
  const db = env.ACCOUNTS, u = await db.prepare("SELECT id, email, admin FROM users WHERE id = ?").bind(id).first();
  if (!u || u.admin) return null;
  await db.batch([
    db.prepare("DELETE FROM totp WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM totp_move WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM mfa WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
  ]);
  if (env.RESEND_API_KEY) await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "Total HQ <noreply@total-hq.com>", to: [u.email], subject: "2-step sign-in was turned off on your Total HQ account",
      text: "At your request, Total HQ support turned off 2-step sign-in on your account and signed you out everywhere. You can turn it back on under Account, Security.\n\nIf you didn't ask for this, reply to support@total-hq.com right away.",
    }),
  }).catch(() => null);
  return u;
}
// ==== /HQ 2-STEP SIGN-IN ====
