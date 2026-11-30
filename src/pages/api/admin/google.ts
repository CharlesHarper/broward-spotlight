import type { APIRoute } from 'astro';
import { env, str } from '../../../lib/util';
import { ensureGoogle, isMapsKey, isPlaceId, saveCap, saveMapsKey } from '../../../lib/google';

export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const db = e.DB;
  await ensureGoogle(db);
  const f = await request.formData();
  const action = str(f.get('action'), 20);
  const wantsJson = (request.headers.get('accept') ?? '').includes('application/json');
  const back = (msg: string) => wantsJson ? Response.json({ ok: true, msg }) : redirect(`/admin/google?msg=${encodeURIComponent(msg)}`, 303);
  const id = Number(str(f.get('id'))) || 0;
  if (action === 'key') {
    const key = str(f.get('key'), 80);
    if (key && !isMapsKey(key)) return back('That doesn\'t look like a Google Maps key (they start with AIza).');
    await saveMapsKey(db, key);
    return back(key ? 'Key saved.' : 'Key removed. Google ratings and maps are off.');
  }
  if (action === 'cap') { await saveCap(db, Number(str(f.get('cap'))) || 0); return back('Monthly limit saved.'); }
  if (action === 'match') {
    const pid = str(f.get('place_id'), 300);
    if (!id || !isPlaceId(pid)) return new Response('Bad request', { status: 400 });
    await db.prepare(`UPDATE businesses SET google_place_id = ? WHERE id = ? AND claimed = 1`).bind(pid, id).run();
    return back('Matched.');
  }
  if (action === 'clear') { await db.prepare(`UPDATE businesses SET google_place_id = NULL WHERE id = ?`).bind(id).run(); return back('Match removed.'); }
  if (action === 'off' || action === 'on') { await db.prepare(`UPDATE businesses SET google_off = ? WHERE id = ?`).bind(action === 'off' ? 1 : 0, id).run(); return back(action === 'off' ? 'Hidden on that listing.' : 'Showing on that listing.'); }
  return back('Unknown action.');
};
