import type { APIRoute } from 'astro';

// Photos copied from a prospect's own website for their private concept preview.
export const GET: APIRoute = async ({ params, locals }) => {
  const env = locals.runtime.env;
  const t = String(params.token ?? ''), n = String(params.n ?? '');
  if (!/^[a-f0-9]{20}$/.test(t) || !/^\d{1,2}$/.test(n)) return new Response('Not found', { status: 404 });
  const live = await env.DB.prepare(`SELECT 1 FROM hgs_prospects WHERE token = ? AND picked_at > datetime('now', '-60 days')`).bind(t).first();
  if (!live) return new Response('Not found', { status: 404 });
  const obj = await env.PHOTOS?.get(`hgs/${t}/${n}`);
  if (!obj) return new Response('Not found', { status: 404 });
  return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType ?? 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff' } });
};
