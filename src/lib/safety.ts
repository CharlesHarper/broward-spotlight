// Public safety news straight from the agencies, not from TV stations: Broward Sheriff's Office press releases,
// Florida Highway Patrol's live crash and road incident list, and National Weather Service alerts for Broward.
// We keep the agency's headline, a link to their page and the time. No story text, no names pulled from the body.
import { placeOf } from './citynews';
import { CITY_NAMES } from './shared';

const UA = 'BrowardSpotlightCityFeeds/1.0 (+https://browardspotlight.com/how-it-works)';
export const BSO = "Broward Sheriff's Office";

/** Agency sites drop the odd request; one quick retry before giving up until the next run. */
async function get(url: string, accept = 'text/html, */*'): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, accept }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
      if (r.ok) return await r.text();
    } catch { /* retry */ }
    if (attempt === 0) await new Promise((res) => setTimeout(res, 2000));
  }
  return null;
}

/** "2026-12-03T15:30:00" in Eastern time -> "2026-12-03 20:30:00" UTC, the way every other time on the site is stored. */
export function etToUtc(local: string): string | null {
  const m = local.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(asUtc)).map((x) => [x.type, x.value]));
  const ny = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return new Date(asUtc + (asUtc - ny)).toISOString().slice(0, 19).replace('T', ' ');
}

const KEEP_CAPS = /^(BSO|DUI|FHP|FDLE|FBI|DEA|ATF|ATV|K-9|K9|SWAT|CPR|II|III|IV|US|USA|FL|NB|SB|EB|WB|I-\d+|SR-\d+|PIO|AED|CERT|EMS|911|AI|LGBTQ\+?|MLK|TV|ID|PSA)$/;
const SMALL = /^(a|an|and|at|by|for|in|of|on|or|the|to|with|from|as|into|near)$/;
/** BSO writes headlines in capitals; "ARREST MADE IN FATAL WEST PARK SHOOTING" -> "Arrest Made in Fatal West Park Shooting". */
export function headlineCase(s: string) {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t !== t.toUpperCase()) return t;
  return t.split(' ').map((w, i) => {
    const core = w.replace(/[’']S\W*$/i, '').replace(/[^A-Za-z0-9+-]/g, '');
    if (KEEP_CAPS.test(core)) return w.replace(/[’']S$/, (x) => x[0] + 's');
    const lw = w.toLowerCase();
    if (i > 0 && SMALL.test(lw)) return lw;
    // "14-YEAR-OLD" -> "14-year-old"; "E-MACHINE" -> "E-Machine"
    if (/^\d/.test(lw)) return lw;
    return lw.replace(/(^|[-("“‘/])([a-z])/g, (_, a, b) => a + b.toUpperCase());
  }).join(' ').replace(/:\s+([a-z])/g, (_, c) => ': ' + c.toUpperCase());
}

// ---------------- Broward Sheriff's Office press releases ----------------

/** The sheriff's press office list: one page with every release as data (title, link, date and time). */
export function parseBsoList(html: string): { url: string; title: string; local: string }[] {
  const s = html.indexOf('allNewsItems');
  const start = s >= 0 ? html.indexOf('[', s) : -1;
  if (start < 0) return [];
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '[') depth++; else if (c === ']' && --depth === 0) { end = i; break; }
  }
  if (end < 0) return [];
  try {
    const arr = JSON.parse(html.slice(start, end + 1)) as { Item?: { Url?: string; Name?: string }; NewsDateTime?: string }[];
    return arr.filter((x) => x.Item?.Url && x.Item?.Name && x.NewsDateTime)
      .map((x) => ({ url: new URL(x.Item!.Url!, 'https://www.sheriff.org').toString(), title: x.Item!.Name!, local: x.NewsDateTime! }));
  } catch { return []; }
}

const text = (h: string) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, '’').replace(/\s+/g, ' ');

/** Where a release happened: the headline first, then the opening of the release itself. */
async function bsoCity(title: string, url: string): Promise<string> {
  const fromTitle = placeOf(title);
  if (fromTitle && fromTitle !== 'broward') return fromTitle;
  const html = await get(url);
  if (!html) return 'broward';
  const t = text(html);
  const k = t.search(/PIO Number|Date\s+[A-Z][a-z]{2}\.? \d/);
  const body = t.slice(k >= 0 ? k : 0, (k >= 0 ? k : 0) + 1800);
  return placeOf(body) ?? 'broward';
}

export async function refreshBso(db: D1Database, perRun = 12) {
  const last = await db.prepare(`SELECT value FROM import_state WHERE key = 'bso_news_at'`).first<{ value: string }>().catch(() => null);
  if (last && Date.now() - Date.parse(last.value) < 30 * 60e3) return { read: 0, kept: 0, note: 'not due' };
  const html = await get('https://www.sheriff.org/pio/breaking-news/');
  const items = html ? parseBsoList(html) : [];
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 19).replace('T', ' ');
  const recent = items.map((i) => ({ ...i, at: etToUtc(i.local) })).filter((i) => i.at && i.at >= cutoff);
  const have = new Set<string>();
  if (recent.length) {
    const { results } = await db.prepare(`SELECT url FROM city_items WHERE kind = 'safety' AND source = ?`).bind(BSO).all<{ url: string }>();
    for (const r of results) have.add(r.url);
  }
  const fresh = recent.filter((i) => !have.has(i.url)).slice(0, perRun);
  const stmts: D1PreparedStatement[] = [];
  for (const i of fresh) {
    const city = await bsoCity(i.title, i.url);
    stmts.push(db.prepare(`INSERT INTO city_items (city_slug, kind, title, url, source, published_at) VALUES (?, 'safety', ?, ?, ?, ?)
      ON CONFLICT(kind, url) DO UPDATE SET title = excluded.title, fetched_at = datetime('now')`).bind(city, headlineCase(i.title).slice(0, 300), i.url, BSO, i.at));
  }
  // Releases about arrests and investigations shouldn't follow people around: keep 60 days, then they're gone from the site.
  stmts.push(db.prepare(`DELETE FROM city_items WHERE kind = 'safety' AND published_at < datetime('now', '-60 days')`));
  if (html) stmts.push(db.prepare(`INSERT INTO import_state (key, value) VALUES ('bso_news_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(new Date().toISOString()));
  await db.batch(stmts);
  return { read: items.length, kept: fresh.length, note: html ? `${fresh.length} new BSO releases (${recent.length} in the last 30 days)` : 'BSO list unavailable' };
}

// ---------------- Florida Highway Patrol: live crashes and road incidents ----------------

export async function ensureRoadIncidents(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS road_incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT NOT NULL UNIQUE, type TEXT NOT NULL, reported_at TEXT,
      arrived_at TEXT, road TEXT, near TEXT, city_slug TEXT, blocked INTEGER NOT NULL DEFAULT 0, remarks TEXT, lat REAL, lng REAL,
      first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT NOT NULL DEFAULT (datetime('now')), cleared_at TEXT)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_road_incidents ON road_incidents(cleared_at, reported_at)`),
  ]);
}

export interface RoadIncident { id: number; type: string; reported_at: string | null; road: string | null; near: string | null; city_slug: string | null; blocked: number; remarks: string | null; lat: number | null; lng: number | null; cleared_at: string | null; first_seen: string; last_seen: string }

const CITY_BY_UPPER = Object.fromEntries(Object.entries(CITY_NAMES).map(([slug, name]) => [name.toUpperCase(), slug]));
const DIRS: Record<string, string> = { NB: 'northbound', SB: 'southbound', EB: 'eastbound', WB: 'westbound' };

/** "FLORIDA'S TPKE NB (SR-91 NB) [MM69] x[MM69] [COCONUT CREEK]" -> road "Florida's Turnpike northbound", near "mile marker 69", city. */
export function parseFhpLocation(raw: string) {
  // FHP's location text sometimes carries a phone number (a caller's or a business's); never let one onto the site.
  const s = raw.replace(/\s?&?#39;/g, '\'').replace(/&amp;/g, '&').replace(/\(?\b\d{3}\)?[-. ]?\d{3}[-. ]\d{4}\b/g, ' ').replace(/\s+/g, ' ').trim();
  const brackets = [...s.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim());
  const cityRaw = brackets.length >= 2 ? brackets[brackets.length - 1] : '';
  const city = CITY_BY_UPPER[cityRaw.toUpperCase()] ?? (cityRaw ? null : null);
  let road = s.split('[')[0].replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  road = road.replace(/\bFLORIDA'S TPKE\b/i, "Florida's Turnpike").replace(/\bTPKE\b/i, 'Turnpike').replace(/\bSAWGRASS EXPY\b/i, 'Sawgrass Expressway')
    .replace(/\b(NB|SB|EB|WB)\b/, (d) => DIRS[d]);
  if (road === road.toUpperCase()) road = road.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\bI-(\d+)/gi, 'I-$1').replace(/\bSr-(\d+)/g, 'SR-$1').replace(/\bUs-(\d+)/g, 'US-$1');
  const refs = brackets.slice(0, -1).map((b) => b.replace(/^x/, ''));
  const near = [...new Set(refs)].map((r) => (/^MM(\d+)/i.test(r) ? `mile marker ${r.replace(/^MM/i, '')}` : r.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase())
    .replace(/^Nof /, 'north of ').replace(/^Sof /, 'south of ').replace(/^Eof /, 'east of ').replace(/^Wof /, 'west of '))).join(', ');
  return { road, near: near || null, city: city ?? (cityRaw ? null : null), cityRaw };
}

/** FHP shows times on a 12-hour clock without AM/PM: take the latest reading that isn't in the future. */
export function fhpTime(s: string, now = new Date()): string | null {
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const h = +m[4] % 12;
  const opts = [h, h + 12].map((hh) => etToUtc(`${m[3]}-${m[1]}-${m[2]}T${String(hh).padStart(2, '0')}:${m[5]}:${m[6]}`)!).filter(Boolean);
  const limit = new Date(now.getTime() + 10 * 60e3).toISOString().slice(0, 19).replace('T', ' ');
  const past = opts.filter((o) => o <= limit);
  return past.length ? past[past.length - 1] : opts[0];
}

const PHONE_GLOB = (col: string) => `${col} GLOB '*[0-9][0-9][0-9]-[0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]*' OR ${col} GLOB '*[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]*'`;
/** Housekeeping that must happen whether or not FHP answers: one row per incident, no phone numbers, two weeks kept. */
async function tidyRoadIncidents(db: D1Database) {
  await db.batch([
    db.prepare(`DELETE FROM road_incidents WHERE first_seen < datetime('now', '-14 days')`),
    db.prepare(`DELETE FROM road_incidents WHERE id NOT IN (SELECT MAX(id) FROM road_incidents GROUP BY reported_at, type)`),
    ...['road', 'near', 'remarks'].map((col) => db.prepare(`UPDATE road_incidents SET ${col} = NULL WHERE ${PHONE_GLOB(col)}`)),
  ]);
}

export async function refreshRoadIncidents(db: D1Database) {
  await ensureRoadIncidents(db);
  await tidyRoadIncidents(db);
  const html = await get('https://trafficincidents.flhsmv.gov/SmartWebClient/CadView.aspx');
  if (!html) return { read: 0, kept: 0, note: 'FHP list unavailable' };
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter((r) => r.length >= 9 && /^\d\d\/\d\d\/\d{4}/.test(r[1]) && r[4].toUpperCase() === 'BROWARD');
  const stmts: D1PreparedStatement[] = [];
  for (const r of rows) {
    const [type, reported, , arrived, , location, remarks, lat, lng] = r;
    const loc = parseFhpLocation(location);
    // FHP sometimes rewrites an incident's location after posting it; the report time and type identify it.
    const k = `${reported}|${type}`;
    stmts.push(db.prepare(`INSERT INTO road_incidents (k, type, reported_at, arrived_at, road, near, city_slug, blocked, remarks, lat, lng)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(k) DO UPDATE SET arrived_at = excluded.arrived_at, remarks = excluded.remarks, blocked = excluded.blocked, road = excluded.road, near = excluded.near,
        city_slug = excluded.city_slug, lat = excluded.lat, lng = excluded.lng, last_seen = datetime('now'), cleared_at = NULL`)
      .bind(k, type, fhpTime(reported), arrived ? fhpTime(arrived) : null, loc.road || null, loc.near, loc.city ?? 'broward',
        /\bROADBLOCK\b/i.test(remarks) && !/\bNO ROADBLOCK\b/i.test(remarks) ? 1 : 0, remarks || null, Number(lat) || null, Number(lng) || null));
  }
  // Gone from FHP's list means cleared: everything still listed was just stamped with this run's time.
  const runStart = new Date(Date.now() - 2000).toISOString().slice(0, 19).replace('T', ' ');
  stmts.push(db.prepare(`UPDATE road_incidents SET cleared_at = datetime('now') WHERE cleared_at IS NULL AND last_seen < ?`).bind(runStart));
  await db.batch(stmts);
  await tidyRoadIncidents(db);
  return { read: rows.length, kept: rows.length, note: `${rows.length} open Broward incidents on FHP's list` };
}

export async function roadIncidents(db: D1Database, opts: { city?: string | null; hours?: number; openOnly?: boolean; limit?: number } = {}) {
  await ensureRoadIncidents(db);
  const where = [`reported_at >= datetime('now', ?)`];
  const vals: unknown[] = [`-${opts.hours ?? 24} hours`];
  if (opts.city) { where.push('city_slug = ?'); vals.push(opts.city); }
  if (opts.openOnly) where.push('cleared_at IS NULL');
  const { results } = await db.prepare(`SELECT * FROM road_incidents WHERE ${where.join(' AND ')} ORDER BY (cleared_at IS NULL) DESC, reported_at DESC LIMIT ?`)
    .bind(...vals, opts.limit ?? 100).all<RoadIncident>().catch(() => ({ results: [] as RoadIncident[] }));
  // Shown even before the importer tidies up: one row per incident (the open one wins), and never a phone number.
  const phone = /\(?\b\d{3}\)?[-. ]?\d{3}[-. ]\d{4}\b|\b\d{10}\b/g;
  const seen = new Set<string>();
  return results.filter((r) => { const k = `${r.reported_at}|${r.type}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((r) => ({ ...r, road: r.road?.replace(phone, '').trim() || null, near: r.near?.replace(phone, '').trim() || null, remarks: r.remarks?.replace(phone, '').trim() || null }));
}

// ---------------- National Weather Service alerts ----------------

export async function ensureWeatherAlerts(db: D1Database) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS weather_alerts (id TEXT PRIMARY KEY, event TEXT NOT NULL, headline TEXT, severity TEXT, area TEXT,
    starts_at TEXT, ends_at TEXT, url TEXT, fetched_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
}
export interface WeatherAlert { id: string; event: string; headline: string | null; severity: string | null; area: string | null; starts_at: string | null; ends_at: string | null; url: string | null }

const iso = (s: string | null | undefined) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString().slice(0, 19).replace('T', ' ') : null);

export async function refreshWeatherAlerts(db: D1Database) {
  await ensureWeatherAlerts(db);
  // The weather service asks API users to identify themselves with a contact in the User-Agent.
  let j: any = null;
  try {
    const r = await fetch('https://api.weather.gov/alerts/active?area=FL', { headers: { 'user-agent': 'BrowardSpotlight/1.0 (charles@browardspotlight.com)', accept: 'application/geo+json' } });
    if (r.ok) j = await r.json();
  } catch { /* try again next run */ }
  if (!j?.features) return { read: 0, kept: 0, note: 'weather service unavailable' };
  const broward = (j.features as any[]).filter((f) => /Broward/i.test(f.properties?.areaDesc ?? '') && f.properties?.status === 'Actual');
  const stmts: D1PreparedStatement[] = [db.prepare(`DELETE FROM weather_alerts`)];
  for (const f of broward) {
    const p = f.properties;
    const area = String(p.areaDesc).split(';').map((x: string) => x.trim()).filter((x: string) => /Broward/i.test(x)).join(', ');
    stmts.push(db.prepare(`INSERT OR REPLACE INTO weather_alerts (id, event, headline, severity, area, starts_at, ends_at, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(String(p.id ?? f.id), p.event, p.headline ?? null, p.severity ?? null, area, iso(p.onset ?? p.effective), iso(p.ends ?? p.expires),
        'https://forecast.weather.gov/MapClick.php?lat=26.12&lon=-80.14'));
  }
  await db.batch(stmts);
  return { read: j.features.length, kept: broward.length, note: broward.length ? broward.map((f: any) => f.properties.event).join(', ') : 'no active Broward alerts' };
}

export async function weatherAlerts(db: D1Database) {
  await ensureWeatherAlerts(db);
  const { results } = await db.prepare(`SELECT * FROM weather_alerts WHERE ends_at IS NULL OR ends_at > datetime('now') ORDER BY
    CASE severity WHEN 'Extreme' THEN 0 WHEN 'Severe' THEN 1 WHEN 'Moderate' THEN 2 ELSE 3 END, starts_at`).all<WeatherAlert>().catch(() => ({ results: [] as WeatherAlert[] }));
  return results;
}

/**
 * Public safety items, newest first, optionally for one city. `from`: 'agency' for the Sheriff's Office's own releases,
 * 'news' for TV-station headlines about crime and crashes, or both.
 */
export async function safetyItems(db: D1Database, city?: string | null, limit = 30, from: 'agency' | 'news' | 'all' = 'agency') {
  const src = from === 'agency' ? `AND i.source = '${BSO.replace(/'/g, "''")}'` : from === 'news' ? `AND i.source != '${BSO.replace(/'/g, "''")}'` : '';
  const st = city
    ? db.prepare(`SELECT i.*, c.name AS city_name FROM city_items i LEFT JOIN cities c ON c.slug = i.city_slug WHERE i.kind = 'safety' ${src} AND i.city_slug = ? ORDER BY i.published_at DESC LIMIT ?`).bind(city, limit)
    : db.prepare(`SELECT i.*, c.name AS city_name FROM city_items i LEFT JOIN cities c ON c.slug = i.city_slug WHERE i.kind = 'safety' ${src} ORDER BY i.published_at DESC LIMIT ?`).bind(limit);
  const { results } = await st.all<any>().catch(() => ({ results: [] as any[] }));
  // A "Search for Missing 71-year-old Man" post is out of date once BSO posts that they located him: show only the update.
  const missingKey = (t: string) => t.toLowerCase().replace(/^.*?\bmissing\b/, '').trim();
  const found = new Set(results.filter((r) => /\bmissing\b/i.test(r.title) && /\b(locate[ds]?|found)\b/i.test(r.title)).map((r) => missingKey(r.title)));
  return results.filter((r) => !(/\bmissing\b/i.test(r.title) && !/\b(locate[ds]?|found)\b/i.test(r.title) && found.has(missingKey(r.title))));
}

/** "2026-12-04 00:26:08" (UTC) -> "7:26 PM" in Broward time; with day: "Wed 7:26 PM". */
export function etTime(utc: string | null, withDay = false) {
  if (!utc) return '';
  const d = new Date(utc.replace(' ', 'T') + 'Z');
  return d.toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', ...(withDay ? { weekday: 'short' } : {}) });
}
/** FL511's official embeddable map (traffic speeds, incidents and traffic cameras), centered on a spot. */
export const fl511Embed = (lat = 26.15, lng = -80.25, zoom = 10) =>
  `https://fl511.com/Map/EmbeddedMap?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&zoom=${zoom}&layers=TrafficSpeeds,Incidents,RoadConditionIncident,DisabledVehicles,Cameras&size=0`;
const CRASHY = /\b(crash|crashes|wreck|collision|hit-and-run|hit and run|rollover|choque|accidente|i-95|i-595|i-75|turnpike|sawgrass)\b/i;
/** TV-station headlines about a crash that are probably about this incident: same city (or the same highway), within a few hours. */
export function relatedStories<T extends { title: string; city_slug: string; published_at: string | null }>(i: RoadIncident, stories: T[]) {
  const road = (i.road ?? '').match(/\b(I-\d+|Turnpike|Sawgrass)\b/i)?.[1]?.toLowerCase();
  const t0 = i.reported_at ? Date.parse(i.reported_at.replace(' ', 'T') + 'Z') : 0;
  return stories.filter((s) => {
    if (!CRASHY.test(s.title) || !s.published_at || !t0) return false;
    const dt = Date.parse(s.published_at.replace(' ', 'T') + 'Z') - t0;
    if (dt < -30 * 60e3 || dt > 18 * 3600e3) return false;
    return (i.city_slug && s.city_slug === i.city_slug) || (!!road && s.title.toLowerCase().includes(road));
  }).slice(0, 2);
}
export const mapLink = (i: { lat: number | null; lng: number | null }) => (i.lat && i.lng ? `https://www.google.com/maps/search/?api=1&query=${i.lat.toFixed(5)},${i.lng.toFixed(5)}` : null);
