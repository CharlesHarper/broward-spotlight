import type { APIRoute } from 'astro';
import { listStories } from '../lib/stories';
import { sitePagePaths } from '../lib/pagelist';
export const GET: APIRoute = async ({ locals }) => {
  const e = locals.runtime.env;
  const urls = await sitePagePaths(e.DB);
  // Spotlight stories from the HighLevel blog, shown on this site at /post/<slug>.
  const stories = await listStories(200).catch(() => []);
  if (stories.length) urls.push('/stories', ...stories.map((st) => `/post/${st.slug}`));
  const unique = [...new Set(urls)];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${unique.map((u) => `<url><loc>${e.SITE_URL}${u}</loc></url>`).join('')}</urlset>`;
  return new Response(xml, { headers: { 'content-type': 'application/xml', 'cache-control': 'public, max-age=3600' } });
};
