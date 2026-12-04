import type { APIRoute } from 'astro';
import { hubFacts } from '../../../lib/hubfacts';
import { findSubcat } from '../../../lib/subcats';

/** Admin-only: the facts a list page is built from, or the error that kept them off the page. */
export const GET: APIRoute = async ({ url, locals }) => {
  const db = locals.runtime.env.DB;
  const category = url.searchParams.get('category') ?? '';
  const sub = url.searchParams.get('sub') ? findSubcat(category, url.searchParams.get('sub')!) : null;
  const city = url.searchParams.get('city') || null;
  try {
    const t = Date.now();
    const f = await hubFacts(db, { city, category, sub });
    return Response.json({ ms: Date.now() - t, f }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return new Response(`ERROR ${String((e as Error)?.message ?? e)}\n${String((e as Error)?.cause ?? '')}`, { status: 500, headers: { 'content-type': 'text/plain' } });
  }
};
