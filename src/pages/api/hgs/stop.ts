import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { stopByEmail } from '../../../lib/followups';

// HighLevel calls this when someone who was sent a preview replies, bounces, unsubscribes or reports spam
// (workflow "HGS - Stop follow-ups" in the Harper Growth Systems account). It can only ever switch follow-ups OFF for
// that inbox, and it answers the same way whatever it is sent, so it needs no key and gives nothing away.
export const POST: APIRoute = async ({ request, locals }) => {
  const e = env(locals);
  let body: Record<string, any> = {};
  try {
    const text = (await request.text()).slice(0, 20_000);
    if ((request.headers.get('content-type') ?? '').includes('json') || text.trim().startsWith('{')) body = JSON.parse(text);
    else body = Object.fromEntries(new URLSearchParams(text).entries());
  } catch { /* nothing usable */ }
  const pick = (...keys: string[]) => { for (const k of keys) { const v = k.split('.').reduce((o: any, p) => o?.[p], body); if (typeof v === 'string' && v.trim()) return v.trim(); } return ''; };
  const email = pick('email', 'contact.email', 'customData.email');
  const reason = pick('customData.reason', 'reason').toLowerCase().slice(0, 20);
  if (email) await stopByEmail(e.DB, email, reason).catch(() => 0);
  return new Response(null, { status: 204 });
};
