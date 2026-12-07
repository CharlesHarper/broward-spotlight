"""Turn Florida DBPR's public licensee files into the small file the site matches against its listings: Broward
businesses only, the business's name (never an individual licensee's name), license number, kind, status and dates.
Source: https://www2.myfloridalicense.com (public records extracts).

Standard layout: board, occupation code, licensee name, doing-business-as name, class code, address 1-3, city, state,
zip, county code, license number, primary status, secondary status, original date, effective date, expiration date,
blank, renewal period, alternate license number.
Real estate layout: license code, licensee name, DBA, rank, address 1-3, city, state, zip, county name, license
number, primary status, secondary status, original date, effective date, expiration date, alternate license number.

Two kinds of row are kept:
  * a person's contractor license that names the business it qualifies (construction, electrical): the DBA name is kept;
  * an establishment's own license (salon, barbershop, veterinary premises, real estate company): its name is kept.
Rows for individual people (cosmetologists, barbers, vets, agents) are dropped."""
import csv, json, os, re, sys, datetime, collections

dst = sys.argv[1]
files = sys.argv[2:]
BROWARD = "16"
CITIES = {c.upper() for c in """Coconut Creek|Cooper City|Coral Springs|Dania Beach|Dania|Davie|Deerfield Beach|Fort Lauderdale|Ft Lauderdale|Ft. Lauderdale|
Hallandale Beach|Hallandale|Hillsboro Beach|Hollywood|Lauderdale By The Sea|Lauderdale-By-The-Sea|Lauderdale Lakes|Lauderhill|Lazy Lake|Lighthouse Point|Margate|
Miramar|North Lauderdale|Oakland Park|Parkland|Pembroke Park|Pembroke Pines|Plantation|Pompano Beach|Sea Ranch Lakes|Southwest Ranches|Sunrise|Tamarac|
West Park|Weston|Wilton Manors""".replace("\n", "").split("|")}
# Contractor files: every row is a person; the business is in the DBA column.
BY_DBA = {"construction.csv", "electrical.csv"}
SKIP = {"FRO", "PVDR", "QB"}   # financial officers, course providers, business registrations without their own number
# Establishment licenses (the licensee IS the business), by file. Anything else in these files is a person and is dropped.
ESTABLISHMENTS = {
    "cosmetology.csv": {"CE", "MCS"},     # cosmetology salon, mobile salon
    "barbers.csv": {"BS"},                # barbershop
    "veterinary.csv": {"VE", "VL"},       # veterinary establishment, limited-service permit
}
MONTHS = {m: i + 1 for i, m in enumerate("JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split())}

def date(s):
    s = (s or "").strip()
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})", s)
    if m: return f"{m.group(3)}-{int(m.group(1)):02d}-{int(m.group(2)):02d}"
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m: return m.group(0)
    m = re.match(r"^(\d{1,2})-([A-Za-z]{3})-(\d{2})$", s)          # 31-MAR-28 (real estate file)
    if m and m.group(2).upper() in MONTHS:
        yy = int(m.group(3)); year = 2000 + yy if yy <= (datetime.date.today().year % 100) + 10 else 1900 + yy
        return f"{year}-{MONTHS[m.group(2).upper()]:02d}-{int(m.group(1)):02d}"
    return None

PERSON = re.compile(r"^[A-Z'\-\. ]+, [A-Z'\-\. ]+$")          # "LAST, FIRST M"
BUSINESS_WORD = re.compile(r"\b(LLC|INC|CORP|CO|LTD|PA|PLLC|SALON|SPA|BARBER|NAILS?|STUDIO|BEAUTY|HAIR|CLINIC|HOSPITAL|REALTY|GROUP|COMPANY|SHOP|CENTER|ANIMAL|VETERINARY)\b")
out, seen = [], set()
stats = collections.Counter()
discover = collections.defaultdict(lambda: collections.Counter())
samples = []
for path in files:
    base = os.path.basename(path)
    realestate = base == "realestate.csv"
    with open(path, encoding="latin-1", newline="") as f:
        for i, row in enumerate(csv.reader(f)):
            row = [c.strip() for c in row]
            if len(row) < 17: stats[f"{base} short rows"] += 1; continue
            if realestate:
                _code, person, dba, _rank, _a1, _a2, _a3, city, state, zip_, county, num, st1, st2, orig, eff, exp = row[:17]
                alt = row[17] if len(row) > 17 else ""
                occ = re.sub(r"[^A-Z]", "", alt.upper())[:3] or "RE"        # CQ company, BO branch office, PR partnership
                in_broward = county.upper() == "BROWARD" or (state.upper() == "FL" and city.upper() in CITIES)
            else:
                if len(row) < 18: continue
                _board, occ, person, dba, _cls, _a1, _a2, _a3, city, state, zip_, county, num, st1, st2, orig, eff, exp = row[:18]
                alt = row[20] if len(row) > 20 else ""
                in_broward = county == BROWARD or (state.upper() == "FL" and city.upper() in CITIES)
            if i < 2: samples.append({"file": base, "cols": len(row), "row": [re.sub(r"[A-Za-z]", "x", c) if j in (1 if realestate else 2, 4, 5, 6, 7) else c for j, c in enumerate(row)]})
            if not in_broward: continue
            stats[f"{base} broward rows"] += 1
            # What each occupation code looks like, so establishment codes can be told from people's.
            d = discover[f"{base} {occ}"]
            d["n"] += 1
            d["person-shaped name"] += bool(PERSON.match(person.upper())) and not BUSINESS_WORD.search(person.upper())
            d["business word in name"] += bool(BUSINESS_WORD.search(person.upper()))
            d["has dba"] += bool(dba)
            d[f"status {st1}/{st2}"] += 1
            if occ in SKIP: continue
            if st1 not in ("C", "Current"): stats[f"{base} not current"] += 1; continue
            if base in BY_DBA: name = dba
            elif realestate: name = person if not PERSON.match(person.upper()) or BUSINESS_WORD.search(person.upper()) else ""
            else: name = person if occ in ESTABLISHMENTS.get(base, set()) else ""
            if not name: stats[f"{base} no business name / person"] += 1; continue
            lic = (alt or occ + num).strip()
            if not lic or lic in seen: continue
            seen.add(lic)
            stats[f"kept {base} {occ}"] += 1
            src = {"construction.csv": "c", "electrical.csv": "e", "cosmetology.csv": "s", "barbers.csv": "b", "veterinary.csv": "v", "realestate.csv": "r"}.get(base, "")
            out.append({"lic": lic, "occ": occ, "src": src, "name": name, "city": city.title(), "zip": zip_[:5],
                        "active": st2 not in ("I", "Inactive", "Involuntarily Inactive", "Voluntary Inactive"), "since": date(orig), "exp": date(exp)})

os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
with open(dst, "w", encoding="utf-8") as f:
    json.dump({"generated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M"), "source": "Florida DBPR public licensee files", "count": len(out), "licenses": out},
              f, ensure_ascii=False, separators=(",", ":"))
with open(dst.replace(".json", ".meta.json"), "w", encoding="utf-8") as f:
    json.dump({"generated": datetime.date.today().isoformat(), "kept": len(out), "stats": dict(stats.most_common(200)),
               "codes": {k: dict(v.most_common(8)) for k, v in sorted(discover.items(), key=lambda kv: -kv[1]["n"])[:80]}, "samples": samples}, f, indent=1)
print(f"kept {len(out)} Broward licenses with a business name")
