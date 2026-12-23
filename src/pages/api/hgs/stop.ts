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
  const matched = email ? await stopByEmail(e.DB, email, reason).catch(() => 0) : 0;
  // Keep the shape of the latest message (field names only, never the values), so "is HighLevel reaching this?" can be answered from admin.
  await e.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_stop_last', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`)
    .bind(JSON.stringify({ at: new Date().toISOString(), reason, had_email: !!email, matched, fields: Object.keys(body).slice(0, 40), custom: Object.keys(body.customData ?? {}).slice(0, 10), workflow: typeof body.workflow?.name === 'string' ? body.workflow.name.slice(0, 80) : null })).run().catch(() => {});
  return new Response(null, { status: 204 });
};
