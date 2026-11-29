import type { APIRoute } from 'astro';
import { rss } from '../../lib/digest';
import { duePosts, postTime } from '../../lib/social';

// Feeds HighLevel's Social Planner (RSS post). Posts are queued by the importer into daily time slots; each appears here once its time comes.
export const GET: APIRoute = async ({ locals }) => {
  const e = locals.runtime.env;
  const site = e.SITE_URL.replace(/\/$/, '');
  const posts = await duePosts(e.DB);
  const items = posts.map((p) => ({ guid: p.guid, title: p.title, link: p.link, description: p.description, image: p.image, pubDate: postTime(p.post_at).toUTCString(), kind: 'city' as const }));
  // The page's first post, always last in the feed so the Social Planner never sees an empty feed.
  items.push({ guid: 'welcome-2026-11', kind: 'city', link: `${site}/weekly`, image: `${site}/og.png`, pubDate: new Date('2026-11-29T15:30:00Z').toUTCString(),
    title: 'Broward Spotlight is now on Facebook and Instagram.',
    description: 'We post what\'s actually happening in Broward County: restaurant closures and reopenings from state inspection records, local businesses that just verified their listings, city news and what\'s on this week. Get it all in one free weekly email:' });
  return new Response(rss(site, 'Broward Spotlight', 'Broward County: restaurant closures and reopenings, newly verified local businesses, city news and what\'s happening this week.', '/feeds/social.xml', items),
    { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=300' } });
};
