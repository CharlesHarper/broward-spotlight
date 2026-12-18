import type { APIRoute } from 'astro';
import { rss } from '../../lib/digest';
import { instagramPosts, postTime } from '../../lib/social';

// Feeds HighLevel's Social Planner for Instagram only. Same posts as /feeds/social.xml, written for Instagram:
// no web address in the caption (see instagramPosts), at most three a day, no reposted headlines.
export const GET: APIRoute = async ({ locals }) => {
  const e = locals.runtime.env;
  const site = e.SITE_URL.replace(/\/$/, '');
  const posts = await instagramPosts(e.DB);
  const items = posts.map((p) => ({ guid: `ig-${p.guid}`, title: p.title, link: '', description: p.description, image: p.image, pubDate: postTime(p.post_at).toUTCString(), kind: 'city' as const }));
  // Always last, so the Social Planner never sees an empty feed.
  items.push({ guid: 'ig-welcome-2026-12', kind: 'city', link: '', image: `${site}/og.png`, pubDate: new Date('2026-12-17T15:30:00Z').toUTCString(),
    title: 'Broward Spotlight',
    description: 'Restaurant inspections in plain words, newly verified local businesses and what\'s on this weekend across Broward County. Full details: tap the link in our profile.' });
  return new Response(rss(site, 'Broward Spotlight on Instagram', 'Broward County: restaurant inspections, newly verified local businesses and what\'s on this weekend.', '/feeds/instagram.xml', items),
    { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=300' } });
};
