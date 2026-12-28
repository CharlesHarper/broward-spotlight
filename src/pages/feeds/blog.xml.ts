import type { APIRoute } from 'astro';
import { rss, type DigestItem } from '../../lib/digest';
import { blogList, blogTopic, byline } from '../../lib/blog';
import { excerpt } from '../../lib/ownerposts';
import { cityPhotoUrl } from '../../data/cities';

// The community blog as a feed: the newest 30 posts, for feed readers and anything else that follows new writing.
export const GET: APIRoute = async ({ locals }) => {
  const e = locals.runtime.env;
  const site = e.SITE_URL.replace(/\/$/, '');
  const { posts } = await blogList(e.DB, { per: 30 });
  const items: DigestItem[] = posts.map((p) => {
    const photo = p.city_slug ? cityPhotoUrl(p.city_slug) : null;
    return { guid: `blog-${p.id}`, title: p.title, link: `${site}/blog/${p.slug}`, description: `${excerpt(p.body, 300)} By ${byline(p)}, in ${blogTopic(p.topic)?.label ?? 'Community'}.`,
      pubDate: new Date(p.created_at.replace(' ', 'T') + 'Z').toUTCString(), image: photo ? `${site}${photo}` : null, kind: 'news' };
  });
  return new Response(rss(site, 'Broward community blog', 'Posts written by people who live and work in Broward County, Florida.', '/feeds/blog.xml', items),
    { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=900' } });
};
