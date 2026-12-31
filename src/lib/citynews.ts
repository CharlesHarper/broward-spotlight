// Local news and events for each city, read from the city's own official website feeds.
// Most Broward cities run CivicPlus sites, which publish standard RSS for "News Flash" and the calendar.
// Others publish WordPress feeds. Feeds are found automatically and re-checked weekly.

import { CITY_NAMES } from './shared';
import { PICKS } from '../data/holiday-picks';
import { CITY_PICKS } from '../data/city-picks';

// Official sites. Where a city has used more than one address, both are listed and the first that answers wins.
export const CITY_SITES: Record<string, string | string[]> = {
  'coconut-creek': 'www.coconutcreek.net',
  'cooper-city': ['www.coopercity.gov', 'www.coopercityfl.org'],
  'coral-springs': 'www.coralsprings.gov',
  'dania-beach': 'daniabeachfl.gov',
  davie: 'www.davie-fl.gov',
  'deerfield-beach': ['www.deerfield-beach.com', 'www.deerfield-beachfl.gov'],
  'fort-lauderdale': 'www.fortlauderdale.gov',
  'hallandale-beach': ['www.hallandalebeachfl.gov', 'www.cohb.org'],
  'hillsboro-beach': 'www.townofhillsborobeach.com',
  hollywood: 'www.hollywoodfl.org',
  'lauderdale-by-the-sea': 'www.lbts-fl.gov',
  'lauderdale-lakes': ['www.lauderdalelakes.org', 'www.lauderdalelakesfl.gov'],
  lauderhill: 'www.lauderhill-fl.gov',
  'lighthouse-point': 'www.lighthousepoint.com',
  margate: 'www.margatefl.com',
  miramar: 'www.miramarfl.gov',
  'north-lauderdale': ['www.nlauderdale.org', 'www.northlauderdalefl.gov'],
  'oakland-park': 'www.oaklandparkfl.gov',
  parkland: 'www.cityofparkland.org',
  'pembroke-park': 'www.tppfl.gov',
  'pembroke-pines': 'www.ppines.com',
  plantation: 'www.plantation.org',
  'pompano-beach': 'www.pompanobeachfl.gov',
  'sea-ranch-lakes': ['www.searanchlakesflorida.gov', 'www.searanchlakesfl.gov'],
  'southwest-ranches': 'www.southwestranches.org',
  sunrise: 'www.sunrisefl.gov',
  tamarac: 'www.tamarac.org',
  'west-park': ['www.cityofwestpark.org', 'www.westparkfl.gov'],
  weston: 'www.westonfl.org',
  'wilton-manors': 'www.wiltonmanors.com',
  'unincorporated-broward': 'www.broward.org',
};

const UA = 'BrowardSpotlightCityFeeds/1.0 (+https://browardspotlight.com/how-it-works)';

export interface FeedItem {
  title: string; link: string; pubDate: string | null; description: string;
  eventDates: string | null; eventTimes: string | null; location: string | null;
}

const decode = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const text = (s: string) => decode(decode(s)).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s+/g, '\n').trim();
const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? text(m[1]) : null;
};

/** A small RSS reader (Workers have no DOM parser). */
export function parseRss(xml: string): FeedItem[] {
  if (!/<rss|<channel/i.test(xml)) return [];
  return [...xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map(([it]) => ({
    title: tag(it, 'title') ?? '',
    link: tag(it, 'link') ?? '',
    pubDate: tag(it, 'pubDate'),
    description: tag(it, 'description') ?? '',
    eventDates: tag(it, 'calendarEvent:EventDates'),
    eventTimes: tag(it, 'calendarEvent:EventTimes'),
    location: tag(it, 'calendarEvent:Location'),
  })).filter((i) => i.title && /^https?:\/\//.test(i.link));
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** "December 2, 2026" → "2026-12-02" */
function day(s: string): string | null {
  const m = s.toLowerCase().match(/([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return null;
  const mi = MONTHS.findIndex((x) => x.startsWith(m[1].slice(0, 3)));
  return mi < 0 ? null : `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}
/** "04:00 PM" → "16:00" */
function clock(s: string): string | null {
  const m = s.match(/(\d{1,2}):(\d{2})\s*([AP]M)/i);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3].toUpperCase() === 'PM') h += 12;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

/** Granicus Vision calendars put the date in the title: "Council Meeting (11/23/2026 6:00 PM - 11:00 PM)". */
const TITLE_DATE = /\s*\((\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}:\d{2}\s*[AP]M))?(?:\s*-\s*(?:(\d{1,2})\/(\d{1,2})\/(\d{4}))?\s*(\d{1,2}:\d{2}\s*[AP]M)?)?\)\s*$/i;
export const eventTitle = (t: string) => t.replace(TITLE_DATE, '').trim();
function whenFromTitle(t: string) {
  const m = t.match(TITLE_DATE);
  if (!m) return null;
  const ymd = (y: string, mo: string, d: string) => `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const d1 = ymd(m[3], m[1], m[2]);
  const d2 = m[7] ? ymd(m[7], m[5], m[6]) : null;
  const t1 = m[4] ? clock(m[4]) : null, t2 = m[8] ? clock(m[8]) : null;
  return {
    starts: `${d1} ${t1 ?? '00:00'}`,
    ends: d2 ? `${d2} ${t2 ?? '23:59'}` : t2 ? `${d1} ${t2}` : null,
    timeText: t1 ? [m[4], m[8]].filter(Boolean).join(' - ').toUpperCase() : null,
  };
}

export function eventWhen(i: FeedItem): { starts: string; ends: string | null; timeText: string | null } | null {
  const fromTitle = !i.eventDates && !/Event dates?:/i.test(i.description) ? whenFromTitle(i.title) : null;
  if (fromTitle) return fromTitle;
  const src = i.eventDates ?? (i.description.match(/Event dates?:\s*([^\n]+)/i)?.[1] ?? '');
  const parts = src.split(/\s+-\s+/);
  const d1 = day(parts[0] ?? ''), d2 = parts[1] ? day(parts[1]) : null;
  if (!d1) return null;
  const times = i.eventTimes ?? (i.description.match(/Event Time:\s*([^\n]+)/i)?.[1] ?? null);
  const [t1, t2] = (times ?? '').split(/\s+-\s+/).map((t) => clock(t));
  const allDay = !t1 || (t1 === '00:00' && (!t2 || t2 === '23:59'));
  return {
    starts: `${d1} ${allDay ? '00:00' : t1}`,
    ends: d2 ? `${d2} ${t2 ?? '23:59'}` : t2 && !allDay ? `${d1} ${t2}` : null,
    timeText: allDay ? null : times?.replace(/\s+/g, ' ').trim() ?? null,
  };
}

const SKIP_EVENT = /\b(cancel+ed|postponed|strategy session|collective bargaining|executive session|shade meeting)\b/i;

async function get(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/rss+xml, application/xml, text/xml, */*' }, redirect: 'follow', cf: { cacheTtl: 900 } } as RequestInit);
    if (!r.ok) return null;
    const t = await r.text();
    return t.length > 50_000_000 ? null : t;
  } catch { return null; }
}

/** Finds a city's news and events feeds. Only feeds that actually parse with items are kept. */
export async function discoverFeeds(domain: string) {
  const host = domain.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const tryList = async (urls: string[], wantEvents: boolean) => {
    for (const u of urls) {
      const xml = await get(u);
      if (!xml) continue;
      const items = parseRss(xml);
      if (!items.length) continue;
      if (wantEvents && !items.some((i) => eventWhen(i))) continue;
      return u;
    }
    return null;
  };
  // CivicPlus, then Granicus Vision (ctID 5 = news, 6 = calendar), then WordPress.
  const vision = `https://${host}/Home/Components/RssFeeds/RssFeed/View?ctID=`;
  const news = await tryList([`https://${host}/RSSFeed.aspx?ModID=1&CID=All-newsflash.xml`, `${vision}5`, `https://${host}/feed/`], false);
  const events = await tryList([`https://${host}/RSSFeed.aspx?ModID=58&CID=All-calendar.xml`, `${vision}6`], true);
  return { news, events };
}

// Places that are towns or villages rather than cities, for the source label.
/**
 * Cities whose sites have no RSS. Each reader uses one public page the city already publishes:
 * Fort Lauderdale lists every news story in its sitemap; Coconut Creek shows upcoming events on its home page.
 */
interface Extra { news: { title: string; url: string; published: string | null }[]; events: { title: string; url: string; starts: string; timeText: string | null; ends?: string | null; location?: string | null }[] }
/** How many event pages one run opens for times and places. The rest are filled in on later runs. */
const DETAILS_PER_RUN = 8;
/** "Jan 02" has no year: take the year that puts it closest to today (or, for the end of a range, the first one on or after its start). */
function nearDay(s: string, today: string, notBefore?: string): string | null {
  const m = s.toLowerCase().match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2})/);
  const mi = m ? MONTHS.findIndex((x) => x.startsWith(m[1])) : -1;
  if (!m || mi < 0) return null;
  const y = Number(today.slice(0, 4));
  const all = [y - 1, y, y + 1].map((yy) => `${yy}-${String(mi + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`);
  if (notBefore) return all.find((d) => d >= notBefore) ?? null;
  const t = Date.parse(today + 'T12:00:00Z');
  return all.sort((a, b) => Math.abs(Date.parse(a + 'T12:00:00Z') - t) - Math.abs(Date.parse(b + 'T12:00:00Z') - t))[0];
}
const slugTitle = (u: string) => decodeURIComponent(u.split('/').filter(Boolean).pop() ?? '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
const EXTRA: Record<string, (known: Map<string, string>) => Promise<Extra>> = {
  'fort-lauderdale': async (known) => {
    const xml = (await get('https://www.fortlauderdale.gov/sitemap.xml')) ?? '';
    const news = [...xml.matchAll(/<loc>([^<]+\/Residents\/City-News\/[^<\/]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)]
      .map((m) => ({ url: decode(m[1]), title: slugTitle(m[1]), published: m[2].slice(0, 19).replace('T', ' ') }))
      .filter((n) => n.title.length > 8)
      .sort((a, b) => b.published.localeCompare(a.published)).slice(0, 20);
    // Events: the city's Event Calendar lists ten to a page with the date (board meetings there link elsewhere and are left out); each event's own page has the times and place.
    const base = 'https://www.fortlauderdale.gov/Explore-FTL/Event-Calendar';
    const events: Extra['events'] = [];
    let opened = 0;
    for (const page of [1, 2, 3]) {
      const html = (await get(page === 1 ? base : `${base}?dlv_OC%20CL%20Public%20Events%20Listing=(pageindex=${page})`)) ?? '';
      for (const m of html.matchAll(/<a href="(https:\/\/www\.fortlauderdale\.gov\/Explore-FTL\/Event-Calendar\/[^"?#]+)"\s*>\s*<h2 class="list-item-title">([\s\S]*?)<\/h2>[\s\S]*?part-date">(\d{1,2})<[\s\S]*?part-month">([A-Za-z]+)<[\s\S]*?part-year">(\d{4})</g)) {
        const url = decode(m[1]), title = text(m[2]), date = day(`${m[4]} ${m[3]}, ${m[5]}`);
        if (!title || !date || SKIP_EVENT.test(title) || events.some((e) => e.url === url)) continue;
        if (known.get(url)?.slice(0, 10) === date) continue;             // already stored with its time and place
        let ev: Extra['events'][number] = { title, url, starts: `${date} 00:00`, ends: `${date} 23:59`, timeText: null };
        if (opened < DETAILS_PER_RUN) {
          opened++;
          const d = (await get(url)) ?? '';
          const q = `['"]`;
          const when = [...d.matchAll(new RegExp(`data-start-year=${q}(\\d{4})${q}\\s+data-start-month=${q}(\\d{2})${q}\\s+data-start-day=${q}(\\d{2})${q}\\s+data-end-year=${q}(\\d{4})${q}\\s+data-end-month=${q}(\\d{2})${q}\\s+data-end-day=${q}(\\d{2})${q}\\s+data-start-hour=${q}(\\d{1,2})${q}\\s+data-start-mins=${q}(\\d{2})${q}\\s+data-end-hour=${q}(\\d{1,2})${q}\\s+data-end-mins=${q}(\\d{2})${q}`, 'g'))]
            .find((w) => `${w[1]}-${w[2]}-${w[3]}` === date);
          if (when) {
            const hm = (h: string, mi: string) => `${h.padStart(2, '0')}:${mi}`;
            const ampm = (t: string) => `${Number(t.slice(0, 2)) % 12 || 12}:${t.slice(3)} ${Number(t.slice(0, 2)) < 12 ? 'AM' : 'PM'}`;
            const t1 = hm(when[7], when[8]), t2 = hm(when[9], when[10]);
            const allDay = t1 === '00:00' && (t2 === '00:00' || t2 === '23:59');
            const place = text((d.match(/<h2 class="sub-title">Location<\/h2>([\s\S]*?)<\/div>/) ?? [])[1] ?? '').split('\n').map((x) => x.trim()).filter(Boolean).join('\n').slice(0, 300);
            ev = { title, url, starts: `${date} ${allDay ? '00:00' : t1}`, ends: `${when[4]}-${when[5]}-${when[6]} ${allDay ? '23:59' : t2}`,
              timeText: allDay ? null : `${ampm(t1)} - ${ampm(t2)}`, location: place || 'Fort Lauderdale, FL' };
          }
        }
        events.push(ev);
      }
    }
    return { news, events };
  },
  // Pompano Beach lists every event on one page: name, date (or a date range) and venue, no times.
  'pompano-beach': async () => {
    const html = (await get('https://www.pompanobeachfl.gov/events')) ?? '';
    const today = nowEt().slice(0, 10);
    const events: Extra['events'] = [];
    for (const m of html.matchAll(/<div class="col-xl-2 col-lg-3 col-sm-6 all-programs ([^"]*)">\s*<a id="([^"]*)" href="(\/events\/[^"?#]+)" class="event-box[\s\S]*?<div class="event-date">([\s\S]*?)<\/div>\s*<div class="event-location">([\s\S]*?)<\/div>/g)) {
      if (/\bclass\b/.test(m[1])) continue;                           // weekly lessons, not events
      const title = text(m[2]);
      const [a, b] = text(m[4]).split(/\s+-\s+/);
      const d1 = nearDay(a ?? '', today), d2 = b ? nearDay(b, today, d1 ?? undefined) : null;
      if (!title || !d1 || (b && !d2) || SKIP_EVENT.test(title) || (d2 ?? d1) < today) continue;
      // A whole season or a months-long series is not something to list under today for months.
      if (d2 && Date.parse(d2) - Date.parse(d1) > 21 * 864e5) continue;
      const place = text(m[5]);
      const url = `https://www.pompanobeachfl.gov${m[3]}`;
      if (!events.some((e) => e.url === url)) events.push({ title, url, starts: `${d1} 00:00`, ends: `${d2 ?? d1} 23:59`, timeText: "Times on the city's page", location: place && !/\.\.\.$|…$/.test(place) ? place : null });
    }
    return { news: [], events: events.sort((x, y) => x.starts.localeCompare(y.starts)).slice(0, 40) };
  },
  'coconut-creek': async () => {
    const html = (await get('https://www.coconutcreek.gov/')) ?? '';
    const events: Extra['events'] = [];
    for (const m of html.matchAll(/<a href="((?:https:\/\/www\.coconutcreek\.gov)?\/news-and-events\/events\/(\d{4})\/(\d{2})\/(\d{2})\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
      const title = text((m[5].match(/<h3[^>]*>([\s\S]*?)<\/h3>/) ?? [])[1] ?? '');
      const when = text((m[5].match(/class="date"[^>]*>([\s\S]*?)<\/div>/) ?? [])[1] ?? '');
      if (!title || SKIP_EVENT.test(title)) continue;
      const t = clock(when);
      const url = m[1].startsWith('http') ? m[1] : `https://www.coconutcreek.gov${m[1]}`;
      const timeText = when.replace(/^[A-Za-z]+\s+\d{1,2},\s*\d{4}\s*/, '').trim() || null;
      if (!events.some((e) => e.url === url)) events.push({ title, url, starts: `${m[2]}-${m[3]}-${m[4]}${t ? ` ${t}` : ''}`, timeText });
    }
    return { news: [], events };
  },
};

const TOWNS: Record<string, string> = { davie: 'Town', 'pembroke-park': 'Town', 'southwest-ranches': 'Town', 'lauderdale-by-the-sea': 'Town', 'hillsboro-beach': 'Town', 'lazy-lake': 'Village', 'sea-ranch-lakes': 'Village' };

type City = { slug: string; name: string; website: string | null; news_feed: string | null; events_feed: string | null; feeds_checked_at: string | null };

/** Refreshes a handful of cities per run (keeps each run under the platform's request limits). */
export async function refreshCityFeeds(db: D1Database, perRun = 4) {
  // When the readers change, every city that still has no events feed is checked again right away, once.
  const READERS = '2026-12-31';
  const seen = await db.prepare(`SELECT value FROM import_state WHERE key = 'city_readers'`).first<{ value: string }>().catch(() => null);
  if (seen?.value !== READERS) {
    await db.batch([
      db.prepare(`UPDATE cities SET feeds_checked_at = NULL WHERE events_feed IS NULL`),
      db.prepare(`INSERT INTO import_state (key, value) VALUES ('city_readers', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(READERS),
    ]);
  }
  const { results: cities } = await db.prepare(`SELECT slug, name, website, news_feed, events_feed, feeds_checked_at FROM cities
    WHERE feeds_checked_at IS NULL OR feeds_checked_at < datetime('now', '-12 hours') ORDER BY feeds_checked_at IS NOT NULL, feeds_checked_at LIMIT ?`).bind(perRun).all<City>();
  let added = 0;
  const notes: string[] = [];
  for (const c of cities) {
    const candidates = c.website ? [c.website] : ([] as string[]).concat(CITY_SITES[c.slug] ?? []);
    let domain = candidates[0] ?? null;
    let { news_feed: news, events_feed: events } = c;
    // Look for feeds the first time, and again weekly while a city still has none.
    // Look for feeds the first time, and again weekly while a city is missing either one. (The time of the last look is
    // kept apart from feeds_checked_at, which moves on every refresh.)
    const lookKey = `city_feeds_looked:${c.slug}`;
    const looked = !news || !events ? await db.prepare(`SELECT value FROM import_state WHERE key = ?`).bind(lookKey).first<{ value: string }>().catch(() => null) : null;
    const due = !c.feeds_checked_at || ((!news || !events) && (!looked || Date.parse(looked.value) < Date.now() - 7 * 864e5));
    if (due) {
      for (const d of candidates) {
        const found = await discoverFeeds(d);
        // Keep a feed that is already working if this look didn't find it again.
        if (found.news || found.events) { news = found.news ?? news; events = found.events ?? events; domain = d; break; }
      }
      await db.prepare(`INSERT INTO import_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2`).bind(lookKey, new Date().toISOString()).run().catch(() => {});
    }
    const kind = TOWNS[c.slug] ?? 'City';
    const source = c.slug === 'unincorporated-broward' ? 'Broward County' : `${kind} of ${c.name}`;
    const stmts: D1PreparedStatement[] = [];
    let gotNews = 0, gotEvents = 0;                                   // what each feed answered with, for the run log
    if (news) {
      const items = parseRss((await get(news)) ?? '').slice(0, 25);
      gotNews = items.length;
      for (const i of items) {
        const pub = i.pubDate && !Number.isNaN(Date.parse(i.pubDate)) ? new Date(i.pubDate).toISOString().slice(0, 19).replace('T', ' ') : null;
        const summary = i.description.replace(/\s+/g, ' ').slice(0, 240) || null;
        stmts.push(db.prepare(`INSERT INTO city_items (city_slug, kind, title, url, source, summary, published_at) VALUES (?, 'news', ?, ?, ?, ?, ?)
          ON CONFLICT(kind, url) DO UPDATE SET title = excluded.title, summary = excluded.summary, source = excluded.source, fetched_at = datetime('now')`)
          .bind(c.slug, i.title.slice(0, 300), i.link, source, summary, pub));
      }
    }
    if (events) {
      const items = parseRss((await get(events)) ?? '').slice(0, 60);
      gotEvents = items.length;
      for (const i of items) {
        if (SKIP_EVENT.test(i.title)) continue;
        const w = eventWhen(i);
        if (!w) continue;
        stmts.push(db.prepare(`INSERT INTO city_items (city_slug, kind, title, url, source, location, starts_at, ends_at, time_text) VALUES (?, 'event', ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(kind, url) DO UPDATE SET title = excluded.title, source = excluded.source, location = excluded.location, starts_at = excluded.starts_at, ends_at = excluded.ends_at, time_text = excluded.time_text, fetched_at = datetime('now')`)
          .bind(c.slug, eventTitle(i.title).slice(0, 300), i.link, source, i.location?.slice(0, 300) || null, w.starts, w.ends, w.timeText));
      }
    }
    // Events already stored with their place, so a reader that opens each event's page doesn't open it again.
    const known = new Map<string, string>();
    if (EXTRA[c.slug]) {
      const { results: have } = await db.prepare(`SELECT url, starts_at FROM city_items WHERE city_slug = ? AND kind = 'event' AND location IS NOT NULL`).bind(c.slug).all<{ url: string; starts_at: string }>().catch(() => ({ results: [] as { url: string; starts_at: string }[] }));
      for (const h of have) known.set(h.url, h.starts_at ?? '');
    }
    const extra = EXTRA[c.slug] ? await EXTRA[c.slug](known).catch(() => null) : null;
    for (const n of extra?.news ?? []) {
      stmts.push(db.prepare(`INSERT INTO city_items (city_slug, kind, title, url, source, published_at) VALUES (?, 'news', ?, ?, ?, ?)
        ON CONFLICT(kind, url) DO UPDATE SET title = excluded.title, source = excluded.source, fetched_at = datetime('now')`)
        .bind(c.slug, n.title.slice(0, 300), n.url, source, n.published));
    }
    for (const ev of extra?.events ?? []) {
      stmts.push(db.prepare(`INSERT INTO city_items (city_slug, kind, title, url, source, location, starts_at, ends_at, time_text) VALUES (?, 'event', ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(kind, url) DO UPDATE SET title = excluded.title, source = excluded.source, location = COALESCE(excluded.location, city_items.location), starts_at = excluded.starts_at,
          ends_at = COALESCE(excluded.ends_at, city_items.ends_at), time_text = excluded.time_text, fetched_at = datetime('now')`)
        .bind(c.slug, ev.title.slice(0, 300), ev.url, source, ev.location ?? null, ev.starts, ev.ends ?? null, ev.timeText));
    }
    stmts.push(db.prepare(`UPDATE cities SET website = COALESCE(website, ?), news_feed = ?, events_feed = ?, feeds_checked_at = datetime('now') WHERE slug = ?`)
      .bind(domain ? `https://${domain.replace(/^https?:\/\//, '')}` : null, news, events, c.slug));
    await db.batch(stmts);
    added += stmts.length - 1;
    notes.push(`${c.slug}:${news ? `N${gotNews}` : '-'}${events ? `E${gotEvents}` : '-'}${extra ? `+${extra.news.length + extra.events.length}` : ''}`);
  }
  // Drop news older than 6 months and events that have finished.
  await db.prepare(`DELETE FROM city_items WHERE (kind = 'news' AND published_at < datetime('now', '-180 days')) OR (kind = 'event' AND COALESCE(ends_at, starts_at) < datetime('now', '-1 day'))`).run();
  return { read: cities.length, kept: added, note: notes.join(' ') || 'nothing due' };
}

/**
 * Hand-checked events (holiday picks and city picks) in the shape of calendar rows, so a city's page shows them beside
 * whatever its official calendar feed carries. Finished events are left out. Ids are negative: they are not database rows.
 */
export function pickedEvents(now = nowEt(), slug?: string | null): (CityItem & { city_name: string | null })[] {
  const rows = [
    ...PICKS.map((p) => ({ city: p.city, title: p.title, url: p.links[0].url, source: p.links[0].label, location: [p.venue, p.address].filter(Boolean).join('\n'), starts: p.starts, ends: p.ends ?? null, when: [p.when.split('.')[0], p.free ? 'Free' : null].filter(Boolean).join(' · ') })),
    ...CITY_PICKS.map((p) => ({ city: p.city, title: p.title, url: p.url, source: p.source, location: p.location, starts: p.starts, ends: p.ends ?? null, when: p.when })),
  ];
  return rows.filter((r) => (!slug || r.city === slug) && (r.ends ?? r.starts) >= now.slice(0, 16)).map((r, n) => ({
    id: -1 - n, city_slug: r.city, kind: 'event', title: r.title, url: r.url, source: r.source, summary: null, published_at: null,
    starts_at: r.starts, ends_at: r.ends, time_text: r.when, location: r.location, city_name: CITY_NAMES[r.city] ?? null,
  }));
}
/** Calendar rows plus hand-checked picks, soonest first, without listing the same page twice. */
function withPicks<T extends CityItem>(rows: T[], picks: T[], now: string, limit: number): T[] {
  if (!picks.length) return rows;
  // A hand-checked pick carries the street, the cost and the checked times, so it replaces the calendar's row for the same
  // event: same page, or the same day under a shorter or longer name ("Downtown Countdown").
  const same = (r: T, p: T) => r.url === p.url || (String(r.starts_at).slice(0, 10) === String(p.starts_at).slice(0, 10) && (p.title.toLowerCase().includes(r.title.toLowerCase()) || r.title.toLowerCase().includes(p.title.toLowerCase())));
  return [...rows.filter((r) => !picks.some((p) => same(r, p))), ...picks]
    .sort((x, y) => effectiveStart(x, now).localeCompare(effectiveStart(y, now)) || String(x.starts_at).localeCompare(String(y.starts_at))).slice(0, limit);
}

export async function cityItems(db: D1Database, slug: string, kind: 'news' | 'event', limit = 6) {
  const now = nowEt();
  const st = kind === 'event'
    ? db.prepare(`SELECT * FROM city_items WHERE city_slug = ?2 AND kind = 'event' AND COALESCE(ends_at, starts_at) >= ?1 ORDER BY ${EFFECTIVE_START}, starts_at LIMIT ?3`).bind(now, slug, limit)
    : db.prepare(`SELECT * FROM city_items WHERE city_slug = ? AND kind = 'news' ORDER BY published_at DESC LIMIT ?`).bind(slug, limit);
  const { results } = await st.all<CityItem>().catch(() => ({ results: [] as CityItem[] }));
  return kind === 'event' ? withPicks(results, pickedEvents(now, slug) as CityItem[], now, limit) : results;
}
/** Government meetings, and offices shut for a holiday. Useful on a city's own page, but not what people mean by "what's on this week". */
export const CIVIC = /\b(board|committee|commission(?:ers?)?|council|meeting|workshop|hearing|agenda|budget|trustees?|advisory|magistrate|zoning|pension|quorum|task force|subcommittee|code enforcement|special session|c\.?r\.?a\.?|hbcra|offices?\s+(?:are\s+|will be\s+)?closed|(?:city|town|village)\s+hall\s+(?:is\s+|will be\s+)?closed|in observance of)\b/i;
/** Places outside Broward. A "Broward" station feed still carries Miami-Dade and Palm Beach stories. */
export const OUTSIDE = /\b(Miami(?!\s+(?:Gardens Drive))|Miami-Dade|Doral|Hialeah|Homestead|Kendall|Coral Gables|Key West|Florida Keys|Monroe County|Palm Beach|Boca Raton|Delray|Boynton|Wynwood|Brickell|Little Havana|Opa-locka|Aventura|Sweetwater|Cutler Bay|Key Biscayne|Sunny Isles|Tallahassee|Orlando|Tampa|Jacksonville)\b/i;

/**
 * Upcoming events or latest news across every Broward city, optionally one city.
 * With `forPeople`, community events come before government meetings (no more than two per city), and news that is
 * really about somewhere else in South Florida is left out.
 */
export async function browardItems(db: D1Database, kind: 'news' | 'event', limit = 30, city?: string | null, forPeople = false) {
  const now = nowEt();
  const take = forPeople ? Math.max(60, limit * 12) : limit;
  const st = kind === 'event'
    ? db.prepare(`SELECT i.*, c.name AS city_name FROM city_items i LEFT JOIN cities c ON c.slug = i.city_slug WHERE i.kind = 'event' AND COALESCE(i.ends_at, i.starts_at) >= ?1
        ${city ? 'AND i.city_slug = ?3' : ''} ORDER BY ${EFFECTIVE_START.replace(/starts_at/g, 'i.starts_at')}, i.starts_at LIMIT ?2`).bind(...(city ? [now, take, city] : [now, take]))
    : db.prepare(`SELECT i.*, c.name AS city_name FROM city_items i LEFT JOIN cities c ON c.slug = i.city_slug WHERE i.kind = 'news' ${city ? 'AND i.city_slug = ?2' : ''} ORDER BY i.published_at DESC LIMIT ?1`).bind(...(city ? [take, city] : [take]));
  type Row = CityItem & { city_name: string | null };
  const { results: fromDb } = await st.all<Row>().catch(() => ({ results: [] as Row[] }));
  const results = kind === 'event' ? withPicks(fromDb, pickedEvents(now, city) as Row[], now, take) : fromDb;
  if (!forPeople) return results;
  if (kind === 'news') return results.filter((n) => !(n.city_slug === 'broward' && OUTSIDE.test(n.title))).slice(0, limit);
  const perCity: Record<string, number> = {};
  const fun = results.filter((e) => !CIVIC.test(e.title)).filter((e) => (perCity[e.city_slug] = (perCity[e.city_slug] ?? 0) + 1) <= 2);
  // Not enough community events on the calendar: fill the rest with meetings rather than show a short list.
  const picked = fun.length >= limit ? fun.slice(0, limit) : [...fun, ...results.filter((e) => CIVIC.test(e.title)).slice(0, limit - fun.length)];
  return picked.sort((x, y) => effectiveStart(x, now).localeCompare(effectiveStart(y, now)) || String(x.starts_at).localeCompare(String(y.starts_at)));
}
/** Cities that have at least one current item, with counts, for filter chips. */
export async function feedCities(db: D1Database) {
  const { results } = await db.prepare(`SELECT i.city_slug, c.name, SUM(i.kind = 'event' AND COALESCE(i.ends_at, i.starts_at) >= ?1) AS events, SUM(i.kind = 'news') AS news
    FROM city_items i JOIN cities c ON c.slug = i.city_slug GROUP BY i.city_slug ORDER BY c.name`).bind(nowEt()).all<{ city_slug: string; name: string; events: number; news: number }>().catch(() => ({ results: [] as { city_slug: string; name: string; events: number; news: number }[] }));
  return results;
}
export interface CityItem { id: number; city_slug: string; kind: string; title: string; url: string; source: string | null; summary: string | null; published_at: string | null; starts_at: string | null; ends_at: string | null; time_text: string | null; location: string | null }

/** The current date and time in Broward, in the same shape event times are stored in: "2026-12-25 18:49:00". Follows daylight saving. */
export function nowEt(now = new Date()): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/**
 * The date to show beside an event today. Something that began on an earlier day and is still running (a camp week, a
 * holiday closure, an exhibit) is listed under today, with how long it runs, instead of under the day it started:
 * otherwise a list of what's coming up opens with a date that has already passed and looks out of date.
 */
export function eventShown(i: { starts_at: string | null; ends_at: string | null }, now = nowEt()): { day: string | null; note: string | null } {
  const today = now.slice(0, 10);
  const start = i.starts_at ?? '';
  if (!i.ends_at || !start || start.slice(0, 10) >= today || i.ends_at < now.slice(0, 16)) return { day: i.starts_at, note: null };
  const endDay = i.ends_at.slice(0, 10), endTime = i.ends_at.slice(11, 16);
  if (endDay > today) return { day: today, note: `Through ${eventDay(i.ends_at)}` };
  if (!endTime || endTime === '23:59' || endTime === '00:00') return { day: today, note: 'Through today' };
  const [h, m] = endTime.split(':').map(Number);
  return { day: today, note: `Until ${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} today` };
}
/** Where an event belongs in a list of what's coming up: its start, or the end of today when it is already running. */
const EFFECTIVE_START = `CASE WHEN substr(starts_at, 1, 10) < substr(?1, 1, 10) THEN substr(?1, 1, 10) || ' 23:59' ELSE starts_at END`;
const effectiveStart = (i: { starts_at: string | null }, now: string) => (String(i.starts_at ?? '').slice(0, 10) < now.slice(0, 10) ? `${now.slice(0, 10)} 23:59` : String(i.starts_at ?? ''));

// Some city calendars run the street straight into the city ("1937 Wilton DriveWilton Manors, FL"): put the comma back.
const CITY_RUN_ON = new RegExp(`([^\\s,])(${Object.values(CITY_NAMES).sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}), FL\\b`, 'g');
/** An event's location on one line: "1937 Wilton Drive, Wilton Manors, FL 33305". */
export const placeLine = (s: string | null) => (s ?? '').split('\n').map((x) => x.trim()).filter(Boolean).join(', ').replace(CITY_RUN_ON, '$1, $2, FL');

/** "2026-12-02 16:00" → "Wed, Dec 2" */
export function eventDay(s: string | null) {
  if (!s) return '';
  const d = new Date(s.slice(0, 10) + 'T12:00:00Z');
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/**
 * Broward headlines from local TV newsrooms. We keep only the headline, a link to the station's story, the station's name
 * and the date: no story text, no photos. Each station's robots.txt allows its RSS feed.
 * Violent-crime and death stories are left out; this is a business and community site.
 */
const STATIONS: { source: string; url: string; browardOnly: boolean }[] = [
  { source: 'WSVN 7News', url: 'https://wsvn.com/news/local/broward/feed/', browardOnly: true },
  { source: 'Local 10 News', url: 'https://www.local10.com/arc/outboundfeeds/rss/', browardOnly: false },
  { source: 'NBC 6 South Florida', url: 'https://www.nbcmiami.com/?rss=y&most_recent=y', browardOnly: false },
];
export const GRIM = /\b(shot|shoot|shooting|gunfire|gunman|killed|kill|murder|homicide|stabb|dead|death|dies|died|fatal|body|bodies|arrest|charged|sentenced|suspect|robbery|assault|sex|abuse|overdose|drown|missing|manhunt|carjack|police chase|crash|kidnap|rape|molest|tiroteo|disparo|dispara|balead|baleo|asesin|homicidio|muert|mata\b|matan|mató|apuñal|acusan|acusado|arrestad|arresto|detenid|sospechos|robo\b|asalt|secuestr|accidente|choque|ahogad|desaparecid|violaci|abuso|herid|víctima|policía)/i;
// Longest names first so "North Lauderdale" wins over "Lauderdale". Words that are also ordinary words need a place cue.
const PLACES: [RegExp, string][] = Object.entries({
  'lauderdale-by-the-sea': 'Lauderdale[- ]By[- ]The[- ]Sea', 'north-lauderdale': 'North Lauderdale', 'lauderdale-lakes': 'Lauderdale Lakes',
  'fort-lauderdale': '(?:Fort|Ft\\.?) Lauderdale', 'hallandale-beach': 'Hallandale', 'deerfield-beach': 'Deerfield Beach', 'pompano-beach': 'Pompano',
  'dania-beach': 'Dania', 'hillsboro-beach': 'Hillsboro Beach', 'lighthouse-point': 'Lighthouse Point', 'pembroke-pines': 'Pembroke Pines',
  'pembroke-park': 'Pembroke Park', 'coconut-creek': 'Coconut Creek', 'coral-springs': 'Coral Springs', 'cooper-city': 'Cooper City',
  'oakland-park': 'Oakland Park', 'wilton-manors': 'Wilton Manors', 'southwest-ranches': 'Southwest Ranches', 'sea-ranch-lakes': 'Sea Ranch Lakes',
  'west-park': 'West Park', lauderhill: 'Lauderhill', tamarac: 'Tamarac', davie: 'Davie', miramar: 'Miramar',
  margate: '(?:in|of|near) Margate|Margate (?:police|city|fire|commission)', parkland: '(?:in|of|near) Parkland|Parkland (?:police|city|commission)|Parkland\\b(?=.*Broward)',
  weston: '(?:in|of|near) Weston|Weston (?:police|city|commission|neighborhood)', plantation: '(?:in|of|near) Plantation|Plantation (?:police|city|fire|commission)',
  sunrise: '(?:in|of|near) Sunrise\\b|Sunrise (?:police|city|fire|commission)|Amerant Bank Arena', hollywood: '(?:in|of|near) Hollywood\\b|Hollywood (?:Beach|police|city|fire|commission)',
}).map(([slug, re]) => [new RegExp(`\\b(?:${re})`, 'i'), slug]);
export function placeOf(text: string): string | null {
  for (const [re, slug] of PLACES) if (re.test(text)) return slug;
  return /\bBroward\b/i.test(text) ? 'broward' : null;
}

export async function refreshStationNews(db: D1Database) {
  const last = await db.prepare(`SELECT value FROM import_state WHERE key = 'station_news_at'`).first<{ value: string }>().catch(() => null);
  if (last && Date.now() - Date.parse(last.value) < 2 * 3600e3) return { read: 0, kept: 0, note: 'not due' };
  let read = 0;
  const stmts: D1PreparedStatement[] = [];
  const notes: string[] = [];
  for (const st of STATIONS) {
    const items = parseRss((await get(st.url)) ?? '');
    read += items.length;
    let kept = 0;
    for (const i of items) {
      // Crime, crash and death stories go to the Public safety section, never to the community news feed.
      const kind = GRIM.test(i.title) ? 'safety' : 'news';
      const named = placeOf(i.title);
      if (!named && OUTSIDE.test(i.title)) continue;                      // about Miami-Dade or Palm Beach, not Broward
      const slug = named ?? (st.browardOnly ? placeOf(i.description) ?? 'broward' : null);
      if (!slug) continue;
      const pub = i.pubDate && !Number.isNaN(Date.parse(i.pubDate)) ? new Date(i.pubDate).toISOString().slice(0, 19).replace('T', ' ') : null;
      stmts.push(db.prepare(`INSERT INTO city_items (city_slug, kind, title, url, source, published_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(kind, url) DO UPDATE SET title = excluded.title, fetched_at = datetime('now')`).bind(slug, kind, i.title.slice(0, 300), i.link, st.source, pub));
      kept++;
    }
    notes.push(`${st.source}:${kept}/${items.length}`);
  }
  // Station headlines age quickly; keep 45 days of them.
  stmts.push(db.prepare(`DELETE FROM city_items WHERE kind IN ('news', 'safety') AND source IN (${STATIONS.map(() => '?').join(',')}) AND published_at < datetime('now', '-45 days')`).bind(...STATIONS.map((s) => s.source)));
  stmts.push(db.prepare(`INSERT INTO import_state (key, value) VALUES ('station_news_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(new Date().toISOString()));
  await db.batch(stmts);
  return { read, kept: stmts.length - 2, note: notes.join(' ') };
}
