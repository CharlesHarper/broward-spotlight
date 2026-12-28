import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { INDEXABLE_SQL } from '../../../lib/db';
import { CATEGORIES } from '../../../lib/shared';
import { subcatsFor, subcatWhere, isLocalTrade, TRADE_PAGE_MIN } from '../../../lib/subcats';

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
async function hubStats(db: D1Database) {
  const bucket = (n: number) => (n === 0 ? '0' : n <= 2 ? '1-2' : n <= 4 ? '3-4' : n <= 9 ? '5-9' : n <= 24 ? '10-24' : '25+');
  const trade = { pages: 0, bySize: {} as Record<string, number>, bySubstance: {} as Record<string, number>, examplesNoSubstance: [] as string[] };
  const cityCat = { pages: 0, bySize: {} as Record<string, number>, bySubstance: {} as Record<string, number> };
  const add = (o: Record<string, number>, k: string) => { o[k] = (o[k] ?? 0) + 1; };
  for (const cat of CATEGORIES) {
    const subs = subcatsFor(cat.slug).filter((sc) => isLocalTrade(cat.slug, sc));
    if (!subs.length) continue;
    const binds: unknown[] = [cat.slug];
    const cols = subs.flatMap((sc) => { const w = subcatWhere(sc, binds.length + 1); binds.push(...w.binds); return [`SUM(CASE WHEN ${w.sql} THEN 1 ELSE 0 END) AS "${sc.slug}"`, `SUM(CASE WHEN ${w.sql} AND b.idx = 1 THEN 1 ELSE 0 END) AS "${sc.slug}__idx"`]; });
    const { results } = await db.prepare(`SELECT b.city_slug AS city, ${cols.join(', ')} FROM (SELECT *, (CASE WHEN ${INDEXABLE_SQL} THEN 1 ELSE 0 END) AS idx FROM businesses WHERE status = 'active' AND category = ?1) b
      WHERE b.city_slug IN (SELECT slug FROM cities) GROUP BY b.city_slug`).bind(...binds).all<Record<string, number | string>>();
    for (const r of results) for (const sc of subs) {
      const n = Number(r[sc.slug] ?? 0), good = Number(r[`${sc.slug}__idx`] ?? 0);
      if (n < TRADE_PAGE_MIN) continue;
      trade.pages++; add(trade.bySize, bucket(n)); add(trade.bySubstance, bucket(good));
      if (good === 0 && trade.examplesNoSubstance.length < 12) trade.examplesNoSubstance.push(`/city/${r.city}/${cat.slug}/${sc.slug} (${n})`);
    }
  }
  const { results: cc } = await db.prepare(`SELECT city_slug, category, COUNT(*) AS n, SUM(CASE WHEN ${INDEXABLE_SQL} THEN 1 ELSE 0 END) AS good FROM businesses WHERE status = 'active' AND city_slug IN (SELECT slug FROM cities)
    GROUP BY city_slug, category HAVING n >= 5`).all<{ n: number; good: number }>();
  for (const r of cc) { cityCat.pages++; add(cityCat.bySize, bucket(r.n)); add(cityCat.bySubstance, bucket(r.good)); }
  return { trade, cityCat };
}

export const GET: APIRoute = async ({ locals, url }) => {
  const db = env(locals).DB;
  if (url.searchParams.has('hubs')) return new Response(JSON.stringify(await hubStats(db).catch((e) => ({ error: String(e) })), null, 1), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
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
