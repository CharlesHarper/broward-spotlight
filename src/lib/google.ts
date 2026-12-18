/**
 * Google rating on verified listings ("4.6 · 212 reviews on Google Maps").
 * Google's rules: the rating may be shown with a Google Maps credit but never saved, so it loads fresh in each visitor's
 * browser. Only the Google place ID is stored (Google allows that). A monthly counter keeps lookups inside the free allowance,
 * and owners can turn the rating off for their listing.
 */
export const DEFAULT_CAP = 900; // Google's free allowance is 1,000 a month for this lookup.
const KEY_RE = /^AIza[0-9A-Za-z_-]{30,45}$/;
export const isMapsKey = (k: string) => KEY_RE.test(k);
export const isPlaceId = (p: string) => /^[A-Za-z0-9_-]{10,255}$/.test(p);

let columnsReady = false;
/** Adds the two listing columns the first time they're needed (ALTER fails harmlessly once they exist). */
export async function ensureGoogle(db: D1Database) {
  if (columnsReady) return;
  await db.prepare(`ALTER TABLE businesses ADD COLUMN google_place_id TEXT`).run().catch(() => {});
  await db.prepare(`ALTER TABLE businesses ADD COLUMN google_off INTEGER NOT NULL DEFAULT 0`).run().catch(() => {});
  columnsReady = true;
}

const state = async (db: D1Database, key: string) => (await db.prepare(`SELECT value FROM import_state WHERE key = ?`).bind(key).first<{ value: string }>().catch(() => null))?.value ?? null;
const setState = (db: D1Database, key: string, value: string) => db.prepare(`INSERT INTO import_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(key, value).run();

/** The browser Maps key: pasted in admin, or the GOOGLE_MAPS_KEY setting. It is a public, website-restricted key by design. */
export async function mapsKey(e: { DB: D1Database; GOOGLE_MAPS_KEY?: string }) {
  return e.GOOGLE_MAPS_KEY || (await state(e.DB, 'google_maps_key'));
}
export const saveMapsKey = (db: D1Database, key: string) => (key ? setState(db, 'google_maps_key', key) : db.prepare(`DELETE FROM import_state WHERE key = 'google_maps_key'`).run());

const month = () => new Date().toISOString().slice(0, 7);
export async function usage(db: D1Database) {
  const [used, cap] = await Promise.all([state(db, `google_rating:${month()}`), state(db, 'google_rating_cap')]);
  return { used: Number(used ?? 0) || 0, cap: cap === null ? DEFAULT_CAP : Math.max(0, Number(cap) || 0), month: month() };
}
export const saveCap = (db: D1Database, cap: number) => setState(db, 'google_rating_cap', String(Math.max(0, Math.min(100000, Math.round(cap)))));
/** Counts one lookup if the month still has room. */
export async function takeOne(db: D1Database) {
  const u = await usage(db);
  if (u.used >= u.cap) return false;
  await db.prepare(`INSERT INTO import_state (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`).bind(`google_rating:${u.month}`).run();
  return true;
}

/**
 * google_off on a listing: 0 = show the Google rating and link; 1 = the owner hid the rating; 2 = the owner said the
 * Google listing we found is not their business, so nothing is looked up again and no Google link shows at all.
 */
export const GOOGLE_WRONG = 2;

/** A direct link to a business's own record on Florida's Sunbiz site, as its owner gave it. Anything else returns null. */
export function sunbizLink(input: string | null | undefined): string | null {
  try {
    const u = new URL(String(input ?? '').trim());
    if (u.protocol !== 'https:' || u.hostname !== 'search.sunbiz.org' || !/^\/Inquiry\/CorporationSearch\/SearchResultDetail$/i.test(u.pathname)) return null;
    const keep = new URLSearchParams();
    for (const k of ['inquirytype', 'directionType', 'searchNameOrder', 'aggregateId', 'searchTerm', 'listNameOrder']) { const v = u.searchParams.get(k); if (v) keep.set(k, v.slice(0, 200)); }
    if (!/^[a-z]{2,6}-[a-z0-9]{5,14}-[0-9a-f-]{36}$/i.test(keep.get('aggregateId') ?? '')) return null;
    return `https://search.sunbiz.org/Inquiry/CorporationSearch/SearchResultDetail?${keep.toString()}`;
  } catch { return null; }
}
export const ensureSunbiz = (db: D1Database) => db.prepare(`ALTER TABLE businesses ADD COLUMN sunbiz_url TEXT`).run().catch(() => {});
