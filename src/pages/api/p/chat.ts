import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { previewByToken, chatReply, ipKey } from '../../../lib/previewlive';

/** The preview website's chat assistant. Returns { reply: null } when AI is unavailable; the page then answers with its script. */
export const POST: APIRoute = async ({ request, locals }) => {
  const e = env(locals) as Env & { AI?: unknown };
  const j = await request.json().catch(() => null) as { t?: string; messages?: { role: string; content: string }[] } | null;
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const r = j?.t ? await previewByToken(e.DB, String(j.t)) : null;
  if (!r) return json({ reply: null }, 404);
  const history = (Array.isArray(j?.messages) ? j!.messages : [])
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content.trim().slice(0, 500) }))
    .slice(-8);
  if (!history.length || history[history.length - 1].role !== 'user') return json({ reply: null }, 400);
  const reply = await chatReply(e as any, r, history, await ipKey(request)).catch(() => null);
  return json({ reply });
};
