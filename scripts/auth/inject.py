"""Put the shared sign-in code into each HQ Worker.
usage: python3 scripts/auth/inject.py [site ...]   (default: all six)
Each worker's `export default {` becomes `const HQ_APP = {`; the shared code and the wrapped
export go at the end of the file. Safe to run again: the old block is replaced."""
import pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
HERE = pathlib.Path(__file__).resolve().parent
SITES = {"total": "total-hq", "slam": "slam-hq", "slapshot": "slapshot-hq", "touchdown": "touchdown-hq", "futbol": "futbol-hq", "moonshot": "moonshot-hq"}
START = "// ==== HQ ACCOUNTS"

for site in sys.argv[1:] or list(SITES):
    path = ROOT / "sites" / site / "worker.js"
    src = path.read_text()
    if START in src:
        src = src[:src.index(START)].rstrip() + "\n"
    if "\nexport default {" in src:
        src = src.replace("\nexport default {", "\nconst HQ_APP = {", 1)
    assert "\nconst HQ_APP = {" in src, site
    block = (HERE / "gate.js").read_text() + "\n" + (HERE / "i18n.js").read_text()
    if site == "total":
        block += "\n" + (HERE / "argon2.js").read_text() + "\n" + (HERE / "total.js").read_text() + "\n" + (HERE / "twofa.js").read_text() + "\n" + (HERE / "leaving.js").read_text() + "\n" + (HERE / "email.js").read_text() + "\n" + (HERE / "admin.js").read_text() + "\n" + (HERE / "support.js").read_text() + "\n" + (HERE / "groups.js").read_text() + "\n" + (HERE / "news.js").read_text() + "\n" + (HERE / "profile.js").read_text() + "\n" + (HERE / "live.js").read_text()
    auth = "hqaAuth" if site == "total" else "null"
    app = "hqgCron(HQ_APP)" if site == "total" else "HQ_APP"
    src += "\n" + block + f'\nexport default hqaWrap({app}, "{SITES[site]}", {auth});\n'
    path.write_text(src)
    print(site, "ok")
