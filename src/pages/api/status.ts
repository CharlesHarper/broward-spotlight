import type { APIRoute } from 'astro';

/** A small public heartbeat (no private data): are the background jobs running, and are search engines accepting our pings? */
export const GET: APIRoute = async ({ locals }) => {
  const db = locals.runtime.env.DB;
  const [pings, jobs] = await db.batch([
    db.prepare(`SELECT started_at, rows_read, rows_kept, note FROM import_runs WHERE kind = 'indexnow' ORDER BY id DESC LIMIT 6`),
    db.prepare(`SELECT kind, MAX(started_at) AS last, COUNT(*) AS runs_7d, SUM(rows_kept) AS kept_7d FROM import_runs
      WHERE started_at >= datetime('now', '-7 days') AND kind IN ('state-licenses', 'alcohol-licenses', 'featured-emails', 'claim-invites', 'social', 'openstreetmap', 'website-reader', 'duplicates', 'dbpr-inspections', 'dbpr-lodging', 'dbpr-lodging-inspections', 'bso-news')
      GROUP BY kind ORDER BY kind`),
  ]);
  const lodging = await db.prepare(`SELECT kind, started_at, rows_read, rows_kept, note FROM import_runs WHERE kind LIKE 'dbpr-lodging%' ORDER BY id DESC LIMIT 4`).all().then((r) => r.results).catch(() => []);
  const alcohol = await db.prepare(`SELECT started_at, note FROM import_runs WHERE kind = 'alcohol-licenses' ORDER BY id DESC LIMIT 1`).first<{ started_at: string; note: string }>().catch(() => null);
  const lic = await db.prepare(`SELECT note FROM import_runs WHERE kind = 'state-licenses' ORDER BY id DESC LIMIT 1`).first<{ note: string }>().catch(() => null);
  // What is waiting on a person, as counts only (no names, emails or text): the goal is for every one of these to stay at zero.
  const q = async (sql: string) => db.prepare(sql).all().then((r) => r.results).catch(() => []);
  const queues = {
    claims: await q(`SELECT c.status, c.domain_match, (b.contact_email IS NOT NULL) AS has_record_email, (b.website IS NOT NULL AND b.website != '') AS has_website, b.claimed, COUNT(*) AS n, MAX(c.created_at) AS latest
      FROM claims c JOIN businesses b ON b.id = c.business_id WHERE c.created_at >= datetime('now', '-21 days') GROUP BY 1, 2, 3, 4, 5`),
    reviews: await q(`SELECT status, email_verified, COUNT(*) AS n, MAX(created_at) AS latest FROM reviews WHERE created_at >= datetime('now', '-21 days') GROUP BY 1, 2`),
    leads: await q(`SELECT kind, status, COALESCE(json_extract(payload, '$.outcome'), '') AS outcome, COUNT(*) AS n, MAX(created_at) AS latest FROM leads WHERE created_at >= datetime('now', '-21 days') GROUP BY 1, 2, 3`),
    // Waiting on Charles: should always be zero. (Sales leads such as "advertise" are his to answer and are counted apart.)
    waiting: await q(`SELECT (SELECT COUNT(*) FROM claims WHERE status = 'pending') AS claims, (SELECT COUNT(*) FROM businesses WHERE status = 'pending') AS submissions,
      (SELECT COUNT(*) FROM leads WHERE status = 'new' AND kind IN ('correction', 'add-business')) AS reports, (SELECT COUNT(*) FROM leads WHERE status = 'new' AND kind NOT IN ('correction', 'add-business')) AS sales_leads`),
    // Waiting on someone else (a reviewer confirming their email, a business fixing its listing): nothing for Charles to do.
    waiting_on_others: await q(`SELECT (SELECT COUNT(*) FROM reviews WHERE status = 'pending') AS reviews_to_confirm, (SELECT COUNT(*) FROM leads WHERE status = 'owner') AS reports_with_owner`),
    automatic: await q(`SELECT 'claim' AS what, substr(auto, 1, instr(auto || ':', ':') - 1) AS result, COUNT(*) AS n FROM claims WHERE auto IS NOT NULL GROUP BY 2
      UNION ALL SELECT 'review', substr(auto, 1, instr(auto || ':', ':') - 1), COUNT(*) FROM reviews WHERE auto IS NOT NULL GROUP BY 2
      UNION ALL SELECT 'report', COALESCE(json_extract(payload, '$.outcome'), ''), COUNT(*) FROM leads WHERE kind = 'correction' AND created_at >= datetime('now', '-30 days') GROUP BY 2`),
    last_sweep: await q(`SELECT started_at, note FROM import_runs WHERE kind = 'autopilot' ORDER BY id DESC LIMIT 3`),
    totals: await q(`SELECT (SELECT COUNT(*) FROM businesses WHERE status = 'active') AS listings, (SELECT COUNT(*) FROM businesses WHERE claimed = 1) AS verified_owners,
      (SELECT COUNT(*) FROM reviews WHERE status = 'approved') AS reviews, (SELECT COUNT(*) FROM businesses WHERE featured_sent_at GLOB '2[0-9][0-9][0-9]-*') AS featured_emails,
      (SELECT COUNT(*) FROM businesses WHERE invited_at IS NOT NULL) AS claim_invites`),
  };
  // Background jobs whose most recent run failed (in the last two days). Should always be empty.
  const failing = await q(`SELECT r.kind, r.started_at, substr(r.note, 1, 200) AS note, (SELECT COUNT(*) FROM import_runs x WHERE x.kind = r.kind AND x.note LIKE 'FAILED%' AND x.started_at >= datetime('now', '-2 days')) AS failed_runs_2d
    FROM import_runs r WHERE r.id IN (SELECT MAX(id) FROM import_runs WHERE started_at >= datetime('now', '-2 days') GROUP BY kind) AND r.note LIKE 'FAILED%'`);
  return Response.json({ now: new Date().toISOString(), failing, search_engine_pings: pings.results, jobs_last_7_days: jobs.results, state_licenses: lic?.note ?? null, alcohol_licenses: alcohol ?? null, lodging, queues },
    { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
};
