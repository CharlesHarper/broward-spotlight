import type { APIRoute } from 'astro';
import { env, str, looksLikeBot } from '../../lib/util';
import { ipKey } from '../../lib/previewlive';
import { ensureLights, screenSpot, stripHouseNumbers } from '../../lib/lights';

const page = (title: string, msg: string, status = 400) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="font:17px/1.5 system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px"><h1 style="font-size:22px">${title}</h1><p>${msg}</p><p>Press your browser's Back button to fix it. Your text is still there.</p></body>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

/** A resident shares a holiday display, or a visitor reports one. Both are handled on the spot. */
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  await ensureLights(e.DB);
  const ip = await ipKey(request);
  if (str(f.get('action')) === 'report') {
    const id = Number(str(f.get('id'))) || 0;
    const row = await e.DB.prepare(`SELECT reports, reported_by FROM light_spots WHERE id = ? AND status = 'live'`).bind(id).first<{ reports: number; reported_by: string | null }>();
    // Two different visitors and it comes down; the same visitor reporting twice counts once.
    if (row && !(row.reported_by ?? '').includes(ip)) {
      const n = row.reports + 1;
      await e.DB.prepare(`UPDATE light_spots SET reports = ?, reported_by = ?, status = ? WHERE id = ?`).bind(n, `${row.reported_by ?? ''} ${ip}`.trim(), n >= 2 ? 'reported' : 'live', id).run();
    }
    return redirect('/holiday-lights?thanks=report#shared', 303);
  }
  if (looksLikeBot(f)) return redirect('/holiday-lights?thanks=1#shared', 303);
  if (!f.get('ok')) return page('Not added yet', 'Please tick the box confirming it is your own display or one that is open to the public.');
  const city = str(f.get('city'), 60);
  const title = str(f.get('title'), 120).replace(/\s+/g, ' ').trim();
  const place = stripHouseNumbers(str(f.get('place'), 200));
  const details = str(f.get('details'), 800).replace(/\s+/g, ' ').trim();
  const why = screenSpot(city, title, place, details);
  if (why) return page('Not added yet', `This can't go up as written: ${why}.`);
  const today = await e.DB.prepare(`SELECT COUNT(*) AS n FROM light_spots WHERE ip = ? AND created_at >= datetime('now', '-1 day')`).bind(ip).first<{ n: number }>();
  if ((today?.n ?? 0) >= 3) return page('That is plenty for today', 'You can share three displays a day. Come back tomorrow to add more.', 429);
  const dup = await e.DB.prepare(`SELECT 1 FROM light_spots WHERE city_slug = ? AND lower(place) = lower(?) AND status = 'live' LIMIT 1`).bind(city, place).first();
  if (!dup) await e.DB.prepare(`INSERT INTO light_spots (city_slug, title, place, details, ip) VALUES (?, ?, ?, ?, ?)`).bind(city, title, place, details, ip).run();
  return redirect('/holiday-lights?thanks=1#shared', 303);
};
