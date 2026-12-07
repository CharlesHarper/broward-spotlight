"""Turn Florida DBPR's public "Retail Alcoholic Beverage Licenses" file into the small file the site matches against its
listings: Broward locations only, the business (DBA) name, never the owner's name, with the license number, series
(what may be sold), status and dates. Source: https://www2.myfloridalicense.com (ABT public records extracts).

Layout (26 columns): board, profession, owner/primary name, series/rank, class modifier, mailing address (6 columns),
mailing county code, business or DBA name, location street, location address 2-3, location city, location state,
location zip, location county code, license number, primary status, secondary status, original issue date,
effective date, expiration date."""
import csv, json, os, re, sys, datetime, collections

dst, path = sys.argv[1], sys.argv[2]
BROWARD = "16"

def date(s):
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})", (s or "").strip())
    return f"{m.group(3)}-{int(m.group(1)):02d}-{int(m.group(2)):02d}" if m else None

COMPANY = re.compile(r"\b(LLC|L\.L\.C|INC|CORP|CO|LTD|LP|LLP|PA|COMPANY|CORPORATION|ASSOCIATION|CLUB|POST|LODGE|RESTAURANT|GROUP|HOLDINGS|ENTERPRISES|PARTNERS)\b\.?")
out, seen = [], set()
stats = collections.Counter()
series = collections.Counter()
cities = collections.Counter()
samples = []
with open(path, encoding="latin-1", newline="") as f:
    for i, row in enumerate(csv.reader(f)):
        row = [c.strip() for c in row]
        if i == 0: stats[f"first row has {len(row)} columns; starts with {row[0][:20]!r}"] += 1
        if len(row) < 26: stats["short rows"] += 1; continue
        if row[0].lower().startswith("board"): continue
        _board, prof, owner, ser, mod = row[:5]
        dba, street, _a2, _a3, city, state, zip_, county, num, st1, st2, orig, _eff, exp = row[12:26]
        if i < 4: samples.append({"cols": len(row), "row": [re.sub(r"[A-Za-z]", "x", c) if j in (2, 5, 6, 7, 12, 13) else c for j, c in enumerate(row)]})
        if county != BROWARD: continue
        stats["broward rows"] += 1
        stats[f"profession {prof}"] += 1
        stats[f"status {st1}/{st2}"] += 1
        series[f"{ser}|{mod}"] += 1
        cities[city.title()] += 1
        # Current licenses only (20 = Current). Escrow, delinquent, revoked and closed ones are left out.
        if st1 not in ("20", "Current", "C"): stats["not current"] += 1; continue
        # The business name people know. An owner name is only used when it is plainly a company, never a person.
        name = dba or (owner if COMPANY.search(owner.upper()) else "")
        if not name: stats["no business name"] += 1; continue
        stats["used owner company name" if not dba else "used dba"] += 1
        if not num or num in seen: continue
        seen.add(num)
        out.append({"lic": num, "series": ser, "mod": mod, "name": name, "street": street.title(), "city": city.title(), "zip": zip_[:5],
                    "active": st2 in ("20", "Active", "A", ""), "since": date(orig), "exp": date(exp)})

os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
with open(dst, "w", encoding="utf-8") as f:
    json.dump({"generated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M"), "source": "Florida DBPR retail alcoholic beverage licenses", "count": len(out), "licenses": out},
              f, ensure_ascii=False, separators=(",", ":"))
with open(dst.replace(".json", ".meta.json"), "w", encoding="utf-8") as f:
    json.dump({"generated": datetime.date.today().isoformat(), "kept": len(out), "stats": dict(stats.most_common(80)), "series": dict(series.most_common(120)),
               "cities": dict(cities.most_common(45)), "samples": samples}, f, indent=1)
print(f"kept {len(out)} current Broward retail alcohol licenses")
if len(out) < 500: sys.exit("too few rows kept: the file layout may have changed, not publishing")
