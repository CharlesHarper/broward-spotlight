import type { APIRoute } from 'astro';
import { env, str, isEmail, ghl, looksLikeBot, normUrl, grantOwnership, grantAccess } from '../../lib/util';
import { CATEGORIES, CITY_NAMES, slugify } from '../../lib/shared';
import { vetSubmission, type Vet } from '../../lib/vet';

/**
 * "Add your business" with nobody in the loop. Each submission is checked on the spot (see lib/vet.ts):
 * already listed -> pointed to that listing; spam -> dropped; confirmed by its own website -> live as a normal listing;
 * can't be confirmed -> live with a "not yet confirmed" note until a later check confirms it.
 * If the check itself breaks, the submission waits in admin the old way so nothing is lost.
 */
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  if (looksLikeBot(f)) return redirect('/add-business?sent=1', 303);
  const bn = str(f.get('business_name'), 120), category = str(f.get('category'), 40), city = str(f.get('city'), 60);
  const email = str(f.get('email'), 200).toLowerCase(), name = str(f.get('name'), 80), phone = str(f.get('phone'), 40);
  if (!bn || !CATEGORIES.some((c) => c.slug === category) || !CITY_NAMES[city] || !isEmail(email) || !name || !phone) {
    return new Response('Please fill in the business name, category, city, phone, your name and email.', { status: 400 });
  }
  const website = normUrl(str(f.get('website'), 300));
  const isOwner = !!f.get('is_owner');
  const subtype = str(f.get('subtype'), 60) || null, address = str(f.get('address'), 160) || null, description = str(f.get('description'), 1500) || null;
  const lead = (status: 'new' | 'done', extra: Record<string, unknown>) => e.DB.prepare(
    `INSERT INTO leads (kind, name, email, phone, business_name, payload, status) VALUES ('add-business', ?, ?, ?, ?, ?, ?)`)
    .bind(name, email, phone, bn, JSON.stringify({ category, city, is_owner: isOwner, ...extra }), status).run();

  // A real person adds one or two. More than that in a day from one address is a script.
  const today = await e.DB.prepare(`SELECT COUNT(*) AS n FROM leads WHERE kind = 'add-business' AND email = ? AND created_at >= datetime('now', '-1 day')`).bind(email).first<{ n: number }>();
  if ((today?.n ?? 0) >= 3) return redirect('/add-business?no=limit', 303);

  let v: Vet | null = null;
  try { v = await vetSubmission(e.DB, { name: bn, citySlug: city, phone, website, email, description, subtype, address }); }
  catch (err) { console.log('vet failed', String(err)); }

  if (v?.outcome === 'reject') {
    await lead('done', { outcome: 'rejected', why: v.why });
    return redirect('/add-business?no=1', 303);
  }
  if (v?.outcome === 'duplicate') {
    await lead('done', { outcome: 'already listed', slug: v.slug, why: v.why });
    return redirect(`/add-business?dup=${encodeURIComponent(v.slug)}${isOwner && !v.claimed ? '&owner=1' : ''}`, 303);
  }

  const base = slugify(`${bn} ${CITY_NAMES[city]}`);
  let slug = base;
  for (let i = 2; await e.DB.prepare(`SELECT 1 FROM businesses WHERE slug = ?`).bind(slug).first(); i++) slug = `${base}-${i}`;
  // Safety valve: a burst of listings nobody could confirm is what a spam run looks like, so past 15 a day they wait for a person.
  const burst = v?.outcome === 'unverified'
    && ((await e.DB.prepare(`SELECT COUNT(*) AS n FROM businesses WHERE source = 'unverified' AND created_at >= datetime('now', '-1 day')`).first<{ n: number }>())?.n ?? 0) >= 15;
  if (burst) v = null;
  // No verdict means the check broke (or was switched off above): hold it for a person, exactly as before.
  const status = v ? 'active' : 'pending';
  const source = v?.outcome === 'unverified' ? 'unverified' : 'owner';
  const row = await e.DB.prepare(`INSERT INTO businesses (slug, name, category, subtype, address, city, city_slug, zip, phone, website, description, source, status, owner_email)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(slug, bn, category, subtype, address, CITY_NAMES[city], city, str(f.get('zip'), 10) || null, phone, website, description, source, status, !v && isOwner ? email : null)
    .first<{ id: number }>();

  if (!v || !row) {
    await lead('new', { slug, outcome: 'needs a look', why: burst ? 'unusually many unconfirmed listings today' : 'the automatic check could not run' });
    await ghl(e, 'business_submitted', { name, email, phone, business_name: bn, category, city: CITY_NAMES[city], is_owner: isOwner, tags: ['spotlight-new-business'] });
    return redirect('/add-business?sent=1', 303);
  }

  if (isOwner) {
    // Proof that the inbox belongs to the business (its own domain, or printed on its site) makes them the verified owner.
    // Otherwise they can still manage the listing they added, without the badge.
    if (v.outcome === 'verified' && v.ownerProof) await grantOwnership(e, row.id, email, name);
    else await grantAccess(e, row.id, email, name);
  }
  await lead('done', { slug, id: row.id, outcome: v.outcome === 'verified' ? 'live' : 'live, not yet confirmed', why: v.why });
  return redirect(`/add-business?live=${encodeURIComponent(slug)}${v.outcome === 'verified' ? '&ok=1' : ''}${isOwner ? '&owner=1' : ''}`, 303);
};
