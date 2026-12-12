import type { APIRoute } from 'astro';
import { ownerAccess } from '../../../lib/owner';
import { env, str } from '../../../lib/util';

/** The owner has dealt with a visitor's report (fixed it or decided it was mistaken): close it. */
export const POST: APIRoute = async ({ request, locals, redirect, cookies }) => {
  const e = env(locals);
  const f = await request.formData();
  const t = str(f.get('token'), 100);
  const { b, ok } = await ownerAccess<{ id: number; owner_email: string | null; slug: string }>(e.DB, cookies, t, 'id, owner_email, slug');
  if (!b || !ok) return new Response('Please sign in again to change this listing.', { status: 403 });
  await e.DB.prepare(`UPDATE leads SET status = 'done', payload = json_set(payload, '$.outcome', 'closed by the owner') WHERE id = ? AND kind = 'correction' AND status = 'owner' AND json_extract(payload, '$.slug') = ?`)
    .bind(Number(str(f.get('id'))) || 0, b.slug).run();
  return redirect(`/owner/${t}?saved=1`, 303);
};
