// ==== HQ SUPPORT (scripts/auth/support.js, Total HQ only, injected by scripts/auth/inject.py) ====
// A support form for members (signed in or locked out), one private conversation per request, and the admin's
// Support tab. A request from a signed-in member is verified; one from an email address becomes "email confirmed"
// once someone opens the private link sent to that inbox. Replies only ever go to that address.
const HQS_TOPICS = { signin: "Can't sign in", twostep: "2-step sign-in", plan: "Membership or billing", bug: "Bug or problem", other: "Something else" };
// locked out, only what can stop you signing in; signed in, everything but that
const HQS_OUT = { signin: "Can't sign in", twostep: "Lost my 2-step phone", other: "Something else" };
const HQS_IN = { twostep: "2-step sign-in", plan: "Membership or billing", bug: "Bug or problem", other: "Something else" };
const HQS_KEEP = 365 * 864e5;     // closed requests are erased after a year
const HQS_OPEN_LINK = 30 * 864e5; // a private link keeps working 30 days after a request is closed

async function hqsReady(env) {
  if (hqsReady.done) return;
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, user_id TEXT, email TEXT NOT NULL, topic TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', verified INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER)"),
    env.ACCOUNTS.prepare("CREATE INDEX IF NOT EXISTS tickets_status ON tickets(status, updated_at)"),
    env.ACCOUNTS.prepare("CREATE INDEX IF NOT EXISTS tickets_user ON tickets(user_id)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS ticket_msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id TEXT NOT NULL, at INTEGER NOT NULL, admin INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL)"),
    env.ACCOUNTS.prepare("CREATE INDEX IF NOT EXISTS ticket_msgs_t ON ticket_msgs(ticket_id, at)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS support_rate (k TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL)"),
  ]);
  hqsReady.done = true;
}
// the private link: derived from the request id with the TOTP_KEY secret, so nothing to store and nothing to guess
async function hqsTok(env, id) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TOTP_KEY || ""), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hqaHex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("support:" + id)))).slice(0, 40);
}
async function hqsLink(env, url, id) { return url.origin + "/support/t/" + id + "." + await hqsTok(env, id); }
function hqsBadge(t) {
  return t.verified === 2 ? '<span class="badge g">SIGNED IN</span>' : t.verified === 1 ? '<span class="badge g">EMAIL CONFIRMED</span>' : '<span class="badge y">UNVERIFIED</span>';
}
async function hqsSend(env, to, subject, text, replyTo) {
  if (!env.RESEND_API_KEY) return false;
  // alerts to our own inbox come from noreply (iCloud junks mail claiming to be from the address it's sent to),
  // and replying to one goes nowhere, so answers always go through the Support tab
  const alert = to === "support@total-hq.com";
  const from = alert ? "Total HQ Alerts <noreply@total-hq.com>" : "Total HQ Support <support@total-hq.com>";
  return hqaMail(env, to, subject, text, from, alert ? null : replyTo || "support@total-hq.com");
}
async function hqsAlert(env, url, t, body, tag) {
  return hqsSend(env, "support@total-hq.com", "New support request: " + (HQS_TOPICS[t.topic] || t.topic) + tag,
    "From: " + t.email + (t.user_id ? "" : " (no HQ account)") + "\n\n" + body + "\n\nReply from the Support tab: " + url.origin + "/admin/support/" + t.id);
}
// a few requests an hour per email and per device
async function hqsRate(env, keys) {
  const db = env.ACCOUNTS, now = Date.now();
  for (const k of keys) {
    const row = await db.prepare("SELECT window_start, n FROM support_rate WHERE k = ?").bind(k).first();
    if (row && now - row.window_start < 3600e3 && row.n >= 3) return false;
  }
  for (const k of keys) {
    await db.prepare("INSERT INTO support_rate (k, window_start, n) VALUES (?, ?, 1) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN ? - window_start >= 3600000 THEN 1 ELSE n + 1 END, window_start = CASE WHEN ? - window_start >= 3600000 THEN ? ELSE window_start END")
      .bind(k, now, now, now, now).run();
  }
  return true;
}
function hqsThread(msgs) {
  return msgs.map(m => `<div style="margin:12px 0;padding:12px 14px;border:1px solid var(--rule);border-radius:12px;background:${m.admin ? "rgba(255,77,61,.06)" : "var(--lift)"}">
<div style="color:var(--mute);font-size:12.5px;margin-bottom:4px">${m.admin ? "Total HQ Support" : "You"} · ${hqaEsc(hqmWhen(m.at))}</div>
<div style="white-space:pre-wrap;word-break:break-word;font-size:15px;line-height:1.5">${hqaEsc(m.body)}</div></div>`).join("");
}

// ---------- members: the form, and their conversations ----------
function hqsFormPage(me, topic, error, form) {
  const list = me ? HQS_IN : HQS_OUT, t = list[topic] ? topic : "";
  return hqaPage("Contact support · Total HQ", `
<div class="top"><a href="${me ? "/account" : "/login"}">← ${me ? "Your account" : "Sign in"}</a><span></span></div>
<h1>CONTACT <span>SUPPORT</span></h1>
<div class="sp"><div class="spf">
<p class="lede">Tell us what's going on and we'll get back to you by email.</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/support">
  ${me ? `<p class="fine" style="margin:0 0 8px">Sending as <b>${hqaEsc(me.email)}</b></p>` : `<label class="f" for="se">Your email</label>
  <input id="se" type="email" name="email" autocomplete="email" autocapitalize="none" spellcheck="false" required value="${hqaEsc((form && form.email) || "")}">
  <p class="fine" style="margin:6px 0 0">Use the email on your HQ account. We'll only reply there.</p>`}
  <label class="f" for="st" style="margin-top:18px">Topic</label>
  <select id="st" name="topic" required><option value="">Choose one</option>${Object.entries(list).map(([k, l]) => `<option value="${k}"${k === t ? " selected" : ""}>${l}</option>`).join("")}</select>
  <label class="f" for="sm" style="margin-top:18px">Message</label>
  <textarea id="sm" name="body" rows="6" maxlength="4000" required>${hqaEsc((form && form.body) || "")}</textarea>
  <div aria-hidden="true" style="position:absolute;left:-9999px"><label>Website <input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
  ${me ? "" : hqaTsBox()}
  <button class="btn go" type="submit">Send</button>
</form></div>
<div class="sps">${me ? HQS_MINE : ""}<div class="spq"><h2>Quick fixes</h2>
<a class="card row" href="/forgot"><div><b>Forgot your password</b><div class="gsub">Get a reset link by email</div></div></a>
<a class="card row" href="/guide"><div><b>How HQ works</b><div class="gsub">Scores, the books, parlays and groups</div></div></a>
${me ? `<a class="card row" href="/account/settings"><div><b>Preferences</b><div class="gsub">Theme, language, time zone and your books</div></div></a>` : `<a class="card row" href="/signup"><div><b>Create an account</b><div class="gsub">New to HQ? Start here</div></div></a>`}</div></div></div>
<style>.spq{display:none}@media (min-width:1050px){main.wrap:has(.sp){max-width:1040px;padding-top:56px}.sp{display:grid;grid-template-columns:1.15fr 1fr;column-gap:56px;align-items:start}.spf .lede{margin-top:0}.sps>h2:first-child,.spq h2{margin-top:0}.sps>h2+*{margin-top:0}.spq{display:block;margin-top:28px}.sps>.spq:first-child{margin-top:0}.spq .card{display:flex;padding:14px 16px;margin-top:10px;text-decoration:none;color:inherit;border:1px solid var(--rule);background:var(--lift);border-radius:14px}.spq b{font-size:15px}.spq .gsub{color:var(--mute);font-size:13px;margin-top:4px}}</style>`);
}
const HQS_MINE = "<!--mine-->";
async function hqsMineHtml(env, me) {
  const { results } = await env.ACCOUNTS.prepare("SELECT id, topic, status, updated_at FROM tickets WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20").bind(me.id).all();
  if (!results.length) return "";
  return `<h2>Your requests</h2>${results.map(t => `<a class="card row" href="/support/r/${t.id}" style="display:flex;justify-content:space-between;gap:10px;padding:12px 14px;margin-top:8px;text-decoration:none;color:inherit;border:1px solid var(--rule);border-radius:12px"><span>${hqaEsc(HQS_TOPICS[t.topic] || t.topic)}<br><span style="color:var(--mute);font-size:13px">${hqaEsc(hqmWhen(t.updated_at))}</span></span><span class="badge${t.status === "open" ? " y" : ""}">${t.status === "open" ? "OPEN" : "DONE"}</span></a>`).join("")}`;
}
function hqsTicketPage(t, msgs, action, back, note) {
  return hqaPage("Support request · Total HQ", `
<div class="top"><a href="${back}">← ${back === "/support" ? "Support" : "Total HQ"}</a><span></span></div>
<h1>${hqaEsc((HQS_TOPICS[t.topic] || "Support").toUpperCase())}</h1>
<p class="fine" style="margin-top:0">${t.status === "open" ? "Open. We'll email you when we reply." : "Marked done. Reply below if you still need help and it reopens."}</p>
${note ? `<p class="note ok">${hqaEsc(note)}</p>` : ""}
${hqsThread(msgs)}
<form method="post" action="${action}">
  <label class="f" for="rb">Reply</label>
  <textarea id="rb" name="body" rows="4" maxlength="4000" required></textarea>
  <button class="btn go" type="submit">Send reply</button>
</form>`);
}
async function hqsPublic(request, env, url, path) {
  await hqsReady(env);
  const db = env.ACCOUNTS, now = Date.now(), post = request.method === "POST";
  const me = await hqaSession(request, env);
  if (path === "/support") {
    if (!post) {
      const html = hqsFormPage(me, url.searchParams.get("topic"));
      return hqaHtml(me ? html.replace(HQS_MINE, await hqsMineHtml(env, me)) : html);
    }
    const f = await hqaForm(request);
    const topic = String(f.get("topic") || ""), body = String(f.get("body") || "").trim().slice(0, 4000);
    const email = me ? me.email : String(f.get("email") || "").trim().toLowerCase();
    const back = err => hqaHtml(hqsFormPage(me, topic, err, { email, body }).replace(HQS_MINE, ""), 400);
    if (!(me ? HQS_IN : HQS_OUT)[topic]) return back("Choose a topic.");
    if (!body) return back("Write a message.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return back("That email address doesn't look right.");
    const thanks = hqaHtml(hqaPage("Request sent · Total HQ", `<h1>REQUEST <span>SENT</span></h1>
<p class="lede">Thanks. Check your email for a link to your request. We'll reply there too.</p><a class="btn" href="/login">Back to sign-in</a>`));
    if (f.get("website")) return thanks;   // the field people never see: only bots fill it in
    if (!me && !(await hqaHuman(env, request, f, url))) return back(HQA_TS_FAIL);
    const ip = request.headers.get("CF-Connecting-IP") || "";
    if (!(await hqsRate(env, ["e:" + email, ...(ip ? ["i:" + ip] : [])]))) return back("You've sent a few requests already. Give us a little time to reply, then try again.");
    const u = me || await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    const id = hqaToken().slice(0, 12);
    await db.batch([
      db.prepare("INSERT INTO tickets (id, user_id, email, topic, verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, u ? u.id : null, email, topic, me ? 2 : 0, now, now),
      db.prepare("INSERT INTO ticket_msgs (ticket_id, at, admin, body) VALUES (?, ?, 0, ?)").bind(id, now, body),
    ]);
    const link = await hqsLink(env, url, id);
    // a flood of signed-out requests at once is a bot, not a crowd: keep them, but stop emailing until it calms down
    const busy = !me && (await db.prepare("SELECT COUNT(*) n FROM tickets WHERE verified = 0 AND created_at > ?").bind(now - 3600e3).first()).n > 50;
    if (!busy) await hqsSend(env, email, "We got your request: " + HQS_TOPICS[topic], { title: "We got your request",
      paras: [me ? "Thanks for reaching out. We'll email you here when we reply." : "Thanks for reaching out. Tap below to confirm it's you and see your request. We'll email you here when we reply."],
      quote: body, button: { label: me ? "View your request" : "Confirm and view", url: link },
      after: ["If you didn't send this, you can ignore this email."],
      foot: { text: "To add more, use the button above so everything stays in one place." } });
    // signed out: the alert waits until they open the emailed link, so made-up addresses never reach the inbox
    if (me) await hqsAlert(env, url, { id, email, topic, user_id: u ? u.id : null }, body, "");
    if (me) return hqaRedirect("/support/r/" + id + "?sent=1");
    return thanks;
  }
  // a signed-in member's own request
  const rm = /^\/support\/r\/([A-Za-z0-9]{12})$/.exec(path);
  if (rm) {
    if (!me) return hqaRedirect("/login?next=" + encodeURIComponent(path));
    const t = await db.prepare("SELECT * FROM tickets WHERE id = ? AND user_id = ?").bind(rm[1], me.id).first();
    if (!t) return hqaRedirect("/support");
    return hqsTicketView(request, env, url, t, path, "/support", url.searchParams.get("sent") ? "Sent. We'll email you when we reply." : "");
  }
  // the private link from the email: opening it proves they own that inbox
  const tm = /^\/support\/t\/([A-Za-z0-9]{12})\.([a-f0-9]{40})$/.exec(path);
  if (tm) {
    const t = tm[2] === await hqsTok(env, tm[1]) ? await db.prepare("SELECT * FROM tickets WHERE id = ?").bind(tm[1]).first() : null;
    if (!t || (t.status === "done" && t.closed_at < now - HQS_OPEN_LINK)) return hqaHtml(hqaPage("Link expired · Total HQ", `<h1>LINK <span>EXPIRED</span></h1>
<p class="lede">This link doesn't work anymore. Send a new request and we'll help.</p><a class="btn" href="/support">Contact support</a>`), 404);
    if (t.verified === 0) {
      await db.prepare("UPDATE tickets SET verified = 1 WHERE id = ?").bind(t.id).run(); t.verified = 1;
      const first = await db.prepare("SELECT body FROM ticket_msgs WHERE ticket_id = ? ORDER BY at LIMIT 1").bind(t.id).first();
      await hqsAlert(env, url, t, first ? first.body : "", " (email confirmed)");
    }
    return hqsTicketView(request, env, url, t, path, "/", "");
  }
  return null;
}
async function hqsTicketView(request, env, url, t, path, back, note) {
  const db = env.ACCOUNTS, now = Date.now();
  if (request.method === "POST") {
    const body = String((await hqaForm(request)).get("body") || "").trim().slice(0, 4000);
    if (body) {
      await db.batch([
        db.prepare("INSERT INTO ticket_msgs (ticket_id, at, admin, body) VALUES (?, ?, 0, ?)").bind(t.id, now, body),
        db.prepare("UPDATE tickets SET status = 'open', closed_at = NULL, updated_at = ? WHERE id = ?").bind(now, t.id),
      ]);
      await hqsSend(env, "support@total-hq.com", "New reply: " + (HQS_TOPICS[t.topic] || "Support"), "From: " + t.email + "\n\n" + body + "\n\nReply from the Support tab: " + url.origin + "/admin/support/" + t.id);
      t.status = "open"; note = "Sent. We'll email you when we reply.";
    }
  }
  const { results } = await db.prepare("SELECT at, admin, body FROM ticket_msgs WHERE ticket_id = ? ORDER BY at").bind(t.id).all();
  return hqaHtml(hqsTicketPage(t, results, path, back, note));
}

// ---------- admin: the Support tab ----------
async function hqsOpenCount(env) {
  await hqsReady(env);
  return (await env.ACCOUNTS.prepare("SELECT COUNT(*) n FROM tickets WHERE status = 'open' AND verified > 0").first()).n;
}
async function hqsAdmin(request, env, url, me, path) {
  await hqsReady(env);
  const db = env.ACCOUNTS, now = Date.now();
  const one = /^\/admin\/support\/([A-Za-z0-9]{12})(?:\/([a-z]+))?$/.exec(path);
  if (!one) {
    const show = url.searchParams.get("s") === "done" ? "done" : "open";
    const { results } = await db.prepare("SELECT t.*, COALESCE(u.username, '') username, (SELECT body FROM ticket_msgs m WHERE m.ticket_id = t.id ORDER BY at DESC LIMIT 1) last, (SELECT admin FROM ticket_msgs m WHERE m.ticket_id = t.id ORDER BY at DESC LIMIT 1) last_admin FROM tickets t LEFT JOIN users u ON u.id = t.user_id WHERE t.status = ? ORDER BY t.updated_at " + (show === "open" ? "ASC" : "DESC") + " LIMIT 200").bind(show).all();
    return hqmShell(env, "Support", "support", `
<h1>SUP<span>PORT</span></h1>
<div class="chips"><a href="/admin/support"${show === "open" ? ' class="on"' : ""}>Open</a><a href="/admin/support?s=done"${show === "done" ? ' class="on"' : ""}>Done</a></div>
${results.length ? results.map(t => `<a href="/admin/support/${t.id}" style="display:block;padding:12px 14px;margin-top:8px;border:1px solid var(--rule);border-radius:12px;text-decoration:none;color:inherit">
<div style="display:flex;justify-content:space-between;gap:8px"><b>${hqaEsc(HQS_TOPICS[t.topic] || t.topic)}</b><span style="color:var(--mute);font-size:13px;white-space:nowrap">${hqaEsc(hqmWhen(t.updated_at))}</span></div>
<div style="color:var(--mute);font-size:13.5px;word-break:break-all">${hqaEsc(t.username || t.email)}${t.user_id ? "" : " · no account"}</div>
<div>${hqsBadge(t)}${t.status === "open" && t.last_admin ? '<span class="badge">WAITING ON THEM</span>' : ""}</div>
<div style="font-size:14px;color:var(--paper);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">${hqaEsc(t.last || "")}</div></a>`).join("") : `<p class="fine">${show === "open" ? "Nothing open. Nice." : "Nothing done yet."}</p>`}
<p class="fine" style="margin-top:18px">Done requests are erased after a year.</p>`);
  }
  const t = await db.prepare("SELECT t.*, u.username FROM tickets t LEFT JOIN users u ON u.id = t.user_id WHERE t.id = ?").bind(one[1]).first();
  if (!t) return hqaRedirect("/admin/support");
  let note = "";
  if (request.method === "POST") {
    const act = one[2], f = await hqaForm(request);
    if (act === "reply") {
      const body = String(f.get("body") || "").trim().slice(0, 4000), done = f.get("done") === "yes";
      if (body) {
        await db.batch([
          db.prepare("INSERT INTO ticket_msgs (ticket_id, at, admin, body) VALUES (?, ?, 1, ?)").bind(t.id, now, body),
          db.prepare("UPDATE tickets SET updated_at = ?, status = ?, closed_at = ? WHERE id = ?").bind(now, done ? "done" : "open", done ? now : null, t.id),
        ]);
        const sent = await hqsSend(env, t.email, "Re: " + (HQS_TOPICS[t.topic] || "Your request"), { title: "Total HQ Support replied",
          paras: [body], button: { label: "Reply here", url: await hqsLink(env, url, t.id) },
          foot: { text: "To reply, use the button above so everything stays in one place." } });
        await hqmLog(env, me, t.user_id, "reply", HQS_TOPICS[t.topic]);
        note = (sent ? "Reply sent to " + t.email : "Saved, but the email didn't go out. Check Resend.") + (done ? " and marked done." : ".");
      }
    } else if (act === "done" || act === "reopen") {
      await db.prepare("UPDATE tickets SET status = ?, closed_at = ? WHERE id = ?").bind(act === "done" ? "done" : "open", act === "done" ? now : null, t.id).run();
      note = act === "done" ? "Marked done." : "Reopened.";
    }
    Object.assign(t, await db.prepare("SELECT status, closed_at FROM tickets WHERE id = ?").bind(t.id).first());
  }
  const { results } = await db.prepare("SELECT at, admin, body FROM ticket_msgs WHERE ticket_id = ? ORDER BY at").bind(t.id).all();
  return hqmShell(env, "Support", "support", `
<a href="/admin/support" style="color:var(--mute);font-size:14px">← Support</a>
<h1 style="margin-top:8px">${hqaEsc((HQS_TOPICS[t.topic] || "Support").toUpperCase())}</h1>
<div>${hqsBadge(t)}<span class="badge${t.status === "open" ? " y" : ""}">${t.status === "open" ? "OPEN" : "DONE"}</span></div>
${note ? `<p class="note ok">${hqaEsc(note)}</p>` : ""}
<dl class="kv"><dt>From</dt><dd>${hqaEsc(t.email)}</dd><dt>Member</dt><dd>${t.user_id ? `<a href="/admin/m/${hqaEsc(t.user_id)}">${hqaEsc(t.username || "Open member page")}</a>` : "No HQ account with this email"}</dd><dt>Sent</dt><dd>${hqaEsc(hqmWhen(t.created_at))}</dd></dl>
${t.verified === 0 ? `<p class="note">Unverified: they haven't opened the link we emailed them yet. Don't change their account until it shows Email confirmed.</p>` : ""}
${hqsThread(results).replace(/>You ·/g, ">Member ·")}
<form method="post" action="/admin/support/${t.id}/reply">
  <label class="f" for="ar">Reply (emailed from support@total-hq.com)</label>
  <textarea id="ar" name="body" rows="5" maxlength="4000" required></textarea>
  <label class="check"><input type="checkbox" name="done" value="yes"><span>Mark done after sending</span></label>
  <button class="btn go" type="submit">Send reply</button>
</form>
<form method="post" action="/admin/support/${t.id}/${t.status === "open" ? "done" : "reopen"}" style="margin-top:8px"><button class="btn quiet" type="submit">${t.status === "open" ? "Mark done without replying" : "Reopen"}</button></form>`);
}
async function hqsCron(env) {
  if (!env.ACCOUNTS) return;
  await hqsReady(env);
  const db = env.ACCOUNTS, old = Date.now() - HQS_KEEP;
  await db.batch([
    db.prepare("DELETE FROM ticket_msgs WHERE ticket_id IN (SELECT id FROM tickets WHERE status = 'done' AND closed_at < ?)").bind(old),
    db.prepare("DELETE FROM tickets WHERE status = 'done' AND closed_at < ?").bind(old),
    db.prepare("DELETE FROM support_rate WHERE window_start < ?").bind(Date.now() - 864e5),
    // signed-out requests nobody confirmed within a week were most likely never real
    db.prepare("DELETE FROM ticket_msgs WHERE ticket_id IN (SELECT id FROM tickets WHERE verified = 0 AND created_at < ?)").bind(Date.now() - 7 * 864e5),
    db.prepare("DELETE FROM tickets WHERE verified = 0 AND created_at < ?").bind(Date.now() - 7 * 864e5),
  ]);
}
// ==== /HQ SUPPORT ====
