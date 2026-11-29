// ==== HQ NEWS (scripts/auth/news.js, Total HQ only; injected by scripts/auth/inject.py) ====
// "What's new" emails: a draft waits on the admin page, the admin edits it, sends a test to themselves, then sends it to
// everyone who ticked "Send me occasional updates". Every email carries a one-tap unsubscribe link.
let HQN_READY = false;
async function hqnSchema(env) {
  if (HQN_READY) return;
  await env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS news (id TEXT PRIMARY KEY, subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sent_at INTEGER, sent_to INTEGER, send_at INTEGER)").run();
  HQN_READY = true;
}
// unsubscribe links can't be guessed: each is the account id signed with a server secret
async function hqnToken(env, uid) {
  const secret = env.UNSUB_SECRET || env.RESEND_API_KEY || "";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hqaHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("unsub:" + uid))).slice(0, 32);
}
async function hqnUnsubUrl(env, url, uid) {
  return "https://" + url.host + "/unsubscribe?u=" + encodeURIComponent(uid) + "&t=" + await hqnToken(env, uid);
}
// the body is plain text: blank lines between paragraphs, "- " starts a bullet, **bold**, [words](https://link)
function hqnHtml(body) {
  const inline = s => hqaEsc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, (m, t, u) => `<a href="${u.replace(/"/g, "%22")}" style="color:#FF4D3D;font-weight:600">${t}</a>`);
  return String(body || "").trim().split(/\n\s*\n/).map(block => {
    const lines = block.split("\n");
    if (lines.every(l => /^\s*- /.test(l))) return `<ul style="padding-left:20px;margin:0 0 16px">${lines.map(l => `<li style="margin:0 0 6px">${inline(l.replace(/^\s*- /, ""))}</li>`).join("")}</ul>`;
    // a closing "P.S." reads as an aside: smaller and quieter than the letter
    if (/^P\.S\./.test(lines[0])) return `<p style="margin:22px 0 0;padding-top:16px;border-top:1px solid #2C2E35;color:#A9A59C;font-size:14px">${lines.map(inline).join("<br>")}</p>`;
    return `<p style="margin:0 0 16px">${lines.map(inline).join("<br>")}</p>`;
  }).join("");
}
function hqnText(body) {
  return String(body || "").trim().replace(/\*\*(.+?)\*\*/g, "$1").replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, "$1 ($2)");
}
// dark like the boards: the logo first, then the letter; tables and bgcolor so mail apps keep the colors
function hqnEmail(n, unsub) {
  // a closing P.S. goes under the button, as the last thing before the fine print
  const at = String(n.body || "").search(/\n\s*\nP\.S\./), main = at < 0 ? n.body : n.body.slice(0, at), ps = at < 0 ? "" : n.body.slice(at).trim();
  return {
    subject: n.subject,
    text: hqnText(main) + "\n\nOpen Total HQ: https://total-hq.com" + (ps ? "\n\n" + hqnText(ps) : "") + "\n\nYou're getting this because you asked for Total HQ updates. Unsubscribe: " + unsub,
    html: `<!doctype html><html><head><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"></head>
<body style="margin:0;padding:0;background:#17191E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#17191E" style="background:#17191E"><tr><td align="center" style="padding:28px 18px 36px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:540px"><tr><td style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:16px;line-height:1.6;color:#ECE8E0">
<div style="text-align:center;margin:0 0 26px"><img src="https://total-hq.com/email-logo.png" width="120" height="113" alt="Total HQ" style="display:inline-block;border:0;width:120px;height:auto"></div>
${hqnHtml(main)}
<p style="margin:26px 0"><a href="https://total-hq.com" style="display:inline-block;background:#FF4D3D;color:#fff;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:10px">Open Total HQ</a></p>
${ps ? hqnHtml(ps) : ""}
<p style="color:#7D7A73;font-size:12.5px;margin:30px 0 0">You're getting this because you asked for Total HQ updates. <a href="${unsub}" style="color:#7D7A73">Unsubscribe</a></p>
</td></tr></table></td></tr></table></body></html>`,
  };
}
async function hqnSend(env, url, n, people) {
  // Resend takes up to 100 emails a call; each person gets their own unsubscribe link
  let sent = 0;
  for (let i = 0; i < people.length; i += 100) {
    const batch = await Promise.all(people.slice(i, i + 100).map(async u => {
      const unsub = await hqnUnsubUrl(env, url, u.id), e = hqnEmail(n, unsub);
      return { from: "YBT at Total HQ <ybt@total-hq.com>", reply_to: "support@total-hq.com", to: [u.email], subject: e.subject, text: e.text, html: e.html,
        headers: { "List-Unsubscribe": "<" + unsub + ">", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
    }));
    const r = await fetch("https://api.resend.com/emails/batch", {
      method: "POST", headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify(batch),
    }).catch(() => null);
    if (r && r.ok) sent += batch.length;
    if (i + 100 < people.length) await new Promise(res => setTimeout(res, 600));
  }
  return sent;
}

// a draft MG has approved for sending (status 'queued') goes out on the next cron run at or after its send_at time, once
async function hqnQueued(env) {
  if (!env.ACCOUNTS || !env.RESEND_API_KEY) return;
  await hqnSchema(env);
  const DB = env.ACCOUNTS, n = await DB.prepare("SELECT * FROM news WHERE status = 'queued' AND (send_at IS NULL OR send_at <= ?) LIMIT 1").bind(Date.now()).first();
  if (!n) return;
  const claim = await DB.prepare("UPDATE news SET status = 'sending' WHERE id = ? AND status = 'queued'").bind(n.id).run();
  if (!claim.meta || !claim.meta.changes) return;
  let sent = 0;
  try {
    const people = (await DB.prepare("SELECT id, email FROM users WHERE opt_in = 1").all()).results || [];
    sent = await hqnSend(env, new URL("https://total-hq.com/"), n, people);
  } finally {
    // nothing out: back to a draft for another look; anything out: sent, so nobody gets it twice
    await DB.prepare("UPDATE news SET status = ?, sent_at = ?, sent_to = ? WHERE id = ?").bind(sent ? "sent" : "draft", sent ? Date.now() : null, sent || null, n.id).run();
  }
}

// an update that went out, readable on the site (the board's "What's new" links here)
async function hqnRead(env, id) {
  await hqnSchema(env);
  const n = await env.ACCOUNTS.prepare("SELECT subject, body, sent_at FROM news WHERE id = ? AND status = 'sent'").bind(id).first();
  if (!n) return hqaHtml(hqaPage("Not found · Total HQ", `<h1>NOT <span>FOUND</span></h1><p class="lede">That update isn't here.</p>`), 404);
  return hqaHtml(hqaPage(n.subject + " · Total HQ", `<p class="lede" style="margin-bottom:6px">${hqaEsc(new Date(n.sent_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Chicago" }))}</p>
<h2 style="font-size:24px;line-height:1.25;margin:0 0 18px">${hqaEsc(n.subject)}</h2><div style="font-size:16px;line-height:1.6">${hqnHtml(n.body)}</div>
<p style="margin-top:22px"><a class="btn go" href="/" style="display:inline-block;text-decoration:none">Open Total HQ</a></p>`));
}
// ---------- unsubscribe: no sign-in needed; mail apps' one-tap button posts here ----------
async function hqnUnsub(request, env, url) {
  const uid = url.searchParams.get("u") || "", t = url.searchParams.get("t") || "";
  const good = uid && t && t === await hqnToken(env, uid);
  if (good) await env.ACCOUNTS.prepare("UPDATE users SET opt_in = 0 WHERE id = ?").bind(uid).run();
  if (request.method === "POST") return new Response(good ? "Unsubscribed" : "Not found", { status: good ? 200 : 404 });
  return hqaHtml(hqaPage("Unsubscribed · Total HQ", good
    ? `<h1>YOU'RE <span>OUT</span></h1><p class="lede">No more update emails. You can turn them back on any time from your account page.</p><a class="btn" href="/account">Your account</a>`
    : `<h1>LINK <span>EXPIRED</span></h1><p class="lede">That unsubscribe link didn't work. Turn update emails off from your account page instead.</p><a class="btn" href="/account">Your account</a>`), good ? 200 : 404);
}

// ---------- admin: drafts, test sends, sending ----------
async function hqnAdmin(request, env, url) {
  const me = await hqaSession(request, env);
  if (!me) return hqaRedirect("/login?next=/admin/news");
  if (!me.admin) return new Response("Not found", { status: 404 });
  await hqnSchema(env);
  const DB = env.ACCOUNTS, path = url.pathname, now = Date.now(), post = request.method === "POST";
  const subs = (await DB.prepare("SELECT COUNT(*) n FROM users WHERE opt_in = 1").first()).n;
  const m = /^\/admin\/news\/([A-Za-z0-9]{10})(?:\/(save|test|send|delete))?$/.exec(path);
  let note = "", error = "";

  if (path === "/admin/news/new" && post) {
    const id = hqgId(10);
    await DB.prepare("INSERT INTO news (id, subject, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").bind(id, "What's new on Total HQ", "", now, now).run();
    return hqaRedirect("/admin/news/" + id);
  }
  if (m) {
    const n = await DB.prepare("SELECT * FROM news WHERE id = ?").bind(m[1]).first();
    if (!n) return hqaRedirect("/admin/news");
    if (post && n.status === "draft") {
      const f = await hqaForm(request);
      if (m[2] === "delete") { await DB.prepare("DELETE FROM news WHERE id = ? AND status = 'draft'").bind(n.id).run(); return hqaRedirect("/admin/news"); }
      if (f.has("subject")) { n.subject = hqgName(f.get("subject"), 120) || n.subject; n.body = String(f.get("body") || "").slice(0, 8000); }
      await DB.prepare("UPDATE news SET subject = ?, body = ?, updated_at = ? WHERE id = ?").bind(n.subject, n.body, now, n.id).run();
      if (!env.RESEND_API_KEY && (m[2] === "test" || m[2] === "send")) error = "Email isn't connected, so nothing was sent.";
      else if (m[2] === "test") note = (await hqnSend(env, url, n, [{ id: me.id, email: me.email }])) ? "Test sent to " + me.email + "." : "The test didn't send. Try again in a minute.";
      else if (m[2] === "send") {
        if (f.get("sure") !== "yes") error = "Tick the box to confirm.";
        else if (!n.body.trim()) error = "Write something first.";
        else {
          const people = (await DB.prepare("SELECT id, email FROM users WHERE opt_in = 1").all()).results || [];
          const sent = await hqnSend(env, url, n, people);
          if (sent) await DB.prepare("UPDATE news SET status = 'sent', sent_at = ?, sent_to = ? WHERE id = ?").bind(now, sent, n.id).run();
          note = sent ? "Sent to " + sent + " " + (sent === 1 ? "person" : "people") + (sent < people.length ? " · " + (people.length - sent) + " didn't go out" : "") + "."
            : "Nothing went out. Try again in a minute.";
          if (sent) n.status = "sent";
        }
      } else note = "Saved.";
    }
    return hqaHtml(hqnEditPage(n, subs, me, note, error));
  }
  const { results } = await DB.prepare("SELECT * FROM news ORDER BY CASE status WHEN 'draft' THEN 0 ELSE 1 END, COALESCE(sent_at, updated_at) DESC LIMIT 50").all();
  return hqaHtml(hqnListPage(results || [], subs));
}
function hqnDate(t) { return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" }); }
function hqnListPage(list, subs) {
  return hqaPage("What's new emails · Total HQ", `<div class="top"><a href="/admin">← Admin</a><span>${subs} subscribed</span></div>
<h1>WHAT'S <span>NEW</span></h1>
<p class="lede">Emails about new features, for the ${subs} ${subs === 1 ? "person" : "people"} who asked for updates. Drafts wait here until you send them.</p>
${list.length ? list.map(n => `<a class="stat" href="/admin/news/${n.id}" style="display:block;text-decoration:none;margin-top:10px"><span>${n.status === "draft" ? "Draft · edited " + hqnDate(n.updated_at) : "Sent " + hqnDate(n.sent_at) + " to " + n.sent_to}</span><div style="font-size:17px;margin-top:4px;color:var(--paper)">${hqaEsc(n.subject)}</div></a>`).join("")
  : `<p class="lede">No emails yet.</p>`}
<form method="post" action="/admin/news/new"><button class="btn" type="submit">Write a new one</button></form>`, true);
}
function hqnEditPage(n, subs, me, note, error) {
  const sent = n.status === "sent";
  return hqaPage(n.subject + " · Total HQ", `<div class="top"><a href="/admin/news">← What's new</a><span>${subs} subscribed</span></div>
<h1>${sent ? "SENT" : "DRAFT"} <span>EMAIL</span></h1>
${note ? `<p class="note ok">${hqaEsc(note)}</p>` : ""}${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
${sent ? `<p class="lede">Sent ${hqnDate(n.sent_at)} to ${n.sent_to} ${n.sent_to === 1 ? "person" : "people"}.</p>` : `
<form method="post" action="/admin/news/${n.id}/save">
  <label class="f" for="sj">Subject</label><input id="sj" type="text" name="subject" maxlength="120" value="${hqaEsc(n.subject)}" required>
  <label class="f" for="bd" style="margin-top:12px">Email <span style="color:var(--dim)">(blank line between paragraphs · "- " for a bullet · **bold** · [words](https://link))</span></label>
  <textarea id="bd" name="body" rows="14" style="width:100%;border-radius:12px;border:1px solid var(--rule);background:var(--lift);color:var(--paper);font:400 15px/1.5 'Space Grotesk',system-ui,sans-serif;padding:12px 14px">${hqaEsc(n.body)}</textarea>
  <button class="btn" type="submit">Save</button>
  <button class="btn" type="submit" formaction="/admin/news/${n.id}/test">Save and send a test to ${hqaEsc(me.email)}</button>
</form>`}
<h2>Preview</h2>
<div style="background:#fff;border-radius:14px;padding:22px 20px;margin-top:8px"><div style="font:600 13px system-ui,sans-serif;color:#777;margin-bottom:12px">Subject: ${hqaEsc(n.subject)}</div>${hqnEmail(n, "#").html}</div>
${sent ? "" : `<h2>Send it</h2>
<form method="post" action="/admin/news/${n.id}/send">
  <input type="hidden" name="subject" value="${hqaEsc(n.subject)}"><input type="hidden" name="body" value="${hqaEsc(n.body)}">
  <label class="check"><input type="checkbox" name="sure" value="yes" required><span>Send this to all ${subs} subscribed ${subs === 1 ? "person" : "people"} now<small>It can't be unsent. Save first if you've made changes above.</small></span></label>
  <button class="btn go" type="submit">Send to ${subs}</button>
</form>
<form method="post" action="/admin/news/${n.id}/delete"><button class="btn quiet" type="submit">Delete draft</button></form>`}`, true);
}
// ==== /HQ NEWS ====
