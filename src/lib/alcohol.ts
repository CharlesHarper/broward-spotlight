// Florida alcohol licenses on listings. The state (DBPR, Division of Alcoholic Beverages and Tobacco) publishes every
// retail alcohol license; a GitHub job cuts that down to Broward (public/data/alcohol-licenses.json) and the importer
// matches it to listings by business name and location. A listing then answers "does it serve alcohol, and what kind?"
// from the public record. Only positive matches are shown; a listing without a match says nothing.
import { nameKey } from './vet';

/** k: what the license allows. L/W/B = liquor / beer and wine / beer, sold by the drink; PL/PW/PB = the same, package sales only. */
export interface AlcoholLicense { lic: string; series: string; k: string; active: boolean; since: string | null; exp: string | null }

/** What a license series allows, from the state's own list of license types. Unknown or add-on series return null and are not shown. */
export function alcoholKind(series: string, mod = ''): string | null {
  const s = `${series} ${mod}`.toUpperCase().replace(/\s+/g, ' ').trim();
  const first = s.split(' ')[0];
  if (/^(3M|11CX|GC|CMBP|TXP|STXP|ODP|SODP|TCP|NMSP|TSE|SSL|14BC)$/.test(first)) return null; // extra bars, temporary permits, bottle clubs
  if (/^1APS/.test(first)) return 'PB';
  if (/^2APS/.test(first)) return 'PW';
  if (/^3[A-D]?PS/.test(first)) return 'PL';
  if (/^1COP/.test(first)) return 'B';
  if (/^2COP/.test(first)) return 'W';
  if (/^[4-8]COP/.test(first)) return 'L';
  if (/^13CT/.test(first)) return 'C';                    // caterer: at catered events only
  if (/^(11C|11CS|11AL)$/.test(first)) return 'M';        // lodges and clubs: members and their guests only
  if (/^(SFS|SRX|SR|S|SH|SHQM|SBX|SAL|SCX|SCC|SA|SAX|DEV|EVNT|SPX|HBX|FEX|CEP|RTS|11CG|11PA|12RT)/.test(first)) return 'L';
  return null;
}
const DRINKS: Record<string, string> = { L: 'beer, wine and liquor', W: 'beer and wine', B: 'beer', C: 'beer, wine and liquor', M: 'beer, wine and liquor', PL: 'beer, wine and liquor', PW: 'beer and wine', PB: 'beer' };
export const alcoholDrinks = (k: string) => DRINKS[k] ?? 'alcohol';
export const isPackage = (k: string) => k.startsWith('P');
/** Short label for a listing: "Beer, wine and liquor, by the drink". */
export const alcoholLabel = (k: string) => `${alcoholDrinks(k).replace(/^./, (c) => c.toUpperCase())}${isPackage(k) ? ', package sales' : k === 'C' ? ', at catered events' : k === 'M' ? ', for members and guests' : ', by the drink'}`;
/** One plain sentence on what the license allows. */
export const alcoholAllows = (k: string) => isPackage(k)
  ? `${alcoholDrinks(k)} to be sold in sealed containers to take away (package sales)`
  : k === 'C' ? `${alcoholDrinks(k)} to be served by the drink at events it caters`
  : k === 'M' ? `${alcoholDrinks(k)} to be served by the drink to members and their guests`
  : `${alcoholDrinks(k)} to be sold by the drink on the premises`;
export const parseAlcohol = (v: string | null | undefined): AlcoholLicense | null => { try { const a = v ? (JSON.parse(v) as AlcoholLicense) : null; return a && a.lic && DRINKS[a.k] ? a : null; } catch { return null; } };

interface FileRow { lic: string; series: string; mod: string; name: string; street: string; city: string; zip: string; active: boolean; since: string | null; exp: string | null }
const citySlug = (c: string) => c.toLowerCase().replace(/\bft\.?\b/, 'fort').replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '').replace(/^dania$/, 'dania-beach').replace(/^hallandale$/, 'hallandale-beach');
const streetNo = (a: string | null | undefined) => (a ?? '').trim().match(/^(\d{1,6})\b/)?.[1] ?? '';
const ORDER = ['L', 'M', 'W', 'B', 'C', 'PL', 'PW', 'PB'];
/** Bump when the matching rules change, so the importer matches again without waiting for a new state file. */
export const ALCOHOL_MATCH_VERSION = 'v2';

/** Match the state file to listings and store the best license on each. Runs when the file changes. */
export async function matchAlcoholLicenses(env: { DB: D1Database; SITE_URL: string }) {
  const db = env.DB;
  await db.prepare(`ALTER TABLE businesses ADD COLUMN alcohol_license TEXT`).run().catch(() => {});
  const res = await fetch(`${env.SITE_URL.replace(/\/$/, '')}/data/alcohol-licenses.json`, { headers: { 'user-agent': 'BrowardSpotlight/1.0 (importer)' } });
  if (!res.ok) return { read: 0, kept: 0, note: `alcohol license file not available (${res.status})` };
  const file = (await res.json()) as { generated: string; licenses: FileRow[] };
  if (!file.licenses?.length || typeof file.licenses[0].series !== 'string') throw new Error('alcohol license file is not in the expected layout');
  type Row = FileRow & { k: string; key: string; no: string };
  const rows: Row[] = [];
  for (const l of file.licenses) { const k = alcoholKind(l.series, l.mod); const key = nameKey(l.name); if (k && key.length >= 4) rows.push({ ...l, k, key, no: streetNo(l.street) }); }
  const byKey = new Map<string, Row[]>(), byPlace = new Map<string, Row[]>();
  for (const r of rows) {
    byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
    if (r.no && r.zip) byPlace.set(`${r.zip}|${r.no}`, [...(byPlace.get(`${r.zip}|${r.no}`) ?? []), r]);
    // Some state rows carry a placeholder ZIP, so the city and street number are kept as a second way in.
    if (r.no && r.city) byPlace.set(`${citySlug(r.city)}|${r.no}`, [...(byPlace.get(`${citySlug(r.city)}|${r.no}`) ?? []), r]);
  }
  const { results: biz } = await db.prepare(`SELECT id, name, address, city_slug, zip, alcohol_license FROM businesses WHERE status = 'active'`)
    .all<{ id: number; name: string; address: string | null; city_slug: string | null; zip: string | null; alcohol_license: string | null }>();
  const keys = biz.map((b) => nameKey(b.name));
  const perKey = new Map<string, number>();
  for (const k of keys) perKey.set(k, (perKey.get(k) ?? 0) + 1);
  const perCity = new Map<string, number>();
  biz.forEach((b, i) => perCity.set(`${keys[i]}|${b.city_slug}`, (perCity.get(`${keys[i]}|${b.city_slug}`) ?? 0) + 1));
  const best = (xs: Row[]) => [...xs].sort((a, b) => Number(b.active) - Number(a.active) || ORDER.indexOf(a.k) - ORDER.indexOf(b.k) || (b.exp ?? '').localeCompare(a.exp ?? ''))[0];
  // "Flanigans" and "Flanigans Seafood Bar and Grill": every word of the shorter name is in the longer one, and one is a real word.
  const contains = (a: string, b: string) => { const A = a.split(' '), B = new Set(b.split(' ')); return A.length <= B.size && A.every((w) => B.has(w)) && A.some((w) => w.length >= 5); };

  const stmts: D1PreparedStatement[] = [];
  let matched = 0;
  const how = { zip: 0, city: 0, address: 0 };
  biz.forEach((b, i) => {
    const k = keys[i];
    const zip = (b.zip ?? '').slice(0, 5), no = streetNo(b.address);
    let hit: Row | undefined;
    const cands = k.length >= 4 ? byKey.get(k) ?? [] : [];
    // 1. Same name at the same ZIP (a chain has one license per location, so the same street number wins).
    const atZip = zip ? cands.filter((l) => l.zip === zip) : [];
    if (atZip.length) {
      const same = no ? atZip.filter((l) => l.no === no) : [];
      // A different street number in the same ZIP only counts for a one-of-a-kind name; a chain's other store is not this store.
      const loose = atZip.filter((l) => !no || !l.no || perKey.get(k) === 1);
      hit = best(same.length ? same : loose.length === 1 || !no ? loose : []);
      if (hit) how.zip++;
    }
    // 2. Same name, same city, and only one listing and one license with that name there.
    if (!hit && b.city_slug && perCity.get(`${k}|${b.city_slug}`) === 1) {
      const inCity = cands.filter((l) => citySlug(l.city) === b.city_slug);
      if (inCity.length === 1 && (!zip || !inCity[0].zip || !no || !inCity[0].no || inCity[0].no === no)) { hit = inCity[0]; how.city++; }
    }
    // 3. Same street number and ZIP, and one name sits inside the other.
    if (!hit && no && k.length >= 5) {
      const near = [...(zip ? byPlace.get(`${zip}|${no}`) ?? [] : []), ...(b.city_slug ? (byPlace.get(`${b.city_slug}|${no}`) ?? []).filter((l) => !zip || !l.zip || l.zip === zip || /00$/.test(l.zip)) : [])];
      const here = near.filter((l) => l.key === k || contains(k, l.key) || contains(l.key, k));
      if (here.length) { hit = best(here); how.address++; }
    }
    const next = hit ? JSON.stringify({ lic: hit.lic, series: hit.series, k: hit.k, active: hit.active, since: hit.since, exp: hit.exp } satisfies AlcoholLicense) : null;
    if (hit) matched++;
    if (next !== (b.alcohol_license ?? null)) stmts.push(db.prepare(`UPDATE businesses SET alcohol_license = ?, updated_at = datetime('now') WHERE id = ?`).bind(next, b.id));
  });
  for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('alcohol_licenses_generated', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = datetime('now')`).bind(`${file.generated}|${ALCOHOL_MATCH_VERSION}`).run();
  return { read: rows.length, kept: matched, note: `alcohol licenses matched to ${matched} listings (${how.zip} by name and ZIP, ${how.city} by name and city, ${how.address} by address; ${stmts.length} changed), file of ${file.generated}` };
}
