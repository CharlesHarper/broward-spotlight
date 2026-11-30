import type { APIRoute } from 'astro';
import { ownerAccess } from '../../../lib/owner';
import { env, str, normUrl, isEmail, ensureOwnerSince, ownerSinceValue } from '../../../lib/util';
export const POST: APIRoute = async ({ request, locals, redirect, cookies }) => {
  const e = env(locals);
  const f = await request.formData();
  const t = str(f.get('token'), 100);
  const { b, ok } = await ownerAccess(e.DB, cookies, t);
  if (!b || !ok) return new Response('Please sign in again to change this listing.', { status: 403 });
  const email = str(f.get('email'), 200);
  await e.DB.prepare(`UPDATE businesses SET phone = ?, website = ?, email = ?, hours = ?, description = ?, facebook = ?, instagram = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(str(f.get('phone'), 40) || null, normUrl(str(f.get('website'), 300)), isEmail(email) ? email : null, str(f.get('hours'), 500) || null,
      str(f.get('description'), 2000) || null, normUrl(str(f.get('facebook'), 300)), normUrl(str(f.get('instagram'), 300)), b.id).run();
  await ensureOwnerSince(e.DB);
  await e.DB.prepare(`UPDATE businesses SET owner_since = ? WHERE id = ?`).bind(ownerSinceValue(f.get('owner_since')), b.id).run();
  return redirect(`/owner/${t}?saved=1`, 303);
};
