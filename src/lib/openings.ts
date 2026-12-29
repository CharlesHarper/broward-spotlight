// "New & coming soon": what is about to open in Broward, from public records.
//
// Florida has no single list of every planned business, but the state does publish, every day, the plans each new or
// remodeled restaurant and food truck must file before it is licensed (DBPR, Division of Hotels and Restaurants, "Plan
// Review"), plus each newly licensed food business, each change of owner and each day's alcohol license activity. The
// importer reads those files (importer/src/openings.ts); this file owns the tables and what the pages read from them.
//
// Rules that keep this honest and private:
// - A plan on file is not an opening date. Pages say what the record says ("plans filed", "plans approved") and no more.
// - Phone numbers and email addresses on the state record are kept privately and never shown.
// - A street is shown only for a fixed place (a restaurant or takeout counter). Food trucks, carts and caterers are often
//   registered at a home or a shared kitchen, so they show their city only.
// - A filing under a person's own name, with no trade name, is not listed.
import { CITY_NAMES } from './shared';

export type OpeningKind = 'restaurant' | 'takeout' | 'truck' | 'cart' | 'caterer' | 'food';
export interface Opening {
  id: number; ref: string; name: string; kind: OpeningKind; work: 'new' | 'remodel' | 'vehicle' | 'owner'; address: string | null; city: string;
  city_slug: string; zip: string | null; show_street: number; status: string | null; filed_on: string | null; reviewed_on: string | null;
  license: string | null; business_id: number | null; licensed_on: string | null;
}
export interface Change {
  id: number; ref: string; kind: 'licensed' | 'owner' | 'liquor-new' | 'liquor-transfer'; what: string | null; name: string; detail: string | null;
  address: string | null; city: string; city_slug: string; show_street: number; on_date: string; license: string | null; business_id: number | null;
  slug: string | null; listing: string | null;
}
export interface NewBiz { id: number; slug: string; name: string; category: string; subtype: string | null; city: string; city_slug: string; started_on: string }

let ready: Promise<unknown> | null = null;
/** Creates the tables the first time they're needed (the database is changed in place, not by migration). */
export function ensureOpenings(db: D1Database): Promise<unknown> {
  // One attempt shared by everything on the page; a failed attempt is forgotten so the next request tries again.
  return (ready ??= create(db).catch((e) => { ready = null; throw e; }));
}
async function create(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS openings (id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT NOT NULL UNIQUE, name TEXT NOT NULL, kind TEXT NOT NULL,
      work TEXT NOT NULL DEFAULT 'new', address TEXT, city TEXT NOT NULL, city_slug TEXT NOT NULL, zip TEXT, show_street INTEGER NOT NULL DEFAULT 0,
      personal INTEGER NOT NULL DEFAULT 0, status TEXT, filed_on TEXT, reviewed_on TEXT, license TEXT, business_id INTEGER, licensed_on TEXT,
      record_phone TEXT, record_email TEXT, contact_email TEXT, first_seen TEXT NOT NULL DEFAULT (datetime('now')), seen_at TEXT)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_openings_city ON openings (city_slug, filed_on)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_openings_license ON openings (license)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS biz_changes (id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, what TEXT,
      name TEXT NOT NULL, detail TEXT, address TEXT, city TEXT NOT NULL, city_slug TEXT NOT NULL, zip TEXT, show_street INTEGER NOT NULL DEFAULT 0,
      on_date TEXT NOT NULL, license TEXT, lic_digits TEXT, business_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_biz_changes_kind ON biz_changes (kind, on_date)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_biz_changes_digits ON biz_changes (lic_digits)`),
    // The county's "in business since" date, for the newest business tax accounts.
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_businesses_started ON businesses (started_on)`),
  ]);
}

const KIND_WORDS: Record<string, string> = { restaurant: 'restaurant', takeout: 'takeout or counter spot', truck: 'food truck', cart: 'hot dog cart', caterer: 'caterer', food: 'food business' };
/** "New restaurant", "Restaurant remodel", "New food truck". */
export function kindLabel(kind: string, work = 'new'): string {
  const w = KIND_WORDS[kind] ?? KIND_WORDS.food;
  return work === 'remodel' ? `${w.charAt(0).toUpperCase()}${w.slice(1)} remodel` : `New ${w}`;
}
/** Where things stand, in the record's own terms. The state's "Approved with Provisos" means approved with conditions to meet before opening. */
export function stageOf(o: Pick<Opening, 'status' | 'filed_on' | 'reviewed_on'>): { label: string; date: string | null; approved: boolean } {
  const approved = /approved/i.test(o.status ?? '');
  return approved ? { label: 'Plans approved', date: o.reviewed_on ?? o.filed_on, approved } : { label: 'Plans under review', date: o.filed_on, approved };
}
/** City, with the street in front only for a fixed place. */
export const placeOf = (r: { address: string | null; city: string; show_street: number }) => (r.show_street && r.address ? `${r.address}, ${r.city}` : r.city);

/** What an alcohol license series lets a place sell, in a few words. Unknown series return null. */
export function liquorWords(series: string): string | null {
  const s = series.toUpperCase().trim();
  if (/^1APS/.test(s)) return 'beer to take away';
  if (/^2APS/.test(s)) return 'beer and wine to take away';
  if (/^3[A-D]?PS/.test(s)) return 'package store: beer, wine and liquor to take away';
  if (/^1COP/.test(s)) return 'beer by the drink';
  if (/^2COP/.test(s)) return 'beer and wine by the drink';
  if (/^[4-8]COP/.test(s)) return 'beer, wine and liquor by the drink';
  return null;
}

// A plan is "coming soon" while nothing shows it has opened: no listing with that license, not in the state's file of new
// licenses, filed within the past year, and still in the state's file (seen in the last few days). A place that filed
// twice is not "coming soon" once either filing has led to a license.
const SOON = `o.work IN ('new', 'vehicle') AND o.personal = 0 AND o.business_id IS NULL AND o.licensed_on IS NULL
  AND o.filed_on >= date('now', '-365 days') AND o.seen_at >= datetime('now', '-5 days')
  AND NOT EXISTS (SELECT 1 FROM openings x WHERE x.city_slug = o.city_slug AND lower(x.name) = lower(o.name) AND (x.business_id IS NOT NULL OR x.licensed_on IS NOT NULL))`;
const cityOk = (slug?: string | null) => (slug && CITY_NAMES[slug] ? slug : null);

/** Plans on file for places that have not opened yet, newest first. One line per place even when it filed twice. */
export async function comingSoon(db: D1Database, city?: string | null, limit = 400): Promise<Opening[]> {
  await ensureOpenings(db);
  const c = cityOk(city);
  // Only the columns a page may show. The phone and email on the record stay in the table, and a food truck's street never leaves it.
  const { results } = await db.prepare(`SELECT o.id, o.ref, o.name, o.kind, o.work, CASE WHEN o.show_street = 1 THEN o.address END AS address, o.city, o.city_slug, o.zip, o.show_street,
      o.status, o.filed_on, o.reviewed_on, o.license, o.business_id, o.licensed_on
    FROM openings o WHERE ${SOON} ${c ? 'AND o.city_slug = ?2' : ''} ORDER BY o.filed_on DESC, o.id DESC LIMIT ?1`)
    .bind(...(c ? [limit, c] : [limit])).all<Opening>();
  const seen = new Set<string>();
  return results.filter((o) => { const k = `${o.name.toLowerCase()}|${o.city_slug}`; return !seen.has(k) && !!seen.add(k); });
}

/** Newly licensed places, changes of owner and alcohol license activity in the last `days`, newest first. */
export async function changes(db: D1Database, kinds: Change['kind'][], days: number, city?: string | null, limit = 200): Promise<Change[]> {
  await ensureOpenings(db);
  const c = cityOk(city);
  const marks = kinds.map((_, i) => `?${i + 3}`).join(', ');
  const { results } = await db.prepare(`SELECT c.id, c.ref, c.kind, c.what, c.name, c.detail, CASE WHEN c.show_street = 1 THEN c.address END AS address, c.city, c.city_slug, c.show_street,
      c.on_date, c.license, c.business_id, b.slug, b.name AS listing FROM biz_changes c LEFT JOIN businesses b ON b.id = c.business_id AND b.status = 'active'
    WHERE c.kind IN (${marks}) AND c.on_date >= date('now', '-' || ?1 || ' days') AND c.on_date <= date('now', '+1 day') ${c ? `AND c.city_slug = ?${kinds.length + 3}` : ''}
    ORDER BY c.on_date DESC, c.id DESC LIMIT ?2`).bind(...[days, limit, ...kinds, ...(c ? [c] : [])]).all<Change>();
  const seen = new Set<string>();
  return results.filter((r) => { const k = `${r.kind}|${r.license ?? r.name.toLowerCase()}`; return !seen.has(k) && !!seen.add(k); });
}

/** Businesses of every trade whose county business tax account began in the last `days` (the county's own "start date"). */
export async function newBusinesses(db: D1Database, days: number, city?: string | null, limit = 60): Promise<{ rows: NewBiz[]; total: number; byCategory: { category: string; n: number }[] }> {
  await ensureOpenings(db);
  const c = cityOk(city);
  const where = `source = 'county' AND status = 'active' AND started_on >= date('now', '-' || ?1 || ' days') AND started_on <= date('now', '+1 day') ${c ? 'AND city_slug = ?2' : ''}`;
  const args = c ? [days, c] : [days];
  const [rows, cats] = await db.batch([
    db.prepare(`SELECT id, slug, name, category, subtype, city, city_slug, started_on FROM businesses WHERE ${where} ORDER BY started_on DESC, id DESC LIMIT ${Math.max(1, Math.min(300, limit))}`).bind(...args),
    db.prepare(`SELECT category, COUNT(*) AS n FROM businesses WHERE ${where} GROUP BY category ORDER BY n DESC`).bind(...args),
  ]);
  const byCategory = cats.results as { category: string; n: number }[];
  return { rows: rows.results as unknown as NewBiz[], total: byCategory.reduce((a, r) => a + r.n, 0), byCategory };
}

/** How many dated items each city has, for the city chips and for deciding which city pages are worth a search result. */
export async function cityCounts(db: D1Database): Promise<Record<string, number>> {
  await ensureOpenings(db);
  const [a, b] = await db.batch([
    db.prepare(`SELECT o.city_slug AS c, COUNT(DISTINCT lower(o.name)) AS n FROM openings o WHERE ${SOON} GROUP BY o.city_slug`),
    db.prepare(`SELECT city_slug AS c, COUNT(*) AS n FROM biz_changes WHERE on_date >= date('now', '-90 days') GROUP BY city_slug`),
  ]);
  const out: Record<string, number> = {};
  for (const r of [...(a.results as { c: string; n: number }[]), ...(b.results as { c: string; n: number }[])]) if (CITY_NAMES[r.c]) out[r.c] = (out[r.c] ?? 0) + r.n;
  return out;
}

/** A city's page is offered to search engines only when it has this many dated items on it. */
export const CITY_PAGE_MIN = 6;
/** The county page needs a few items before it is worth a search result at all. */
export const HUB_MIN = 8;

/** Page addresses for the sitemap and the IndexNow ping. */
export async function openingsPaths(db: D1Database): Promise<string[]> {
  const counts = await cityCounts(db).catch(() => ({} as Record<string, number>));
  const total = Object.values(counts).reduce((a, n) => a + n, 0);
  if (total < HUB_MIN) return [];
  return ['/new', ...Object.entries(counts).filter(([, n]) => n >= CITY_PAGE_MIN).map(([c]) => `/new/${c}`)];
}

export interface Lead { id: number; name: string; kind: string; work: string; address: string | null; city: string; status: string | null; filed_on: string | null; reviewed_on: string | null;
  licensed_on: string | null; phone: string | null; email: string | null; shared: number }
/**
 * FOR THE ADMIN PAGE ONLY: places that are about to open or were licensed in the last 30 days, with the phone number and
 * email on the state record. `shared` is how many different business names use that email; more than one means it
 * belongs to an architect, a permit company or a chain's head office, not to the place itself. Never use on a public page.
 */
export async function openingLeads(db: D1Database): Promise<Lead[]> {
  await ensureOpenings(db);
  const { results } = await db.prepare(`SELECT o.id, o.name, o.kind, o.work, o.address, o.city, o.status, o.filed_on, o.reviewed_on, o.licensed_on, o.record_phone AS phone,
      lower(COALESCE(o.record_email, o.contact_email)) AS email,
      (SELECT COUNT(DISTINCT lower(x.name)) FROM openings x WHERE lower(COALESCE(x.record_email, x.contact_email)) = lower(COALESCE(o.record_email, o.contact_email))) AS shared
    FROM openings o WHERE (${SOON}) OR (o.work IN ('new', 'vehicle') AND o.licensed_on >= date('now', '-30 days'))
    ORDER BY COALESCE(o.licensed_on, o.filed_on) DESC, o.id DESC LIMIT 400`).all<Lead>();
  const seen = new Set<string>();
  return results.filter((o) => { const k = `${o.name.toLowerCase()}|${o.city}`; return !seen.has(k) && !!seen.add(k); });
}
