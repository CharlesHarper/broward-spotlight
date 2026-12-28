import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { INDEXABLE_SQL } from '../../../lib/db';
import { CATEGORIES } from '../../../lib/shared';
import { subcatsFor, subcatWhere, isLocalTrade, TRADE_PAGE_MIN } from '../../../lib/subcats';
import { refreshHubInfo, hubInfo, keepHubPath } from '../../../lib/hubquality';
import { sitePagePaths } from '../../../lib/pagelist';

/**
 * Read-only: how many listings search engines are allowed to index, grouped by the strongest thing each page has to
 * offer. Used to judge how much of the indexed site is real substance (inspections, licenses, verified owners, reviews)
 * and how much is a name, an address and a phone number.
 */
/**
 * ?hubs=1: how big the "trade in a city" and "category in a city" pages really are. For each such page: how many listings
 * it shows, and how many of those have something on the record (the ones search engines are offered). A page that lists
 * ten names of which none has a license, an inspection or an owner is a thin page, whatever its title says.
 */
async function hubStats(db: D1Database, which: string) {
  // One category per request (or "citycat" for the city + category pages): the whole county in one go is too heavy for the database.
  if (which === 'citycat') {
    const { results } = await db.prepare(`SELECT city_slug, category, COUNT(*) AS n, SUM(CASE WHEN ${INDEXABLE_SQL} THEN 1 ELSE 0 END) AS good, SUM(CASE WHEN ${INDEXABLE_SQL} OR TRIM(COALESCE(phone, '')) != '' OR TRIM(COALESCE(website, '')) != '' THEN 1 ELSE 0 END) AS info FROM businesses WHERE status = 'active' AND city_slug IN (SELECT slug FROM cities)
      GROUP BY city_slug, category HAVING n >= 5`).all<{ city_slug: string; category: string; n: number; good: number; info: number }>();
    return { pages: results.map((r) => [`/city/${r.city_slug}/${r.category}`, r.n, r.good, r.info]) };
  }
  const cat = CATEGORIES.find((c) => c.slug === which);
  const subs = cat ? subcatsFor(cat.slug).filter((sc) => isLocalTrade(cat.slug, sc)) : [];
  if (!cat || !subs.length) return { pages: [] };
  const binds: unknown[] = [cat.slug];
  const cols = subs.flatMap((sc) => { const w = subcatWhere(sc, binds.length + 1); binds.push(...w.binds); return [`SUM(CASE WHEN ${w.sql} THEN 1 ELSE 0 END) AS "${sc.slug}"`, `SUM(CASE WHEN b.idx = 1 AND ${w.sql} THEN 1 ELSE 0 END) AS "${sc.slug}__idx"`, `SUM(CASE WHEN b.info = 1 AND ${w.sql} THEN 1 ELSE 0 END) AS "${sc.slug}__info"`]; });
  const { results } = await db.prepare(`SELECT b.city_slug AS city, ${cols.join(', ')} FROM (SELECT city_slug, subtype, name, (CASE WHEN ${INDEXABLE_SQL} THEN 1 ELSE 0 END) AS idx, (CASE WHEN ${INDEXABLE_SQL} OR TRIM(COALESCE(phone, '')) != '' OR TRIM(COALESCE(website, '')) != '' THEN 1 ELSE 0 END) AS info FROM businesses WHERE status = 'active' AND category = ?1 AND city_slug IN (SELECT slug FROM cities)) b
    GROUP BY b.city_slug`).bind(...binds).all<Record<string, number | string>>();
  const pages: [string, number, number, number][] = [];
  for (const r of results) for (const sc of subs) {
    const n = Number(r[sc.slug] ?? 0);
    if (n >= TRADE_PAGE_MIN) pages.push([`/city/${r.city}/${cat.slug}/${sc.slug}`, n, Number(r[`${sc.slug}__idx`] ?? 0), Number(r[`${sc.slug}__info`] ?? 0)]);
  }
  return { pages };
}

export const GET: APIRoute = async ({ locals, url }) => {
  const db = env(locals).DB;
  // ?refresh=1 recounts one stale entry of the city-list-page counts; ?held=1 says how many list pages are held back now.
  if (url.searchParams.has('refresh')) return new Response(JSON.stringify({ refreshed: await refreshHubInfo(db).catch((e) => `error: ${e}`) }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  if (url.searchParams.has('held')) {
    const [paths, info] = await Promise.all([sitePagePaths(db), hubInfo(db)]);
    const keep = keepHubPath(info);
    const held = paths.filter((p) => !keep(p));
    return new Response(JSON.stringify({ pages: paths.length, held: held.length, counted: Object.keys(info.trade).length + (info.cityCat ? 1 : 0), sample: held.slice(0, 12) }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  const hubs = url.searchParams.get('hubs');
  if (hubs) return new Response(JSON.stringify(await hubStats(db, hubs).catch((e) => ({ error: String(e) }))), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const has = (col: string) => `TRIM(COALESCE(${col}, '')) != ''`;
  const WHY = `CASE
    WHEN claimed = 1 THEN '01 owner verified'
    WHEN EXISTS (SELECT 1 FROM reviews r WHERE r.business_id = businesses.id AND r.status = 'approved') THEN '02 has reviews'
    WHEN EXISTS (SELECT 1 FROM inspections i WHERE i.business_id = businesses.id) THEN '03 has state inspections'
    WHEN state_licenses IS NOT NULL THEN '04 has a state professional license'
    WHEN dbpr_license IS NOT NULL THEN '05 food or lodging license, no inspections on file'
    WHEN EXISTS (SELECT 1 FROM mentions m WHERE m.business_id = businesses.id) THEN '06 mentioned in news'
    WHEN ${has('description')} THEN '07 has a description'
    WHEN ${has('phone')} AND ${has('website')} THEN '08 phone and website only'
    WHEN ${has('website')} THEN '09 website only'
    WHEN ${has('phone')} THEN '10 phone only'
    ELSE '11 nothing but the record' END`;
  const q = async <T>(sql: string) => (await db.prepare(sql).all<T>().catch((e) => ({ results: [{ error: String(e) }] as unknown as T[] }))).results;
  const [bySource, byWhy, byWhyCat, alcohol] = await Promise.all([
    q(`SELECT source, COUNT(*) AS listings, SUM(CASE WHEN ${INDEXABLE_SQL} THEN 1 ELSE 0 END) AS indexable FROM businesses WHERE status = 'active' GROUP BY source ORDER BY listings DESC`),
    q(`SELECT ${WHY} AS best, COUNT(*) AS n FROM businesses WHERE status = 'active' AND ${INDEXABLE_SQL} GROUP BY best ORDER BY best`),
    q(`SELECT ${WHY} AS best, category, COUNT(*) AS n FROM businesses WHERE status = 'active' AND ${INDEXABLE_SQL} GROUP BY best, category HAVING n >= 150 ORDER BY best, n DESC`),
    q(`SELECT COUNT(*) AS n FROM businesses WHERE status = 'active' AND ${INDEXABLE_SQL} AND alcohol_license IS NOT NULL`),
  ]);
  return new Response(JSON.stringify({ bySource, byWhy, byWhyCat, alcohol }, null, 1), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
};
