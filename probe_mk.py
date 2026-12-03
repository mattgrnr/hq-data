import json, collections, probe_odds as o
C = {"basketball_nba": ["player_turnovers", "player_double_double", "player_triple_double", "player_first_basket"],
     "hockey_nhl": ["player_assists", "player_first_goal", "player_goals_3plus", "player_points_3plus", "goalie_saves", "player_blocked_shots", "player_power_play_points"],
     "football_nfl": ["player_1st_td", "player_2plus_td", "player_pass_attempts", "player_pass_completions", "player_pass_interceptions", "player_rush_attempts", "player_longest_reception", "player_kicking_points", "player_tackles_assists"],
     "soccer_epl": ["first_goal_scorer", "2plus_goals", "player_2plus_assists", "player_cards", "player_tackles", "player_passes", "player_fouls"]}
for key, mks in C.items():
    d = o.get(f"sports/{key}/odds", markets=",".join(mks))
    seen = collections.defaultdict(lambda: [set(), set(), 0])
    for ev in d or []:
        for b in ev.get("bookmakers") or []:
            for m in b.get("markets") or []:
                s = seen[m["key"]]; s[0].add(ev.get("id")); s[1].add(b.get("key")); s[2] += len(m.get("outcomes") or [])
    print(key, "events", len(d or []))
    for mk in mks:
        s = seen.get(mk)
        print("  ", mk, "-" if not s else f"games {len(s[0])} books {len(s[1])} ({','.join(sorted(s[1]))[:90]}) outcomes {s[2]}")
