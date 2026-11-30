import type { APIRoute } from 'astro';
import { env, str } from '../../../lib/util';
import { ownerAccess } from '../../../lib/owner';
import { ensureGoogle, isPlaceId } from '../../../lib/google';

// The signed-in owner links their Google listing, or turns the Google rating on or off for their page.
export const POST: APIRoute = async ({ request, locals, redirect, cookies }) => {
  const e = env(locals);
  const f = await request.formData();
  const t = str(f.get('token'), 100);
  const wantsJson = (request.headers.get('accept') ?? '').includes('application/json');
  const { b, ok } = await ownerAccess(e.DB, cookies, t);
  if (!b || !ok) return new Response('Please sign in again to change this listing.', { status: 403 });
  await ensureGoogle(e.DB);
  const action = str(f.get('action'), 20);
  if (action === 'match') {
    const pid = str(f.get('place_id'), 300);
    if (!isPlaceId(pid)) return new Response('Bad place', { status: 400 });
    await e.DB.prepare(`UPDATE businesses SET google_place_id = ? WHERE id = ?`).bind(pid, b.id).run();
  } else if (action === 'off' || action === 'on') {
    await e.DB.prepare(`UPDATE businesses SET google_off = ? WHERE id = ?`).bind(action === 'off' ? 1 : 0, b.id).run();
  } else if (action === 'clear') {
    await e.DB.prepare(`UPDATE businesses SET google_place_id = NULL WHERE id = ?`).bind(b.id).run();
  } else return new Response('Unknown action', { status: 400 });
  return wantsJson ? Response.json({ ok: true }) : redirect(`/owner/${t}?saved=1#google`, 303);
};
