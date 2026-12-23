import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { previewByToken } from '../../../lib/previewlive';
import { recordActivity } from '../../../lib/previewact';
import { networkOf } from '../../../lib/visitor';

/**
 * Updates from a preview website about what a real visitor is doing on it (see lib/previewact.ts): time on the page, how far
 * they read, what they tapped. Sent by the page itself, often as the visitor leaves, so the answer is always empty and fast.
 * Nothing personal comes in and nothing is written for scanners, unsent previews or Charles's own views.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const done = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  try {
    const raw = (await request.text()).slice(0, 4000);
    const t = /"t"\s*:\s*"([a-f0-9]{20})"/.exec(raw)?.[1] ?? '';
    const e = env(locals);
    const r = t ? await previewByToken(e.DB, t) : null;
    if (r) await recordActivity(e, r, raw, request.headers.get('user-agent') ?? '', networkOf(request, locals));
  } catch (err) { console.log('preview activity failed', String(err)); }
  return done();
};
