/**
 * Holiday guides: one page per holiday ("New Year's Eve in Broward County"), switched on by the calendar.
 * A guide opens a few weeks before its holiday and closes the day after it ends. While it is open it fills itself:
 * every matching event the cities have put on their own calendars (already collected for /news), which offices are
 * closed, and any hand-checked venue events in src/data/holiday-picks.ts. Nobody has to turn anything on or off.
 * Out of season the address still works (it says when the guide opens) but is kept out of search engines.
 */
import { nowEt, CIVIC, OUTSIDE, eventTitle, type CityItem } from './citynews';
import { PICKS, type HolidayPick } from '../data/holiday-picks';

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
export const addDays = (date: string, n: number) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (date: string) => new Date(date + 'T12:00:00Z').getUTCDay();
/** The nth given weekday of a month (Sunday = 0): the 4th Thursday of November is nth(y, 11, 4, 4). */
const nth = (y: number, m: number, wd: number, n: number) => ymd(y, m, 1 + ((wd - weekday(ymd(y, m, 1)) + 7) % 7) + (n - 1) * 7);
/** The last given weekday of a month: the last Monday of May is last(y, 5, 1). */
const last = (y: number, m: number, wd: number) => { const days = new Date(Date.UTC(y, m, 0)).getUTCDate(); return ymd(y, m, days - ((weekday(ymd(y, m, days)) - wd + 7) % 7)); };
/** Easter Sunday, by the standard calendar arithmetic. */
export function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return ymd(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
}

export interface Holiday {
  slug: string;
  name: string;
  date: (year: number) => string;
  /** The guide opens this many days before the holiday. */
  opens: number;
  /** Events count from this many days before the holiday (egg hunts happen the weekends before Easter)... */
  lead: number;
  /** ...through this many days after it (New Year's Eve runs into New Year's Day). */
  tail: number;
  /** Words in an event's title that make it part of this holiday. */
  match: RegExp;
  /** On the day itself, everything that isn't a government meeting counts (what else is on that night). */
  dayOf?: boolean;
  /** After the name in the page title: what people look for. */
  hook: string;
  /** One line on what the guide covers. */
  covers: string;
  /** The guide lives on another page (Christmas is the holiday lights page). */
  external?: string;
}

export const HOLIDAYS: Holiday[] = [
  { slug: 'new-years-eve', name: "New Year's Eve", date: (y) => ymd(y, 12, 31), opens: 30, lead: 0, tail: 1, dayOf: true,
    match: /\b(new year'?s?|nye|noon year'?s?|countdown|ball drop|anchor drop|fireworks?|midnight|first day hike|polar (?:bear )?plunge)\b/i,
    hook: 'Fireworks & Free Events', covers: 'Where to watch fireworks, the free countdown parties, and the noon countdowns for kids.' },
  { slug: 'mlk-day', name: 'Martin Luther King Jr. Day', date: (y) => nth(y, 1, 1, 3), opens: 21, lead: 7, tail: 0,
    match: /\b(mlk|martin luther king|dr\.? king|king (?:day|holiday|parade|celebration)|day of service)\b/i,
    hook: 'Parades, Celebrations & Days of Service', covers: 'Parades, celebrations and days of service that Broward cities have announced.' },
  { slug: 'valentines-day', name: "Valentine's Day", date: (y) => ymd(y, 2, 14), opens: 28, lead: 9, tail: 0,
    match: /\b(valentine'?s?|galentine'?s?|sweetheart|cupid|daddy[- ]daughter|mother[- ]son|date night)\b/i,
    hook: 'Date Nights, Dances & Family Events', covers: 'Date nights, family dances and Valentine events on Broward city calendars.' },
  { slug: 'st-patricks-day', name: "St. Patrick's Day", date: (y) => ymd(y, 3, 17), opens: 28, lead: 10, tail: 0,
    match: /\b(st\.? ?patrick'?s?|saint patrick'?s?|st\.? ?paddy'?s?|irish|shamrock|leprechaun)\b/i,
    hook: 'Parades, Festivals & Irish Music', covers: "Parades, street festivals and Irish music around St. Patrick's Day." },
  { slug: 'easter', name: 'Easter', date: easter, opens: 35, lead: 16, tail: 0,
    match: /\b(easter|egg hunts?|egg[- ]?stravaganza|eggstravaganza|egg drop|bunny|spring (?:fling|festival|fest|jubilee))\b/i,
    hook: 'Egg Hunts, Bunny Photos & Spring Festivals', covers: 'Egg hunts, bunny photos and spring festivals in the weeks before Easter Sunday.' },
  { slug: 'mothers-day', name: "Mother's Day", date: (y) => nth(y, 5, 0, 2), opens: 28, lead: 8, tail: 0,
    match: /\b(mother'?s day|mom(?:my)?s?\b.{0,20}\b(?:brunch|tea|day)|mommy and me)\b/i,
    hook: 'Brunches, Teas & Things to Do With Mom', covers: "Brunches, teas and family events for Mother's Day weekend." },
  { slug: 'memorial-day', name: 'Memorial Day', date: (y) => last(y, 5, 1), opens: 21, lead: 3, tail: 0,
    match: /\b(memorial day|fallen heroes|remembrance ceremony|wreath[- ]laying)\b/i,
    hook: 'Ceremonies, Parades & Weekend Events', covers: 'Ceremonies of remembrance and Memorial Day weekend events.' },
  { slug: 'juneteenth', name: 'Juneteenth', date: (y) => ymd(y, 6, 19), opens: 28, lead: 10, tail: 2,
    match: /\b(juneteenth|freedom day|emancipation)\b/i,
    hook: 'Festivals, Parades & Celebrations', covers: 'Juneteenth festivals, parades and celebrations across Broward.' },
  { slug: 'fourth-of-july', name: 'Fourth of July', date: (y) => ymd(y, 7, 4), opens: 35, lead: 3, tail: 0, dayOf: true,
    match: /\b(july 4(?:th)?|4th of july|fourth of july|independence day|fireworks?|star[- ]spangled|red,? white|patriotic|firecracker|freedom fest)\b/i,
    hook: 'Fireworks, Parades & Beach Parties', covers: 'Fireworks shows, parades and beach parties cities have announced for the Fourth.' },
  { slug: 'labor-day', name: 'Labor Day', date: (y) => nth(y, 9, 1, 1), opens: 21, lead: 3, tail: 0,
    match: /\b(labor day)\b/i,
    hook: 'Weekend Events & What’s Open', covers: 'Labor Day weekend events and which city offices are closed.' },
  { slug: 'halloween', name: 'Halloween', date: (y) => ymd(y, 10, 31), opens: 40, lead: 30, tail: 0,
    match: /\b(halloween|trick[- ]or[- ]treat\w*|trunk[- ]or[- ]treat|pumpkins?|haunted|spooky|spooktacular|spookfest|boo\b|costumes?|monster mash|scare\w*|zombies?|d[ií]a de (?:los )?muertos|fall fest(?:ival)?|harvest fest(?:ival)?)\b/i,
    hook: 'Trick-or-Treats, Pumpkin Patches & Haunted Houses', covers: 'Trunk-or-treats, pumpkin patches, costume contests and haunted houses through October.' },
  { slug: 'veterans-day', name: 'Veterans Day', date: (y) => ymd(y, 11, 11), opens: 21, lead: 6, tail: 0,
    match: /\b(veterans?'? day|veterans? (?:parade|ceremony|tribute|celebration|breakfast|luncheon)|salute to (?:our )?veterans)\b/i,
    hook: 'Parades, Ceremonies & Tributes', covers: 'Veterans Day parades, ceremonies and tributes in Broward cities.' },
  { slug: 'thanksgiving', name: 'Thanksgiving', date: (y) => nth(y, 11, 4, 4), opens: 28, lead: 10, tail: 1,
    match: /\b(thanksgiving|turkey (?:trot|day|drive|giveaway|bowl)|gobble|friendsgiving)\b/i,
    hook: 'Turkey Trots, Giveaways & Weekend Events', covers: 'Turkey trots, food giveaways and Thanksgiving weekend events.' },
  { slug: 'christmas', name: 'Christmas and holiday lights', date: (y) => ymd(y, 12, 25), opens: 40, lead: 40, tail: 0,
    match: /\b(christmas|santa|tree lighting|menorah|hanukkah|holiday)\b/i,
    hook: 'Lights, Tree Lightings & Parades', covers: 'Tree lightings, light shows, parades and displays neighbors have shared.', external: '/holiday-lights' },
];
export const holidayBySlug = (slug: string | undefined) => HOLIDAYS.find((h) => h.slug === slug) ?? null;

export interface Season {
  /** The year of the holiday being covered. */
  year: number;
  date: string;
  opensOn: string;
  endsOn: string;
  /** The guide is switched on today. */
  live: boolean;
  /** Days until the holiday (0 on the day, negative during its tail). */
  daysAway: number;
}

/** This holiday's current or next occurrence, and whether its guide is open today (Eastern time). */
export function seasonOf(h: Holiday, now = nowEt()): Season {
  const today = now.slice(0, 10), y = Number(today.slice(0, 4));
  for (const year of [y - 1, y, y + 1]) {
    const date = h.date(year), endsOn = addDays(date, h.tail);
    if (endsOn < today) continue;
    const opensOn = addDays(date, -h.opens);
    return { year, date, opensOn, endsOn, live: today >= opensOn, daysAway: Math.round((Date.parse(date) - Date.parse(today)) / 86400000) };
  }
  throw new Error(`No upcoming date for ${h.slug}`);
}

/** "Thursday, December 31, 2026" */
export const longDate = (date: string, withYear = true) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });

/** Offices shut, trash pickup moved: worth knowing, but not a thing to do. */
const CLOSED = /\b(closed|closures?|closing|in observance|observ(?:ed|ance)|holiday (?:schedule|hours)|garbage|trash|recycling|sanitation|bulk pick-?up|collection)\b/i;
/** Regular weekly programs that happen to fall on the holiday: not what someone planning the night is looking for. */
const ROUTINE = /\b(camps?|class(?:es)?|yoga|zumba|pilates|tai chi|fitness|aerobics|homework|tutor\w*|story ?time|bingo|lessons?|clinic|workshop|education|support group|open (?:gym|swim|play)|pickleball|registration|sign-?ups?|blood drive|food distribution|pantry|rehearsal|practice)\b/i;
/** A calendar entry that is only the name of the day. */
const BARE = /^\s*(?:happy\s+)?(?:new year'?s?|christmas|thanksgiving|easter|halloween|independence|labor|memorial|veterans?'?|juneteenth|valentine'?s?|st\.? patrick'?s?|mother'?s|martin luther king,? jr\.?|mlk)\s*(?:eve|day|sunday|holiday)?\s*!?\s*$/i;

/** Words every event for a holiday shares, so they say nothing about whether two entries are the same event. */
const STOP = new Set(['year', 'years', 'happy', 'holiday', 'annual', 'with', 'from', 'city', 'park', 'event']);

export type GuideEvent = CityItem & { city_name: string | null };
export interface Guide { things: GuideEvent[]; closed: GuideEvent[]; picks: HolidayPick[] }

/** Everything the guide shows for one season: matching city events, office closures, and the hand-checked picks. */
export async function guideFor(db: D1Database, h: Holiday, s: Season, now = nowEt()): Promise<Guide> {
  const start = addDays(s.date, -h.lead), end = s.endsOn;
  const { results } = await db.prepare(`SELECT i.*, c.name AS city_name FROM city_items i LEFT JOIN cities c ON c.slug = i.city_slug
    WHERE i.kind = 'event' AND substr(i.starts_at, 1, 10) <= ?1 AND substr(COALESCE(i.ends_at, i.starts_at), 1, 10) >= ?2 AND COALESCE(i.ends_at, i.starts_at) >= ?3
    ORDER BY i.starts_at LIMIT 1500`).bind(addDays(end, 3), addDays(start, -1), now.slice(0, 16)).all<GuideEvent>().catch(() => ({ results: [] as GuideEvent[] }));
  const seen = new Set<string>();
  const things: GuideEvent[] = [], closed: GuideEvent[] = [];
  for (const i of results) {
    const title = eventTitle(i.title), day = (i.starts_at ?? '').slice(0, 10), lastDay = (i.ends_at ?? i.starts_at ?? '').slice(0, 10);
    if (!title || OUTSIDE.test(title) || BARE.test(title)) continue;
    const key = `${i.city_slug}|${title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${day}`;
    if (seen.has(key)) continue;
    if (CLOSED.test(title)) {
      // A closure counts when it covers the holiday (or the day or two after, when offices observe it).
      if (day <= addDays(end, 3) && lastDay >= addDays(s.date, -1) && (h.match.test(title) || (day <= end && lastDay >= s.date))) { seen.add(key); closed.push(i); }
      continue;
    }
    const inWindow = day >= start && day <= end;
    // "What else is on that night": evening events on the day itself, but not the regular weekly programs.
    const onTheDay = !!h.dayOf && day === s.date && (i.starts_at ?? '').slice(11, 16) >= '17:00' && !CIVIC.test(title) && !ROUTINE.test(title);
    if (inWindow && (h.match.test(title) || onTheDay) && !(CIVIC.test(title) && !h.match.test(title))) { seen.add(key); things.push(i); }
  }
  const picks = PICKS.filter((p) => p.holiday === h.slug && p.year === s.year && (p.ends ?? p.starts) >= addDays(now.slice(0, 10), -1));
  // A hand-checked pick that a city also lists on its calendar shows once, as the pick (it has the fuller details).
  const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w));
  const samePick = (i: GuideEvent) => picks.some((p) => {
    if (p.city !== i.city_slug || p.starts.slice(0, 10) !== (i.starts_at ?? '').slice(0, 10)) return false;
    const a = words(eventTitle(i.title)), b = new Set(words(p.title));
    const shared = a.filter((w) => b.has(w)).length;
    return shared >= 2 || (a.length > 0 && shared === a.length);
  });
  return { things: things.filter((i) => !samePick(i)).slice(0, 120), closed: closed.slice(0, 40), picks };
}

/** A guide is worth a search result once it has a few things on it. */
export const GUIDE_MIN = 3;

/** The holiday guides that are open right now, soonest first, with how much each has. */
export async function liveGuides(db: D1Database, now = nowEt()): Promise<{ h: Holiday; s: Season; count: number; href: string }[]> {
  const open = HOLIDAYS.map((h) => ({ h, s: seasonOf(h, now) })).filter((x) => x.s.live).sort((a, b) => a.s.date.localeCompare(b.s.date));
  const out: { h: Holiday; s: Season; count: number; href: string }[] = [];
  for (const { h, s } of open) {
    if (h.external) { out.push({ h, s, count: GUIDE_MIN, href: h.external }); continue; }
    const g = await guideFor(db, h, s, now);
    out.push({ h, s, count: g.things.length + g.picks.length, href: `/holidays/${h.slug}` });
  }
  return out;
}

/** Guide addresses for the sitemap and the search-engine ping: the hub always, and each open guide with enough on it. */
export async function holidayPaths(db: D1Database): Promise<string[]> {
  const live = await liveGuides(db).catch(() => []);
  return ['/holidays', ...live.filter((g) => !g.h.external && g.count >= GUIDE_MIN).map((g) => g.href)];
}

export const PICK_GROUPS: { key: HolidayPick['group']; label: string }[] = [
  { key: 'fireworks', label: 'Fireworks' },
  { key: 'countdown', label: 'Countdown parties' },
  { key: 'kids', label: 'For kids' },
  { key: 'music', label: 'Music and a toast' },
];

/**
 * Photos for a guide's header and section bands, in public/art/holiday. Stock pictures under the Unsplash License
 * (free to use, no permission needed), not pictures of the events themselves; the page says so. A holiday without an
 * entry gets the plain dark header.
 */
export const HOLIDAY_ART: Record<string, { hero: string; groups: Partial<Record<HolidayPick['group'], string>>; credit: string }> = {
  'new-years-eve': {
    hero: '/art/holiday/fireworks.jpg',
    groups: { fireworks: '/art/holiday/fireworks.jpg', countdown: '/art/holiday/party.jpg', kids: '/art/holiday/kids.jpg', music: '/art/holiday/toast.jpg' },
    credit: 'Arthur Chauvineau, Pablo Heimplatz, Damiano Lingauri and Alexander Naglestad',
  },
};
