import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { previewByToken, sendPreviewLead, ipKey } from '../../../lib/previewlive';

const s = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** A request from a preview website's form or chat. Goes to the business's inbox once the preview was sent to them. */
export const POST: APIRoute = async ({ request, locals }) => {
  const e = env(locals);
  const j = await request.json().catch(() => null) as Record<string, unknown> | null;
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  if (!j) return json({ ok: false, error: 'Something went wrong. Please try again.' }, 400);
  // Bots fill the hidden field or submit instantly.
  if (s(j.hp, 100) || (Number(j.ts) && Date.now() - Number(j.ts) < 2500)) return json({ ok: true, delivered: false, reason: 'preview' });
  const r = await previewByToken(e.DB, s(j.t, 40));
  if (!r) return json({ ok: false, error: 'This preview link has expired.' }, 404);
  const lead = {
    source: j.source === 'chat' ? 'chat' as const : 'form' as const,
    name: s(j.name, 80), phone: s(j.phone, 40), email: s(j.email, 120).toLowerCase(), service: s(j.service, 120),
    message: String(j.message ?? '').trim().slice(0, 1500),
  };
  if (!lead.name || (!lead.phone && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(lead.email))) return json({ ok: false, error: 'Please add your name and a phone number or email.' }, 400);
  const out = await sendPreviewLead(e, r, lead, await ipKey(request), j.me === true || j.me === '1', e.SITE_URL.replace(/\/$/, ''));
  return json({ ok: true, ...out });
};
