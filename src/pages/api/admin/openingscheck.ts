import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { ensureOpenings, comingSoon, changes, newBusinesses, cityCounts, openingsPaths } from '../../../lib/openings';

/**
 * Read-only: what the "New & coming soon" pages are built from, in counts. Shows how many plans are on file, how many
 * are tied to listings, when each state file was last read, and how many of the not-yet-open places have a business
 * email on the state record (a count only; no address, phone number or email is ever returned here).
 */
export const GET: APIRoute = async ({ locals }) => {
  const e = env(locals);
  const db = e.DB;
  await ensureOpenings(db);
  const [kinds, ch, state, runs, emails] = await db.batch([
    db.prepare(`SELECT kind, work, COUNT(*) AS n, SUM(business_id IS NOT NULL) AS listed, SUM(licensed_on IS NOT NULL) AS licensed, SUM(personal) AS personal,
      SUM(seen_at >= datetime('now', '-5 days')) AS in_file, MAX(filed_on) AS newest FROM openings GROUP BY kind, work ORDER BY n DESC`),
    db.prepare(`SELECT kind, COUNT(*) AS n, SUM(business_id IS NOT NULL) AS listed, MIN(on_date) AS oldest, MAX(on_date) AS newest FROM biz_changes GROUP BY kind`),
    db.prepare(`SELECT key, value, updated_at FROM import_state WHERE key LIKE 'openings_%' OR key = 'btr_recent_at'`),
    db.prepare(`SELECT kind, started_at, rows_read, rows_kept, note FROM import_runs WHERE kind IN ('openings', 'county-new-accounts') ORDER BY id DESC LIMIT 6`),
    // Which emails on the record are used by more than one business name: those belong to an architect, a permit runner or a chain's head office, not to the place itself.
    db.prepare(`SELECT lower(COALESCE(record_email, contact_email)) AS em, COUNT(DISTINCT lower(name)) AS names FROM openings WHERE COALESCE(record_email, contact_email) IS NOT NULL GROUP BY em`),
  ]);
  const shared = new Set((emails.results as { em: string; names: number }[]).filter((r) => r.names > 1).map((r) => r.em));
  const soon = await comingSoon(db);
  const ids = soon.map((o) => o.id);
  // The database takes at most 100 values per query, so the rows are fetched in groups.
  const priv: { id: number; kind: string; em: string | null; record_phone: string | null }[] = [];
  for (let i = 0; i < ids.length; i += 80) {
    const part = ids.slice(i, i + 80);
    priv.push(...(await db.prepare(`SELECT id, kind, lower(COALESCE(record_email, contact_email)) AS em, record_phone FROM openings WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all<{ id: number; kind: string; em: string | null; record_phone: string | null }>()).results);
  }
  const FREE = /@(gmail|yahoo|hotmail|outlook|icloud|aol|live|msn|proton|protonmail|me|att|bellsouth|comcast|ymail)\./;
  const own = priv.filter((r) => r.em && !shared.has(r.em));
  const [lic, owners, liquor, biz, counts, paths] = await Promise.all([
    changes(db, ['licensed'], 60), changes(db, ['owner'], 60), changes(db, ['liquor-new', 'liquor-transfer'], 30), newBusinesses(db, 90, null, 5), cityCounts(db), openingsPaths(db),
  ]);
  return Response.json({
    plans_by_kind: kinds.results,
    changes_by_kind: ch.results,
    on_the_page: { coming_soon: soon.length, by_kind: soon.reduce((m, o) => { m[o.kind] = (m[o.kind] ?? 0) + 1; return m; }, {} as Record<string, number>), licensed_60d: lic.length, licensed_with_listing: lic.filter((c) => c.slug).length,
      new_owners_60d: owners.length, owners_with_listing: owners.filter((c) => c.slug).length, alcohol_30d: liquor.length, new_county_businesses_90d: biz.total, county_by_category: biz.byCategory },
    coming_soon_contact: { places: soon.length, with_any_email: priv.filter((r) => r.em).length, email_used_by_one_business_only: own.length,
      of_those_on_own_domain: own.filter((r) => !FREE.test(r.em!)).length, of_those_free_mail: own.filter((r) => FREE.test(r.em!)).length, with_phone: priv.filter((r) => r.record_phone).length },
    city_counts: counts, sitemap_paths: paths, state: state.results, runs: runs.results,
  }, { headers: { 'cache-control': 'no-store' } });
};
