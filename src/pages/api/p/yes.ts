import type { APIRoute } from 'astro';
import { env, ghl } from '../../../lib/util';
import { previewByToken } from '../../../lib/previewlive';
import { CITY_NAMES } from '../../../lib/shared';

const s = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * The owner taps "Yes, I want this" on their preview website. It is saved on the prospect and Charles is alerted
 * through HighLevel right away, so a yes never depends on the owner writing an email. A second call adds their phone.
 * Charles's own views (me=1) and anything that looks automated don't alert.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const e = env(locals);
  const j = await request.json().catch(() => null) as Record<string, unknown> | null;
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  if (!j) return json({ ok: false }, 400);
  const r = await previewByToken(e.DB, s(j.t, 40));
  if (!r) return json({ ok: false, error: 'This preview link has expired.' }, 404);
  if (j.me === true || j.me === '1' || s(j.hp, 100) || (Number(j.ts) && Date.now() - Number(j.ts) < 2500)) return json({ ok: true, alerted: false });
  await e.DB.prepare(`ALTER TABLE hgs_prospects ADD COLUMN wants_at TEXT`).run().catch(() => {});
  await e.DB.prepare(`ALTER TABLE hgs_prospects ADD COLUMN wants_phone TEXT`).run().catch(() => {});
  const row = await e.DB.prepare(`SELECT wants_at, wants_phone FROM hgs_prospects WHERE token = ?`).bind(r.token).first<{ wants_at: string | null; wants_phone: string | null }>();
  const phone = s(j.phone, 40).replace(/[^\d+()\-.\s]/g, '');
  const firstYes = !row?.wants_at;
  const newPhone = phone.replace(/\D/g, '').length >= 10 && phone !== (row?.wants_phone ?? '');
  if (!firstYes && !newPhone) return json({ ok: true, alerted: false });
  await e.DB.prepare(`UPDATE hgs_prospects SET wants_at = COALESCE(wants_at, datetime('now')), wants_phone = COALESCE(?, wants_phone) WHERE token = ?`).bind(newPhone ? phone : null, r.token).run();
  const site = e.SITE_URL.replace(/\/$/, '');
  const city = r.city_slug && CITY_NAMES[r.city_slug] ? CITY_NAMES[r.city_slug] : 'Broward County';
  const alerted = await ghl(e, 'hgs_preview_yes', { name: r.name, email: (r.email ?? '').toLowerCase(), phone: newPhone ? phone : (r.phone ?? ''), business_name: r.name,
    interest: firstYes ? 'YES: tapped "I want this" on their preview website ($197/month offer). Call or email them today.' : 'Added a phone number after tapping "I want this" on their preview website.',
    target: `${city} · best number: ${newPhone ? phone : 'not given yet'} · listing phone: ${r.phone || 'none'} · preview: ${site}/p/${r.token}?me=1`,
    tags: ['hgs-interest', 'hgs-yes'] });
  return json({ ok: true, alerted });
};
