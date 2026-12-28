/**
 * Which "trade in a city" and "category in a city" pages are worth offering to search engines.
 *
 * A page such as "Car detailing in Coral Springs" used to be offered as soon as it had four names on it, even when not
 * one of those businesses had a phone number, a website, a license, an inspection or an owner behind it. In December 2026
 * more than half of the 1,750 trade pages were lists like that: names from the county tax roll and nothing else. Search
 * engines read thousands of near-empty pages as a site built to catch searches, not to answer them.
 *
 * The rule now: a city list page is offered to search engines only when at least three of its listings have something
 * to show. The page itself stays on the site for visitors either way, and comes back on its own as listings fill in.
 */
import { CATEGORIES } from './shared';
import { subcatsFor, subcatWhere, isLocalTrade } from './subcats';

/** Fewest listings with something to show for a city list page to be offered to search engines. */
export const HUB_INFO_MIN = 3;

/** A listing with anything beyond the bare county record. Written for a query that calls the businesses table "b". */
export const INFO_B = `(b.source != 'county' OR b.claimed = 1 OR TRIM(COALESCE(b.description, '')) != '' OR TRIM(COALESCE(b.phone, '')) != '' OR TRIM(COALESCE(b.website, '')) != '' OR b.state_licenses IS NOT NULL OR b.dbpr_license IS NOT NULL)`;

/** trade[category][city][trade] and cityCat[city][category]: how many listings on that page have something to show. */
export interface HubInfo { trade: Record<string, Record<string, Record<string, number>>>; cityCat: Record<string, Record<string, number>> | null }

const CITY_CAT = '_citycat';
const tradeCategories = () => CATEGORIES.map((c) => c.slug).filter((slug) => subcatsFor(slug).some((sc) => isLocalTrade(slug, sc)));

/** The counts as last worked out (one read). A category that hasn't been counted yet is simply missing. */
export async function hubInfo(db: D1Database): Promise<HubInfo> {
  const { results } = await db.prepare(`SELECT key, value FROM import_state WHERE key LIKE 'hub_info:%'`).all<{ key: string; value: string }>().catch(() => ({ results: [] as { key: string; value: string }[] }));
  const out: HubInfo = { trade: {}, cityCat: null };
  for (const r of results) {
    try {
      const v = JSON.parse(r.value) as { counts: Record<string, Record<string, number>> };
      const name = r.key.slice('hub_info:'.length);
      if (name === CITY_CAT) out.cityCat = v.counts ?? {}; else out.trade[name] = v.counts ?? {};
    } catch { /* skip a damaged entry; it is rebuilt on the next refresh */ }
  }
  return out;
}

/** Listings with something to show on one city list page, or null when that hasn't been counted yet. */
export function hubInfoCount(info: HubInfo, city: string, category: string, sub?: string | null): number | null {
  if (sub) return info.trade[category] ? info.trade[category][city]?.[sub] ?? 0 : null;
  return info.cityCat ? info.cityCat[city]?.[category] ?? 0 : null;
}

/** Not counted yet counts as fine: a page is only held back on evidence. */
export function hubWorthIndexing(info: HubInfo, city: string, category: string, sub?: string | null): boolean {
  const n = hubInfoCount(info, city, category, sub);
  return n === null || n >= HUB_INFO_MIN;
}

/** For lists of page addresses (the sitemap, the IndexNow ping): drops the city list pages that are held back. */
export function keepHubPath(info: HubInfo): (path: string) => boolean {
  const cats = new Set(CATEGORIES.map((c) => c.slug));
  return (path) => {
    const s = path.split('?')[0].split('/').filter(Boolean);
    if (s[0] !== 'city' || s.length < 3 || s.length > 4 || !cats.has(s[2])) return true;
    // /city/<city>/events is the city's calendar page, not the "Events & venues" category list.
    if (s.length === 3 && s[2] === 'events') return true;
    return hubWorthIndexing(info, s[1], s[2], s[3] ?? null);
  };
}

/**
 * Works out the counts again for the one entry that is missing or oldest (at most one per call, so the database is never
 * asked for the whole county at once). The importer calls this every 20 minutes; everything is refreshed about daily.
 * Returns the name of what was refreshed, or null when everything is fresh.
 */
export async function refreshHubInfo(db: D1Database, maxAgeHours = 24): Promise<string | null> {
  const { results } = await db.prepare(`SELECT key, value FROM import_state WHERE key LIKE 'hub_info:%'`).all<{ key: string; value: string }>().catch(() => ({ results: [] as { key: string; value: string }[] }));
  const age: Record<string, number> = {};
  for (const r of results) { try { age[r.key.slice('hub_info:'.length)] = Number((JSON.parse(r.value) as { at: number }).at) || 0; } catch { /* treat as missing */ } }
  const names = [CITY_CAT, ...tradeCategories()];
  const next = names.filter((n) => Date.now() - (age[n] ?? 0) >= maxAgeHours * 3600e3).sort((a, b) => (age[a] ?? 0) - (age[b] ?? 0))[0];
  if (!next) return null;
  const counts: Record<string, Record<string, number>> = {};
  if (next === CITY_CAT) {
    const { results: rows } = await db.prepare(`SELECT b.city_slug AS city, b.category AS category, COUNT(*) AS n FROM businesses b
      WHERE b.status = 'active' AND b.city_slug IN (SELECT slug FROM cities) AND ${INFO_B} GROUP BY b.city_slug, b.category`).all<{ city: string; category: string; n: number }>();
    for (const r of rows) (counts[r.city] ??= {})[r.category] = Number(r.n);
  } else {
    const subs = subcatsFor(next).filter((sc) => isLocalTrade(next, sc));
    const binds: unknown[] = [next];
    const cols = subs.map((sc) => { const w = subcatWhere(sc, binds.length + 1); binds.push(...w.binds); return `SUM(CASE WHEN ${w.sql} THEN 1 ELSE 0 END) AS "${sc.slug}"`; });
    const { results: rows } = await db.prepare(`SELECT b.city_slug AS city, ${cols.join(', ')} FROM businesses b
      WHERE b.category = ?1 AND b.status = 'active' AND b.city_slug IN (SELECT slug FROM cities) AND ${INFO_B} GROUP BY b.city_slug`).bind(...binds).all<Record<string, number | string>>();
    for (const r of rows) {
      const row: Record<string, number> = {};
      for (const sc of subs) { const n = Number(r[sc.slug] ?? 0); if (n > 0) row[sc.slug] = n; }
      counts[String(r.city)] = row;
    }
  }
  await db.prepare(`INSERT INTO import_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(`hub_info:${next}`, JSON.stringify({ at: Date.now(), counts })).run();
  return next;
}
