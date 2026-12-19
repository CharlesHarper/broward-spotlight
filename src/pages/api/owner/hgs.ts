import type { APIRoute } from 'astro';
import { ownerAccess } from '../../../lib/owner';
import { env, str, ghl } from '../../../lib/util';
import { CITY_NAMES } from '../../../lib/shared';

/**
 * An owner asks, from their dashboard, for a free website preview from Harper Growth Systems (the company behind
 * Broward Spotlight). It is saved as a lead and Charles is alerted through HighLevel so he can follow up himself.
 * Asking once is enough: a second click inside 30 days doesn't alert again.
 */
export const POST: APIRoute = async ({ request, locals, redirect, cookies }) => {
  const e = env(locals);
  const f = await request.formData();
  const t = str(f.get('token'), 100);
  const { b, ok } = await ownerAccess<{ id: number; slug: string; name: string; phone: string | null; website: string | null; city_slug: string | null; owner_email: string | null }>(
    e.DB, cookies, t, 'id, slug, name, phone, website, city_slug, owner_email');
  if (!b || !ok) return new Response('Please sign in again.', { status: 403 });
  const phone = str(f.get('phone'), 40) || b.phone || '';
  const note = str(f.get('note'), 500);
  const email = (b.owner_email ?? '').toLowerCase();
  const recent = await e.DB.prepare(`SELECT 1 FROM leads WHERE kind = 'hgs' AND json_extract(payload, '$.business_id') = ? AND created_at >= datetime('now', '-30 days') LIMIT 1`).bind(b.id).first().catch(() => null);
  if (!recent) {
    await e.DB.prepare(`INSERT INTO leads (kind, name, email, phone, business_name, payload, status) VALUES ('hgs', ?, ?, ?, ?, ?, 'sent')`)
      .bind(b.name, email, phone, b.name, JSON.stringify({ business_id: b.id, note, website: b.website, from: 'owner dashboard' })).run();
    const city = b.city_slug && CITY_NAMES[b.city_slug] ? CITY_NAMES[b.city_slug] : 'Broward County';
    await ghl(e, 'hgs_offer_request', { name: b.name, email, phone, business_name: b.name,
      interest: 'Free website preview from Harper Growth Systems (asked from the owner dashboard)',
      target: `${city} · current site: ${b.website || 'none on file'} · listing: ${e.SITE_URL.replace(/\/$/, '')}/business/${b.slug}${note ? ` · note: ${note}` : ''}`,
      tags: ['spotlight-owner', 'hgs-interest'] });
  }
  return redirect(`/owner/${t}?saved=hgs#hgs`, 303);
};
