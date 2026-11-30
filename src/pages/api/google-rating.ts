import type { APIRoute } from 'astro';
import { env } from '../../lib/util';
import { ensureGoogle, mapsKey, takeOne } from '../../lib/google';

// A listing page asks: may this visitor load the Google rating? Yes only for verified listings whose owner hasn't
// turned it off, for real browsers, and while the month's free allowance lasts. The rating itself comes from Google.
export const GET: APIRoute = async ({ url, locals, request }) => {
  const e = env(locals);
  const no = (why: string) => Response.json({ ok: false, why }, { headers: { 'cache-control': 'no-store' } });
  const slug = url.searchParams.get('slug') ?? '';
  if (!/^[a-z0-9-]{2,140}$/.test(slug)) return no('slug');
  if (/bot|crawl|spider|preview|headless|lighthouse|curl|python|go-http|wget|monitor/i.test(request.headers.get('user-agent') ?? '')) return no('bot');
  await ensureGoogle(e.DB);
  const b = await e.DB.prepare(`SELECT google_place_id AS pid FROM businesses WHERE slug = ? AND status = 'active' AND claimed = 1 AND google_off = 0 AND google_place_id IS NOT NULL`).bind(slug).first<{ pid: string }>();
  if (!b) return no('listing');
  const key = await mapsKey(e);
  if (!key) return no('key');
  if (!(await takeOne(e.DB))) return no('cap');
  return Response.json({ ok: true, key, placeId: b.pid }, { headers: { 'cache-control': 'no-store' } });
};
