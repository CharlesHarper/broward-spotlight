import type { APIRoute } from 'astro';
import { env, str, isEmail, ghl, looksLikeBot, grantOwnership } from '../../lib/util';
import { ensureWhere } from '../../lib/db';
import { loginLink } from '../../lib/owner';
import { siteHost, SHARED_HOST } from '../../lib/vet';

/** Categories where hiding the address would hurt a real storefront, so a stranger's request isn't applied automatically. */
const NEEDS_A_LOOK = new Set(['restaurants', 'hotels', 'retail', 'fitness', 'education', 'health']);

export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  const slug = str(f.get('slug'), 120);
  if (looksLikeBot(f)) return redirect(`/business/${slug}?sent=correction`, 303);
  const hide = !!f.get('hide_street');
  const details = str(f.get('details'), 2000) || (hide ? 'The street address is a home address. Please hide it.' : ''), email = str(f.get('email'), 200).toLowerCase();
  if (!details || !isEmail(email)) return new Response('Please describe the mistake and add your email.', { status: 400 });
  const b = await e.DB.prepare(`SELECT id, slug, name, category, claimed, owner_email, owner_token, website, contact_email FROM businesses WHERE slug = ?`).bind(slug)
    .first<{ id: number; slug: string; name: string; category: string; claimed: number; owner_email: string | null; owner_token: string | null; website: string | null; contact_email: string | null }>();
  // A home address comes down right away, with nobody in the loop: privacy first, and the owner can put it back.
  // Not when the listing has a verified owner (they decide, in their editor) or is a storefront kind of business.
  let outcome = '';
  if (hide && b) {
    const isOwner = !!b.owner_email && b.owner_email.toLowerCase() === email;
    if (isOwner || (!b.claimed && !NEEDS_A_LOOK.has(b.category))) {
      await ensureWhere(e.DB);
      await e.DB.prepare(`UPDATE businesses SET street_choice = 'hide', service_area = COALESCE(service_area, ?), updated_at = datetime('now') WHERE id = ?`).bind(isOwner ? 'county' : 'city', b.id).run();
      outcome = 'street address hidden automatically';
    } else outcome = b.claimed ? 'not applied: the verified owner controls this listing' : 'not applied: storefront category, needs a look';
  }
  // A report from the business itself (its owner, the address on its website, or an address at its own domain) doesn't need us:
  // we send them their listing editor and they fix it on the spot. Same proof as an instant claim.
  if (b && !outcome.startsWith('street address hidden')) {
    const host = siteHost(b.website);
    const isOwner = !!b.owner_email && b.owner_email.toLowerCase() === email;
    const isBusiness = isOwner || (!!b.contact_email && b.contact_email.toLowerCase() === email) || (!!host && !SHARED_HOST.test(host) && email.endsWith('@' + host));
    if (isBusiness && isOwner && b.owner_token) {
      const url = await loginLink(e.DB, e.SITE_URL, email, 7 * 24 * 60, b.owner_token);
      await ghl(e, 'owner_login', { email, name: '', business_name: b.name, owner_url: url });
      outcome = 'sent the owner a link to their editor to fix it';
    } else if (isBusiness && !b.claimed) {
      await grantOwnership(e, b.id, email);
      outcome = 'from the business itself: verified them as owner and sent their editor';
    }
  }
  const auto = outcome.startsWith('street address hidden') || outcome.startsWith('sent the owner') || outcome.startsWith('from the business');
  await e.DB.prepare(`INSERT INTO leads (kind, email, business_name, payload, status) VALUES ('correction', ?, ?, ?, ?)`)
    .bind(email, b?.name ?? slug, JSON.stringify({ slug, details, ...(outcome ? { outcome } : {}) }), auto ? 'done' : 'new').run();
  if (!auto) await ghl(e, 'correction_reported', { email, business_name: b?.name, details, business_url: new URL(`/business/${slug}`, e.SITE_URL).toString(), tags: ['spotlight-correction'] });
  const sent = outcome.startsWith('street address hidden') ? 'hidden' : auto ? 'owner-fix' : 'correction';
  return redirect(`/business/${b?.slug ?? slug}?sent=${sent}`, 303);
};
