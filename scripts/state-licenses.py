"""Turn Florida DBPR's public licensee files (construction and electrical contractors) into the small file the site
matches against its listings: Broward businesses only, the business's trade name (never the individual licensee's
name), license number, kind, status and dates. Source: https://www2.myfloridalicense.com (public records extracts).
Layout of each row: board, occupation code, licensee name, doing-business-as name, class code, address 1-3, city,
state, zip, county code, license number, primary status, secondary status, original date, effective date,
expiration date, blank, renewal period, alternate license number."""
import csv, json, os, re, sys, datetime, collections

dst = sys.argv[1]
files = sys.argv[2:]
BROWARD = "16"
CITIES = {c.upper() for c in """Coconut Creek|Cooper City|Coral Springs|Dania Beach|Dania|Davie|Deerfield Beach|Fort Lauderdale|Ft Lauderdale|Ft. Lauderdale|
Hallandale Beach|Hallandale|Hillsboro Beach|Hollywood|Lauderdale By The Sea|Lauderdale-By-The-Sea|Lauderdale Lakes|Lauderhill|Lazy Lake|Lighthouse Point|Margate|
Miramar|North Lauderdale|Oakland Park|Parkland|Pembroke Park|Pembroke Pines|Plantation|Pompano Beach|Sea Ranch Lakes|Southwest Ranches|Sunrise|Tamarac|
West Park|Weston|Wilton Manors""".replace("\n", "").split("|")}

def date(s):
    s = (s or "").strip()
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})", s)
    if m: return f"{m.group(3)}-{int(m.group(1)):02d}-{int(m.group(2)):02d}"
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    return m.group(0) if m else None

SKIP = {"FRO", "PVDR", "QB"}   # financial officers, course providers and business registrations without their own number
out, seen = [], set()
stats = collections.Counter()
samples = []
for path in files:
    with open(path, encoding="latin-1", newline="") as f:
        for i, row in enumerate(csv.reader(f)):
            row = [c.strip() for c in row]
            if len(row) < 18: stats["short rows"] += 1; continue
            if i < 3: samples.append({"file": os.path.basename(path), "cols": len(row), "row": [re.sub(r"[A-Za-z]", "x", c) if j in (2, 5, 6, 7) else c for j, c in enumerate(row)]})
            board, occ, person, dba, cls, _a1, _a2, _a3, city, state, zip_, county, num, st1, st2, orig, eff, exp = row[:18]
            if county != BROWARD and not (state.upper() == "FL" and city.upper() in CITIES): continue
            stats["broward rows"] += 1
            if occ in SKIP: continue
            if st1 != "C": stats["not current"] += 1; continue
            # A "QB" row is the business itself (its name is in the licensee column); every other row is a person, whose
            # name is never kept: only the business name they qualify.
            name = person if occ == "QB" else dba
            if not name: stats["no business name"] += 1; continue
            lic = (row[20] if len(row) > 20 and row[20] else occ + num).strip()
            if not lic or lic in seen: continue
            seen.add(lic)
            stats[f"kept {occ}"] += 1
            out.append({"lic": lic, "occ": occ, "name": name, "city": city.title(), "zip": zip_[:5],
                        "active": st2 != "I", "since": date(orig), "exp": date(exp)})

os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
with open(dst, "w", encoding="utf-8") as f:
    json.dump({"generated": datetime.date.today().isoformat(), "source": "Florida DBPR public licensee files (construction, electrical)", "count": len(out), "licenses": out},
              f, ensure_ascii=False, separators=(",", ":"))
with open(dst.replace(".json", ".meta.json"), "w", encoding="utf-8") as f:
    json.dump({"generated": datetime.date.today().isoformat(), "kept": len(out), "stats": dict(stats.most_common(120)), "samples": samples}, f, indent=1)
print(f"kept {len(out)} Broward licenses with a business name")
