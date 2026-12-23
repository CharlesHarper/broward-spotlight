import type { APIRoute } from 'astro';

/**
 * Admin-only, read-only: every recorded visit to a sent preview, with when it started relative to the email going out.
 * This is the raw material for telling people from email security scanners. Behind the admin sign-in like all /api/admin routes.
 */
export const GET: APIRoute = async ({ locals }) => {
  const db = locals.runtime.env.DB;
  const rows = await db.prepare(`SELECT b.name, h.sent_at, h.views, h.act_visits, h.act_alert_at, a.*
      FROM hgs_activity a JOIN hgs_prospects h ON h.business_id = a.business_id JOIN businesses b ON b.id = a.business_id
      ORDER BY h.sent_at DESC, a.business_id, a.started_at LIMIT 600`).all<any>().catch(() => ({ results: [] as any[] }));
  const secsAfter = (a: string | null, b: string | null) => (a && b ? Math.round((Date.parse(a.replace(' ', 'T') + 'Z') - Date.parse(b.replace(' ', 'T') + 'Z')) / 1000) : null);
  const by = new Map<number, any>();
  for (const r of rows.results) {
    let g = by.get(r.business_id);
    if (!g) { g = { business: r.name, sent_at: r.sent_at, link_opens: r.views, counted_visits: r.act_visits, alerted_at: r.act_alert_at, visits: [] as any[] }; by.set(r.business_id, g); }
    g.visits.push({ started_at: r.started_at, after_send_secs: secsAfter(r.started_at, r.sent_at), last_at: r.last_at, secs: r.secs, depth: r.depth, device: r.device, updates: r.hits,
      sections: r.sections, taps: r.taps, net: r.net ?? null, net_kind: r.net_kind ?? null, sig: r.sig ?? null, scan: r.scan ?? null });
  }
  return Response.json({ now: new Date().toISOString(), prospects: [...by.values()] }, { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
};
