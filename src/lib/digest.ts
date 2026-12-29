import { closedSql, outcomeSql } from './shared';
import { cityPhotoUrl } from '../data/cities';
import { eventDay, CIVIC, OUTSIDE } from './citynews';

export interface DigestItem { guid: string; title: string; link: string; description: string; pubDate: string; image: string | null; kind: 'event' | 'news' | 'inspections' | 'city' }

const abs = (site: string, p: string | null) => (p ? (p.startsWith('http') ? p : `${site}${p}`) : null);

/**
 * Inspection counts for a date window, overall and per city, by how each visit ended (never by badge colour):
 * `passed`, `flagged` (a warning or a follow-up still open) and `closedVisits` (visits that ended with the business closed).
 * `closed` is different: the number of BUSINESSES ordered closed in the window, each counted once.
 */
export async function inspectionWindow(db: D1Database, from: string, to: string) {
  const [outcomes, shut] = await db.batch([
    db.prepare(`SELECT b.city_slug AS city, ${outcomeSql('i.disposition')} AS outcome, COUNT(*) AS n FROM inspections i JOIN businesses b ON b.id = i.business_id
      WHERE i.date >= ? AND i.date < ? GROUP BY b.city_slug, outcome`).bind(from, to),
    // Businesses ordered closed, each counted once (rechecks of the same closure are separate visits, not new closures).
    db.prepare(`SELECT b.city_slug AS city, COUNT(DISTINCT i.business_id) AS n FROM inspections i JOIN businesses b ON b.id = i.business_id
      WHERE i.date >= ? AND i.date < ? AND ${closedSql('i.disposition')} GROUP BY b.city_slug`).bind(from, to),
  ]);
  const blank = () => ({ passed: 0, flagged: 0, closedVisits: 0, total: 0, closed: 0 });
  const byCity: Record<string, ReturnType<typeof blank>> = {};
  const all = blank();
  const KEY = { passed: 'passed', flagged: 'flagged', closed: 'closedVisits' } as const;
  for (const r of outcomes.results as { city: string | null; outcome: string; n: number }[]) {
    const k = KEY[r.outcome as keyof typeof KEY] ?? null;
    const c = (byCity[r.city ?? ''] ??= blank());
    c.total += r.n; all.total += r.n;
    if (k) { c[k] += r.n; all[k] += r.n; }
  }
  for (const r of shut.results as { city: string | null; n: number }[]) { (byCity[r.city ?? ''] ??= blank()).closed += r.n; all.closed += r.n; }
  return { all, byCity };
}

/**
 * The weekly email's items: the inspection roundup, upcoming events and recent news.
 * HighLevel's RSS schedule sends whatever is new since its last send, so each item is dated when it first appeared.
 */
export async function weeklyItems(db: D1Database, site: string): Promise<DigestItem[]> {
  const now = new Date();
  const from = new Date(now.getTime() - 7 * 864e5).toISOString().slice(0, 10);
  const to = now.toISOString().slice(0, 10);
  const insp = await inspectionWindow(db, from, to);
  const items: DigestItem[] = [];
  if (insp.all.total) {
    items.push({ guid: `inspections-${to}`, kind: 'inspections', link: `${site}/inspections`, image: `${site}/og.png`, pubDate: now.toUTCString(),
      title: `Restaurant inspections this week: ${insp.all.passed.toLocaleString()} passed, ${insp.all.flagged.toLocaleString()} warnings, ${insp.all.closed.toLocaleString()} ordered closed`,
      description: `Florida inspectors visited ${insp.all.total.toLocaleString()} Broward food businesses in the last seven days. See which ones got warnings or were ordered closed, explained in plain words.` });
  }
  const { results: ev } = await db.prepare(`SELECT i.*, c.name AS city_name FROM city_items i JOIN cities c ON c.slug = i.city_slug WHERE i.kind = 'event'
    AND i.starts_at >= datetime('now', '-5 hours') AND i.starts_at < datetime('now', '+10 days') ORDER BY i.starts_at LIMIT 60`).all<any>();
  // A few per city so one busy calendar doesn't fill the email.
  const perCity: Record<string, number> = {};
  for (const e of ev) {
    if ((perCity[e.city_slug] = (perCity[e.city_slug] ?? 0) + 1) > 3) continue;
    if (CIVIC.test(e.title)) continue;                                   // government meetings stay on the city pages
    items.push({ guid: `ev-${e.id}`, kind: 'event', link: e.url, image: abs(site, cityPhotoUrl(e.city_slug, 640)), pubDate: new Date((e.fetched_at as string).replace(' ', 'T') + 'Z').toUTCString(),
      title: `${eventDay(e.starts_at)} · ${e.city_name}: ${e.title}`, description: [e.time_text, (e.location ?? '').split('\n')[0]].filter(Boolean).join(' · ') || `Upcoming in ${e.city_name}.` });
    if (items.filter((x) => x.kind === 'event').length >= 14) break;
  }
  const { results: nw } = await db.prepare(`SELECT i.*, c.name AS city_name FROM city_items i LEFT JOIN cities c ON c.slug = i.city_slug WHERE i.kind = 'news'
    AND i.published_at >= datetime('now', '-7 days') ORDER BY i.published_at DESC LIMIT 40`).all<any>();
  const seen: Record<string, number> = {};
  for (const n of nw) {
    if (n.city_slug === 'broward' && OUTSIDE.test(n.title)) continue;     // Miami-Dade or Palm Beach story from a regional feed
    const k = n.city_slug + n.source;
    if ((seen[k] = (seen[k] ?? 0) + 1) > 2) continue;
    items.push({ guid: `news-${n.id}`, kind: 'news', link: n.url, image: abs(site, cityPhotoUrl(n.city_slug, 640)), pubDate: new Date((n.fetched_at as string).replace(' ', 'T') + 'Z').toUTCString(),
      title: `${n.city_name ?? 'Broward'}: ${n.title}`, description: n.source ?? '' });
    if (items.filter((x) => x.kind === 'news').length >= 10) break;
  }
  return items;
}

export function rss(site: string, title: string, description: string, selfPath: string, items: DigestItem[]) {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${esc(title)}</title>
<link>${site}/</link>
<description>${esc(description)}</description>
<language>en-us</language>
<image><url>${site}/og.png</url><title>${esc(title)}</title><link>${site}/</link></image>
<atom:link href="${site}${selfPath}" rel="self" type="application/rss+xml" />
${items.map((i) => `<item>
<title>${esc(i.title)}</title>
${i.link ? `<link>${esc(i.link)}</link>
` : ''}<guid isPermaLink="false">${esc(i.guid)}</guid>
<pubDate>${i.pubDate}</pubDate>
<description>${esc(i.description)}</description>${i.image ? `
<enclosure url="${esc(i.image)}" type="image/jpeg" length="0" />
<media:content url="${esc(i.image)}" medium="image" />` : ''}
</item>`).join('\n')}
</channel>
</rss>`;
}
