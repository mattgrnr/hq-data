// ==== HQ GROUPS (scripts/auth/groups.js, Total HQ only; injected by scripts/auth/inject.py) ====
// Private groups: the owner invites friends by link, members post betslips, anyone can tail one in a tap,
// and each group keeps its own leaderboard (this week and all time). Slips are graded here from the same
// live stats My bets uses, so nobody can mark their own slip a winner.
const HQG_MAX_GROUPS = 10, HQG_MAX_MEMBERS = 50, HQG_FEED = 40;
const HQG_LBL = { PTS: "pts", REB: "reb", AST: "ast", PRA: "pts+reb+ast", PR: "pts+reb", PA: "pts+ast", RA: "reb+ast", "3PM": "threes", STL: "stl", BLK: "blk",
  G: "goals", A: "assists", P: "points", S: "shots", GA: "goals or assists", T: "shots on target", TD: "TD", CYD: "rec yds", RYD: "rush yds", REC: "rec", PYD: "pass yds", PTD: "pass TD" };
const HQG_BOOK = { FD: "FanDuel", DK: "DraftKings", FAN: "Fanatics", HR: "Hard Rock", MGM: "BetMGM", CZR: "Caesars", B365: "bet365", CIR: "Circa", BR: "BetRivers", TSB: "theScore Bet", KAL: "Kalshi", POLY: "Polymarket", NOV: "Novig", PX: "ProphetX" };

let HQG_READY = false;
async function hqgSchema(env) {
  if (HQG_READY) return;
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS leaving (user_id TEXT PRIMARY KEY, delete_at INTEGER NOT NULL, asked_at INTEGER NOT NULL)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT NOT NULL, invite TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS members (group_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, joined_at INTEGER NOT NULL, PRIMARY KEY (group_id, user_id))"),
    env.ACCOUNTS.prepare("CREATE INDEX IF NOT EXISTS members_user ON members(user_id)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, user_id TEXT NOT NULL, slip_id TEXT NOT NULL, legs TEXT NOT NULL, bk TEXT, odds INTEGER, note TEXT, created_at INTEGER NOT NULL, week TEXT NOT NULL, first_at INTEGER, last_at INTEGER, status TEXT NOT NULL DEFAULT 'open', res TEXT, units REAL, settled_at INTEGER, checked_at INTEGER NOT NULL DEFAULT 0, UNIQUE (group_id, slip_id))"),
    env.ACCOUNTS.prepare("CREATE INDEX IF NOT EXISTS posts_group ON posts(group_id, created_at)"),
    env.ACCOUNTS.prepare("CREATE INDEX IF NOT EXISTS posts_open ON posts(status, first_at)"),
    env.ACCOUNTS.prepare("CREATE TABLE IF NOT EXISTS tails (post_id TEXT NOT NULL, user_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (post_id, user_id))"),
  ]);
  // a post the group's owner removed stays on the leaderboard; the feed shows a note in its place
  try { await env.ACCOUNTS.prepare("ALTER TABLE posts ADD COLUMN removed INTEGER").run(); } catch (e) {}
  HQG_READY = true;
}

function hqgId(n) {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", r = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(r, x => abc[x % abc.length]).join("");
}
function hqgCtDate(ms) { return new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Chicago" }); }
// the Monday (Central time) that starts the week a slip was posted in
function hqgWeek(ms) {
  const d = new Date(hqgCtDate(ms) + "T12:00:00Z"), back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 864e5).toISOString().slice(0, 10);
}
function hqgDec(a) { return a > 0 ? 1 + a / 100 : 1 + 100 / -a; }
function hqgAm(dec) { return dec >= 2 ? Math.round((dec - 1) * 100) : Math.round(-100 / (dec - 1)); }
function hqgPrice(a) { return a == null ? "" : a > 0 ? "+" + a : String(a); }
// a hit scores 10 points for every 1x it pays (+120 is 12, +600 is 60); a miss scores nothing, so nobody goes negative
function hqgPts(p) { return p.status === "won" ? Math.max(1, Math.round(10 * (p.odds != null ? hqgDec(p.odds) - 1 : 1))) : 0; }
const HQG_FIRE = 3;   // hits in a row for the 🔥
function hqgAgo(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? "just now" : m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : m < 2880 ? "yesterday"
    : `<time data-t="${ms}" data-f="d">${new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" })}</time>`;
}
// written in Central time on the server, then switched to the reader's own time zone in the browser
function hqgWhen(ms) {
  return `<time data-t="${ms}" data-f="w">${new Date(ms).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" })}</time>`;
}
const HQG_LOCAL = `<script>document.querySelectorAll("time[data-t]").forEach(function(e){try{var d=new Date(+e.dataset.t);
e.textContent=e.dataset.f==="w"?d.toLocaleString([],{weekday:"short",hour:"numeric",minute:"2-digit"}):d.toLocaleDateString([],{month:"short",day:"numeric"});}catch(x){}});</script>`;
function hqgName(s, n) { return String(s || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n); }
function hqgEnc(o) {
  const b = new TextEncoder().encode(JSON.stringify(o));
  let s = ""; for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
// the parlay's price at the book it was built for, else at the book that prices every leg best
function hqgOdds(legs, bk) {
  const at = k => legs.every(l => l.a && l.a[k] != null) ? legs.reduce((d, l) => d * hqgDec(l.a[k]), 1) : null;
  if (bk && at(bk)) return { bk, odds: hqgAm(at(bk)) };
  let best = null;
  for (const k of Object.keys(HQG_BOOK)) { const d = at(k); if (d && (!best || d > best.d)) best = { bk: k, d }; }
  return best ? { bk: best.bk, odds: hqgAm(best.d) } : { bk: bk || null, odds: null };
}

// ---------- grading: one leg against the live stats, the same rules as My bets ----------
function hqgLeg(l, g) {
  const q = l.q;
  if (!q || !g) return null;
  const fin = g.st === "final" || (q.sp === "nfl" && l.t && Date.now() > l.t + 4.5 * 3600e3);
  if (q.st) {
    const x = g.players ? g.players[q.pid] : null;
    const v = !x ? null : COMBO[q.st] ? COMBO[q.st].reduce((a, k) => a + (x[k] || 0), 0) : x[q.st];
    if (v == null) return fin ? { c: "miss", t: "Didn’t play" } : null;
    const lbl = (HQG_LBL[q.st] || q.st).replace(/\b(goal|assist|point|shot|three)s\b/g, (m, w) => v === 1 ? w : m);
    if (q.u) return v >= q.k ? { c: "miss", t: v + " " + lbl } : fin ? { c: "hit", t: v + " " + lbl } : { c: "live", t: v + " " + lbl + " · under " + (q.k - 0.5) };
    if (v >= q.k) return { c: "hit", t: v + " " + lbl };
    return fin ? { c: "miss", t: v + " " + lbl } : { c: "live", t: v + " " + lbl + " · " + (q.k - v) + " to go" };
  }
  if (!g.sc || g.sc[0] == null) return null;
  const h = +g.sc[0], a = +g.sc[1], lb = q.lbl || "", mine = t => t === q.h ? h - a : a - h;
  let ok = null, m;
  if ((m = /^(.+) to win$/.exec(lb))) ok = mine(m[1]) > 0;
  else if (lb === "Draw") ok = h === a;
  else if ((m = /^(Over|Under) ([0-9.]+)/.exec(lb))) ok = m[1] === "Over" ? h + a > +m[2] : h + a < +m[2];
  else if ((m = /^(.+) ([+-][0-9.]+)$/.exec(lb))) ok = mine(m[1]) + (+m[2]) > 0;
  else if ((m = /^Both teams to score: (Yes|No)$/.exec(lb))) ok = (h > 0 && a > 0) === (m[1] === "Yes");
  if (ok === null) return null;
  const score = q.a + " " + a + "–" + h + " " + q.h;
  return fin ? { c: ok ? "hit" : "miss", t: score } : { c: "live", t: score + (ok ? " · on track" : " · behind") };
}
// settle the open slips that have started; each is looked at at most once a minute
async function hqgGrade(env, rows, limit) {
  const now = Date.now(), games = {}, todo = rows.filter(p => (p.status === "open" || p.status === "lost") && p.first_at && p.first_at <= now && p.checked_at < now - 60e3).slice(0, limit || 12);
  for (const p of todo) {
    const legs = JSON.parse(p.legs);
    let was = [];
    try { was = JSON.parse(p.res || "[]") || []; } catch (e) {}
    const res = await Promise.all(legs.map(async (l, i) => {
      // a leg that already finished keeps its result, even if the feed later loses the game
      if (was[i] && (was[i].c === "hit" || was[i].c === "miss")) return was[i];
      if (!l.t || l.t > now || !l.q || !l.q.sp) return null;
      const k = l.q.sp + "|" + (l.q.sp === "nfl" ? l.q.wk : l.q.gid);
      if (!(k in games)) games[k] = gameNow(l.q.sp, l.q.gid, l.q.wk).catch(() => null);
      return hqgLeg(l, await games[k]) || was[i] || null;
    }));
    // a slip that already missed is settled, but its other legs keep updating until their games end, so the card shows how each one did
    if (p.status === "lost") {
      p.res = JSON.stringify(res); p.checked_at = now;
      await env.ACCOUNTS.prepare("UPDATE posts SET res = ?, checked_at = ? WHERE id = ?").bind(p.res, now, p.id).run();
      continue;
    }
    const lost = res.some(r => r && r.c === "miss"), won = res.length && res.every(r => r && r.c === "hit");
    // a leg we can't follow, or a game that never reports, can't hold a slip open forever
    const stale = !lost && !won && now > (p.last_at || p.first_at) + 36 * 3600e3;
    const status = lost ? "lost" : won ? "won" : stale ? "void" : "open";
    const units = status === "won" ? (p.odds != null ? hqgDec(p.odds) - 1 : 0) : status === "lost" ? -1 : null;
    p.res = JSON.stringify(res); p.status = status; p.units = units; p.checked_at = now;
    await env.ACCOUNTS.prepare("UPDATE posts SET res = ?, status = ?, units = ?, settled_at = ?, checked_at = ? WHERE id = ?")
      .bind(p.res, status, units, status === "open" ? null : now, now, p.id).run();
  }
}
// every ten minutes (Total HQ's cron): settle any open slip, so leaderboards move even when nobody's looking
async function hqgGradeOpen(env) {
  if (!env.ACCOUNTS) return;
  await hqgSchema(env);
  const now = Date.now();
  const { results } = await env.ACCOUNTS.prepare(
    "SELECT * FROM posts WHERE (status = 'open' AND first_at <= ?) OR (status = 'lost' AND COALESCE(last_at, first_at) > ? AND (res IS NULL OR res LIKE '%null%' OR res LIKE '%\"live\"%')) ORDER BY checked_at LIMIT 40"
  ).bind(now, now - 36 * 3600e3).all();
  await hqgGrade(env, results || [], 40);
}
function hqgCron(app) {
  const run = app.scheduled;
  return { ...app, async scheduled(ev, env, ctx) { if (run) await run.call(app, ev, env, ctx); ctx.waitUntil(hqgGradeOpen(env).catch(() => {})); ctx.waitUntil(hqpSetupCron(env).catch(() => {})); ctx.waitUntil(hqnQueued(env).catch(() => {})); ctx.waitUntil(hqaWelcomeCron(env).catch(() => {})); ctx.waitUntil(hqdCron(env).catch(() => {})); ctx.waitUntil(hqsCron(env).catch(() => {})); ctx.waitUntil(hqaIpCron(env).catch(() => {})); ctx.waitUntil(hqaConfirmCron(env).catch(() => {})); ctx.waitUntil(hqaMailTest(env).catch(() => {})); } };
}

// an account being deleted: out of every group, and the groups it owns go with it
async function hqgForget(env, uid) {
  await hqgSchema(env);
  const DB = env.ACCOUNTS;
  await DB.batch([
    DB.prepare("DELETE FROM tails WHERE user_id = ? OR post_id IN (SELECT id FROM posts WHERE user_id = ? OR group_id IN (SELECT id FROM groups WHERE owner_id = ?))").bind(uid, uid, uid),
    DB.prepare("DELETE FROM posts WHERE user_id = ? OR group_id IN (SELECT id FROM groups WHERE owner_id = ?)").bind(uid, uid),
    DB.prepare("DELETE FROM members WHERE user_id = ? OR group_id IN (SELECT id FROM groups WHERE owner_id = ?)").bind(uid, uid),
    DB.prepare("DELETE FROM groups WHERE owner_id = ?").bind(uid),
  ]);
}

// ---------- data ----------
async function hqgMine(env, uid) {
  const { results } = await env.ACCOUNTS.prepare(
    "SELECT g.id, g.name, g.owner_id, (SELECT COUNT(*) FROM members m2 JOIN users u ON u.id = m2.user_id WHERE m2.group_id = g.id AND NOT EXISTS (SELECT 1 FROM leaving lv WHERE lv.user_id = m2.user_id)) n FROM members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ? ORDER BY m.joined_at"
  ).bind(uid).all();
  return results || [];
}
async function hqgGroup(env, gid, uid) {
  const g = await env.ACCOUNTS.prepare("SELECT * FROM groups WHERE id = ?").bind(gid).first();
  if (!g) return null;
  const { results } = await env.ACCOUNTS.prepare("SELECT m.user_id, COALESCE(u.username, m.name) name, m.joined_at, u.photo_v FROM members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND NOT EXISTS (SELECT 1 FROM leaving lv WHERE lv.user_id = m.user_id) ORDER BY m.joined_at").bind(gid).all();
  g.members = results || [];
  g.me = g.members.find(m => m.user_id === uid) || null;
  g.owner = g.owner_id === uid;
  return g;
}
function hqgBoard(g, posts, week) {
  const rows = {};
  for (const m of g.members) rows[m.user_id] = { name: m.name, uid: m.user_id, w: 0, pts: 0, open: 0, run: 0, fire: false };
  for (const p of posts) {
    const r = rows[p.user_id];
    if (!r || (week && p.week !== week)) continue;
    if (p.status === "won") { r.w++; r.pts += hqgPts(p); }
    else if (p.status === "open") r.open++;
  }
  // on fire: their latest settled slips in this group, newest first, are all hits
  const settled = posts.filter(p => p.status === "won" || p.status === "lost").sort((a, b) => (b.settled_at || 0) - (a.settled_at || 0));
  for (const r of Object.values(rows)) {
    for (const p of settled) { if (p.user_id !== r.uid) continue; if (p.status !== "won") break; r.run++; }
    r.fire = r.run >= HQG_FIRE;
  }
  return Object.values(rows).sort((a, b) => b.pts - a.pts || b.w - a.w || a.name.localeCompare(b.name));
}

// ---------- pages ----------
const HQG_CSS = `<style>
.gtop{display:flex;justify-content:space-between;align-items:center;margin-bottom:18px;font-size:13px;color:var(--mute)}
.gtop a{text-decoration:none}.gtop a:hover{color:var(--paper)}
@media (min-width:1050px){main.wrap:has(.gh){max-width:760px}}
.gh{display:flex;justify-content:space-between;align-items:flex-end;gap:12px}
.gh h1{font-size:clamp(44px,13vw,64px)}
.gsub{color:var(--mute);font-size:14px;margin-top:6px}
.tag{display:inline-block;font-size:11px;letter-spacing:.08em;color:#F5C451;border:1px solid rgba(245,196,81,.45);border-radius:99px;padding:3px 9px;vertical-align:middle}
.tabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;background:var(--lift);border:1px solid var(--rule);border-radius:12px;padding:4px;margin:18px 0 14px}
.tabs a{display:flex;align-items:center;justify-content:center;min-height:40px;border-radius:9px;text-decoration:none;font-weight:600;font-size:13px;letter-spacing:.06em;color:var(--mute)}
.tabs a.on{background:rgba(255,255,255,.08);color:var(--paper)}
.tabs.three{grid-template-columns:1fr 1.35fr 1fr}
.card{border:1px solid var(--rule);background:var(--lift);border-radius:16px;padding:14px;margin-top:12px}
.card.won{border-color:rgba(74,222,128,.35)}.card.lost{border-color:rgba(255,77,61,.3)}
.who{display:flex;align-items:center;gap:10px}
.av img{width:100%;height:100%;object-fit:cover}
.av{overflow:hidden;width:34px;height:34px;border-radius:50%;background:var(--paper);color:#000;font-weight:700;font-size:14px;display:grid;place-items:center;flex:none}
.who .nm{flex:1;min-width:0;font-weight:600;font-size:15px}.who .nm span{color:var(--mute);font-weight:400;font-size:13px}
.px{text-align:right}.px b{display:block;font-family:'Big Shoulders Display',sans-serif;font-size:28px;line-height:1}.px span{color:var(--mute);font-size:12px}
.say{margin-top:10px;font-size:15px;line-height:1.45}
.legs{margin-top:10px;border-top:1px solid var(--rule)}
.leg{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--rule)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--dim);flex:none}
.leg.hit .dot{background:var(--open)}.leg.miss .dot{background:var(--hq)}.leg.live .dot{background:#F5C451}
.leg .lt{flex:1;min-width:0;font-size:14px}.leg .lt span{display:block;color:var(--mute);font-size:12px;margin-top:1px}
.leg .ls{font-size:12px;font-weight:600;color:var(--mute);text-align:right;max-width:44%}
.leg.hit .ls{color:var(--open)}.leg.miss .ls{color:var(--hq)}.leg.live .ls{color:#F5C451}
.foot{display:flex;align-items:center;gap:10px;margin-top:12px}
.foot .ft{flex:1;color:var(--mute);font-size:13px}
.tail{min-height:44px;padding:0 22px;border-radius:12px;border:1px solid var(--hq);background:var(--hq);color:#fff;font:600 14px 'Space Grotesk',sans-serif;letter-spacing:.04em;cursor:pointer}
.tail.done{background:rgba(74,222,128,.12);border-color:rgba(74,222,128,.45);color:var(--open)}
.res{font-weight:700;font-size:13px;letter-spacing:.06em}.res.won{color:var(--open)}.res.lost{color:var(--hq)}.res.void{color:var(--mute)}
.span{display:flex;gap:8px;margin-bottom:10px}
.span a{padding:8px 14px;border-radius:99px;border:1px solid var(--rule);text-decoration:none;font-size:13px;font-weight:600;color:var(--mute)}
.span a.on{border-color:#F5C451;color:#F5C451}
.lb td,.lb th{padding:11px 6px}.lb td:nth-child(2){text-align:left}.lb th:nth-child(2){text-align:left}
.lb .rk{font-family:'Big Shoulders Display',sans-serif;font-size:20px;width:28px}.lb tr.me td{background:rgba(255,255,255,.035)}
.up{color:var(--open)}.down{color:var(--hq)}
.empty{margin-top:16px;padding:18px;border:1px dashed var(--rule);border-radius:14px;color:var(--mute);font-size:14px;line-height:1.55}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;text-decoration:none}
.row b{font-family:'Big Shoulders Display',sans-serif;font-size:26px;line-height:1.05;font-weight:800}
.link{display:flex;gap:8px;margin-top:8px}.link input{flex:1;min-width:0}
.link button{min-height:50px;padding:0 18px;border-radius:12px;border:0;background:var(--hq);color:#fff;font:600 15px 'Space Grotesk',sans-serif;cursor:pointer}
.mem{display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--rule);font-size:15px}
.mem .nm{flex:1}.mem form{margin:0}.mem button{background:none;border:0;color:var(--mute);font:500 13px 'Space Grotesk',sans-serif;cursor:pointer;min-height:36px}
.mem button:hover{color:var(--hq)}
.pick input{position:absolute;opacity:0}.pick span{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border-radius:99px;border:1px solid var(--rule);background:var(--lift);font-size:15px;cursor:pointer}
.pick input:checked+span{border-color:#F5C451;color:#F5C451;background:rgba(245,196,81,.08)}
.pick input:focus-visible+span{outline:2px solid var(--paper);outline-offset:2px}
</style>`;
function hqgShell(title, body, me) {
  return hqaHtml(hqaPage(title + " · Total HQ", (me ? `<script>window.HQ_LANG=${JSON.stringify(hqaPrefs(me).lang || "")}</script>` : "") + HQA_TZ_JS(me ? hqaPrefs(me).tz : "") + HQG_CSS + body + HQG_LOCAL));
}
function hqgTop(back, label) {
  return `<div class="gtop"><a href="${back}">← ${hqaEsc(label)}</a><a href="/guide#groups">How groups work</a></div>`;
}
function hqgInit(name) { return hqaEsc((String(name || "?").trim()[0] || "?").toUpperCase()); }
// a member's photo if they added one, else the first letter of their name
function hqgAv(m, name) { return m && m.photo_v ? `<img src="/u/${hqaEsc(m.user_id)}.jpg?v=${m.photo_v}" alt="">` : hqgInit(name); }
function hqgDefaultName(me) {
  if (hqpShort(me)) return hqpShort(me).slice(0, 24);
  const s = String(me.email || "").split("@")[0].replace(/[._+-]+/g, " ").replace(/[0-9]+/g, "").trim();
  return s ? s.replace(/\b\w/g, c => c.toUpperCase()).slice(0, 24) : "";
}

function hqgMini(x, me) {
  if (!x) return "";
  const top = x.top.filter(r => r.pts || r.w).length ? x.top : [];
  const rows = top.map((r, i) => `<li${r.uid === me.id ? ' class="me"' : ""}><i>${i + 1}</i><span>${hqaEsc(r.name)}</span><b>${r.pts} pts</b></li>`).join("");
  const p = x.last, wm = p && x.g.members.find(m => m.user_id === p.user_id), legs = p ? JSON.parse(p.legs) : [];
  const st = p ? (p.status === "won" ? `<em class="w">Hit</em>` : p.status === "lost" ? `<em>Missed</em>` : p.status === "open" ? `<em class="o">Open</em>` : "") : "";
  return `<div class="gx"><div class="gxh">This week</div>${rows ? `<ol>${rows}</ol>` : `<p class="gxe">No hits yet this week.</p>`}
${p ? `<div class="gxh">Latest slip</div><p class="gxl"><span>${hqaEsc((wm || {}).name || "Former member")} · ${legs.length}-leg${p.odds != null ? " " + hqgPrice(p.odds) : ""} · ${hqgAgo(p.created_at)}</span>${st}</p>` : `<p class="gxe">No slips posted yet.</p>`}</div>`;
}
function hqgListPage(me, groups, note, error, more) {
  return hqgShell("Groups", `${hqgTop("/", "Total HQ")}
<h1>YOUR <span>GROUPS</span></h1>
<div class="gg"><div><p class="lede">Post a betslip to your crew, tail theirs in one tap, and see who’s up this week. Each group keeps its own leaderboard.</p>
${note ? `<p class="note ok">${hqaEsc(note)}</p>` : ""}${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
${groups.length ? groups.map((g, i) => `<a class="card row gcard" href="/groups/${g.id}"><div class="gm"><b>${hqaEsc(g.name.toUpperCase())}</b><div class="gsub">${g.n} member${g.n === 1 ? "" : "s"}${more && more[i] && more[i].open ? ` · ${more[i].open} open slip${more[i].open === 1 ? "" : "s"}` : ""}</div>${hqgMini(more && more[i], me)}</div>${g.owner_id === me.id ? `<span class="tag">OWNER</span>` : ""}</a>`).join("")
  : `<div class="empty">You’re not in a group yet. Start one and send your friends the invite link, or ask a friend for theirs.</div>`}</div>
<div class="gs"><h2>Start a group</h2>
<form method="post" action="/groups/new">
  <label class="f" for="gname">Group name</label>
  <input id="gname" type="text" name="name" maxlength="30" required>
  <input type="hidden" name="you" value="${hqaEsc(hqgDefaultName(me))}">
  <button class="btn go" type="submit">Start group</button>
</form>
<p class="fine">You’ll own it: only you can invite people, remove members or reset the invite link. Members only ever see the names people choose, never real names or emails.</p></div></div>
<style>.gx{display:none}@media (min-width:1050px){main.wrap:has(.gg){max-width:1040px;padding-top:56px}.gg{display:grid;grid-template-columns:1fr 1fr;column-gap:56px;align-items:start}.gs{border:1px solid var(--rule);border-radius:14px;background:var(--lift);padding:4px 22px 18px;margin-top:6px}.gs h2{margin-top:16px}.gcard{align-items:flex-start;padding:18px 20px}.gcard .gm{flex:1;min-width:0}.gx{display:block;margin-top:14px;padding-top:12px;border-top:1px solid var(--rule)}}.gxh{font-size:11.5px;font-weight:600;line-height:1;color:var(--mute);margin:12px 0 6px}.gxh:first-child{margin-top:0}.gx ol{list-style:none;margin:0;padding:0}.gx li{display:grid;grid-template-columns:22px 1fr auto;gap:8px;font-size:14px;padding:4px 0;color:var(--paper)}.gx li i{font-style:normal;color:var(--mute)}.gx li b{font:600 14px/1.3 inherit;font-family:inherit;font-size:14px;letter-spacing:0}.gx li.me span{font-weight:700}.gxl{display:flex;justify-content:space-between;gap:10px;margin:0;font-size:14px;color:var(--paper)}.gxl em{font-style:normal;font-weight:700;font-size:12px;color:var(--mute)}.gxl em.w{color:#4ADE80}.gxl em.o{color:var(--paper)}.gxe{margin:0;font-size:13.5px;color:var(--mute)}</style>`, me);
}

function hqgLegs(legs, res) {
  return `<div class="legs">${legs.map((l, i) => {
    const r = res && res[i], c = r ? r.c : "";
    const right = r ? hqaEsc(r.t) : l.t && l.t <= Date.now() ? "Started" : l.t ? hqgWhen(l.t) : "";
    return `<div class="leg ${c}"><div class="dot"></div><div class="lt">${hqaEsc(l.l)}<span>${hqaEsc([l.s, l.g].filter(Boolean).join(" · "))}</span></div><div class="ls">${right}</div></div>`;
  }).join("")}</div>`;
}
function hqgCard(g, p, me) {
  const legs = JSON.parse(p.legs), res = p.res ? JSON.parse(p.res) : null, wm = g.members.find(m => m.user_id === p.user_id), who = (wm || {}).name || "Former member";
  const canTail = p.status === "open" && legs.some(l => !l.t || l.t > Date.now());
  const n = p.tails || 0, mine = !!p.tailed, own = p.user_id === me.id;
  if (p.removed) return `<div class="card void"><div class="who"><div class="av">${hqgAv(wm, who)}</div><div class="nm">${hqaEsc(who)} <span>· ${hqgAgo(p.created_at)}</span><div class="gsub" style="margin:0;font-size:12.5px">Removed by the group’s owner</div></div></div></div>`;
  const down = own && p.status === "open" && !legs.some(l => l.t && l.t <= Date.now());
  const result = p.status === "won" ? `<span class="res won">HIT · +${hqgPts(p)} PTS</span>` : p.status === "lost" ? `<span class="res void">MISSED</span>`
    : p.status === "void" ? `<span class="res void">NO RESULT</span>` : "";
  const ft = (n ? n + " tailed" : own ? "Your slip" : "Be the first to tail") + (mine ? " · you’re in" : "");
  const act = result || (canTail && !own ? `<form method="post" action="/groups/${g.id}/tail/${p.id}"><button class="tail${mine ? " done" : ""}" type="submit">${mine ? "Tail again" : "Tail"}</button></form>` : canTail ? "" : `<span class="res void">STARTED</span>`);
  return `<div class="card ${p.status}"><div class="who"><div class="av">${hqgAv(wm, who)}</div><div class="nm">${hqaEsc(who)} <span>· ${hqgAgo(p.created_at)}</span><div class="gsub" style="margin:0;font-size:12.5px">${legs.length}-leg parlay${p.bk ? " · " + hqaEsc(HQG_BOOK[p.bk] || p.bk) : ""}</div></div>
<div class="px"><b>${p.odds != null ? hqgPrice(p.odds) : "—"}</b></div></div>
${p.note ? `<div class="say">“${hqaEsc(p.note)}”</div>` : ""}${hqgLegs(legs, res)}
<div class="foot"><div class="ft">${ft}</div>${act}</div>
${down ? `<form method="post" action="/groups/${g.id}/unpost/${p.id}" style="margin-top:6px"><button class="btn quiet" type="submit" style="margin:0;min-height:34px">Take it down</button></form>`
  : g.owner ? `<form method="post" action="/groups/${g.id}/remove/${p.id}" style="margin-top:6px" onsubmit="return confirm('Remove this post from the feed? It stays on the leaderboard.')"><button class="btn quiet" type="submit" style="margin:0;min-height:34px">Remove post</button></form>` : ""}</div>`;
}
function hqgGroupPage(g, posts, me, tab, span, note, error) {
  const week = hqgWeek(Date.now());
  const head = `${hqgTop("/groups", "Groups")}
<div class="gh"><div><h1>${hqaEsc(g.name.toUpperCase())}</h1><div class="gsub">${g.members.length} member${g.members.length === 1 ? "" : "s"} · owned by ${hqaEsc((g.members.find(m => m.user_id === g.owner_id) || {}).name || "a former member")}</div></div>${g.owner ? `<span class="tag">OWNER</span>` : ""}</div>
${note ? `<p class="note ok">${hqaEsc(note)}</p>` : ""}${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<nav class="tabs${g.owner ? " three" : ""}" aria-label="Group"><a href="/groups/${g.id}" class="${tab === "feed" ? "on" : ""}">FEED</a><a href="/groups/${g.id}?tab=board" class="${tab === "board" ? "on" : ""}">LEADERBOARD</a>${g.owner ? `<a href="/groups/${g.id}?tab=manage" class="${tab === "manage" ? "on" : ""}">MANAGE</a>` : ""}</nav>`;
  let body;
  if (tab === "manage") body = "";
  else if (tab === "board") {
    const rows = hqgBoard(g, posts, span === "all" ? null : week);
    const monday = new Date(week + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    body = `<div class="span"><a href="/groups/${g.id}?tab=board" class="${span !== "all" ? "on" : ""}">This week</a><a href="/groups/${g.id}?tab=board&span=all" class="${span === "all" ? "on" : ""}">All time</a></div>
<div class="gsub" style="margin-bottom:6px">${span === "all" ? "Every slip posted in this group" : "Week of " + monday + " · starts fresh every Monday"}</div>
<table class="lb"><thead><tr><th>#</th><th>Member</th><th>Hits</th><th>Points</th></tr></thead><tbody>
${rows.map((r, i) => `<tr class="${r.uid === me.id ? "me" : ""}"><td class="rk"${i === 0 && r.pts ? ' style="color:#F5C451"' : ""}>${i + 1}</td><td>${hqaEsc(r.name)}${r.fire ? ` <span title="${r.run} hits in a row" aria-label="${r.run} hits in a row">🔥</span>` : ""}${r.uid === g.owner_id ? ` <span class="tag" style="font-size:9.5px;padding:2px 6px">OWNER</span>` : ""}${r.open ? `<div class="gsub" style="margin:0;font-size:12px">${r.open} open</div>` : ""}</td><td>${r.w}</td><td class="${r.pts ? "up" : ""}">${r.pts}</td></tr>`).join("")}
</tbody></table>
<p class="fine">Only slips posted in ${hqaEsc(g.name)} count. A hit scores 10 points for every 1x it pays at the price when it was posted, so a +120 hit is 12 points and a +600 hit is 60. Misses don’t cost anything. 🔥 means ${HQG_FIRE} or more hits in a row. Slips settle when every leg is final.</p>`;
  } else {
    body = posts.length ? posts.slice(0, HQG_FEED).map(p => hqgCard(g, p, me)).join("")
      : `<div class="empty">No slips yet. Build a parlay on any board, open your betslip and tap <b>Post to group</b>.${g.owner ? ` Invite friends from <a href="/groups/${g.id}?tab=manage">Manage</a>.` : ""}</div>`;
  }
  const admin = g.owner ? (tab !== "manage" ? "" : `<h2 style="margin-top:6px">Group name</h2>
<form method="post" action="/groups/${g.id}/rename" class="link"><input type="text" name="name" maxlength="30" required value="${hqaEsc(g.name)}" aria-label="Group name"><button type="submit">Save</button></form>
<h2>Invite friends</h2>
<p class="lede" style="margin:0">Anyone with this link can join after signing in. Reset it to stop an old link working.</p>
<div class="link"><input type="text" id="inv" value="${hqaEsc("https://" + "__HOST__" + "/join/" + g.invite)}" readonly aria-label="Invite link"><button type="button" id="copy">Copy</button></div>
<form method="post" action="/groups/${g.id}/reset"><button class="btn quiet" type="submit">Reset invite link</button></form>
<h2>Members</h2>${g.members.map(m => `<div class="mem"><div class="av" style="width:28px;height:28px;font-size:12px">${hqgAv(m, m.name)}</div><div class="nm">${hqaEsc(m.name)}${m.user_id === me.id ? " (you)" : ""}</div>${m.user_id === me.id ? "" : `<form method="post" action="/groups/${g.id}/remove"><input type="hidden" name="uid" value="${hqaEsc(m.user_id)}"><button type="submit">Remove</button></form>`}</div>`).join("")}
<h2>Delete group</h2><form method="post" action="/groups/${g.id}/delete"><label class="check"><input type="checkbox" name="sure" value="yes" required><span>Yes, delete ${hqaEsc(g.name)} and its leaderboard</span></label><button class="btn quiet" type="submit" style="color:var(--hq)">Delete group</button></form>
<script>(function(){var b=document.getElementById("copy"),i=document.getElementById("inv");b.onclick=function(){var done=function(){b.textContent="Copied";setTimeout(function(){b.textContent="Copy"},1600)};
if(navigator.share){navigator.share({title:"Join ${hqaEsc(g.name).replace(/"/g, "")} on Total HQ",url:i.value}).catch(function(){});return;}
try{navigator.clipboard.writeText(i.value).then(done,function(){i.select()})}catch(e){i.select()}}})();</script>`)
    : tab !== "feed" ? "" : `<form method="post" action="/groups/${g.id}/leave" style="margin-top:18px"><button class="btn quiet" type="submit" style="color:var(--hq)">Leave group</button></form>`;
  return hqgShell(g.name, head + body + admin, me);
}
function hqgPostPage(me, groups, slip, sid, pick, error) {
  const legs = slip.legs.filter(l => !l.t || l.t > Date.now()), o = hqgOdds(legs, slip.bk);
  return hqgShell("Post to a group", `${hqgTop("/groups", "Groups")}
<h1>POST <span>SLIP</span></h1>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<div class="card"><div class="who"><div class="nm">${legs.length}-leg parlay${o.bk ? `<div class="gsub" style="margin:0;font-size:12.5px">${hqaEsc(HQG_BOOK[o.bk] || o.bk)}</div>` : ""}</div><div class="px"><b>${o.odds != null ? hqgPrice(o.odds) : "—"}</b></div></div>${hqgLegs(legs, null)}</div>
${!legs.length ? `<p class="note">Every leg in this slip has started, so there’s nothing left to post.</p>` : !groups.length ? `<div class="empty">You’re not in a group yet. <a href="/groups">Start one</a>, then come back to this slip from your betslip.</div>` : `
<form method="post" action="/groups/post"><input type="hidden" name="s" value="${hqaEsc(sid)}">
  <label class="f" style="margin-top:18px">Post to</label>
  <div class="chips">${groups.map((g, i) => `<label class="pick"><input type="radio" name="g" value="${g.id}"${(pick ? pick === g.id : i === 0) ? " checked" : ""} required><span>${hqaEsc(g.name)}</span></label>`).join("")}</div>
  <label class="f" for="note" style="margin-top:14px">Add a note <span style="color:var(--dim)">(optional)</span></label>
  <input id="note" type="text" name="note" maxlength="140">
  <button class="btn go" type="submit">Post slip</button>
</form>`}
<p class="fine">Members see your legs and the price, and can tail it into their own betslip. It counts on the group’s leaderboard once every leg settles.</p>`, me);
}
function hqgJoinPage(me, g, n, error) {
  return hqgShell("Join " + g.name, `${hqgTop("/groups", "Groups")}
<h1>JOIN <span>${hqaEsc(g.name.toUpperCase())}</span></h1>
<p class="lede">${n} member${n === 1 ? "" : "s"}. Post betslips, tail your friends’ and see who’s up this week.</p>
${error ? `<p class="note" role="alert">${hqaEsc(error)}</p>` : ""}
<form method="post" action="/join/${hqaEsc(g.invite)}">
  <input type="hidden" name="you" value="${hqaEsc(hqgDefaultName(me))}">
  <button class="btn go" type="submit">Join group</button>
</form>
<p class="fine">Members see your username${me.username ? " (" + hqaEsc(me.username) + ")" : ""} and photo, never your real name or email.</p>`, me);
}

// what a signed-out visitor (and a link preview) sees for an invite link: the group, who invited them, and the way in.
// Only the owner's username shows, the same name the group already sees; never a real name or an email.
function hqgInvitePage(g, owner, n, url) {
  const next = encodeURIComponent(url.pathname), who = owner ? owner : "A friend";
  const title = who + " invited you to " + g.name, desc = "Join " + g.name + " on Total HQ. Post slips, tail your crew and climb the weekly leaderboard.";
  // the picture's address changes with the names on it, so an old preview never sticks around
  const e = hqaEsc, img = url.origin + "/og-invite/" + g.invite + ".png?v=" + [...(who + "|" + g.name)].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7).toString(36);
  const head = `<meta name="description" content="${e(desc)}"><meta property="og:type" content="website"><meta property="og:site_name" content="Total HQ">
<meta property="og:title" content="${e(title)}"><meta property="og:description" content="${e(desc)}"><meta property="og:url" content="${e(url.origin + url.pathname)}">
<meta property="og:image" content="${img}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${e(title)}"><meta name="twitter:description" content="${e(desc)}"><meta name="twitter:image" content="${img}">`;
  return hqaHtml(hqaPage(title, HQG_CSS + `${hqgTop("/", "Total HQ")}
<h1>JOIN <span>${e(g.name.toUpperCase())}</span></h1>
<p class="lede">${e(who)} invited you to their group on Total HQ.</p>
<p class="lede" style="margin-top:6px">${n} member${n === 1 ? "" : "s"}. Post betslips, tail your friends’ and see who’s up this week.</p>
<a class="btn go" href="/signup?next=${next}">Create an account</a>
<a class="btn" href="/login?next=${next}" style="margin-top:10px">I already have an account</a>
<p class="fine">Your real name and email stay private. Members only see your username and photo.</p>`, false, head));
}
// ---------- the invite card picture ----------
// A 1200x630 PNG with "YBT invited you to" and the group's name printed on it, so a texted invite shows both.
// The background and letters ship with the worker (OG_INV); this just stamps the text and packs the PNG.
const hqgB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function hqgPipe(bytes, T) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new T("deflate"))).arrayBuffer()); }
let HQG_OGI = null, HQG_CRC = null;
async function hqgOgi() {
  if (HQG_OGI) return HQG_OGI;
  const f = {};
  for (const k in OG_INV.f) f[k] = { g: OG_INV.f[k].g, d: await hqgPipe(hqgB64(OG_INV.f[k].d), DecompressionStream) };
  return HQG_OGI = { bg: await hqgPipe(hqgB64(OG_INV.bg), DecompressionStream), pal: hqgB64(OG_INV.pal), f };
}
function hqgTextW(font, s) { let w = 0; for (const ch of s) w += font.g[ch] ? font.g[ch][0] : 0; return w; }
function hqgStamp(px, font, s, x, base, ramp) {
  for (const ch of s) {
    const gl = font.g[ch]; if (!gl) continue;
    const [adv, xo, yo, w, h, off] = gl, x0 = Math.round(x) + xo;
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
      const a = font.d[off + yy * w + xx];
      if (a) px[(base + yo + yy) * OG_INV.w + x0 + xx] = ramp + a - 1;
    }
    x += adv;
  }
}
function hqgCrc(buf) {
  if (!HQG_CRC) { HQG_CRC = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; HQG_CRC[n] = c >>> 0; } }
  let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = HQG_CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function hqgChunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length); for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8); dv.setUint32(8 + data.length, hqgCrc(out.subarray(4, 8 + data.length)));
  return out;
}
async function hqgInviteImage(groupName, who) {
  const o = await hqgOgi(), W = OG_INV.w, H = OG_INV.h, px = o.bg.slice(), maxW = 620, f = o.f;
  // only letters the card's fonts have; anything else (emoji, accents) is left out
  const keep = (s, font) => [...s].filter(ch => font.g[ch]).join("").replace(/\s+/g, " ").trim();
  let line = keep((who || "A friend") + " invited you to", f.s38);
  if (hqgTextW(f.s38, line) > maxW) line = "You're invited to";
    // TOTAL HQ sits level with the top of the leaderboard card (it's in the background); the group's name
  // sits on the card's last row, with who invited you just above it, whatever size the name ends up
  let name = keep(String(groupName || "").toUpperCase(), f.b120) || "THE GROUP", big = f.b70, cap = 57;
  // the name grows until it fills the space beside the card, up to a height that still leaves room for the rest
  for (const [k, c] of [["b200", 160], ["b160", 128], ["b120", 96], ["b92", 74], ["b70", 57]]) if (hqgTextW(f[k], name) <= maxW) { big = f[k]; cap = c; break; }
  const cut = s => { if (hqgTextW(big, s) <= maxW) return s; while (s.length > 1 && hqgTextW(big, s + "...") > maxW) s = s.slice(0, -1); return s.trim() + "..."; };
  let lines = [name];
  if (hqgTextW(big, name) > maxW) {
    // too long for one line: break it over two, at the last word that still fits
    const words = name.split(" "); let a = "";
    while (words.length && hqgTextW(big, (a + " " + words[0]).trim()) <= maxW) a = (a + " " + words.shift()).trim();
    lines = a && words.length ? [a, cut(words.join(" "))] : [cut(name)];
  }
  // TOTAL HQ, who invited you and the group's name at fixed spacing, the block centred on the leaderboard card
  // (the link preview's own text already says what groups are for, so the image doesn't repeat it)
  const g = Math.max(24, Math.round(cap * .22)), h = 83 + 38 + 27 + g + cap + (lines.length - 1) * 78, logo = Math.round(361 - h / 2) + 83, inv = logo + 38 + 27, first = inv + g + cap;
  const tw = hqgTextW(f.l84, "TOTAL") + hqgTextW(f.l84, " ") * .6;
  hqgStamp(px, f.l84, "TOTAL", 59, logo, 200);
  hqgStamp(px, f.l84, "HQ", 59 + tw, logo, 215);
  hqgStamp(px, f.s38, line, 62, inv, 185);
  lines.forEach((s, i) => hqgStamp(px, big, s, 58, first + i * 78, 200));
  const raw = new Uint8Array(H * (W + 1));
  for (let y = 0; y < H; y++) raw.set(px.subarray(y * W, y * W + W), y * (W + 1) + 1);
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W); dv.setUint32(4, H); ihdr[8] = 8; ihdr[9] = 3;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), hqgChunk("IHDR", ihdr), hqgChunk("PLTE", o.pal), hqgChunk("IDAT", await hqgPipe(raw, CompressionStream)), hqgChunk("IEND", new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0;
  for (const p of parts) { png.set(p, at); at += p.length; }
  return png;
}
async function hqgInviteImageRoute(env, code) {
  await hqgSchema(env);
  const g = await env.ACCOUNTS.prepare("SELECT * FROM groups WHERE invite = ?").bind(code).first();
  if (!g) return new Response("Not found", { status: 404 });
  const own = await env.ACCOUNTS.prepare("SELECT COALESCE(u.username, m.name) name FROM members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND m.user_id = ?").bind(g.id, g.owner_id).first();
  return new Response(await hqgInviteImage(g.name, own && own.name), { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=3600" } });
}

// ---------- routes ----------
async function hqgForm(request) { try { return await request.formData(); } catch (e) { return new FormData(); } }
async function hqgPosts(env, gid, uid) {
  const { results } = await env.ACCOUNTS.prepare(
    "SELECT p.*, (SELECT COUNT(*) FROM tails t WHERE t.post_id = p.id) tails, (SELECT 1 FROM tails t WHERE t.post_id = p.id AND t.user_id = ?) tailed FROM posts p WHERE p.group_id = ? ORDER BY p.created_at DESC LIMIT 500"
  ).bind(uid, gid).all();
  return results || [];
}
async function hqgRoute(request, env, url) {
  const path = url.pathname, post = request.method === "POST";
  const me = await hqaSession(request, env);
  // an invite link opened by someone signed out (or by a link-preview bot): show who's inviting them instead of a bare sign-in page
  const jo = !me && /^\/join\/([A-Z0-9]{10})$/.exec(path);
  if (jo && !post) {
    await hqgSchema(env);
    const g = await env.ACCOUNTS.prepare("SELECT * FROM groups WHERE invite = ?").bind(jo[1]).first();
    if (g) {
      const own = await env.ACCOUNTS.prepare("SELECT COALESCE(u.username, m.name) name FROM members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND m.user_id = ?").bind(g.id, g.owner_id).first();
      const cnt = await env.ACCOUNTS.prepare("SELECT COUNT(*) n FROM members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND NOT EXISTS (SELECT 1 FROM leaving lv WHERE lv.user_id = m.user_id)").bind(g.id).first();
      return hqgInvitePage(g, own && own.name, cnt.n, url);
    }
  }
  if (!me) return hqaRedirect("/login?next=" + encodeURIComponent(path + url.search));
  await hqgSchema(env);
  const DB = env.ACCOUNTS, now = Date.now();
  const back = (to, msg, bad) => hqaRedirect(to + (to.includes("?") ? "&" : "?") + (bad ? "e=" : "m=") + encodeURIComponent(msg));
  const note = url.searchParams.get("m"), error = url.searchParams.get("e");

  if (path === "/groups") {
    // desktop cards show this week's top three and the latest slip; phones hide them
    const mine = await hqgMine(env, me.id), wk = hqgWeek(now);
    const more = await Promise.all(mine.slice(0, 12).map(async x => {
      const g = await hqgGroup(env, x.id, me.id), posts = g ? await hqgPosts(env, x.id, me.id) : [];
      return g ? { g, top: hqgBoard(g, posts, wk).slice(0, 3), last: posts.find(p => !p.removed) || null, open: posts.filter(p => p.status === "open").length } : null;
    }));
    return hqgListPage(me, mine, note, error, more);
  }

  if (path === "/groups/new" && post) {
    const f = await hqgForm(request), name = hqgName(f.get("name"), 30), you = hqgName(f.get("you"), 24);
    if (!name || !you) return back("/groups", "Give the group a name, and yourself one.", true);
    if (hqpBad(name) || hqpBad(you)) return back("/groups", "That name isn't allowed. Pick another.", true);
    const own = await DB.prepare("SELECT COUNT(*) n FROM groups WHERE owner_id = ?").bind(me.id).first();
    if (own && own.n >= HQG_MAX_GROUPS) return back("/groups", "You can own up to " + HQG_MAX_GROUPS + " groups.", true);
    const id = hqgId(8);
    await DB.batch([
      DB.prepare("INSERT INTO groups (id, name, owner_id, invite, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, name, me.id, hqgId(10), now),
      DB.prepare("INSERT INTO members (group_id, user_id, name, joined_at) VALUES (?, ?, ?, ?)").bind(id, me.id, you, now),
    ]);
    return back("/groups/" + id + "?tab=manage", "Group started. Copy the invite link below and send it to your friends.");
  }

  if (path === "/groups/post") {
    const sid = post ? String((await request.clone().formData()).get("s") || "") : url.searchParams.get("s") || "";
    const raw = /^[A-Za-z0-9]{7}$/.test(sid) && env.SLIPS ? await env.SLIPS.get(sid) : null;
    if (!raw) return back("/groups", "That betslip has expired. Open your betslip and tap Post to group again.", true);
    const slip = JSON.parse(raw), mine = await hqgMine(env, me.id);
    if (!post) return hqgPostPage(me, mine, slip, sid, url.searchParams.get("g"));
    const f = await hqgForm(request), gid = String(f.get("g") || "");
    if (!mine.some(g => g.id === gid)) return hqgPostPage(me, mine, slip, sid, null, "Pick one of your groups.");
    const legs = slip.legs.filter(l => !l.t || l.t > now);
    if (!legs.length) return hqgPostPage(me, mine, slip, sid, gid, "Every leg has started, so there’s nothing left to post.");
    const o = hqgOdds(legs, slip.bk), times = legs.map(l => l.t).filter(Boolean);
    const dup = await DB.prepare("SELECT id FROM posts WHERE group_id = ? AND slip_id = ?").bind(gid, sid).first();
    if (dup) return back("/groups/" + gid, "That slip is already posted here.");
    await DB.prepare("INSERT INTO posts (id, group_id, user_id, slip_id, legs, bk, odds, note, created_at, week, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(hqgId(10), gid, me.id, sid, JSON.stringify(legs), o.bk, o.odds, hqgName(f.get("note"), 140) || null, now, hqgWeek(now),
        times.length ? Math.min(...times) : now, times.length ? Math.max(...times) : now).run();
    return back("/groups/" + gid, "Posted. Your crew can tail it now.");
  }

  const jm = /^\/join\/([A-Z0-9]{10})$/.exec(path);
  if (jm) {
    const g = await DB.prepare("SELECT * FROM groups WHERE invite = ?").bind(jm[1]).first();
    if (!g) return back("/groups", "That invite link doesn’t work anymore. Ask the group’s owner for a new one.", true);
    const isIn = await DB.prepare("SELECT 1 FROM members WHERE group_id = ? AND user_id = ?").bind(g.id, me.id).first();
    if (isIn) return hqaRedirect("/groups/" + g.id);
    const cnt = await DB.prepare("SELECT COUNT(*) n FROM members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND NOT EXISTS (SELECT 1 FROM leaving lv WHERE lv.user_id = m.user_id)").bind(g.id).first();
    if (!post) return hqgJoinPage(me, g, cnt.n);
    if (cnt.n >= HQG_MAX_MEMBERS) return hqgJoinPage(me, g, cnt.n, "This group is full.");
    const you = hqgName((await hqgForm(request)).get("you"), 24);
    if (!you) return hqgJoinPage(me, g, cnt.n, "Pick a name for the group to see.");
    if (hqpBad(you)) return hqgJoinPage(me, g, cnt.n, "That name isn't allowed. Pick another.");
    await DB.prepare("INSERT OR IGNORE INTO members (group_id, user_id, name, joined_at) VALUES (?, ?, ?, ?)").bind(g.id, me.id, you, now).run();
    return back("/groups/" + g.id, "You’re in. Post a slip from any board’s betslip.");
  }

  const gm = /^\/groups\/([A-Z0-9]{8})(?:\/([a-z]+)(?:\/([A-Z0-9]{10}))?)?$/.exec(path);
  if (!gm) return null;
  const g = await hqgGroup(env, gm[1], me.id);
  if (!g || !g.me) return back("/groups", "That group isn’t one of yours.", true);
  const act = gm[2], pid = gm[3], home = "/groups/" + g.id;

  if (!act) {
    const posts = await hqgPosts(env, g.id, me.id);
    await hqgGrade(env, posts, 12);
    const tq = url.searchParams.get("tab"), tab = tq === "board" ? "board" : tq === "manage" && g.owner ? "manage" : "feed";
    return new Response((await hqgGroupPage(g, posts, me, tab, url.searchParams.get("span"), note, error).text()).split("__HOST__").join(url.host),
      { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (!post) return hqaRedirect(home);

  if (act === "tail" && pid) {
    const p = await DB.prepare("SELECT * FROM posts WHERE id = ? AND group_id = ?").bind(pid, g.id).first();
    if (!p) return back(home, "That slip is gone.", true);
    if (p.user_id === me.id) return back(home, "That’s your own slip.", true);
    if (p.removed) return back(home, "That slip was removed by the group’s owner.", true);
    const legs = JSON.parse(p.legs).filter(l => !l.t || l.t > now);
    if (!legs.length) return back(home, "Every leg in that slip has started, so it can’t be tailed now.", true);
    await DB.prepare("INSERT OR IGNORE INTO tails (post_id, user_id, at) VALUES (?, ?, ?)").bind(p.id, me.id, now).run();
    // into the tailer's betslip on the board the legs came from (Total HQ when they mix sports), priced at the poster's book, ready to place
    const site = { nhl: "slapshot-hq", nba: "slam-hq", nfl: "touchdown-hq", soc: "futbol-hq" };
    const sports = [...new Set(legs.map(l => l.q && l.q.sp).filter(Boolean))];
    const host = sports.length === 1 && site[sports[0]] && legs.every(l => l.q && l.q.sp === sports[0]) ? url.host.replace("total-hq", site[sports[0]]) : url.host;
    return hqaRedirect("https://" + host + "/?tail=" + hqgEnc({ u: now, legs, bk: p.bk || null }));
  }
  if (act === "remove" && pid) {
    // the group's owner only; the post keeps its result and points, so the leaderboard doesn't change
    if (!g.owner) return back(home, "Only the group’s owner can remove posts.", true);
    await DB.prepare("UPDATE posts SET removed = ? WHERE id = ? AND group_id = ?").bind(now, pid, g.id).run();
    return back(home, "Post removed.");
  }
  if (act === "unpost" && pid) {
    await DB.batch([
      DB.prepare("DELETE FROM tails WHERE post_id = (SELECT id FROM posts WHERE id = ? AND group_id = ? AND user_id = ? AND status = 'open' AND first_at > ?)").bind(pid, g.id, me.id, now),
      DB.prepare("DELETE FROM posts WHERE id = ? AND group_id = ? AND user_id = ? AND status = 'open' AND first_at > ?").bind(pid, g.id, me.id, now),
    ]);
    return back(home, "Slip taken down.");
  }
  if (act === "name") {
    const you = hqgName((await hqgForm(request)).get("you"), 24);
    if (you && hqpBad(you)) return back(home, "That name isn't allowed. Pick another.", true);
    if (you) await DB.prepare("UPDATE members SET name = ? WHERE group_id = ? AND user_id = ?").bind(you, g.id, me.id).run();
    return back(home, "Name saved.");
  }
  if (act === "leave") {
    if (g.owner) return back(home + "?tab=manage", "You own this group. Delete it instead, under Manage.", true);
    await DB.prepare("DELETE FROM members WHERE group_id = ? AND user_id = ?").bind(g.id, me.id).run();
    return back("/groups", "You left " + g.name + ".");
  }
  if (!g.owner) return back(home, "Only the group’s owner can do that.", true);
  const manage = home + "?tab=manage";
  if (act === "rename") {
    const name = hqgName((await hqgForm(request)).get("name"), 30);
    if (!name) return back(manage, "Give the group a name.", true);
    if (hqpBad(name)) return back(manage, "That name isn't allowed. Pick another.", true);
    await DB.prepare("UPDATE groups SET name = ? WHERE id = ?").bind(name, g.id).run();
    return back(manage, "Group renamed to " + name + ".");
  }
  if (act === "reset") {
    await DB.prepare("UPDATE groups SET invite = ? WHERE id = ?").bind(hqgId(10), g.id).run();
    return back(manage, "New invite link made. The old one no longer works.");
  }
  if (act === "remove") {
    const uid = String((await hqgForm(request)).get("uid") || "");
    if (uid && uid !== me.id) await DB.prepare("DELETE FROM members WHERE group_id = ? AND user_id = ?").bind(g.id, uid).run();
    return back(manage, "Member removed.");
  }
  if (act === "delete") {
    if ((await hqgForm(request)).get("sure") !== "yes") return back(manage, "Tick the box to confirm.", true);
    await DB.batch([
      DB.prepare("DELETE FROM tails WHERE post_id IN (SELECT id FROM posts WHERE group_id = ?)").bind(g.id),
      DB.prepare("DELETE FROM posts WHERE group_id = ?").bind(g.id),
      DB.prepare("DELETE FROM members WHERE group_id = ?").bind(g.id),
      DB.prepare("DELETE FROM groups WHERE id = ?").bind(g.id),
    ]);
    return back("/groups", g.name + " was deleted.");
  }
  return hqaRedirect(home);
}
// ==== /HQ GROUPS ====
