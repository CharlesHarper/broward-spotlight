// Facts and plain questions-and-answers for the list pages ("Plumbers in Davie", "Dentists in Broward County"),
// built only from the listings themselves. Gives each page its own useful text instead of a bare list, which is what
// searchers (and search engines) look for. Cached for 12 hours per page so busy crawls stay cheap.
import { subcatWhere, type Subcat } from './subcats';
import { CITY_NAMES, outcomeSql } from './shared';
import { INFO_B } from './hubquality';

export interface HubFacts {
  n: number; phones: number; sites: number; claimed: number; inspected: number; passed: number; licensed: number; liquor: number; beerwine: number;
  /** Listings with anything beyond the bare county record (a phone, website, license, inspection, owner or description). */
  info: number;
  oldest: { name: string; slug: string; since: string }[];
  verified: { name: string; slug: string }[];
  topCities: { slug: string; n: number }[];
}

export async function hubFacts(db: D1Database, opts: { city?: string | null; category: string; sub?: Subcat | null }): Promise<HubFacts> {
  const key = `hubfacts6:${opts.city ?? 'all'}:${opts.category}:${opts.sub?.slug ?? ''}`;
  const cached = await db.prepare(`SELECT value FROM import_state WHERE key = ?`).bind(key).first<{ value: string }>().catch(() => null);
  if (cached?.value) { try { const v = JSON.parse(cached.value) as { at: number; f: HubFacts }; if (Date.now() - v.at < 12 * 3600e3) return v.f; } catch { /* rebuild */ } }
  const where = [`b.status = 'active'`, `b.category = ?1`];
  const binds: unknown[] = [opts.category];
  if (opts.city) { binds.push(opts.city); where.push(`b.city_slug = ?${binds.length}`); }
  if (opts.sub) { const w = subcatWhere(opts.sub, binds.length + 1); where.push(w.sql); binds.push(...w.binds); }
  // Restaurants are inspected several times a year; hotels and motels about twice, so they get a 12-month window.
  const since90 = new Date(Date.now() - (opts.category === 'hotels' ? 365 : 90) * 864e5).toISOString().slice(0, 10);
  binds.push(since90);
  const d = `?${binds.length}`;
  const w = where.join(' AND ');
  const [agg, oldest, verified, cities] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${INFO_B}), 0) AS info, COALESCE(SUM(b.phone IS NOT NULL AND b.phone != ''), 0) AS phones, COALESCE(SUM(b.website IS NOT NULL AND b.website != ''), 0) AS sites,
      COALESCE(SUM(b.claimed), 0) AS claimed, COALESCE(SUM(b.state_licenses LIKE '%"active":true%'), 0) AS licensed,
      COALESCE(SUM(b.alcohol_license LIKE '%"k":"L"%' AND b.alcohol_license LIKE '%"active":true%'), 0) AS liquor,
      COALESCE(SUM((b.alcohol_license LIKE '%"k":"W"%' OR b.alcohol_license LIKE '%"k":"B"%') AND b.alcohol_license LIKE '%"active":true%'), 0) AS beerwine, COALESCE(SUM(b.last_inspection_date >= ${d}), 0) AS inspected,
      COALESCE(SUM(b.last_inspection_date >= ${d} AND ${outcomeSql('b.last_inspection_disposition')} = 'passed'), 0) AS passed FROM businesses b WHERE ${w}`).bind(...binds),
    db.prepare(`SELECT b.name, b.slug, b.started_on AS since FROM businesses b WHERE ${w} AND ${d} IS NOT NULL AND b.started_on >= '1900' AND b.started_on < date('now')
      ORDER BY b.started_on ASC LIMIT 3`).bind(...binds),
    db.prepare(`SELECT b.name, b.slug FROM businesses b WHERE ${w} AND ${d} IS NOT NULL AND b.claimed = 1 ORDER BY b.name COLLATE NOCASE LIMIT 6`).bind(...binds),
    opts.city
      ? db.prepare(`SELECT 1 WHERE ${d} IS NULL`).bind(...binds)
      : db.prepare(`SELECT b.city_slug AS slug, COUNT(*) AS n FROM businesses b WHERE ${w} AND ${d} IS NOT NULL AND b.city_slug IN (SELECT slug FROM cities) AND b.city_slug != 'unincorporated-broward'
          GROUP BY b.city_slug ORDER BY n DESC LIMIT 6`).bind(...binds),
  ]);
  const a = (agg.results[0] ?? {}) as Record<string, number>;
  const f: HubFacts = {
    n: Number(a.n ?? 0), info: Number(a.info ?? 0), phones: Number(a.phones ?? 0), sites: Number(a.sites ?? 0), claimed: Number(a.claimed ?? 0),
    inspected: Number(a.inspected ?? 0), passed: Number(a.passed ?? 0), licensed: Number(a.licensed ?? 0), liquor: Number(a.liquor ?? 0), beerwine: Number(a.beerwine ?? 0),
    oldest: oldest.results as HubFacts['oldest'], verified: verified.results as HubFacts['verified'],
    topCities: opts.city ? [] : (cities.results as HubFacts['topCities']).filter((c) => CITY_NAMES[c.slug]),
  };
  await db.prepare(`INSERT INTO import_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(key, JSON.stringify({ at: Date.now(), f })).run().catch(() => {});
  return f;
}

/** What to call a whole category in a sentence: "home service companies", not "home services". */
const NOUN: Record<string, string> = {
  restaurants: 'restaurants', 'food-trucks': 'food trucks', auto: 'auto service businesses', 'home-services': 'home service companies',
  beauty: 'beauty salons, barbershops and spas', health: 'health and wellness businesses', fitness: 'gyms and fitness businesses',
  professional: 'professional service firms', retail: 'shops and stores', 'real-estate': 'real estate businesses', pets: 'pet businesses',
  events: 'event businesses and venues', education: 'education and childcare businesses', hotels: 'hotels and motels',
};
export const categoryNoun = (category: string, label: string) => NOUN[category] ?? `${label.toLowerCase()} businesses`;

const year = (d: string) => d.slice(0, 4);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Questions people ask about a list page, each answered from the facts above. "what" is plural and lowercase. */
export function hubFaq(f: HubFacts, o: { place: string; what: string; food: boolean; lodging?: boolean }): { q: string; a: string }[] {
  if (f.n < 3) return [];
  const out: { q: string; a: string }[] = [];
  const P = o.place;
  out.push({ q: `How many ${o.what} are in ${P}?`, a: `Broward Spotlight lists ${f.n.toLocaleString()} ${o.what} in ${P}, built from Broward County business tax records and State of Florida records. ${f.phones.toLocaleString()} list a phone number and ${f.sites.toLocaleString()} a website${f.claimed ? `, and ${f.claimed.toLocaleString()} ${f.claimed === 1 ? 'is' : 'are'} verified by the owner` : ''}.` });
  if (f.licensed) out.push({ q: `Which ${o.what} in ${P} are licensed by the state?`, a: `${f.licensed.toLocaleString()} of the ${o.what} listed in ${P} ${f.licensed === 1 ? 'matches' : 'match'} a current, active Florida license in the state's public records (Department of Business and Professional Regulation). Each of those listings shows the license number, kind and expiration date, marked "State licensed". A listing without the mark may still be licensed under a different name, so confirm on the state's license search.` });
  if (o.food && f.inspected) out.push({ q: `Did ${o.what} in ${P} pass their health inspections?`, a: `In the last 90 days, Florida inspectors visited ${f.inspected.toLocaleString()} of the ${o.what} listed in ${P}. ${f.passed.toLocaleString()} of those (${Math.round((f.passed / f.inspected) * 100)}%) passed or had every problem fixed on the follow-up visit. Each listing shows its latest result in plain words.` });
  if (o.food && (f.liquor || f.beerwine)) out.push({ q: `Which ${o.what} in ${P} serve alcohol?`, a: `Florida's public alcohol license records show a current license to serve beer, wine and liquor by the drink at ${(f.liquor ?? 0).toLocaleString()} of the ${o.what} listed in ${P}${f.beerwine ? `, and a beer or beer-and-wine license at ${f.beerwine.toLocaleString()} more` : ''}. Each of those listings shows the license under "Licensed to serve". A listing without one may hold a license under a different name, so check with the business.` });
  if (o.lodging && f.inspected) out.push({ q: `Are ${o.what} in ${P} inspected by the state?`, a: `Yes. Florida's Division of Hotels and Restaurants inspects licensed hotels, motels and bed and breakfasts for safety and sanitation, at least twice a year under Florida law. Broward Spotlight has a state inspection from the last 12 months on file for ${f.inspected.toLocaleString()} of the ${o.what} listed in ${P}; for ${f.passed.toLocaleString()} of those (${Math.round((f.passed / f.inspected) * 100)}%), the latest visit ended with no further action needed or with every problem fixed. Each listing shows its results in plain words. A listing without one may have been inspected before our records begin.` });
  if (f.topCities.length >= 3) out.push({ q: `Which Broward cities have the most ${o.what}?`, a: `${list(f.topCities.map((c) => `${CITY_NAMES[c.slug]} (${c.n.toLocaleString()})`))}, counting active listings on Broward Spotlight.` });
  if (f.oldest.length >= 2) out.push({ q: `Which ${o.what} in ${P} have been in business the longest?`, a: `By Broward County business tax records, the longest-running are ${list(f.oldest.map((b) => `${b.name} (since ${year(b.since)})`))}.` });
  if (f.verified.length) out.push({ q: `Which ${o.what} in ${P} are verified by their owners?`, a: `${list(f.verified.map((b) => b.name))}${f.claimed > f.verified.length ? ` and ${f.claimed - f.verified.length} more` : ''}. Verified owners confirm their details and can add hours, photos and a description.` });
  return out;
}

/** Lower-cases a trade name for use mid-sentence, keeping acronyms: "Window tint, wraps & PPF shops" -> "window tint, wraps & PPF shops". */
export const midSentence = (s: string) => s.split(' ').map((w) => (/^[A-Z/&]{2,}$/.test(w) ? w : w.toLowerCase())).join(' ');
