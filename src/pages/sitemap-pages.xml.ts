import type { APIRoute } from 'astro';
import { listStories } from '../lib/stories';
import { sitePagePaths } from '../lib/pagelist';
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
  // The community blog: the front page, each topic that has posts, and every live post.
  const blog = await e.DB.prepare(`SELECT slug, topic FROM blog_posts WHERE status = 'live' ORDER BY id DESC LIMIT 5000`).all<{ slug: string; topic: string }>().catch(() => ({ results: [] as { slug: string; topic: string }[] }));
  urls.push('/blog/write');
  if (blog.results.length) urls.push('/blog', ...new Set(blog.results.map((p) => `/blog/topic/${p.topic}`)), ...blog.results.map((p) => `/blog/${p.slug}`));
  const unique = [...new Set(urls)];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${unique.map((u) => `<url><loc>${e.SITE_URL}${u}</loc></url>`).join('')}</urlset>`;
  return new Response(xml, { headers: { 'content-type': 'application/xml', 'cache-control': 'public, max-age=3600' } });
};
