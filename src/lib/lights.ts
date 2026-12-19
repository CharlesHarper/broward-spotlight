/**
 * Holiday lights in Broward: what the cities are putting on (from their own calendars, already collected for /news)
 * plus displays residents share. Nothing waits on a person: a shared display is checked the moment it's sent and
 * goes live or is turned away, and one that two different visitors report comes down on its own.
 * A display is listed by street and cross street only. House numbers are stripped before anything is saved.
 */
import { CITY_NAMES } from './shared';
import { LINK, EMAIL_IN, SPAM, THREAT, HATE } from './autopilot';
import { OUTSIDE, type CityItem } from './citynews';

export const HOLIDAY = /\b(lights?|lighting|light\s*up|holidays?|christmas|xmas|santa|menorah|hanukkah|chanukah|kwanzaa|winter\s*(?:fest|wonderland|festival)|tree|snow\w*|jingle|nutcracker|carol\w*|grinch|polar express|new year'?s?)\b/i;
const NOT_HOLIDAY = /\b(street\s*lights?|traffic\s*lights?|light\s*pole|lighting\s+(?:district|project|ordinance|assessment)|tree\s+(?:trimming|removal|giveaway|board|canopy)|closed|closures?|closing|offices?|city hall|observ\w+|holiday\s+(?:schedule|hours)|garbage|trash|recycling|pick-?up|collection|sanitation)\b/i;
/** Calendar entries that are only the name of the day ("Christmas Day", "New Year's Eve"), not something to go to. */
const BARE_DAY = /^\s*(christmas|new year'?s?|hanukkah|chanukah|kwanzaa)\s*(eve|day)?\s*$/i;

export interface LightSpot { id: number; city_slug: string; title: string; place: string; details: string; created_at: string }

export async function ensureLights(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS light_spots (id INTEGER PRIMARY KEY, city_slug TEXT NOT NULL, title TEXT NOT NULL, place TEXT NOT NULL, details TEXT NOT NULL,
      ip TEXT, reports INTEGER NOT NULL DEFAULT 0, reported_by TEXT, status TEXT NOT NULL DEFAULT 'live', created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_light_spots ON light_spots(status, created_at DESC)`),
  ]);
}

/** Holiday events on Broward city calendars from now through the first days of January. */
export async function holidayEvents(db: D1Database, limit = 80): Promise<(CityItem & { city_name: string | null })[]> {
  const { results } = await db.prepare(`SELECT i.*, c.name AS city_name FROM city_items i LEFT JOIN cities c ON c.slug = i.city_slug
    WHERE i.kind = 'event' AND COALESCE(i.ends_at, i.starts_at) >= datetime('now', '-5 hours') AND i.starts_at < datetime('now', '+21 days')
    ORDER BY i.starts_at LIMIT 600`).all<CityItem & { city_name: string | null }>().catch(() => ({ results: [] as (CityItem & { city_name: string | null })[] }));
  const seen = new Set<string>();
  return results.filter((i) => {
    const text = `${i.title} ${i.summary ?? ''}`;
    if (!HOLIDAY.test(i.title) && !/\b(holiday lights?|christmas|menorah|hanukkah|tree lighting|santa)\b/i.test(i.summary ?? '')) return false;
    if (NOT_HOLIDAY.test(i.title) || BARE_DAY.test(i.title) || OUTSIDE.test(i.title)) return false;
    const key = `${i.city_slug}|${i.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${(i.starts_at ?? '').slice(0, 10)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}

export async function lightSpots(db: D1Database, limit = 60): Promise<LightSpot[]> {
  await ensureLights(db);
  return (await db.prepare(`SELECT id, city_slug, title, place, details, created_at FROM light_spots WHERE status = 'live' AND created_at >= datetime('now', '-45 days') ORDER BY id DESC LIMIT ?`).bind(limit).all<LightSpot>()).results;
}

/** "1234 NW 5th St near 12th Ave" → "NW 5th St near 12th Ave". Unit numbers and ZIP codes go too. */
export const stripHouseNumbers = (s: string) => s.replace(/\b(?:#|apt\.?|unit|suite|ste\.?)\s*[\w-]+/gi, ' ').replace(/(^|[\s,])\d{2,6}(?=\s+(?:[NSEW]{1,2}\.?\s+)?[A-Za-z0-9])(?!\s*(?:st|nd|rd|th)\b)/g, '$1').replace(/\b33\d{3}(?:-\d{4})?\b/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');

/** Why a shared display can't go up as written, or null when it's fine. */
export function screenSpot(city: string, title: string, place: string, details: string): string | null {
  const text = `${title}\n${place}\n${details}`;
  if (!CITY_NAMES[city]) return 'pick the city from the list';
  if (title.length < 4 || title.length > 80) return 'give the display a short name (4 to 80 characters)';
  if (place.length < 6 || place.length > 120) return 'say where it is: the street and the nearest cross street';
  if (details.length < 20 || details.length > 500) return 'add a sentence or two about what people will see (20 to 500 characters)';
  if (LINK.test(text) || EMAIL_IN.test(text)) return 'leave out web links and email addresses';
  if (/\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(text)) return 'leave out phone numbers';
  if (SPAM.test(text)) return 'it reads like an ad';
  if (THREAT.test(text) || HATE.test(text)) return "it has language we don't publish";
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.replace(/[\p{Lu}]/gu, '').length < letters.length / 2) return 'please use normal sentences, not all capitals';
  return null;
}
