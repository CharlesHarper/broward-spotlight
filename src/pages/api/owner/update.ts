import type { APIRoute } from 'astro';
import { ownerAccess } from '../../../lib/owner';
import { ensureWhere } from '../../../lib/db';
import { env, str, normUrl, isEmail, ensureOwnerSince, ownerSinceValue } from '../../../lib/util';
export const POST: APIRoute = async ({ request, locals, redirect, cookies }) => {
  const e = env(locals);
  const f = await request.formData();
  const t = str(f.get('token'), 100);
  const { b, ok } = await ownerAccess<{ id: number; owner_email: string | null; address: string | null; zip: string | null }>(e.DB, cookies, t, 'id, owner_email, address, zip');
  if (!b || !ok) return new Response('Please sign in again to change this listing.', { status: 403 });
  const email = str(f.get('email'), 200);
  await e.DB.prepare(`UPDATE businesses SET phone = ?, website = ?, email = ?, hours = ?, description = ?, facebook = ?, instagram = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(str(f.get('phone'), 40) || null, normUrl(str(f.get('website'), 300)), isEmail(email) ? email : null, str(f.get('hours'), 500) || null,
      str(f.get('description'), 2000) || null, normUrl(str(f.get('facebook'), 300)), normUrl(str(f.get('instagram'), 300)), b.id).run();
  await ensureOwnerSince(e.DB);
  await e.DB.prepare(`UPDATE businesses SET owner_since = ? WHERE id = ?`).bind(ownerSinceValue(f.get('owner_since')), b.id).run();
  // Where customers find them. The owner decides whether the street is public; a corrected address is kept beside the
  // public-record one so the weekly county import doesn't overwrite it.
  const choice = str(f.get('street_choice'), 10);
  if (choice === 'show' || choice === 'hide') {
    await ensureWhere(e.DB);
    const addr = str(f.get('owner_address'), 160), zip = str(f.get('owner_zip'), 10).replace(/[^0-9-]/g, '');
    const changed = !!addr && addr.toLowerCase() !== (b.address ?? '').trim().toLowerCase();
    await e.DB.prepare(`UPDATE businesses SET street_choice = ?, service_area = ?, owner_address = ?, owner_zip = ? WHERE id = ?`)
      .bind(choice, str(f.get('service_area'), 10) === 'city' ? 'city' : 'county', changed ? addr : null, zip && zip !== (b.zip ?? '') ? zip : null, b.id).run();
  }
  return redirect(`/owner/${t}?saved=1`, 303);
};
