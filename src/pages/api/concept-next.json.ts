import type { APIRoute } from 'astro';
import { env } from '../../lib/util';
import { conceptNext } from '../../lib/concepts';

/**
 * For the weekly run that designs concept websites for new food businesses (lib/concepts.ts): which places are next and
 * how many to build this week. Names, cities and kinds only, all of which the public "New & coming soon" page already
 * shows. No phone numbers, no email addresses, no streets.
 */
export const GET: APIRoute = async ({ locals }) => {
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };
  try { return new Response(JSON.stringify(await conceptNext(env(locals).DB)), { headers }); }
  catch (err) { console.log('concept-next failed', String(err)); return new Response(JSON.stringify({ error: 'unavailable' }), { status: 503, headers }); }
};
