"""Rebuild the HQA_STR table in scripts/auth/i18n.js from strings.json (English -> [Spanish, Portuguese])."""
import json, pathlib, re
here = pathlib.Path(__file__).parent
d = json.loads((here / "strings.json").read_text())
p = here.parent / "auth" / "i18n.js"
t = p.read_text()
t = re.sub(r"^const HQA_STR = .*;$", lambda m: "const HQA_STR = " + json.dumps(d, ensure_ascii=False) + ";", t, count=1, flags=re.M)
p.write_text(t)
print(len(d), "strings")
