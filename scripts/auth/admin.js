// ==== HQ ADMIN (scripts/auth/admin.js, Total HQ only, injected by scripts/auth/inject.py) ====
// Tabs for the admin pages, member search, one page per member with every support action, private notes,
// and a log of every admin action. Only reachable through hqaAdmin, which checks admin + 2-step first.

async function hqmReady(env) {
  if (hqmReady.done) return;
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, admin_id TEXT NOT NULL, user_id TEXT, action TEXT NOT NULL, detail TEXT)"),
    env.ACCOUNTS.prepare("CREATE INDEX IF NOT EXISTS admin_log_user ON admin_log(user_id, at)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS admin_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, at INTEGER NOT NULL, admin_id TEXT NOT NULL, body TEXT NOT NULL)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS suspended (user_id TEXT PRIMARY KEY, at INTEGER NOT NULL, reason TEXT)"),
  ]);
  hqmReady.done = true;
}
async function hqmLog(env, me, userId, action, detail) {
  await hqmReady(env);
  await env.ACCOUNTS.prepare("INSERT INTO admin_log (at, admin_id, user_id, action, detail) VALUES (?, ?, ?, ?, ?)").bind(Date.now(), me.id, userId || null, action, detail || null).run();
}
async function hqmSuspended(env, uid) {
  await hqmReady(env);
  return !!(await env.ACCOUNTS.prepare("SELECT 1 FROM suspended WHERE user_id = ?").bind(uid).first());
}
function hqmFmt(t) { return t ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" }) : ""; }
function hqmWhen(t) { return t ? new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" }) : ""; }
// how far Central time is behind UTC on a given day (5 or 6 hours), so a date means that day in Chicago
function hqmCentral(t) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", hour12: false }).formatToParts(new Date(t));
  return (12 - +p.find(x => x.type === "hour").value) * 3600e3;
}
function hqmPlan(m) {
  return m.free_until >= HQA_FOREVER ? "Lifetime" : m.free_until > Date.now() ? "Free until " + hqmFmt(m.free_until) : "Basic";
}
const HQM_CSS = `<style>
.tabs{display:flex;gap:6px;overflow-x:auto;margin:6px 0 22px;padding-bottom:2px}
.tabs a{flex:none;padding:8px 14px;border:1px solid var(--rule);border-radius:999px;color:var(--mute);text-decoration:none;font:600 14px 'Space Grotesk',system-ui,sans-serif}
.tabs a.on{background:var(--paper);color:var(--void);border-color:var(--paper)}
.tabs .cnt{display:inline-block;min-width:18px;margin-left:4px;padding:1px 6px;border-radius:999px;background:var(--hq);color:#fff;font-size:12px;text-align:center}
.search{position:relative;margin:4px 0 6px}
.search svg{position:absolute;left:14px;top:50%;transform:translateY(-50%);color:var(--mute);pointer-events:none}
.search input{-webkit-appearance:none;appearance:none;width:100%;height:48px;margin:0;padding:0 16px 0 42px;border:1px solid var(--rule);border-radius:999px;background:var(--lift);color:var(--paper);font:500 15px 'Space Grotesk',system-ui,sans-serif}
.search input::placeholder{color:var(--mute)}
.search input:focus{outline:none;border-color:rgba(255,255,255,.28);background:rgba(255,255,255,.06)}
.search input::-webkit-search-cancel-button{-webkit-appearance:none}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 4px}
.chips a{padding:6px 12px;border:1px solid var(--rule);border-radius:999px;color:var(--mute);text-decoration:none;font-size:13px}
.chips a.on{border-color:var(--hq);color:var(--paper)}
.badge{display:inline-block;margin:0 6px 6px 0;padding:4px 10px;border-radius:999px;font:700 12px/1.2 'Space Grotesk',system-ui,sans-serif;letter-spacing:.04em;border:1px solid var(--rule);color:var(--mute);background:var(--lift)}
.badge.g{background:#163a22;color:#6EE7A0;border-color:#2f7a4a}.badge.r{background:rgba(255,77,61,.12);color:#FF8A7D;border-color:rgba(255,77,61,.4)}.badge.y{background:rgba(245,196,81,.12);color:#F5C451;border-color:rgba(245,196,81,.35)}
.acts{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-top:8px}
.acts form{margin:0}.acts .btn{margin:0;min-height:44px;font-size:14px}
dl.kv{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:10px 0 0;font-size:14px}dl.kv dt{color:var(--mute)}dl.kv dd{margin:0;word-break:break-word}
.mrow{display:block;text-decoration:none;color:inherit}
.log{font-size:13.5px}.log td{vertical-align:top}
</style>`;
function hqmNav(tab, open) {
  const t = [["overview", "/admin", "Overview"], ["members", "/admin/members", "Members"], ["support", "/admin/support", "Support" + (open ? ` <span class="cnt">${open}</span>` : "")], ["emails", "/admin/news", "Emails"], ["log", "/admin/log", "Activity"]];
  return `<div class="top"><a href="/">← Total HQ</a><span>Central time</span></div>
<nav class="tabs">${t.map(([k, h, l]) => `<a href="${h}"${k === tab ? ' class="on"' : ""}>${l}</a>`).join("")}</nav>`;
}
function hqmSearch(q, ph) {
  return `<div class="search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input type="search" name="q" value="${hqaEsc(q || "")}" placeholder="${ph || "Search email, username or name"}" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="Search members"></div>`;
}
async function hqmShell(env, title, tab, body) { return hqaHtml(hqaPage(title + " · Admin · Total HQ", HQM_CSS + hqmNav(tab, await hqsOpenCount(env).catch(() => 0)) + body, true)); }
function hqmLinkBox(link) {
  return link ? `<div class="note ok"><b>Link for ${hqaEsc(link.email)}</b> (works once, for 7 days). Send it to them yourself, by text or DM:
<input type="text" readonly value="${hqaEsc(link.url)}" onclick="this.select()" style="margin-top:8px;font-size:13px;height:40px">
<button class="btn" type="button" onclick="navigator.clipboard.writeText(this.previousElementSibling.value);this.textContent='Copied'">Copy link</button></div>` : "";
}

// ---------- Members: search, filters, add, welcome ----------
const HQM_FILTERS = [
  ["all", "Everyone", ""],
  ["life", "Lifetime", "u.free_until >= " + HQA_FOREVER],
  ["year", "Free time", "u.free_until > :now AND u.free_until < " + HQA_FOREVER],
  ["two", "2-step on", "EXISTS (SELECT 1 FROM totp t WHERE t.user_id = u.id AND t.on_at IS NOT NULL)"],
  ["leaving", "Leaving", "EXISTS (SELECT 1 FROM leaving l WHERE l.user_id = u.id)"],
  ["suspended", "Suspended", "EXISTS (SELECT 1 FROM suspended s WHERE s.user_id = u.id)"],
  ["never", "Never signed in", "u.pw_hash IS NULL AND u.google_sub IS NULL AND u.apple_sub IS NULL"],
];
async function hqmMembers(env, url, note, link) {
  await hqtReady(env); await hqdReady(env); await hqmReady(env);
  const db = env.ACCOUNTS, now = Date.now();
  const q = String(url.searchParams.get("q") || "").trim().slice(0, 80);
  const fk = HQM_FILTERS.some(x => x[0] === url.searchParams.get("f")) ? url.searchParams.get("f") : "all";
  const where = [], binds = [];
  const cond = HQM_FILTERS.find(x => x[0] === fk)[2];
  if (cond) where.push(cond.replace(":now", String(now)));
  if (q) {
    const like = "%" + q.toLowerCase().replace(/[\\%_]/g, c => "\\" + c) + "%";
    where.push("(lower(u.email) LIKE ? ESCAPE '\\' OR lower(COALESCE(u.username, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) LIKE ? ESCAPE '\\')");
    binds.push(like, like, like);
  }
  const { results } = await db.prepare(`SELECT u.id, u.email, u.username, u.first_name, u.last_name, u.free_until, u.admin, u.last_seen, u.created_at,
    EXISTS (SELECT 1 FROM totp t WHERE t.user_id = u.id AND t.on_at IS NOT NULL) two,
    (SELECT delete_at FROM leaving l WHERE l.user_id = u.id) gone,
    EXISTS (SELECT 1 FROM suspended s WHERE s.user_id = u.id) sus
    FROM users u ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY u.created_at DESC LIMIT 200`).bind(...binds).all();
  const unsent = (await db.prepare("SELECT COUNT(*) n FROM users WHERE pw_hash IS NULL AND google_sub IS NULL AND apple_sub IS NULL AND welcomed IS NULL").first()).n;
  const qs = (f) => "/admin/members?f=" + f + (q ? "&q=" + encodeURIComponent(q) : "");
  return hqmShell(env, "Members", "members", `
<h1>MEM<span>BERS</span></h1>
${note ? `<p class="note" role="alert">${hqaEsc(note)}</p>` : ""}${hqmLinkBox(link)}
<form method="get" action="/admin/members"><input type="hidden" name="f" value="${fk}">${hqmSearch(q)}</form>
<div class="chips">${HQM_FILTERS.map(([k, l]) => `<a href="${qs(k)}"${k === fk ? ' class="on"' : ""}>${l}</a>`).join("")}</div>
<p class="fine">${results.length}${results.length === 200 ? "+" : ""} member${results.length === 1 ? "" : "s"}. Tap one to help them.</p>
<table><thead><tr><th>Member</th><th>Plan</th><th>Last seen</th></tr></thead><tbody>
${results.map(m => `<tr onclick="location.href='/admin/m/${hqaEsc(m.id)}'" style="cursor:pointer"><td><a class="mrow" href="/admin/m/${hqaEsc(m.id)}"><b>${hqaEsc(m.username || "(no username)")}</b><br><span style="color:var(--mute);word-break:break-all">${hqaEsc(m.email)}</span></a>
${m.admin ? '<span class="badge">ADMIN</span>' : ""}${m.two ? '<span class="badge g">2-STEP</span>' : ""}${m.gone ? '<span class="badge r">LEAVING</span>' : ""}${m.sus ? '<span class="badge r">SUSPENDED</span>' : ""}</td>
<td>${hqaEsc(hqmPlan(m))}</td><td>${m.last_seen > m.created_at + 60e3 ? hqmFmt(m.last_seen) : "Never"}</td></tr>`).join("") || `<tr><td colspan="3">Nobody matches.</td></tr>`}
</tbody></table>
<h2>Add a member</h2>
<form method="post" action="/admin/add">
  <label class="f" for="nm">Email</label>
  <input id="nm" type="email" name="email" required>
  <label class="check"><input type="radio" name="free" value="yes" checked><span>Free for a year</span></label>
  <label class="check"><input type="radio" name="free" value="life"><span>Free for life</span></label>
  <label class="check"><input type="radio" name="free" value="no"><span>Regular free account</span></label>
  <button class="btn go" type="submit">Add and make a setup link</button>
</form>
${unsent ? `<h2>Welcome emails</h2>
<p class="lede" style="margin:0 0 6px">${unsent} member${unsent === 1 ? " hasn't" : "s haven't"} signed in and haven't had a welcome email. Each gets a link to set their password, with their free time already on the account.</p>
<form method="post" action="/admin/welcome" onsubmit="return confirm('Send ${unsent} welcome email${unsent === 1 ? "" : "s"} now?')"><button class="btn go" type="submit">Send ${unsent} welcome email${unsent === 1 ? "" : "s"}</button></form>` : ""}`);
}

// ---------- one member: everything support needs ----------
const HQM_ACTS = {
  m1: "Added 1 month", y1: "Added 1 year", date: "Set premium end date", life: "Made lifetime", end: "Ended free time",
  link: "Made a setup link", signout: "Signed out everywhere", twofa: "Turned off 2-step",
  restore: "Cancelled deletion", reply: "Replied to support", suspend: "Suspended", unsuspend: "Unsuspended", note: "Added a note",
  add: "Added member", welcome: "Sent welcome emails",
};
async function hqmMember(request, env, url, me, id, act) {
  await hqtReady(env); await hqdReady(env); await hqmReady(env); await hqgSchema(env);
  const db = env.ACCOUNTS, now = Date.now();
  let u = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
  if (!u) return hqmShell(env, "Not found", "members", `<h1>NOT <span>FOUND</span></h1><p class="lede">That member doesn't exist, or their account has been erased.</p><a class="btn" href="/admin/members">Back to members</a>`);
  const page = "/admin/m/" + u.id;
  let note = "", error = "", link = null;
  if (request.method === "POST" && act) {
    const f = await hqaForm(request);
    if (act === "time") {
      const v = String(f.get("v") || ""), base = Math.max(now, u.free_until && u.free_until < HQA_FOREVER ? u.free_until : now);
      // an exact date runs to the end of that day, Central time
      const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(f.get("until") || ""));
      const until = day ? Date.UTC(+day[1], +day[2] - 1, +day[3], 23, 59, 59) + hqmCentral(Date.UTC(+day[1], +day[2] - 1, +day[3], 12)) : NaN;
      const to = v === "m1" ? base + 30 * 864e5 : v === "y1" ? base + 365 * 864e5 : v === "life" ? HQA_FOREVER : v === "end" ? null
        : v === "date" ? (until > now && until < HQA_FOREVER ? until : undefined) : undefined;
      if (v === "date" && to === undefined) error = "Pick a date after today.";
      else if (to === undefined || (u.free_until >= HQA_FOREVER && (v === "m1" || v === "y1"))) error = u.free_until >= HQA_FOREVER ? "They already have lifetime." : "Pick an option.";
      else {
        await db.prepare("UPDATE users SET free_until = ? WHERE id = ?").bind(to, u.id).run();
        await hqmLog(env, me, u.id, v, to >= HQA_FOREVER ? "Lifetime" : to ? "Free until " + hqmFmt(to) : "Basic");
        note = v === "date" ? "Premium until " + hqmFmt(to) + "." : HQM_ACTS[v] + ".";
      }
    } else if (act === "link") {
      link = { email: u.email, url: await hqaMakeLink(env, url, u.id, 24 * 7) };
      await hqmLog(env, me, u.id, "link");
    } else if (act === "signout") {
      await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id).run();
      await hqmLog(env, me, u.id, "signout"); note = "Signed out on every device.";
    } else if (act === "twofa" && !u.admin) {
      await hqtAdminReset(env, u.id);
      await hqmLog(env, me, u.id, "twofa"); note = "2-step is off. They've been signed out and emailed.";
    } else if (act === "restore") {
      await db.prepare("DELETE FROM leaving WHERE user_id = ?").bind(u.id).run();
      await hqmLog(env, me, u.id, "restore"); note = "Deletion cancelled. Their account is back.";
    } else if (act === "suspend" && !u.admin) {
      const why = String(f.get("why") || "").trim().slice(0, 300);
      await db.batch([
        db.prepare("INSERT OR REPLACE INTO suspended (user_id, at, reason) VALUES (?, ?, ?)").bind(u.id, now, why || null),
        db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
      ]);
      await hqmLog(env, me, u.id, "suspend", why); note = "Suspended and signed out. They can't sign in until you unsuspend them.";
    } else if (act === "unsuspend") {
      await db.prepare("DELETE FROM suspended WHERE user_id = ?").bind(u.id).run();
      await hqmLog(env, me, u.id, "unsuspend"); note = "Unsuspended. They can sign in again.";
    } else if (act === "note") {
      const body = String(f.get("body") || "").trim().slice(0, 1000);
      if (body) { await db.prepare("INSERT INTO admin_notes (user_id, at, admin_id, body) VALUES (?, ?, ?, ?)").bind(u.id, now, me.id, body).run(); await hqmLog(env, me, u.id, "note"); note = "Note saved."; }
    }
    u = await db.prepare("SELECT * FROM users WHERE id = ?").bind(u.id).first();
  }
  const [two, gone, sus, sess, sites, groups, notes, log] = await db.batch([
    db.prepare("SELECT 1 x FROM totp WHERE user_id = ? AND on_at IS NOT NULL").bind(u.id),
    db.prepare("SELECT delete_at FROM leaving WHERE user_id = ?").bind(u.id),
    db.prepare("SELECT at, reason FROM suspended WHERE user_id = ?").bind(u.id),
    db.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND expires_at > ?").bind(u.id, now),
    db.prepare("SELECT site, MAX(day) last FROM visits WHERE user_id = ? GROUP BY site ORDER BY last DESC").bind(u.id),
    db.prepare("SELECT g.id, g.name, g.owner_id = ? own FROM members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ? ORDER BY m.joined_at").bind(u.id, u.id),
    db.prepare("SELECT n.at, n.body, COALESCE(a.username, a.email) who FROM admin_notes n LEFT JOIN users a ON a.id = n.admin_id WHERE n.user_id = ? ORDER BY n.at DESC LIMIT 50").bind(u.id),
    db.prepare("SELECT l.at, l.action, l.detail, COALESCE(a.username, a.email) who FROM admin_log l LEFT JOIN users a ON a.id = l.admin_id WHERE l.user_id = ? ORDER BY l.at DESC LIMIT 50").bind(u.id),
  ]);
  const r = x => x.results || [], has2 = r(two).length > 0, leaving = r(gone)[0], susp = r(sus)[0];
  const ways = [u.google_sub ? "Google" : "", u.apple_sub ? "Apple" : "", u.pw_hash ? "Password" : ""].filter(Boolean);
  const siteName = { "total-hq": "Total HQ", "slam-hq": "Slam", "slapshot-hq": "Slapshot", "touchdown-hq": "Touchdown", "futbol-hq": "Futbol", "moonshot-hq": "Moonshot" };
  const btn = (a, label, extra, confirm) => `<form method="post" action="${page}/${a}"${confirm ? ` onsubmit="return confirm('${confirm}')"` : ""}>${extra || ""}<button class="btn" type="submit">${label}</button></form>`;
  return hqmShell(env, u.username || u.email, "members", `
<a href="/admin/members" style="color:var(--mute);font-size:14px">← All members</a>
<h1 style="margin-top:8px;word-break:break-word">${hqaEsc((u.username || "no username").toUpperCase())}</h1>
<div>${u.admin ? '<span class="badge">ADMIN</span>' : ""}<span class="badge${u.free_until > now ? " y" : ""}">${hqaEsc(hqmPlan(u).toUpperCase())}</span>${has2 ? '<span class="badge g">2-STEP ON</span>' : '<span class="badge">2-STEP OFF</span>'}${leaving ? `<span class="badge r">LEAVING ${hqaEsc(hqmFmt(leaving.delete_at).toUpperCase())}</span>` : ""}${susp ? '<span class="badge r">SUSPENDED</span>' : ""}</div>
${note ? `<p class="note ok">${hqaEsc(note)}</p>` : ""}${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}${hqmLinkBox(link)}
<dl class="kv">
  <dt>Email</dt><dd>${hqaEsc(u.email)}${u.email_ok ? "" : " (not verified)"}</dd>
  <dt>Name</dt><dd>${hqaEsc([u.first_name, u.last_name].filter(Boolean).join(" ") || "Not set")}</dd>
  <dt>Signs in with</dt><dd>${hqaEsc(ways.join(", ") || "Nothing yet (never signed in)")}</dd>
  <dt>Joined</dt><dd>${hqmFmt(u.created_at)}</dd>
  <dt>Last seen</dt><dd>${u.last_seen > u.created_at + 60e3 ? hqmWhen(u.last_seen) : "Never"}</dd>
  <dt>Signed in on</dt><dd>${r(sess)[0].n} device${r(sess)[0].n === 1 ? "" : "s"}</dd>
  <dt>Sites</dt><dd>${hqaEsc(r(sites).map(s => (siteName[s.site] || s.site) + " (" + s.last.slice(5) + ")").join(", ") || "None yet")}</dd>
  <dt>Updates</dt><dd>${u.opt_in ? "Wants them" : "Off"}</dd>
  ${susp ? `<dt>Suspended</dt><dd>${hqmFmt(susp.at)}${susp.reason ? ": " + hqaEsc(susp.reason) : ""}</dd>` : ""}
</dl>
<h2>Membership</h2>
<div class="acts">
  ${u.free_until >= HQA_FOREVER ? "" : btn("time", "Add 1 month", '<input type="hidden" name="v" value="m1">') + btn("time", "Add 1 year", '<input type="hidden" name="v" value="y1">') + btn("time", "Make lifetime", '<input type="hidden" name="v" value="life">', "Give this member lifetime?")}
  ${u.free_until ? btn("time", "End free time", '<input type="hidden" name="v" value="end">', "End their free time now?") : ""}
</div>
<form method="post" action="${page}/time" style="display:flex;gap:8px;align-items:flex-end;margin-top:10px"${u.free_until >= HQA_FOREVER ? ` onsubmit="return confirm('They have lifetime. Change it to end on this date?')"` : ""}>
  <input type="hidden" name="v" value="date">
  <label style="flex:1;margin:0"><span style="display:block;color:var(--mute);font-size:14px">Premium until</span>
    <input type="date" name="until" required min="${hqaDay(now + 864e5)}" value="${u.free_until > now && u.free_until < HQA_FOREVER ? hqaDay(u.free_until) : ""}" style="-webkit-appearance:none;appearance:none;display:block;width:100%;max-width:220px;min-width:160px;height:48px;margin:6px 0 0;padding:0 14px;border:1px solid var(--rule);border-radius:12px;background:var(--lift);color:var(--paper);font:500 16px 'Space Grotesk',system-ui,sans-serif;text-align:left;color-scheme:dark"></label>
  <button class="btn" type="submit" style="margin:0;width:auto;min-height:48px;padding:0 18px">Set</button>
</form>
<h2>Access</h2>
<div class="acts">
  ${btn("link", "Make a reset link")}
  ${btn("signout", "Sign out everywhere", "", "Sign this member out on every device?")}
  ${has2 && !u.admin ? btn("twofa", "Turn off 2-step", "", "Only after they email support from their account address. Turn off 2-step?") : ""}
  ${leaving ? btn("restore", "Cancel deletion", "", "Bring their account back?") : ""}
  ${u.admin ? "" : susp ? btn("unsuspend", "Unsuspend") : ""}
</div>
${u.admin || susp ? "" : `<form method="post" action="${page}/suspend" onsubmit="return confirm('Suspend this member? They are signed out and can\\'t sign in until you unsuspend them.')" style="margin-top:10px">
  <input type="text" name="why" maxlength="300" placeholder="Reason (private, optional)" aria-label="Reason for suspending">
  <button class="btn quiet" type="submit" style="color:var(--hq)">Suspend</button></form>`}
<h2>Groups</h2>
${r(groups).length ? `<p class="prose" style="margin:6px 0 0">${r(groups).map(g => hqaEsc(g.name) + (g.own ? " (owner)" : "")).join(" · ")}</p>` : `<p class="fine">Not in any groups.</p>`}
<h2>Notes</h2>
<form method="post" action="${page}/note"><textarea name="body" rows="3" maxlength="1000" placeholder="Private. Only admins see this, e.g. Verified by email 12/1." aria-label="New note"></textarea><button class="btn" type="submit">Save note</button></form>
${r(notes).map(n => `<p class="prose" style="margin:10px 0 0"><span style="color:var(--mute);font-size:13px">${hqaEsc(hqmWhen(n.at))} · ${hqaEsc(n.who || "admin")}</span><br>${hqaEsc(n.body)}</p>`).join("")}
<h2>History</h2>
${r(log).length ? `<table class="log"><tbody>${r(log).map(l => `<tr><td style="white-space:nowrap;color:var(--mute)">${hqaEsc(hqmWhen(l.at))}</td><td>${hqaEsc(HQM_ACTS[l.action] || l.action)}${l.detail ? " · " + hqaEsc(l.detail) : ""} <span style="color:var(--mute)">by ${hqaEsc(l.who || "admin")}</span></td></tr>`).join("")}</tbody></table>` : `<p class="fine">No admin actions yet.</p>`}`);
}

// ---------- Activity: every admin action, newest first ----------
async function hqmLogPage(env) {
  await hqmReady(env);
  const { results } = await env.ACCOUNTS.prepare("SELECT l.at, l.action, l.detail, l.user_id, COALESCE(m.username, m.email) member, COALESCE(a.username, a.email) who FROM admin_log l LEFT JOIN users m ON m.id = l.user_id LEFT JOIN users a ON a.id = l.admin_id ORDER BY l.at DESC LIMIT 200").all();
  return hqmShell(env, "Activity", "log", `
<h1>ACTI<span>VITY</span></h1>
<p class="lede">Every admin action, newest first.</p>
${results.length ? `<table class="log"><thead><tr><th>When</th><th>What</th></tr></thead><tbody>${results.map(l => `<tr><td style="white-space:nowrap;color:var(--mute)">${hqaEsc(hqmWhen(l.at))}</td><td>${hqaEsc(HQM_ACTS[l.action] || l.action)}${l.member ? ` · <a href="/admin/m/${hqaEsc(l.user_id)}">${hqaEsc(l.member)}</a>` : l.user_id ? " · (erased account)" : ""}${l.detail ? " · " + hqaEsc(l.detail) : ""} <span style="color:var(--mute)">by ${hqaEsc(l.who || "admin")}</span></td></tr>`).join("")}</tbody></table>` : `<p class="fine">Nothing yet.</p>`}`);
}
// ==== /HQ ADMIN ====
