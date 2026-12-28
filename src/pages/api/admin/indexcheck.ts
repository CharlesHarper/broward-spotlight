import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { INDEXABLE_SQL } from '../../../lib/db';

/**
 * Read-only: how many listings search engines are allowed to index, grouped by the strongest thing each page has to
 * offer. Used to judge how much of the indexed site is real substance (inspections, licenses, verified owners, reviews)
 * and how much is a name, an address and a phone number.
 */
export const GET: APIRoute = async ({ locals }) => {
  const db = env(locals).DB;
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
