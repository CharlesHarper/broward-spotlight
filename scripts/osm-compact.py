"""Turn osmium's GeoJSON sequence of Broward points of interest into the small file the site matches against listings.
Keeps only named places that carry something useful (phone, website, hours or social links)."""
import json, os, sys, datetime

src, dst = sys.argv[1], sys.argv[2]
out = []
def centre(geom):
    t, c = geom.get("type"), geom.get("coordinates")
    if t == "Point": return c
    pts = []
    def walk(x):
        if isinstance(x, list) and x and isinstance(x[0], (int, float)): pts.append(x)
        elif isinstance(x, list):
            for y in x: walk(y)
    walk(c)
    if not pts: return None
    return [sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)]
with open(src, encoding="utf-8") as f:
    for line in f:
        line = line.strip().lstrip("\x1e")
        if not line: continue
        try: feat = json.loads(line)
        except ValueError: continue
        p = feat.get("properties") or {}
        name = p.get("name")
        if not name: continue
        g = lambda *ks: next((p[k] for k in ks if p.get(k)), None)
        rec = {
            "id": str(feat.get("id") or p.get("@id") or ""),
            "name": name,
            "kind": g("shop", "amenity", "craft", "office", "healthcare", "tourism", "leisure"),
            "phone": g("phone", "contact:phone"),
            "website": g("website", "contact:website", "url"),
            "hours": g("opening_hours"),
            "facebook": g("contact:facebook", "facebook"),
            "instagram": g("contact:instagram", "instagram"),
            "street": " ".join(x for x in [p.get("addr:housenumber"), p.get("addr:street")] if x) or None,
            "zip": (p.get("addr:postcode") or "")[:5] or None,
        }
        if not any(rec[k] for k in ("phone", "website", "hours", "facebook", "instagram")): continue
        c = centre(feat.get("geometry") or {})
        if not c: continue
        rec["lng"], rec["lat"] = round(c[0], 6), round(c[1], 6)
        out.append({k: v for k, v in rec.items() if v})
out.sort(key=lambda r: r["id"])
doc = {"source": "OpenStreetMap contributors, via Geofabrik's Florida extract", "license": "ODbL 1.0 (https://opendatacommons.org/licenses/odbl/)",
       "attribution": "© OpenStreetMap contributors", "generated": datetime.date.today().isoformat(), "count": len(out), "places": out}
os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
with open(dst, "w", encoding="utf-8") as f:
    json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
print(f"{len(out)} Broward places with contact details")
