// El Patron Tracker: who's most likely to get three today. Reads the HQ boards; no accounts, no extra odds calls.
const RAW = "https://raw.githubusercontent.com/mattgrnr/hq-data/main/";
const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z]+/g, " ").trim();
const at = (rows, line) => { const r = (rows || []).find(x => x[0] === line); return r ? r : null; };
const p3 = p1 => { if (!(p1 > 0 && p1 < 1)) return 0; const l = -Math.log(1 - p1); return 1 - Math.exp(-l) * (1 + l + l * l / 2); };
const imp = a => a == null ? null : a > 0 ? 100 / (a + 100) : -a / (-a + 100);
const am = a => a == null ? "" : a > 0 ? "+" + a : String(a);
const BK = { DK: "DraftKings", FD: "FanDuel", MGM: "BetMGM", CZR: "Caesars", B365: "bet365", CIR: "Circa", FAN: "Fanatics", ESPN: "ESPN BET", TSB: "theScore Bet", BR: "BetRivers", HR: "Hard Rock", KAL: "Kalshi", POLY: "Polymarket", NOV: "Novig", PX: "ProphetX" };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// a chance far above what the books price is a data glitch, not a pick
const sane = r => r && !(r[2] != null && r[1] > 2 * imp(r[2]) + 0.05);
const title = k => k.replace(/\b[a-z]/g, c => c.toUpperCase());

async function board(s) {
  try { const r = await fetch(RAW + s + "/board.json", { cf: { cacheTtl: 600, cacheEverything: true } }); return r.ok ? await r.json() : null; } catch (e) { return null; }
}
function teamsOf(b, key) { const m = {}; for (const p of b.players || []) m[norm(p.name || p.n)] = p[key]; return m; }
function opp(b, team) { const g = (b.games || []).find(g => !g.final && (g.home === team || g.away === team)); return g ? (g.home === team ? "vs " + g.away : "@ " + g.home) : null; }

function hockey(b) {
  if (!b) return [];
  const tm = teamsOf(b, "team"), out = [];
  for (const [k, v] of Object.entries(b.props || {})) {
    const r1 = at(v.G, 1), r2 = at(v.G, 2), r3 = at(v.G, 3), team = tm[k], o = team && opp(b, team);
    if (!sane(r1) || !o) continue;
    let p = r3 ? r3[1] : 0;
    if (!(p > 0) || (r2 && p > r2[1]) || p > r1[1]) p = p3(r1[1]);
    const price = r3 && r3[2] < 100000 ? r3[2] : null;
    out.push({ n: title(k), t: team + " " + o, p, price, bk: price != null ? r3[3] : null });
  }
  return out;
}
function soccer(b) {
  if (!b) return [];
  const pl = {}; for (const p of b.players || []) pl[norm(p.n)] = p;
  const out = [];
  for (const [k, v] of Object.entries(b.props || {})) {
    const r1 = at(v.G, 1), p = pl[k], g = p && (b.games || [])[p.g];
    if (!sane(r1) || !g || g.fin || (p.st && p.st !== "starting")) continue;
    out.push({ n: title(k), t: (p.home ? g.h + " vs " + g.a : g.a + " @ " + g.h), p: p3(r1[1]), price: null });
  }
  return out;
}
function triple(b) {
  if (!b) return [];
  const tm = teamsOf(b, "team"), out = [];
  for (const [k, v] of Object.entries(b.props || {})) {
    const a = at(v.PTS, 10), r = at(v.REB, 10), s = at(v.AST, 10), team = tm[k], o = team && opp(b, team);
    if (![a, r, s].every(sane) || !o) continue;
    out.push({ n: title(k), t: team + " " + o, p: a[1] * r[1] * s[1], price: null });
  }
  return out;
}
function football(b) {
  if (!b) return [];
  const tm = teamsOf(b, "team"), out = [];
  for (const [k, v] of Object.entries(b.props || {})) {
    const r1 = at(v.TD, 1), team = tm[k], o = team && opp(b, team);
    if (!sane(r1) || !o) continue;
    out.push({ n: title(k), t: team + " " + o, p: p3(r1[1]), price: null });
  }
  return out;
}

const pct = p => p >= 0.1 ? Math.round(p * 100) + "%" : p >= 0.01 ? (p * 100).toFixed(1) + "%" : "<1%";
const odds = p => { const a = p >= 0.5 ? -Math.round(100 * p / (1 - p)) : Math.round(100 * (1 - p) / p); return am(a > 100000 ? 100000 : a); };
function section(id, name, what, rows, note, top) {
  rows = rows.filter(r => r.p > 0).sort((a, b) => b.p - a.p).slice(0, top || 10);
  const body = rows.length ? rows.map((r, i) => {
    const e = r.price != null ? r.p - imp(r.price) : null;
    return `<li><i>${i + 1}</i><div class="nm"><b>${esc(r.n)}</b><span>${esc(r.t)}</span></div><div class="pr"><b>${pct(r.p)}</b><span>${r.price != null ? `${am(r.price)} ${esc(BK[r.bk] || r.bk)}${e > 0 ? ` <em>+${(e * 100).toFixed(1)}%</em>` : ""}` : `fair ${odds(r.p)}`}</span></div></li>`;
  }).join("") : `<li class="none">Nobody on the slate right now. Check back when the next games are posted.</li>`;
  return `<section id="${id}"><h2>${name}</h2><p class="what">${what}</p><ol>${body}</ol>${note ? `<p class="fine">${note}</p>` : ""}</section>`;
}

const CSS = `:root{--bg:#0f141b;--card:#171e28;--line:#263040;--ink:#E6EDF3;--mute:#8B97A8;--gold:#F5C451;--red:#FF4D3D;--green:#4ADE80}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 'Space Grotesk',system-ui,sans-serif}
.wrap{max-width:1100px;margin:0 auto;padding:40px 20px 48px}
header{text-align:center;margin-bottom:28px}
header .el{font:800 clamp(64px,16vw,150px)/.85 'Big Shoulders Display',sans-serif;letter-spacing:.01em;color:var(--gold);text-shadow:0 4px 0 #8a6a1c;margin:0}
header .tr{font:800 clamp(24px,5.2vw,44px)/1 'Big Shoulders Display',sans-serif;letter-spacing:.32em;margin:12px auto 0;padding-left:.32em;color:var(--ink);max-width:none;white-space:nowrap}
header .tr span{color:var(--red)}
header p{color:var(--mute);margin:14px auto 0;max-width:520px}
nav{display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-bottom:24px}nav a{color:var(--ink);text-decoration:none;border:1px solid var(--line);border-radius:999px;padding:7px 14px;font-weight:600;font-size:14px}
.grid{display:grid;gap:18px}@media(min-width:900px){.grid{grid-template-columns:1fr 1fr}}
section{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px 18px 12px}
h2{font:800 28px/1 'Big Shoulders Display',sans-serif;margin:0}.what{color:var(--mute);margin:6px 0 10px;font-size:13.5px}
ol{list-style:none;margin:0;padding:0}li{display:grid;grid-template-columns:24px 1fr auto;gap:10px;align-items:center;padding:9px 0;border-top:1px solid var(--line)}
li i{font-style:normal;color:var(--mute);font-weight:700}li:first-child i{color:var(--gold)}.nm b{display:block}.nm span,.pr span{color:var(--mute);font-size:12.5px}
.pr{text-align:right}.pr b{display:block;font-size:16px}.pr em{font-style:normal;color:var(--green);font-weight:700}
li.none{display:block;color:var(--mute)}.fine{color:var(--mute);font-size:12px;margin:8px 0 4px}
footer{color:var(--mute);font-size:12.5px;text-align:center;margin-top:28px;line-height:1.6}footer a{color:var(--mute)}`;

async function page() {
  const [nhl, soc, nba, nfl] = await Promise.all(["nhl", "soccer", "nba", "nfl"].map(board));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>El Patron Tracker</title><meta name="theme-color" content="#0f141b">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@800&family=Space+Grotesk:wght@400;600;700&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body><main class="wrap">
<header><h1 class="el">EL PATRON</h1><p class="tr">HAT TRICK <span>TRACKER</span></p><p>Today's best shots at three of a kind, for one man and his habit.</p></header>
<nav><a href="#hockey">Hockey</a><a href="#soccer">Soccer</a><a href="#triple">Triple-doubles</a><a href="#football">3 TDs</a></nav>
<div class="grid">
${section("hockey", "Hockey hat tricks", "Three goals tonight. Our chance, then the best price we found.", hockey(nhl))}
${section("soccer", "Soccer hat tricks", "Three goals from a starter in today's matches.", soccer(soc), "No book price here yet, so we show the fair odds for our chance.")}
${section("triple", "Triple-doubles", "10+ points, rebounds and assists tonight.", triple(nba), "Fair odds for our chance. Top three only: triple-doubles are rare.", 3)}
${section("football", "Three-touchdown games", "Three or more touchdowns this week.", football(nfl), "Fair odds for our chance.")}
</div>
<footer>Our numbers come from the Total HQ boards. For fun, not betting advice.<br>21+ only. Bet with what you can afford to lose. Gambling problem? Call 1-800-GAMBLER.</footer>
</main></body></html>`;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/") return new Response("Not found", { status: 404 });
    return new Response(await page(), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300", "X-Robots-Tag": "noindex, nofollow" } });
  },
};
