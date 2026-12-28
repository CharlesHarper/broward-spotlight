import type { APIRoute } from 'astro';
import { listStories } from '../lib/stories';
import { sitePagePaths } from '../lib/pagelist';
import { hubInfo, keepHubPath } from '../lib/hubquality';
export const GET: APIRoute = async ({ locals }) => {
  const e = locals.runtime.env;
  const urls = await sitePagePaths(e.DB);
  // Spotlight stories from the HighLevel blog, shown on this site at /post/<slug>.
  const stories = await listStories(200).catch(() => []);
  if (stories.length) urls.push('/stories', ...stories.map((st) => `/post/${st.slug}`));
  // Updates written by verified owners, each under its listing.
  const posts = await e.DB.prepare(`SELECT b.slug AS bslug, p.slug FROM owner_posts p JOIN businesses b ON b.id = p.business_id WHERE p.status = 'live' AND b.status = 'active' ORDER BY p.id DESC LIMIT 2000`)
    .all<{ bslug: string; slug: string }>().catch(() => ({ results: [] as { bslug: string; slug: string }[] }));
  urls.push(...posts.results.map((p) => `/business/${p.bslug}/updates/${p.slug}`));
  // City list pages with fewer than three listings that have anything to show are left out (see src/lib/hubquality.ts).
  const unique = [...new Set(urls)].filter(keepHubPath(await hubInfo(e.DB)));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${unique.map((u) => `<url><loc>${e.SITE_URL}${u}</loc></url>`).join('')}</urlset>`;
  return new Response(xml, { headers: { 'content-type': 'application/xml', 'cache-control': 'public, max-age=3600' } });
};
