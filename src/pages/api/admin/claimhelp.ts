import type { APIRoute } from 'astro';

/**
 * Admin-only, read-only: people whose ownership claim could not be confirmed in the last 45 days, and whether anyone has
 * got into that listing since. It exists so a follow-up note only ever goes to someone who is still locked out: the
 * "still locked out" answer comes from the database at the moment of asking, not from memory.
 * Sits behind the admin sign-in like every /api/admin route. Nothing here is shown publicly.
 */
export const GET: APIRoute = async ({ locals }) => {
  const db = locals.runtime.env.DB;
  await db.prepare(`ALTER TABLE businesses ADD COLUMN btr_receipt TEXT`).run().catch(() => {});
  const { results } = await db.prepare(`SELECT b.id, b.name AS business, b.slug, b.status AS listing_status, b.claimed,
      (COALESCE(b.owner_email, '') != '') AS someone_has_access, (b.btr_account IS NOT NULL) AS county_account_on_file, (COALESCE(b.btr_receipt, '') != '') AS receipt_on_file,
      c.name AS person, c.role, c.email, c.auto, c.created_at,
      (SELECT COUNT(*) FROM claims x WHERE x.business_id = b.id AND x.status = 'approved') AS approved_claims,
      (SELECT COUNT(*) FROM claims x WHERE x.business_id = b.id AND x.status = 'pending') AS pending_claims,
      (SELECT COUNT(*) FROM businesses o WHERE lower(COALESCE(o.owner_email, '')) = lower(c.email)) AS listings_this_email_manages
    FROM claims c JOIN businesses b ON b.id = c.business_id
    WHERE c.created_at >= datetime('now', '-45 days') AND c.status = 'rejected' AND c.auto LIKE 'unconfirmed%'
    ORDER BY b.name, c.created_at`).all<any>();
  const by = new Map<number, any>();
  for (const r of results) {
    let g = by.get(r.id);
    if (!g) {
      g = { business: r.business, slug: r.slug, listing_status: r.listing_status, verified_owner: !!r.claimed, someone_has_access: !!r.someone_has_access,
        approved_claims: r.approved_claims, pending_claims: r.pending_claims, county_account_on_file: !!r.county_account_on_file, receipt_on_file: !!r.receipt_on_file, tries: [] as any[] };
      // Still locked out: no verified owner, nobody holding a manage link, no accepted or waiting claim, and the listing is live.
      g.still_locked_out = !g.verified_owner && !g.someone_has_access && g.approved_claims === 0 && g.pending_claims === 0 && g.listing_status === 'active';
      g.can_use_receipt_number = g.county_account_on_file;
      by.set(r.id, g);
    }
    g.tries.push({ at: r.created_at, person: r.person, role: r.role, email: r.email, result: r.auto, listings_this_email_manages: r.listings_this_email_manages });
  }
  return Response.json({ now: new Date().toISOString(), listings: [...by.values()] }, { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
};
