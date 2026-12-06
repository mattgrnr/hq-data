// ==== HQ LIVE LINES (scripts/auth/live.js, Total HQ only, injected by scripts/auth/inject.py) ====
// /live/<sport>: in-game prices for the games under way, straight from PropLine, shared by every board.
// Each answer is kept 10 minutes and refreshed in the background once it is 25 seconds old, so viewers never wait on PropLine
// and a full house still costs one PropLine call per league per 25 seconds.
// Needs the PROPLINE_KEY secret on the total-hq Worker.
const HQL_SPORTS = {
  nhl: ["hockey_nhl"], nba: ["basketball_nba"], nfl: ["football_nfl"],
  soccer: ["soccer_epl", "soccer_la_liga", "soccer_serie_a", "soccer_bundesliga", "soccer_ligue_1", "soccer_uefa_champions_league",
    "soccer_uefa_europa_league", "soccer_uefa_conference_league", "soccer_mls", "soccer_liga_mx", "soccer_saudi_pro"],
};
const HQL_MARKETS = {
  nhl: "h2h,spreads,totals,player_goals,player_points,player_shots_on_goal",
  nba: "h2h,spreads,totals,player_points,player_rebounds,player_assists,player_threes,player_points_rebounds_assists",
  nfl: "h2h,spreads,totals,player_anytime_td,player_pass_yds,player_rush_yds,player_reception_yds,player_receptions",
  soccer: "h2h,totals,both_teams_to_score,anytime_goal_scorer,player_shots_on_target",
};
const HQL_BOOKS = { draftkings: "DK", fanduel: "FD", betmgm: "MGM", williamhill_us: "CZR", caesars: "CZR", bet365: "B365", circa: "CIR", fanatics: "FAN",
  espnbet: "ESPN", thescorebet: "TSB", betrivers: "BR", hardrock: "HR",
  kalshi: "KAL", polymarket_us: "POLY", polymarket: "POLY", novig: "NOV", prophetx: "PX" };
const HQL_SLIP = { DK: 1, FD: 1, FAN: 1, MGM: 1, HR: 1 };

// a spread is the same line from either side: count it by the home team's number
function hqlPt(r) { return r.m === "spreads" && r.s === "away" ? -r.pt : r.pt; }
// one live event: main lines only, from books still taking bets in-game, rows matched across books by side and player
function hqlPlain(t, keepCase) {
  const x = String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return keepCase ? x : x.toLowerCase();
}
// odd things PropLine sends during live games, kept as examples for PropLine (feedback for Andy): see hqlKeep
const HQL_Q = [];
function hqlOdd(kind, ev, b, m, o, more) {
  if (HQL_Q.length < 300) HQL_Q.push({ kind, sk: ev.sport_key, ev: ev.id, g: ev.away_team + " @ " + ev.home_team, bk: b.key, m: m.key,
    raw: JSON.stringify(Object.assign({ market: { key: m.key, last_update: m.last_update, period: m.period, line_type: m.line_type }, outcome: o }, more || {})).slice(0, 900) });
}
function hqlSlim(ev) {
  const rows = {}, links = {}, us = (ev.bookmakers || []).some(b => b.key === "polymarket_us");
  for (const b of ev.bookmakers || []) {
    const bk = HQL_BOOKS[b.key];
    // Polymarket US is the app US players use and the one with player props; the global feed only fills in when it's missing
    if (!bk || b.pregame_only) continue;
    // the app link where a book sends one (ProphetX), else its game page; Polymarket US sends no link, so the global one fills in
    if (!links[bk] && (b.app_link || b.link)) links[bk] = b.app_link || b.link;
    if (b.key === "polymarket" && us) continue;
    for (const m of b.markets || []) {
      if (m.suspended_at || (m.line_type && m.line_type !== "main") || m.team || !["", null, undefined, "full_game", "ft"].includes(m.period)) continue;
      for (const o of m.outcomes || []) {
        // placeholder prices (+9900/-9900 on a line that's already settled in-game) aren't bets anyone can make; player props also
        // drop -1000 and shorter, the same rule as the pregame unders, while a big live favourite's moneyline stays
        const prop = m.key.startsWith("player") || m.key.includes("scorer");
        if (o.price != null && (o.price >= 5000 || o.price <= -5000)) hqlOdd("placeholder", ev, b, m, o);
        if (o.price === -100) hqlOdd("minus100", ev, b, m, o);
        if (o.price == null || o.price >= 5000 || o.price <= (prop ? -1000 : -5000)) continue;
        let side = ["home", "away", "draw", "over", "under", "yes", "no"].includes(o.side) ? o.side : String(o.name || "").toLowerCase(), desc = o.description || "";
        // a scorer market named by player ("Alex Newhook") at one book and "Yes / Alex Newhook" at another is the same bet
        if ((m.key.startsWith("player") || m.key.includes("scorer")) && !["over", "under", "yes", "no"].includes(side)) { desc = desc || o.name; side = "yes"; }
        // "Jacob Trouba +2000" at FanDuel and "Over 0.5" at Kalshi are the same bet in a goals or points market: one row, so the
        // books compete on one price (only the true scorer markets, anytime goal or TD, stay yes/no)
        let pt = o.point;
        if (prop && !m.key.includes("scorer") && !m.key.includes("anytime") && pt == null && (side === "yes" || side === "no")) { side = side === "yes" ? "over" : "under"; pt = 0.5; }
        // an under at +1000 or longer means the over is all but settled in-game (he's already scored): not a live bet worth showing
        if (prop && (side === "under" || side === "no") && o.price >= 1000) { hqlOdd("settled_still_priced", ev, b, m, o); continue; }
        // the same in reverse for "at least one" bets (anytime scorer, 0.5 lines): an over at -300 or shorter means he's already got it
        if (prop && (side === "yes" || (side === "over" && pt === 0.5)) && o.price <= -300) { hqlOdd("settled_still_priced", ev, b, m, o); continue; }
        // "Jon Martin" at one book and "Jon Martín" at another are the same player: match without accents, show the accented spelling
        const k = [m.key, side, hqlPlain(desc), pt == null ? "" : pt].join("|");
        const r = rows[k] || (rows[k] = { m: m.key, s: side, n: o.name, d: desc, pt, p: {}, x: {} });
        if (desc !== hqlPlain(desc, true) && r.d === hqlPlain(r.d, true)) { r.d = desc; if (r.n === hqlPlain(r.n, true)) r.n = o.name; }
        r.p[bk] = o.price === -100 ? 100 : o.price;      // even money is +100: some markets send it as -100
        let id = bk === "MGM" || bk === "HR" ? o.book_outcome_id : o.outcome_id;
        if (bk === "MGM" && id) { const fx = o.book_fixture_id || b.book_event_id; id = fx ? fx + "-" + String(id).replace(/:/g, "-") : null; }
        if (HQL_SLIP[bk] && id) r.x[bk] = String(id);
      }
    }
  }
  const abbr = u => { const m = /\/([a-z]+)\.png/.exec(u || ""); return m ? m[1].toUpperCase() : null; };
  // one spelling per player across every market and line, the accented one where any book sends it
  const spell = {};
  for (const r of Object.values(rows)) { const k = hqlPlain(r.d); if (!spell[k] || r.d !== hqlPlain(r.d, true)) spell[k] = r.d; }
  for (const r of Object.values(rows)) { const k = hqlPlain(r.d); if (r.d !== spell[k]) { if (r.n === r.d) r.n = spell[k]; r.d = spell[k]; } }
  // books disagree on the live number (o18.5 at one, o19.5 at another): keep, per player and market, the number most books offer
  const all = Object.values(rows), pick = {};
  for (const r of all) {
    if (r.pt == null) continue;
    const g = r.m + "|" + hqlPlain(r.d), n = hqlPt(r), c = pick[g] || (pick[g] = {});
    c[n] = (c[n] || 0) + Object.keys(r.p).length;
  }
  for (const [g, c] of Object.entries(pick)) if (Object.keys(c).length > 1 && HQL_Q.length < 300)
    HQL_Q.push({ kind: "split_line", sk: ev.sport_key, ev: ev.id, g: ev.away_team + " @ " + ev.home_team, bk: "", m: g.split("|")[0],
      raw: JSON.stringify({ player_market: g, lines: Object.values(rows).filter(r => r.pt != null && r.m + "|" + hqlPlain(r.d) === g).map(r => ({ side: r.s, point: r.pt, prices: r.p })) }).slice(0, 900) });
  const best = {};
  for (const [g, c] of Object.entries(pick)) best[g] = +Object.entries(c).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const kept = all.filter(r => r.pt == null || hqlPt(r) === best[r.m + "|" + hqlPlain(r.d)]);
  return { id: ev.id, h: ev.home_team, a: ev.away_team, hk: abbr(ev.home_team_logo_url), ak: abbr(ev.away_team_logo_url),
    t: ev.commence_time, lk: links, rows: kept };
}
async function hqlFeed(env, ctx, sp) {
  const cors = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=20" };
  if (!HQL_SPORTS[sp]) return new Response('{"error":"unknown sport"}', { status: 404, headers: cors });
  if (!env.PROPLINE_KEY) return new Response(JSON.stringify({ off: true, events: [] }), { headers: cors });
  const key = new Request("https://live.total-hq.internal/" + sp), cache = caches.default;
  // serve what we have right away; once it's 25 seconds old, fetch a fresh copy in the background for the next viewer.
  // Only a cold start (nothing cached for 10 minutes) waits on PropLine.
  const hit = await cache.match(key);
  if (hit) {
    const body = await hit.text(), age = Date.now() - (JSON.parse(body).at || 0);
    // older than 3 minutes: still answer right away so the games show, marked stale so the page asks again in a few seconds
    if (age > 180000) {
      if (!hqlBusy(sp)) { HQL_BUSY[sp] = Date.now(); ctx.waitUntil(hqlPull(env, ctx, sp, key).finally(() => { HQL_BUSY[sp] = 0; })); }
      return new Response(JSON.stringify(Object.assign(JSON.parse(body), { stale: 1 })), { headers: cors });
    }
    if (age > 25000 && !hqlBusy(sp)) { HQL_BUSY[sp] = Date.now(); ctx.waitUntil(hqlPull(env, ctx, sp, key).finally(() => { HQL_BUSY[sp] = 0; })); }
    return new Response(body, { headers: cors });
  }
  return new Response(await hqlPull(env, ctx, sp, key), { headers: cors });
}
const HQL_BUSY = {};
// a refresh that has hung for a minute no longer blocks the next one
const hqlBusy = sp => HQL_BUSY[sp] && Date.now() - HQL_BUSY[sp] < 60000;
async function hqlPull(env, ctx, sp, key) {
  const early = HQL_SPORTS[sp].length === 1 ? hqlScoreFeed(env, HQL_SPORTS[sp]) : null;
  const lists = await Promise.all(HQL_SPORTS[sp].map(async k => {
    const q = new URLSearchParams({ apiKey: env.PROPLINE_KEY, markets: HQL_MARKETS[sp], includeLinks: "true", includeBookIds: "true" });
    const r = await fetch("https://api.prop-line.com/v1/sports/" + k + "/odds?" + q, { headers: { "User-Agent": "hq-live" } }).catch(() => null);
    if (!r || !r.ok) return [];
    const d = await r.json().catch(() => null);
    return (Array.isArray(d) ? d : (d && (d.events || d.data)) || []).map(e => ({ e, k }));
  }));
  const events = lists.flat().filter(x => x.e && x.e.live).map(x => Object.assign(hqlSlim(x.e), { lg: x.k })).filter(e => e.rows.length);
  hqlScores(events, await (early || hqlScoreFeed(env, HQL_SPORTS[sp].filter(k => events.some(e => e.lg === k)))));
  // PropLine only fills in the score once a game is final: take the live score and clock from ESPN's scoreboard,
  // then each game's box score, so every player line carries his count so far and a settled bet locks
  const espn = await hqlEspn([...new Set(events.map(e => e.lg))]);
  hqlScores(events.filter(e => !e.sc), espn);
  hqlScorers(events, espn);
  await hqlBox(events, espn);
  hqlSettle(events);
  ctx.waitUntil(hqlKeep(env, sp).catch(() => {}));
  const body = JSON.stringify({ at: Date.now(), events });
  await caches.default.put(key, new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" } }));
  return body;
}
// up to 25 new examples a refresh, one per kind, game, book and market, stopping at 3,000 rows
async function hqlKeep(env, sp) {
  const q = HQL_Q.splice(0);
  if (!env.ACCOUNTS || !q.length) return;
  const db = env.ACCOUNTS;
  if (!hqlKeep.ready) { await db.prepare("CREATE TABLE IF NOT EXISTS pl_odd (k TEXT PRIMARY KEY, at INTEGER, sport TEXT, kind TEXT, ev TEXT, game TEXT, book TEXT, market TEXT, raw TEXT)").run(); hqlKeep.ready = true; }
  const n = await db.prepare("SELECT COUNT(*) n FROM pl_odd").first();
  if (n && n.n >= 3000) return;
  const seen = new Set(), now = Date.now(), batch = [];
  for (const x of q) {
    const k = [x.kind, x.ev, x.bk, x.m].join("|");
    if (seen.has(k)) continue;
    seen.add(k);
    batch.push(db.prepare("INSERT OR IGNORE INTO pl_odd (k, at, sport, kind, ev, game, book, market, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(k, now, x.sk || sp, x.kind, String(x.ev), x.g, x.bk, x.m, x.raw));
    if (batch.length >= 25) break;
  }
  if (batch.length) await db.batch(batch);
}
// the score and period of each game under way, from PropLine's scores feed
async function hqlScoreFeed(env, keys) {
  return (await Promise.all(keys.map(async k => {
    const r = await fetch("https://api.prop-line.com/v1/sports/" + k + "/scores?daysFrom=1&apiKey=" + encodeURIComponent(env.PROPLINE_KEY), { headers: { "User-Agent": "hq-live" } }).catch(() => null);
    const d = r && r.ok ? await r.json().catch(() => null) : null;
    return Array.isArray(d) ? d : (d && (d.events || d.data)) || [];
  }))).flat();
}
const HQL_ESPN = {
  hockey_nhl: "hockey/nhl", basketball_nba: "basketball/nba", football_nfl: "football/nfl",
  soccer_epl: "soccer/eng.1", soccer_la_liga: "soccer/esp.1", soccer_serie_a: "soccer/ita.1", soccer_bundesliga: "soccer/ger.1",
  soccer_ligue_1: "soccer/fra.1", soccer_uefa_champions_league: "soccer/uefa.champions", soccer_uefa_europa_league: "soccer/uefa.europa",
  soccer_uefa_conference_league: "soccer/uefa.europa.conf", soccer_mls: "soccer/usa.1", soccer_liga_mx: "soccer/mex.1", soccer_saudi_pro: "soccer/ksa.1",
};
// games under way on ESPN's scoreboard, in the same shape as PropLine's scores rows
async function hqlEspn(keys) {
  return (await Promise.all(keys.filter(k => HQL_ESPN[k]).map(async k => {
    const r = await fetch("https://site.api.espn.com/apis/site/v2/sports/" + HQL_ESPN[k] + "/scoreboard", { headers: { "User-Agent": "hq-live" } }).catch(() => null);
    const d = r && r.ok ? await r.json().catch(() => null) : null;
    return ((d && d.events) || []).filter(ev => ev.status && ev.status.type && ev.status.type.state === "in").map(ev => {
      const c = (ev.competitions || [])[0] || {}, t = c.competitors || [];
      const home = t.find(x => x.homeAway === "home") || {}, away = t.find(x => x.homeAway === "away") || {};
      // who has scored (own goals credit nobody's scorer bet)
      const scorers = (c.details || []).filter(x => x.scoringPlay && !x.ownGoal).flatMap(x => (x.athletesInvolved || []).slice(0, 1).map(a => a.displayName)).filter(Boolean);
      return { eid: ev.id, lg: k, home_team: (home.team || {}).displayName, away_team: (away.team || {}).displayName,
        home_score: home.score, away_score: away.score, clock: ev.status.type.shortDetail, scorers };
    });
  }))).flat();
}
// same game by id, else by team names (accents and "FC"-style extras ignored, either name inside the other)
function hqlSameTeam(u, v) { u = hqlPlain(u).replace(/\b(fc|cf|sc|afc|club)\b/g, "").trim(); v = hqlPlain(v).replace(/\b(fc|cf|sc|afc|club)\b/g, "").trim(); return !!u && !!v && (u === v || u.includes(v) || v.includes(u)); }
function hqlGame(feed, e) { return feed.find(x => x.id === e.id) || feed.find(x => hqlSameTeam(x.home_team, e.h) && hqlSameTeam(x.away_team, e.a)); }
// one player under two spellings (Julián Domínguez / Julien Domingues): same surname outline, same first initial
function hqlSamePlayer(a, b) {
  const w = s => hqlPlain(s).replace(/[^a-z ]/g, " ").split(/\s+/).filter(x => x && !["al", "el", "jr", "sr"].includes(x));
  const sk = s => s[0] + s.slice(1).replace(/z/g, "s").replace(/[aeiouy]/g, "").replace(/(.)\1+/g, "$1");
  const x = w(a), y = w(b);
  if (!x.length || !y.length) return false;
  if (x.join(" ") === y.join(" ")) return true;
  return sk(x[x.length - 1]) === sk(y[y.length - 1]) && x[0][0] === y[0][0];
}
// a scorer bet on someone who has already scored is settled, even while a book still shows a price for it
function hqlScorers(events, feed) {
  for (const e of events) {
    const x = hqlGame(feed, e), sc = (x && x.scorers) || [];
    if (!sc.length) continue;
    for (const r of e.rows) if ((r.m.includes("scorer") || r.m === "player_anytime_td") && (r.s === "yes" || r.s === "over") && sc.some(n => hqlSamePlayer(n, r.d))) r.z = "hit";
  }
}
// each game's box score from ESPN: per player, his count so far in every market we carry, and whether he is on, on the bench or done
const HQL_ESPN_SUM = k => "https://site.api.espn.com/apis/site/v2/sports/" + HQL_ESPN[k] + "/summary?event=";
async function hqlBox(events, feed) {
  await Promise.all(events.map(async e => {
    const x = hqlGame(feed, e);
    if (!x || !x.eid || !HQL_ESPN[e.lg]) return;
    const r = await fetch(HQL_ESPN_SUM(e.lg) + x.eid, { headers: { "User-Agent": "hq-live" } }).catch(() => null);
    const d = r && r.ok ? await r.json().catch(() => null) : null;
    if (d) e.box = e.lg.startsWith("soccer") ? hqlBoxSoccer(d) : hqlBoxUS(d, e.lg);
  }));
}
function hqlBoxSoccer(d) {
  const out = [];
  for (const team of d.rosters || []) for (const r of team.roster || []) {
    const v = {}; for (const s of r.stats || []) v[s.name] = s.value || 0;
    // not started and not on yet: still on the bench. Off once subbed out or sent off
    const st = r.subbedOut || v.redCards ? "off" : r.starter || r.subbedIn ? "on" : "bench";
    out.push({ n: (r.athlete || {}).displayName || "", st, c: { anytime_goal_scorer: v.totalGoals || 0, player_shots_on_target: v.shotsOnTarget || 0 }, sh: v.totalShots || 0 });
  }
  return out;
}
function hqlBoxUS(d, lg) {
  const by = {};
  for (const team of (d.boxscore && d.boxscore.players) || []) for (const g of team.statistics || []) for (const a of g.athletes || []) {
    if (!a.athlete || !a.stats || !a.stats.length) continue;
    const n = a.athlete.displayName || "", o = by[n] || (by[n] = { n, st: "on", v: {} });
    (g.keys || []).forEach((k, i) => { const v = String(a.stats[i]); o.v[(g.name || "") + "." + k] = parseFloat(v.split(/[-/]/)[0]) || 0; });
    if (a.ejected) o.st = "off";
    else if (a.didNotPlay) o.st = "out";
  }
  const out = [];
  for (const o of Object.values(by)) {
    const v = o.v, g = k => Object.keys(v).filter(x => x.endsWith("." + k)).reduce((s, x) => s + v[x], 0), c = {};
    if (lg === "basketball_nba") {
      c.player_points = g("points"); c.player_rebounds = g("rebounds"); c.player_assists = g("assists");
      c.player_threes = g("threePointFieldGoalsMade-threePointFieldGoalsAttempted"); c.player_points_rebounds_assists = c.player_points + c.player_rebounds + c.player_assists;
    } else if (lg === "hockey_nhl") {
      c.player_goals = g("goals"); c.player_assists = g("assists"); c.player_points = c.player_goals + c.player_assists; c.player_shots_on_goal = g("shotsTotal");
    } else {
      c.player_pass_yds = v["passing.passingYards"] || 0; c.player_rush_yds = v["rushing.rushingYards"] || 0;
      c.player_reception_yds = v["receiving.receivingYards"] || 0; c.player_receptions = v["receiving.receptions"] || 0;
      c.player_anytime_td = g("rushingTouchdowns") + g("receivingTouchdowns") + g("kickReturnTouchdowns") + g("puntReturnTouchdowns");
    }
    out.push({ n: o.n, st: o.st, c });
  }
  return out;
}
// every player line gets his count so far (r.c), and the box score settles it: an over he has cleared locks as "hit",
// the under it beat goes; a player subbed off or out of the game locks as "off"; a soccer player still on the bench stays
// off the sheet until he comes on
function hqlSettle(events) {
  for (const e of events) {
    if (!e.box || !e.box.length) { delete e.box; continue; }
    const plain = {};
    for (const b of e.box) plain[hqlPlain(b.n)] = b;
    const who = n => plain[hqlPlain(n)] || e.box.find(b => hqlSamePlayer(b.n, n));
    e.rows = e.rows.filter(r => {
      if (!r.d || !(r.m.startsWith("player") || r.m.includes("scorer"))) return true;
      const b = who(r.d);
      if (!b) return true;
      if (b.st === "bench") return false;
      const c = b.c[r.m];
      if (c == null) return true;
      r.c = c;
      if (b.sh != null && r.m === "player_shots_on_target") r.c2 = b.sh;
      const line = r.pt == null ? 0.5 : r.pt, over = r.s === "over" || r.s === "yes";
      if (c > line) { if (!over) return false; r.z = "hit"; }
      else if (b.st === "off" || b.st === "out") r.z = "off";
      return true;
    });
    delete e.box;
  }
  // a locked line can't be bet: no prices or slip links on it
  for (const e of events) for (const r of e.rows) if (r.z) { r.p = {}; r.x = {}; }
}
function hqlScores(events, feed) {
  for (const e of events) {
    const x = hqlGame(feed, e);
    if (!x || x.home_score == null || x.home_score === "") continue;
    e.sc = [+x.away_score, +x.home_score];
    const clk = x.period || x.clock || x.display_clock || x.time;
    if (clk) e.clk = String(clk).slice(0, 12);
    // a bet the score has already decided isn't on offer any more: both teams to score once both have, a total once it's passed.
    // The side that won locks; the side that lost goes
    const [a, h] = e.sc, tot = a + h;
    e.rows = e.rows.filter(r => !(r.m === "both_teams_to_score" && a > 0 && h > 0 && r.s === "no") && !(r.m === "totals" && r.pt != null && tot > r.pt && r.s === "under"));
    for (const r of e.rows) if ((r.m === "both_teams_to_score" && a > 0 && h > 0) || (r.m === "totals" && r.pt != null && tot > r.pt)) r.z = "hit";
  }
}
// ==== /HQ LIVE LINES ====
