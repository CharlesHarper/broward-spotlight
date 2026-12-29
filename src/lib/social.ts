/**
 * Automatic Facebook and Instagram posts, written from what actually happened in Broward:
 * restaurant closures and reopenings from state inspection records, newly verified local businesses, city and TV-station news,
 * plus a short weekly roundup. The importer queues posts every 20 minutes into set daily time slots (Eastern time), so the page
 * never floods. HighLevel's Social Planner reads /feeds/social.xml and publishes each post once its time comes.
 * Each queued post can be hidden in /admin/social before it goes out.
 */
import { CITY_NAMES, categoryLabel, plainDisposition, plainInspectionType, SPOTLESS_SQL, isSpotless } from './shared';
import { cityPhotoUrl } from '../data/cities';
import { inspectionWindow } from './digest';
import { eventDay, GRIM } from './citynews';
import { nameKey } from './vet';
import type { Card } from './card';

export interface SocialPost { id: number; guid: string; kind: string; title: string; description: string; link: string; image: string | null; post_at: string; hidden: number; created_at: string; card: string | null; held?: string | null }

export async function ensureSocial(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS social_queue (id INTEGER PRIMARY KEY, guid TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      link TEXT NOT NULL, image TEXT, post_at TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_social_post ON social_queue(hidden, post_at DESC)`),
  ]);
  // Added later: what the post's picture says (JSON). Fails harmlessly once the column exists.
  await db.prepare(`ALTER TABLE social_queue ADD COLUMN card TEXT`).run().catch(() => {});
  // Why a post was held back automatically (the fact check below), shown in admin.
  await db.prepare(`ALTER TABLE social_queue ADD COLUMN held TEXT`).run().catch(() => {});
}

/** Posting times each day, Eastern time (hours). */
export const SLOTS_ET = [8.5, 11, 13, 15.5, 18, 20];
/** Most posts of a kind in one day: keeps news from crowding out local business posts, and keeps the page from reading like a list of complaints. */
const PER_DAY: Record<string, number> = { news: 2, case: 1, clean: 1, added: 1, update: 2 };

const sql = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19);
const fromSql = (s: string) => new Date(s.replace(' ', 'T') + 'Z');

function etOffsetHours(d: Date) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const m = part.match(/GMT([+-]\d+)/);
  return m ? Number(m[1]) : -5;
}
/** Eastern calendar date (YYYY-MM-DD) for a moment. */
export function etDate(d: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
/** The UTC moment for an Eastern date and hour. */
function etToUtc(date: string, hour: number) {
  const guess = new Date(`${date}T00:00:00Z`);
  guess.setUTCMinutes(Math.round((hour + 5) * 60));
  const off = etOffsetHours(guess);
  return new Date(guess.getTime() - (off + 5) * 3600e3);
}

/** A stable pick from a few phrasings, so posts don't all read the same. */
function pick<T>(key: string, options: T[]): T {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return options[h % options.length];
}
const shortDate = (ymd: string) => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const firstSentence = (s: string, max = 220) => {
  const t = s.replace(/\s+/g, ' ').trim();
  const m = t.match(/^.{20,}?[.!?](\s|$)/);
  const out = (m ? m[0] : t).trim();
  return out.length > max ? out.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : out;
};

interface Candidate { guid: string; kind: string; title: string; description: string; link: string; image: string | null; card?: Card }

/** Finds new things worth posting and gives each the next open time slot. Run by the importer every 20 minutes. */
export async function queueSocial(db: D1Database, site: string) {
  await ensureSocial(db);
  const now = new Date();
  const abs = (p: string | null) => (p ? (p.startsWith('http') ? p : `${site}${p}`) : null);
  const { results: queued } = await db.prepare(`SELECT post_at, kind FROM social_queue WHERE post_at >= datetime('now', '-1 day')`).all<{ post_at: string; kind: string }>();
  const taken = new Set(queued.map((q) => q.post_at));
  const perDay: Record<string, number> = {};
  const dayKey = (kind: string, at: string) => `${kind}|${etDate(fromSql(at))}`;
  for (const q of queued) if (PER_DAY[q.kind]) perDay[dayKey(q.kind, q.post_at)] = (perDay[dayKey(q.kind, q.post_at)] ?? 0) + 1;

  const known = async (guids: string[]) => {
    if (!guids.length) return new Set<string>();
    const out = new Set<string>();
    for (let i = 0; i < guids.length; i += 50) {
      const part = guids.slice(i, i + 50);
      const { results } = await db.prepare(`SELECT guid FROM social_queue WHERE guid IN (${part.map(() => '?').join(',')})`).bind(...part).all<{ guid: string }>();
      results.forEach((r) => out.add(r.guid));
    }
    return out;
  };

  /** The next open slot from 45 minutes from now, up to `days` ahead, within any daily cap for the kind. */
  const slotFor = (kind: string, days: number) => {
    const earliest = now.getTime() + 45 * 60e3;
    for (let d = 0; d <= days; d++) {
      const date = etDate(new Date(now.getTime() + d * 864e5));
      if (PER_DAY[kind] && (perDay[`${kind}|${date}`] ?? 0) >= PER_DAY[kind]) continue;
      for (const h of SLOTS_ET) {
        const t = etToUtc(date, h);
        if (t.getTime() < earliest) continue;
        const s = sql(t);
        if (!taken.has(s)) return s;
      }
    }
    return null;
  };

  const stmts: D1PreparedStatement[] = [];
  const add = (c: Candidate, days: number) => {
    const slot = slotFor(c.kind, days);
    if (!slot) return false;
    taken.add(slot);
    if (PER_DAY[c.kind]) perDay[dayKey(c.kind, slot)] = (perDay[dayKey(c.kind, slot)] ?? 0) + 1;
    // With a card, the post's picture is drawn for it (1080×1350); otherwise the plain photo is used.
    const image = c.card ? `${site}/social-card/${c.guid}.png` : c.image;
    stmts.push(db.prepare(`INSERT INTO social_queue (guid, kind, title, description, link, image, post_at, card) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(guid) DO NOTHING`)
      .bind(c.guid, c.kind, c.title.slice(0, 280), c.description.slice(0, 900), c.link, image, slot, c.card ? JSON.stringify(c.card) : null));
    return true;
  };

  // 1. Restaurant closures and reopenings from state inspection records (imported weekly, so they are spread over the days after).
  const { results: insp } = await db.prepare(`SELECT i.id, i.date, i.type, i.disposition, i.total_violations, i.high_priority, b.name, b.slug, b.city_slug, b.subtype
    FROM inspections i JOIN businesses b ON b.id = i.business_id
    WHERE i.date >= date('now', '-16 days') AND b.status = 'active' AND b.city_slug IS NOT NULL
      AND (UPPER(i.disposition) LIKE '%EMERGENCY%' OR UPPER(i.disposition) LIKE '%ADMINISTRATIVE COMPLAINT%') ORDER BY i.date, i.id`).all<any>();
  const inspC: Candidate[] = [];
  for (const r of insp) {
    const plain = plainDisposition(r.disposition)?.short;
    const city = CITY_NAMES[r.city_slug]; if (!city) continue;
    const link = `${site}/business/${r.slug}`;
    const image = abs(cityPhotoUrl(r.city_slug));
    const day = shortDate(r.date);
    const why = plainInspectionType(r.type);
    if (plain === 'Ordered closed') {
      const guid = `closed-${r.id}`;
      const hp = Number(r.high_priority) || 0, total = Number(r.total_violations) || 0;
      const counts = total ? `The report lists ${total} violation${total === 1 ? '' : 's'}${hp ? `, ${hp} of them high priority (the kind the state says can directly lead to foodborne illness or injury)` : ''}.` : '';
      inspC.push({ guid, kind: 'closure', link, image,
        card: { badge: 'ORDERED CLOSED', tone: 'alert', headline: r.name, sub: `${city} · State inspection, ${day}`, city: r.city_slug,
          detail: `${total ? `${total} violation${total === 1 ? '' : 's'}${hp ? `, ${hp} high priority` : ''}. ` : ''}Closed until it fixes the problems and passes a follow-up visit.` },
        title: pick(guid, [
          `${city}: state inspectors ordered ${r.name} closed on ${day}.`,
          `Ordered closed: ${r.name} in ${city} (state inspection, ${day}).`,
          `${r.name} in ${city} was temporarily closed by Florida food inspectors on ${day}.`,
        ]),
        description: [`A Florida inspector issued an emergency closure order${why ? ` during a ${why.toLowerCase()}` : ''}.`, counts,
          `A closure lasts until the business fixes the problems and passes a follow-up visit. From the state's public inspection records. Full history:`].filter(Boolean).join(' ') });
    } else if (plain === 'State case recommended' || plain === 'Recheck: state case recommended') {
      const guid = `case-${r.id}`;
      const recheck = plain.startsWith('Recheck');
      const hp = Number(r.high_priority) || 0;
      inspC.push({ guid, kind: 'case', link, image,
        card: { badge: 'POSSIBLE STATE FINE', tone: 'warn', headline: r.name, sub: `${city} · State inspection, ${day}`, city: r.city_slug,
          detail: `${recheck ? 'Violations still not fixed on a follow-up visit. ' : ''}The inspector recommended a formal state case. The business stays open.` },
        title: pick(guid, [
          `${city}: a state inspector recommended a formal case for ${r.name} on ${day}.`,
          `${r.name} in ${city} could face a state fine after its ${day} inspection.`,
        ]),
        description: `${recheck ? 'On a follow-up visit, some earlier violations were still not fixed, so the' : 'The'} inspector recommended an "administrative complaint", a formal state case that can lead to a fine.${hp ? ` The report lists ${hp} high-priority violation${hp === 1 ? '' : 's'}.` : ''} The business stays open. From the state's public inspection records. Full history:` });
    } else if (plain === 'Fixed and allowed to reopen') {
      const guid = `reopen-${r.id}`;
      inspC.push({ guid, kind: 'reopen', link, image,
        card: { badge: 'BACK OPEN', tone: 'ok', headline: r.name, sub: `${city} · Passed its recheck, ${day}`, city: r.city_slug,
          detail: 'State inspectors came back after an emergency closure and found the problems fixed.' },
        title: pick(guid, [
          `Back open: ${r.name} in ${city} passed its follow-up inspection on ${day}.`,
          `${r.name} in ${city} is cleared to reopen after a state recheck on ${day}.`,
          `${city}: ${r.name} fixed the problems from its closure and can reopen (state recheck, ${day}).`,
        ]),
        description: `Florida inspectors came back after an emergency closure and found the issues fixed, so the business was allowed to reopen. From the state's public inspection records. Full history:` });
    }
  }
  const seenInsp = await known(inspC.map((c) => c.guid));
  for (const c of [...inspC.filter((x) => x.kind !== 'case'), ...inspC.filter((x) => x.kind === 'case')]) if (!seenInsp.has(c.guid)) add(c, c.kind === 'case' ? 9 : 5);

  // 2. Newly verified businesses: the owner claimed the listing and checked the details.
  const { results: claims } = await db.prepare(`SELECT b.id, b.name, b.slug, b.city_slug, b.category, b.description,
      (SELECT p.key FROM photos p WHERE p.business_id = b.id AND p.status = 'live' ORDER BY p.id LIMIT 1) AS photo
    FROM businesses b WHERE b.claimed = 1 AND b.status = 'active' AND b.city_slug IS NOT NULL
      AND EXISTS (SELECT 1 FROM claims c WHERE c.business_id = b.id AND c.status = 'approved' AND c.created_at >= datetime('now', '-14 days'))`).all<any>();
  // One post per business: the county can list one company twice (a license each), and an owner may verify both.
  const { results: recentClaimPosts } = await db.prepare(`SELECT title FROM social_queue WHERE kind IN ('claim', 'added') AND created_at >= datetime('now', '-30 days')`).all<{ title: string }>();
  const postedNames = new Set<string>();
  const claimC: Candidate[] = claims.filter((b) => {
    const k = nameKey(b.name);
    if (!CITY_NAMES[b.city_slug] || postedNames.has(k) || recentClaimPosts.some((p) => p.title.includes(b.name))) return false;
    postedNames.add(k);
    return true;
  }).map((b) => {
    const city = CITY_NAMES[b.city_slug];
    const guid = `claimed-${b.id}`;
    const kind = b.category && b.category !== 'other' ? categoryLabel(b.category).toLowerCase() : '';
    const a = /^[aeiou]/.test(kind) ? 'An' : 'A';
    return { guid, kind: 'claim', link: `${site}/business/${b.slug}`, image: abs(b.photo ? `/photo/${b.photo}.jpg` : cityPhotoUrl(b.city_slug)),
      card: { badge: 'NEW ON SPOTLIGHT', tone: 'spot', headline: b.name, sub: kind ? `${city} · ${categoryLabel(b.category)}` : city, city: b.city_slug, photoKey: b.photo ?? undefined,
        detail: b.description ? firstSentence(b.description, 200) : 'The owner verified this listing, so the details come straight from the business.' } as Card,
      title: pick(guid, [
        `Now verified on Broward Spotlight: ${b.name} in ${city}.`,
        kind ? `Welcome to Broward Spotlight, ${b.name}! ${a} ${kind} business in ${city}.` : `Welcome to Broward Spotlight, ${b.name} in ${city}!`,
        kind ? `${city} ${kind}: ${b.name} just verified its Broward Spotlight listing.` : `${b.name} in ${city} just verified its Broward Spotlight listing.`,
      ]),
      description: b.description ? `${firstSentence(b.description)} Hours, contact details and more, straight from the owner:` : `The owner verified the listing, so the hours and contact details come straight from the business. See it here:` };
  });
  const seenClaims = await known(claimC.map((c) => c.guid));
  for (const c of claimC) if (!seenClaims.has(c.guid)) add(c, 4);

  // 3. City news: official city websites and Broward headlines from local TV newsrooms. At most one per city every three days.
  const { results: news } = await db.prepare(`SELECT i.id, i.city_slug, i.title, i.source, i.summary FROM city_items i
    WHERE i.kind = 'news' AND i.city_slug IS NOT NULL AND COALESCE(i.published_at, i.fetched_at) >= datetime('now', '-30 hours')
    ORDER BY COALESCE(i.published_at, i.fetched_at) DESC LIMIT 40`).all<any>();
  const { results: recentNews } = await db.prepare(`SELECT link FROM social_queue WHERE kind = 'news' AND post_at >= datetime('now', '-3 days')`).all<{ link: string }>();
  const cityDone = new Set(recentNews.map((r) => r.link.match(/\/city\/([^/]+)\//)?.[1] ?? (r.link.endsWith('/news') ? 'broward' : null)).filter(Boolean));
  const newsC: Candidate[] = [];
  for (const n of news) {
    if (GRIM.test(n.title)) continue;
    const county = n.city_slug === 'broward';
    const city = county ? 'Broward' : CITY_NAMES[n.city_slug]; if (!city || cityDone.has(n.city_slug)) continue;
    const station = /news|nbc|wsvn|local 10/i.test(n.source ?? '') && !/^(city|town|village) of/i.test(n.source ?? '');
    const guid = `news-${n.id}`;
    const headline = String(n.title).replace(/\s+/g, ' ').trim();
    newsC.push({ guid, kind: 'news', link: county ? `${site}/news` : `${site}/city/${n.city_slug}/news`, image: county ? `${site}/og.png` : abs(cityPhotoUrl(n.city_slug)),
      card: { badge: station ? 'IN THE NEWS' : 'CITY NEWS', tone: 'brand', headline, sub: `${county ? 'Broward County' : city} · ${n.source ?? ''}`.replace(/ · $/, ''), city: county ? undefined : n.city_slug },
      title: station ? pick(guid, [`${city} in the news: ${headline}`, `${headline} (${city})`]) : pick(guid, [`From ${/^broward/i.test(n.source ?? '') ? 'Broward County' : `the ${n.source ?? city}`}: ${headline}`, `${city} update: ${headline}`]),
      description: station ? `Reported by ${n.source}. The story and more ${city} news:` : `${n.summary ? firstSentence(n.summary, 200) + ' ' : ''}More from ${city}:` });
    cityDone.add(n.city_slug);
  }
  const seenNews = await known(newsC.map((c) => c.guid));
  for (const c of newsC) if (!seenNews.has(c.guid)) add(c, 0);

  // 3b. Spotless inspections: a routine state food inspection with zero violations. Good news restaurants want to share.
  const { results: clean } = await db.prepare(`SELECT i.id, i.date, b.id AS bid, b.name, b.slug, b.city_slug, b.subtype, b.claimed,
      (SELECT p.key FROM photos p WHERE p.business_id = b.id AND p.status = 'live' ORDER BY p.id LIMIT 1) AS photo
    FROM inspections i JOIN businesses b ON b.id = i.business_id
    WHERE i.date >= date('now', '-10 days') AND b.status = 'active' AND b.city_slug IS NOT NULL AND ${SPOTLESS_SQL('i')}
      AND i.id = (SELECT i2.id FROM inspections i2 WHERE i2.business_id = b.id ORDER BY i2.date DESC, i2.id DESC LIMIT 1)
    ORDER BY b.claimed DESC, (photo IS NOT NULL) DESC, i.date DESC LIMIT 60`).all<any>();
  const cleanC: Candidate[] = [];
  const cleanCity = new Set<string>();
  for (const r of clean) {
    const city = CITY_NAMES[r.city_slug]; if (!city || cleanCity.has(r.city_slug)) continue;   // spread across cities
    cleanCity.add(r.city_slug);
    const guid = `clean-${r.id}`, day = shortDate(r.date);
    cleanC.push({ guid, kind: 'clean', link: `${site}/business/${r.slug}`, image: abs(r.photo ? `/photo/${r.photo}.jpg` : cityPhotoUrl(r.city_slug)),
      card: { badge: 'SPOTLESS INSPECTION', tone: 'ok', headline: r.name, sub: `${city} · State inspection, ${day}`, city: r.city_slug, photoKey: r.photo ?? undefined,
        detail: 'Zero violations on a routine Florida food inspection. That doesn\'t happen every day.' },
      title: pick(guid, [
        `Spotless: ${r.name} in ${city} passed its ${day} state food inspection with zero violations.`,
        `Zero violations: ${r.name} (${city}) aced its routine state inspection on ${day}.`,
        `Shout-out to ${r.name} in ${city}: a perfect state food inspection on ${day}, not one violation.`,
      ]),
      description: `Florida inspectors visit every restaurant at least once or twice a year, and a clean report with no violations at all is worth celebrating. See its inspection history:` });
  }
  const seenClean = await known(cleanC.map((c) => c.guid));
  for (const c of cleanC.slice(0, 8)) if (!seenClean.has(c.guid)) add(c, 3);

  // 3c. Just added: businesses that listed themselves through "Add your business" and were confirmed by their own website.
  const { results: added } = await db.prepare(`SELECT b.id, b.name, b.slug, b.city_slug, b.category, b.description FROM businesses b
    WHERE b.source = 'owner' AND b.status = 'active' AND b.city_slug IS NOT NULL AND b.created_at >= datetime('now', '-10 days') ORDER BY b.created_at DESC LIMIT 20`).all<any>();
  const addedC: Candidate[] = added.filter((b) => {
    const k = nameKey(b.name);
    if (!CITY_NAMES[b.city_slug] || postedNames.has(k) || recentClaimPosts.some((p) => p.title.includes(b.name))) return false;
    postedNames.add(k);
    return true;
  }).map((b) => {
    const city = CITY_NAMES[b.city_slug], cat = b.category && b.category !== 'other' ? categoryLabel(b.category) : '';
    const guid = `added-${b.id}`;
    return { guid, kind: 'added', link: `${site}/business/${b.slug}`, image: abs(cityPhotoUrl(b.city_slug)),
      card: { badge: 'JUST ADDED', tone: 'spot', headline: b.name, sub: cat ? `${city} · ${cat}` : city, city: b.city_slug,
        detail: b.description ? firstSentence(b.description, 200) : `A ${cat ? cat.toLowerCase() + ' ' : ''}business in ${city}, now on Broward Spotlight.` },
      title: pick(guid, [`Just added to Broward Spotlight: ${b.name} in ${city}.`, `New on the directory: ${b.name}${cat ? `, ${cat.toLowerCase()}` : ''} in ${city}.`]),
      description: `${b.description ? firstSentence(b.description) + ' ' : ''}Contact details and more:` };
  });
  const seenAdded = await known([...addedC.map((c) => c.guid), ...addedC.map((c) => c.guid.replace('added-', 'claimed-'))]);
  for (const c of addedC) if (!seenAdded.has(c.guid) && !seenAdded.has(c.guid.replace('added-', 'claimed-'))) add(c, 4);

  // 3c2. Updates written by verified owners (lib/ownerposts.ts): the owner's own news, shared once.
  const { results: ups } = await db.prepare(`SELECT p.id, p.slug AS pslug, p.title, p.body, b.name, b.slug, b.city_slug,
      (SELECT ph.key FROM photos ph WHERE ph.business_id = b.id AND ph.status = 'live' ORDER BY ph.id LIMIT 1) AS photo
    FROM owner_posts p JOIN businesses b ON b.id = p.business_id
    WHERE p.status = 'live' AND p.created_at >= datetime('now', '-5 days') AND b.status = 'active' AND b.claimed = 1 AND b.city_slug IS NOT NULL ORDER BY p.id`).all<any>().catch(() => ({ results: [] as any[] }));
  const upC: Candidate[] = ups.filter((u) => CITY_NAMES[u.city_slug]).map((u) => {
    const city = CITY_NAMES[u.city_slug];
    return { guid: `update-${u.id}`, kind: 'update', link: `${site}/business/${u.slug}/updates/${u.pslug}`, image: abs(u.photo ? `/photo/${u.photo}.jpg` : cityPhotoUrl(u.city_slug)),
      card: { badge: 'FROM THE OWNER', tone: 'spot', headline: u.title, sub: `${u.name} · ${city}`, city: u.city_slug, photoKey: u.photo ?? undefined, detail: firstSentence(u.body, 200) } as Card,
      title: `From ${u.name} in ${city}: ${u.title}`, description: `${firstSentence(u.body)} Read the full update:` };
  });
  const seenUp = await known(upC.map((c) => c.guid));
  for (const c of upC) if (!seenUp.has(c.guid)) add(c, 3);

  // 3c3. December: one post inviting people to share holiday displays on /holiday-lights.
  const todayEt = etDate(new Date());
  if (/-12-(0[1-9]|1\d|2[0-8])$/.test(todayEt)) {
    const g = `lights-${todayEt.slice(0, 4)}`;
    if (!(await known([g])).has(g)) add({ guid: g, kind: 'weekend', link: `${site}/holiday-lights`, image: abs('/og.png'),
      card: { badge: 'HOLIDAY LIGHTS', tone: 'spot', headline: 'Know a house that goes all out?', sub: 'Broward County · this season', detail: 'Add it to the list of holiday displays worth the drive, or see what neighbors have shared.' } as Card,
      title: 'Know a house or street in Broward that goes all out with holiday lights? Add it to the list.',
      description: "We're collecting the holiday displays worth the drive across Broward, by street, next to the cities' own holiday events. Add one or see what neighbors have shared:" }, 3);
  }

  // 3d. Thursday and Friday: what's on this weekend across Broward, one pick per city.
  const etNow = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  if (etNow.getDay() === 4 || etNow.getDay() === 5) {
    const sat = new Date(etNow.getTime() + ((6 - etNow.getDay()) * 864e5));
    const satS = sat.toISOString().slice(0, 10), monS = new Date(sat.getTime() + 2 * 864e5).toISOString().slice(0, 10);
    const { results: wk } = await db.prepare(`SELECT i.city_slug, i.title, i.starts_at FROM city_items i WHERE i.kind = 'event' AND i.starts_at >= ? AND i.starts_at < ?
      AND NOT (i.title LIKE '%meeting%' OR i.title LIKE '%board%' OR i.title LIKE '%committee%' OR i.title LIKE '%hearing%' OR i.title LIKE '%agenda%' OR i.title LIKE '%workshop%' OR i.title LIKE '%registration%' OR i.title LIKE '%closed%')
      ORDER BY i.starts_at LIMIT 300`).bind(satS, monS).all<{ city_slug: string; title: string; starts_at: string }>();
    const perCity = new Map<string, { title: string; starts_at: string }>();
    for (const e of wk) if (CITY_NAMES[e.city_slug] && !perCity.has(e.city_slug)) perCity.set(e.city_slug, e);
    const picks = [...perCity.entries()].slice(0, 6);
    if (picks.length >= 3) {
      const guid = `weekend-${satS}`;
      const line = picks.slice(0, 4).map(([c, e]) => `${e.title} (${CITY_NAMES[c]}, ${eventDay(e.starts_at).replace(/,.*$/, '')})`);
      const c: Candidate = { guid, kind: 'weekend', link: `${site}/news`, image: `${site}/og.png`,
        card: { badge: 'THIS WEEKEND', tone: 'spot', headline: 'This weekend in Broward', sub: `${wk.length} events on city calendars`, detail: picks.slice(0, 3).map(([c2, e]) => `${e.title} · ${CITY_NAMES[c2]}`).join(' · ') },
        title: `This weekend in Broward: ${line.join(', ')}${perCity.size > 4 ? ` and more in ${perCity.size - 4} other cities` : ''}.`,
        description: `Everything on Broward's city calendars this weekend, with times and places:` };
      if (!(await known([guid])).has(guid)) add(c, 1);
    }
  }

  // 4. Once a week (from Monday): the countywide inspection roundup and the busiest city calendars.
  const week = etDate(new Date(now.getTime() - ((now.getUTCDay() + 6) % 7) * 864e5));
  const weekly: Candidate[] = [];
  const from = new Date(now.getTime() - 7 * 864e5).toISOString().slice(0, 10), to = now.toISOString().slice(0, 10);
  const w = await inspectionWindow(db, from, to);
  if (w.all.total >= 20) {
    weekly.push({ guid: `roundup-insp-${week}`, kind: 'weekly', link: `${site}/inspections`, image: `${site}/og.png`,
      card: { badge: 'THIS WEEK', tone: 'spot', headline: 'Broward restaurant inspections', sub: `Last 7 days · ${w.all.total.toLocaleString()} visits`,
        detail: `${w.all.passed.toLocaleString()} passed, ${w.all.flagged.toLocaleString()} got warnings, ${w.all.closed.toLocaleString()} ordered closed. Look up any restaurant on browardspotlight.com.` },
      title: `Broward restaurant inspections, last 7 days: ${w.all.passed.toLocaleString()} passed, ${w.all.flagged.toLocaleString()} got warnings, ${w.all.closed.toLocaleString()} ordered closed.`,
      description: `State inspectors visited ${w.all.total.toLocaleString()} Broward food businesses. Look up any restaurant's results, explained in plain words:` });
  }
  const { results: cals } = await db.prepare(`SELECT city_slug, COUNT(*) AS n, GROUP_CONCAT(title || '~' || starts_at, ' | ') AS list FROM (SELECT city_slug, title, starts_at FROM city_items WHERE kind = 'event'
      AND starts_at >= datetime('now') AND starts_at < datetime('now', '+7 days')
      AND NOT (title LIKE '%meeting%' OR title LIKE '%board%' OR title LIKE '%committee%' OR title LIKE '%hearing%' OR title LIKE '%agenda%' OR title LIKE '%workshop%')
      ORDER BY starts_at) GROUP BY city_slug HAVING n >= 3 ORDER BY n DESC LIMIT 4`).all<{ city_slug: string; n: number; list: string }>();
  for (const c of cals) {
    const city = CITY_NAMES[c.city_slug]; if (!city) continue;
    const seenT = new Set<string>();
    const uniq = c.list.split(' | ').map((x) => x.split('~')).filter(([t]) => { const k = t.toLowerCase().trim(); if (seenT.has(k)) return false; seenT.add(k); return true; });
    if (uniq.length < 3) continue;
    const top = uniq.slice(0, 3).map(([t, s]) => `${t} (${eventDay(s)})`);
    const more = uniq.length - 3;
    weekly.push({ guid: `week-events-${c.city_slug}-${week}`, kind: 'weekly', link: `${site}/city/${c.city_slug}/events`, image: abs(cityPhotoUrl(c.city_slug)),
      card: { badge: 'THIS WEEK', tone: 'spot', headline: `What's on in ${city}`, sub: `${uniq.length} events on the city calendar`, city: c.city_slug,
        detail: uniq.slice(0, 3).map(([t, s]) => `${t} (${eventDay(s).replace(/,.*$/, '')})`).join(' · ') },
      title: `This week in ${city}: ${top.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`, description: `Times and places for everything on the ${city} calendar:` });
  }
  // Only one weekly batch per week, even if the first one went out late in the week.
  const lastWeekly = await db.prepare(`SELECT 1 FROM social_queue WHERE kind = 'weekly' AND created_at >= datetime('now', '-6 days') LIMIT 1`).first();
  if (lastWeekly) weekly.length = 0;
  const seenWeekly = await known(weekly.map((c) => c.guid));
  for (const c of weekly) if (!seenWeekly.has(c.guid)) add(c, 4);

  if (stmts.length) await db.batch(stmts);
  // Fact-check everything still waiting to go out (it's checked again the moment it's due), so admin shows held posts early.
  const { results: waiting } = await db.prepare(`SELECT * FROM social_queue WHERE hidden = 0 AND post_at > datetime('now', '-10 days') ORDER BY post_at LIMIT 40`).all<SocialPost>();
  const ok = await factCheck(db, waiting);
  const held = waiting.length - ok.length;
  return { read: inspC.length + claimC.length + newsC.length + weekly.length + cleanC.length + addedC.length, kept: stmts.length, note: `queued ${stmts.length} social posts${held ? `; held back ${held} that failed the fact check` : ''}` };
}

/** Posts whose time has come, newest first, for the Social Planner feed. */
export async function duePosts(db: D1Database, limit = 40) {
  await ensureSocial(db);
  const { results } = await db.prepare(`SELECT * FROM social_queue WHERE hidden = 0 AND post_at <= datetime('now') AND post_at >= datetime('now', '-10 days')
    ORDER BY post_at DESC LIMIT ?`).bind(limit).all<SocialPost>();
  return factCheck(db, results);
}

/**
 * The last look before a post reaches Facebook and Instagram: is every fact in it still true in the records right now?
 * Inspection posts are checked against the exact inspection they describe (a "spotless" post must be a clean first visit
 * and still the business's latest inspection; a closure must really be a closure order, and so on); business posts against
 * the listing. Anything that doesn't hold is held back automatically, with the reason, and never appears in the feed.
 */
export async function factCheck(db: D1Database, posts: SocialPost[]) {
  const inspIds = new Map<number, SocialPost[]>(), bizIds = new Map<number, SocialPost[]>();
  for (const p of posts) {
    const m = p.guid.match(/^(clean|closed|case|reopen)-(\d+)$/), b = p.guid.match(/^(claimed|added)-(\d+)$/);
    if (m) inspIds.set(Number(m[2]), [...(inspIds.get(Number(m[2])) ?? []), p]);
    if (b) bizIds.set(Number(b[2]), [...(bizIds.get(Number(b[2])) ?? []), p]);
  }
  const fail = new Map<number, string>();
  if (inspIds.size) {
    const ids = [...inspIds.keys()];
    const { results } = await db.prepare(`SELECT i.id, i.type, i.disposition, i.total_violations, b.status,
        (SELECT i2.id FROM inspections i2 WHERE i2.business_id = i.business_id ORDER BY i2.date DESC, i2.id DESC LIMIT 1) AS latest_id
      FROM inspections i JOIN businesses b ON b.id = i.business_id WHERE i.id IN (${ids.map(() => '?').join(',')})`).bind(...ids)
      .all<{ id: number; type: string | null; disposition: string | null; total_violations: number | null; status: string; latest_id: number }>();
    const byId = new Map(results.map((r) => [r.id, r]));
    for (const [id, ps] of inspIds) for (const p of ps) {
      const i = byId.get(id);
      const plain = plainDisposition(i?.disposition)?.short;
      const why = !i ? 'inspection record not found'
        : i.status !== 'active' ? 'business no longer listed'
        : p.kind === 'clean' ? (!isSpotless(i) ? `not a clean first visit (state's result: ${i.disposition}, ${i.total_violations ?? '?'} violations)` : i.latest_id !== id ? 'a newer inspection exists' : '')
        : p.kind === 'closure' ? (plain !== 'Ordered closed' ? `not a closure order (state's result: ${i.disposition})` : '')
        : p.kind === 'case' ? (plain !== 'State case recommended' && plain !== 'Recheck: state case recommended' ? `not a state case (state's result: ${i.disposition})` : '')
        : p.kind === 'reopen' ? (plain !== 'Fixed and allowed to reopen' ? `not a reopening (state's result: ${i.disposition})` : '')
        : '';
      if (why) fail.set(p.id, why);
    }
  }
  if (bizIds.size) {
    const ids = [...bizIds.keys()];
    const { results } = await db.prepare(`SELECT id, status, claimed FROM businesses WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: number; status: string; claimed: number }>();
    const byId = new Map(results.map((r) => [r.id, r]));
    for (const [id, ps] of bizIds) for (const p of ps) {
      const b = byId.get(id);
      const why = !b || b.status !== 'active' ? 'business no longer listed' : p.kind === 'claim' && !b.claimed ? 'listing is no longer verified' : '';
      if (why) fail.set(p.id, why);
    }
  }
  const upIds = posts.map((p) => [p, p.guid.match(/^update-(\d+)$/)] as const).filter(([, m]) => m);
  if (upIds.length) {
    const ids = upIds.map(([, m]) => Number(m![1]));
    const { results } = await db.prepare(`SELECT p.id FROM owner_posts p JOIN businesses b ON b.id = p.business_id WHERE p.status = 'live' AND b.status = 'active' AND b.claimed = 1 AND p.id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids).all<{ id: number }>().catch(() => ({ results: [] as { id: number }[] }));
    const live = new Set(results.map((r) => r.id));
    for (const [p, m] of upIds) if (!live.has(Number(m![1]))) fail.set(p.id, 'the owner took the update down, or the listing is no longer verified');
  }
  if (fail.size) {
    await db.batch([...fail].map(([id, why]) => db.prepare(`UPDATE social_queue SET hidden = 1, held = ? WHERE id = ?`).bind(`Held back automatically: ${why}`, id)));
  }
  return posts.filter((p) => !fail.has(p.id));
}

export const postTime = (s: string) => fromSql(s);

/**
 * Instagram gets its own version of each post. Instagram's spam filter flags accounts that publish a web address in every
 * caption (links aren't even tappable there), so these captions carry no address: they point to the link in the profile,
 * which goes to /links. Fewer posts a day than Facebook, no reposted TV and city headlines, and when a business we're
 * congratulating has an Instagram account on its listing, it is mentioned so the owner sees the post and can share it.
 */
const IG_KINDS = new Set(['closure', 'reopen', 'case', 'clean', 'claim', 'added', 'weekend', 'weekly', 'update']);
const IG_PER_DAY = 3;   // besides closures and reopenings
const IG_LABEL: Record<string, string> = { closure: 'Ordered closed', case: 'Possible state fine', reopen: 'Back open', clean: 'Spotless inspection', claim: 'Now verified', added: 'Just added', update: 'From the owner' };
const hashtag = (s: string) => '#' + s.replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
/** The account name from an Instagram profile address, or null for anything that isn't a plain profile. */
export function igHandle(url: string | null | undefined) {
  const m = String(url ?? '').trim().match(/instagram\.com\/([A-Za-z0-9._]{2,30})\/?(?:[?#].*)?$/i);
  return m && !/^(p|reel|reels|explore|stories|accounts|tv|direct)$/i.test(m[1]) ? m[1] : null;
}
/** Drops a caption's closing "see it here:" lead-in, which only made sense with a link after it. */
export const dropLeadIn = (s: string) => s.replace(/(^|[.!?]\s+)[^.!?]*:\s*$/, '$1').trim();

export async function instagramPosts(db: D1Database) {
  const due = (await duePosts(db, 60)).filter((p) => IG_KINDS.has(p.kind));
  const perDay: Record<string, number> = {};
  const keep: SocialPost[] = [];
  for (const p of [...due].reverse()) {   // oldest first, so the day's first posts are the ones kept
    // Closures and reopenings are rare and are what people most want to know: they always go out.
    if (p.kind === 'closure' || p.kind === 'reopen') { keep.push(p); continue; }
    const d = etDate(fromSql(p.post_at));
    perDay[d] = (perDay[d] ?? 0) + 1;
    if (perDay[d] <= IG_PER_DAY) keep.push(p);
  }
  // Instagram accounts of the businesses being congratulated or welcomed (never on a closure or state-case post).
  const bizOf = new Map<number, number>(), inspOf = new Map<number, number>();
  for (const p of keep) {
    const b = p.guid.match(/^(claimed|added)-(\d+)$/), i = p.guid.match(/^(clean|reopen)-(\d+)$/);
    if (b) bizOf.set(p.id, Number(b[2]));
    if (i) inspOf.set(p.id, Number(i[2]));
  }
  const handles = new Map<number, string>();
  if (bizOf.size) {
    const ids = [...new Set(bizOf.values())];
    const { results } = await db.prepare(`SELECT id, instagram FROM businesses WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: number; instagram: string | null }>();
    const by = new Map(results.map((r) => [r.id, igHandle(r.instagram)]));
    for (const [pid, bid] of bizOf) { const h = by.get(bid); if (h) handles.set(pid, h); }
  }
  if (inspOf.size) {
    const ids = [...new Set(inspOf.values())];
    const { results } = await db.prepare(`SELECT i.id, b.instagram FROM inspections i JOIN businesses b ON b.id = i.business_id WHERE i.id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: number; instagram: string | null }>();
    const by = new Map(results.map((r) => [r.id, igHandle(r.instagram)]));
    for (const [pid, iid] of inspOf) { const h = by.get(iid); if (h) handles.set(pid, h); }
  }
  const upOf = new Map<number, number>();
  for (const p of keep) { const u = p.guid.match(/^update-(\d+)$/); if (u) upOf.set(p.id, Number(u[1])); }
  if (upOf.size) {
    const ids = [...new Set(upOf.values())];
    const { results } = await db.prepare(`SELECT p.id, b.instagram FROM owner_posts p JOIN businesses b ON b.id = p.business_id WHERE p.id IN (${ids.map(() => '?').join(',')})`).bind(...ids)
      .all<{ id: number; instagram: string | null }>().catch(() => ({ results: [] as { id: number; instagram: string | null }[] }));
    const by = new Map(results.map((r) => [r.id, igHandle(r.instagram)]));
    for (const [pid, uid] of upOf) { const h = by.get(uid); if (h) handles.set(pid, h); }
  }
  return keep.reverse().map((p) => {
    let card: Card | null = null;
    try { card = p.card ? JSON.parse(p.card) as Card : null; } catch { card = null; }
    const city = card?.city ? CITY_NAMES[card.city] : null;
    const label = IG_LABEL[p.kind];
    const title = label ? (city ? `${label} in ${city}` : label) : (card?.headline ?? 'Broward Spotlight');
    const h = handles.get(p.id);
    const nod = !h ? '' : p.kind === 'clean' ? ` Nice work, @${h}.` : p.kind === 'reopen' ? ` Good to see you back, @${h}.` : p.kind === 'update' ? ` (@${h})` : ` Welcome, @${h}.`;
    const tags = [city ? hashtag(city) : '#Broward', pick(p.guid, ['#BrowardCounty', '#SouthFlorida', '#Broward']),
      p.kind === 'weekend' || p.kind === 'weekly' ? '#ThingsToDo' : p.kind === 'claim' || p.kind === 'added' || p.kind === 'update' ? '#SupportLocal' : '#RestaurantInspections'];
    const body = `${p.title} ${dropLeadIn(p.description)}`.replace(/\s+/g, ' ').trim();
    return { ...p, title, description: `${body}${nod}\n\nFull details: tap the link in our profile.\n\n${[...new Set(tags)].join(' ')}` };
  });
}
