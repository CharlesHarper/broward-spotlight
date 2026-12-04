import type { APIRoute } from 'astro';

/** Admin-only: fetch a URL the way the importer would (from Cloudflare), to look at a new data source. */
export const GET: APIRoute = async ({ url }) => {
  const u = url.searchParams.get('u') ?? '';
  if (!/^https?:\/\//.test(u)) return new Response('u= required', { status: 400 });
  const r = await fetch(u, { headers: { 'user-agent': url.searchParams.get('ua') ?? 'BrowardSpotlightCityFeeds/1.0 (+https://browardspotlight.com/how-it-works)', accept: '*/*' }, redirect: 'follow' }).catch((e) => null);
  if (!r) return new Response('fetch failed', { status: 502 });
  const body = await r.text();
  const max = Number(url.searchParams.get('n') ?? 60000);
  return new Response(`STATUS ${r.status} ${r.url}\nTYPE ${r.headers.get('content-type')}\nLENGTH ${body.length}\n\n${body.slice(0, max)}`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
};
