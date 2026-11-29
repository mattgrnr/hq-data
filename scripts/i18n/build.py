"""Rebuild the HQA_STR table in scripts/auth/i18n.js from strings.json and HQA_PAT from patterns.json (English -> 11 languages)."""
import json, pathlib, re
here = pathlib.Path(__file__).parent
d = json.loads((here / "strings.json").read_text())
p = here.parent / "auth" / "i18n.js"
t = p.read_text()
t = re.sub(r"^const HQA_STR = .*;$", lambda m: "const HQA_STR = " + json.dumps(d, ensure_ascii=False) + ";", t, count=1, flags=re.M)
pat = json.loads((here / "patterns.json").read_text())
# most specific first: the more literal text a pattern has, the earlier it is tried
pat = sorted(pat.items(), key=lambda kv: -len(re.sub(r"\{[#o]?\d\}", "", kv[0])))
t = re.sub(r"^const HQA_PAT = .*;$", lambda m: "const HQA_PAT = " + json.dumps(pat, ensure_ascii=False) + ";", t, count=1, flags=re.M)
p.write_text(t)
print(len(d), "strings,", len(pat), "patterns")
