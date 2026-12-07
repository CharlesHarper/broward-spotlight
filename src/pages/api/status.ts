import type { APIRoute } from 'astro';

/** A small public heartbeat (no private data): are the background jobs running, and are search engines accepting our pings? */
export const GET: APIRoute = async ({ locals }) => {
  const db = locals.runtime.env.DB;
  const [pings, jobs] = await db.batch([
    db.prepare(`SELECT started_at, rows_read, rows_kept, note FROM import_runs WHERE kind = 'indexnow' ORDER BY id DESC LIMIT 6`),
    db.prepare(`SELECT kind, MAX(started_at) AS last, COUNT(*) AS runs_7d, SUM(rows_kept) AS kept_7d FROM import_runs
      WHERE started_at >= datetime('now', '-7 days') AND kind IN ('state-licenses', 'featured-emails', 'claim-invites', 'social', 'openstreetmap', 'website-reader', 'duplicates', 'dbpr-inspections', 'bso-news')
      GROUP BY kind ORDER BY kind`),
  ]);
  const lic = await db.prepare(`SELECT note FROM import_runs WHERE kind = 'state-licenses' ORDER BY id DESC LIMIT 1`).first<{ note: string }>().catch(() => null);
  return Response.json({ now: new Date().toISOString(), search_engine_pings: pings.results, jobs_last_7_days: jobs.results, state_licenses: lic?.note ?? null },
    { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
};
