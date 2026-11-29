import type { APIRoute } from 'astro';
import { getCityPhoto } from '../../../lib/cityphoto';

// Serves a city's credited Wikimedia Commons photo (cached in R2).
export const GET: APIRoute = async ({ params, locals, url }) => {
  const p = await getCityPhoto(locals.runtime.env, String(params.slug ?? ''), Number(url.searchParams.get('w')) || 1280);
  if (!p) return new Response('Not found', { status: 404 });
  return new Response(p.data, { headers: { 'content-type': p.type, 'cache-control': 'public, max-age=2592000', 'x-content-type-options': 'nosniff' } });
};
