import type { APIRoute } from 'astro';
import { ownerAccess } from '../../../lib/owner';
import { env, str } from '../../../lib/util';
import { mergeListings } from '../../../lib/merge';
import { nameKey } from '../../../lib/vet';

/** An owner with two listings for one business combines them, keeping the one they're on. Only listings they own, under the same name. */
export const POST: APIRoute = async ({ request, locals, redirect, cookies }) => {
  const e = env(locals);
  const f = await request.formData();
  const t = str(f.get('token'), 100);
  const { b, ok } = await ownerAccess<{ id: number; name: string; owner_email: string | null }>(e.DB, cookies, t, 'id, name, owner_email');
  if (!b || !ok || !b.owner_email) return new Response('Please sign in again to change this listing.', { status: 403 });
  const other = await e.DB.prepare(`SELECT id, name FROM businesses WHERE id = ? AND claimed = 1 AND lower(owner_email) = lower(?) AND status IN ('active', 'inactive')`)
    .bind(Number(f.get('other') ?? 0), b.owner_email).first<{ id: number; name: string }>();
  if (!other || nameKey(other.name) !== nameKey(b.name)) return new Response('That listing is not one of yours under this name.', { status: 400 });
  const r = await mergeListings(e.DB, b.id, other.id);
  if (!r.ok) return new Response(`Those two listings can't be combined: ${r.why}.`, { status: 400 });
  return redirect(`/owner/${t}?saved=merged`, 303);
};
