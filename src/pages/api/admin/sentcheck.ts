import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { ensureFollowups } from '../../../lib/followups';
import { FREE_MAIL } from '../../../lib/hgs';

// Read-only check (admin sign-in required): every preview or site-down note sent, with what kind it was, where the
// address sits (free mailbox, the business's own website address, or somewhere else) and whether it bounced or got a
// reply. No addresses are returned. Used to see which kinds of sends bounce.
export const GET: APIRoute = async ({ locals }) => {
  const db = env(locals).DB;
  await ensureFollowups(db);
  const { results } = await db.prepare(`SELECT h.business_id AS id, b.name, h.sent_at, h.sent_kind, h.site_status, h.email, h.final_url, b.website, h.builder, h.fu_stop, h.fu_count, h.fu_hl, h.bounced_at, h.replied_at
    FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id WHERE h.sent_at IS NOT NULL ORDER BY h.sent_at DESC LIMIT 400`).all<any>();
  const root = (h: string) => h.replace(/^www\./, '').split('.').slice(-2).join('.');
  const rows = results.map((r) => {
    const domain = String(r.email ?? '').split('@')[1] ?? '';
    let host = '';
    try { const u = r.final_url ?? r.website; host = u ? new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase() : ''; } catch { /* none */ }
    const at = !domain ? 'none' : FREE_MAIL.test(String(r.email)) ? 'free' : host && root(host) === root(domain) ? 'own' : 'other';
    return { id: r.id, name: r.name, sent: String(r.sent_at).slice(0, 10), kind: r.sent_kind ?? (r.site_status === 'dead' ? 'site_down?' : 'preview?'), site: r.site_status, at, inbox: String(r.email ?? '').split('@')[0].slice(0, 12),
      stop: r.fu_stop, fu: Number(r.fu_count ?? 0), hl: r.fu_hl, bounced: !!r.bounced_at, replied: !!r.replied_at };
  });
  // The latest message HighLevel sent to /api/hgs/stop (field names only).
  let lastStop: unknown = null;
  try { const v = await db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_stop_last'`).first<{ value: string }>(); lastStop = v ? JSON.parse(v.value) : null; } catch { /* none yet */ }
  return Response.json({ n: rows.length, last_stop_message: lastStop, rows });
};
