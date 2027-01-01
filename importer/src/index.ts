// Broward Spotlight weekly importer.
// Pulls Florida DBPR food service licenses and inspections for District 2 (Broward, Palm Beach, Martin),
// keeps Broward rows, and upserts them into the shared D1 database.

import { csvRows } from './csv';
import { importCountySlice } from './county';
import { enrichFromOsm, enrichFromWebsites, sendClaimInvites, sendBadgeEmails } from './enrich';
import { normalizeCity, titleCase, slugify, dispositionTone, dbprRank, CITY_NAMES } from '../../src/lib/shared';

interface Env {
  DB: D1Database;
  DBPR_BASE: string;            // https://www2.myfloridalicense.com/sto/file_download/extracts
  DBPR_DISTRICT: string;        // "2"
  BROWARD_COUNTY_CODE: string;  // county code on the license file
  IMPORT_KEY?: string;
  BTR_URL: string;               // Broward County Local Business Tax feature service query URL
  OVERPASS_URL: string;
  SITE_URL: string;
  GHL_WEBHOOK_URL?: string;
  INVITES_PER_DAY?: string;
  PHOTOS?: R2Bucket;
}

import { refreshCityFeeds, refreshStationNews } from '../../src/lib/citynews';
import { hgsCheckBatch, hgsFindEmails } from '../../src/lib/hgs';
import { recheckUnverified } from '../../src/lib/vet';
import { refreshBso, refreshRoadIncidents, refreshWeatherAlerts } from '../../src/lib/safety';
import { dedupeListings } from '../../src/lib/merge';
import { nameKey } from '../../src/lib/vet';
import { sitePagePaths } from '../../src/lib/pagelist';
import { hubInfo, keepHubPath, refreshHubInfo } from '../../src/lib/hubquality';
import { sendFeaturedEmails } from '../../src/lib/featured';
import { matchStateLicenses } from '../../src/lib/statelicense';
import { matchAlcoholLicenses, ALCOHOL_MATCH_VERSION } from '../../src/lib/alcohol';
import { sweepQueues, announceUpdates } from '../../src/lib/autopilot';
import { queueSocial } from '../../src/lib/social';
import { hgsAutopilot } from '../../src/lib/hgspreview';
import { runFollowups, runNudges } from '../../src/lib/followups';
import { conceptAutopilot } from '../../src/lib/concepts';
import { importOpenings } from './openings';

const BATCH = 80;
const UA = 'BrowardSpotlightImporter/1.0 (+https://browardspotlight.com/how-it-works)';

/** DBPR dates come as MM/DD/YYYY (sometimes with a time). Returns YYYY-MM-DD or null. */
export function isoDate(s: string | undefined): string | null {
  const v = (s ?? '').trim();
  let m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
const int = (s: string | undefined) => { const n = parseInt((s ?? '').trim(), 10); return Number.isFinite(n) ? n : null; };
const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
/** The license file writes numbers with a letter prefix (SEA1600567); inspections without (1600567). Compare digits. */
const lic = (type: string | undefined, s: string | undefined) => {
  const digits = clean(s).toUpperCase().replace(/^[A-Z]+/, '');
  return digits ? `${clean(type) || '0'}-${digits}` : '';
};

async function fetchCsv(url: string) {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/csv,*/*' } });
  if (!res.ok || !res.body) throw new Error(`Download failed ${res.status} for ${url}`);
  return res.body;
}

async function flush(db: D1Database, stmts: D1PreparedStatement[]) {
  if (stmts.length) await db.batch(stmts.splice(0, stmts.length));
}

export async function importLicenses(env: Env, runStart: string) {
  const db = env.DB;
  await db.prepare(`ALTER TABLE businesses ADD COLUMN record_file TEXT`).run().catch(() => {});
  const url = `${env.DBPR_BASE}/hrfood${env.DBPR_DISTRICT}.csv`;
  const existing = new Map<string, string>(); // license -> slug
  const slugs = new Set<string>();
  {
    const { results } = await db.prepare(`SELECT slug, dbpr_license FROM businesses`).all<{ slug: string; dbpr_license: string | null }>();
    for (const r of results) { slugs.add(r.slug); if (r.dbpr_license) existing.set(r.dbpr_license, r.slug); }
  }
  const stmt = db.prepare(`INSERT INTO businesses (slug, name, category, subtype, address, city, city_slug, zip, record_phone, license_holder, source,
      dbpr_license, dbpr_rank, license_status, license_expires, seats, status, record_seen_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'dbpr', ?11, ?12, ?13, ?14, ?15, 'active', ?16)
    ON CONFLICT(dbpr_license) DO UPDATE SET name = excluded.name, address = excluded.address, city = excluded.city, city_slug = excluded.city_slug,
      zip = excluded.zip, record_phone = excluded.record_phone, license_holder = excluded.license_holder, dbpr_rank = excluded.dbpr_rank,
      license_status = excluded.license_status, license_expires = excluded.license_expires, seats = excluded.seats, record_seen_at = excluded.record_seen_at,
      status = CASE WHEN businesses.status = 'inactive' THEN 'active' ELSE businesses.status END,
      updated_at = datetime('now')`);
  const pending: D1PreparedStatement[] = [];
  const ranks = new Map<string, number>();
  let read = 0, kept = 0, sample = '';
  let cols = { type: 1, name: 14, addr: 16, city: 19, zip: 21, county: 22, phone: 12, holder: 2, rank: 3, license: 26, status: 27, expires: 29, seats: 31 };
  for await (const row of csvRows(await fetchCsv(url))) {
    if (read === 0 && row.some((c) => /license number/i.test(c))) {
      // Header row present: map by name.
      const idx = (re: RegExp, fb: number) => { const i = row.findIndex((c) => re.test(c)); return i >= 0 ? i : fb; };
      cols = {
        type: idx(/license type/i, cols.type), name: idx(/^business name|location name|dba/i, cols.name), addr: idx(/location (street )?address( line)? ?1/i, cols.addr),
        city: idx(/location city/i, cols.city), zip: idx(/location zip/i, cols.zip), county: idx(/location county/i, cols.county),
        phone: idx(/primary telephone/i, cols.phone), holder: idx(/licensee name/i, cols.holder), rank: idx(/rank code/i, cols.rank),
        license: idx(/license number/i, cols.license), status: idx(/primary status/i, cols.status), expires: idx(/expir/i, cols.expires),
        seats: idx(/seats|units/i, cols.seats),
      };
      read++;
      continue;
    }
    read++;
    const license = lic(row[cols.type], row[cols.license]);
    if (!license) continue;
    const city = normalizeCity(row[cols.city]);
    const isBroward = clean(row[cols.county]) === env.BROWARD_COUNTY_CODE || (city && CITY_NAMES[city.slug]);
    if (!isBroward || !city) continue;
    const rankCode = clean(row[cols.rank]).toUpperCase();
    ranks.set(rankCode, (ranks.get(rankCode) ?? 0) + 1);
    const r = dbprRank(rankCode);
    const name = titleCase(clean(row[cols.name]) || clean(row[cols.holder]));
    let slug = existing.get(license);
    if (!slug) {
      const base = slugify(`${name} ${city.name}`) || `business-${license}`;
      slug = slugs.has(base) ? `${base}-${license.slice(-4)}` : base;
      for (let i = 2; slugs.has(slug); i++) slug = `${base}-${license.slice(-4)}-${i}`;
      slugs.add(slug);
      existing.set(license, slug);
    }
    if (!sample) sample = `first row: license=${license} name=${name} city=${city.name} county=${clean(row[cols.county])} rank=${rankCode}`;
    pending.push(stmt.bind(slug, name, r.category, r.subtype, titleCase(clean(row[cols.addr])) || null, city.name, city.slug,
      clean(row[cols.zip]).slice(0, 5) || null, clean(row[cols.phone]) || null, titleCase(clean(row[cols.holder])) || null,
      license, rankCode || null, clean(row[cols.status]) || null, isoDate(row[cols.expires]), int(row[cols.seats]), runStart));
    kept++;
    if (pending.length >= BATCH) await flush(db, pending);
  }
  await flush(db, pending);
  // Licenses that dropped off the active file are marked inactive, never deleted. Guard against a bad download.
  if (kept > 500) {
    await db.prepare(`UPDATE businesses SET status = 'inactive', updated_at = datetime('now')
      WHERE source = 'dbpr' AND status = 'active' AND COALESCE(record_file, '') != 'lodging' AND (record_seen_at IS NULL OR record_seen_at < ?)`).bind(runStart).run();
  }
  const rankNote = [...ranks.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k || '(blank)'}:${n}`).join(' ');
  return { read, kept, note: `${sample}; rank codes ${rankNote}` };
}

export async function importInspections(env: Env, runStart: string) {
  const db = env.DB;
  const url = `${env.DBPR_BASE}/${env.DBPR_DISTRICT}fdinspi.csv`;
  const known = new Map<string, number>();
  const slugs = new Set<string>();
  {
    const { results } = await db.prepare(`SELECT id, slug, dbpr_license FROM businesses`).all<{ id: number; slug: string; dbpr_license: string | null }>();
    for (const r of results) { slugs.add(r.slug); if (r.dbpr_license) known.set(r.dbpr_license, r.id); }
  }
  const insBiz = db.prepare(`INSERT INTO businesses (slug, name, category, subtype, address, city, city_slug, zip, source, dbpr_license, status)
    VALUES (?1, ?2, 'restaurants', 'Food service establishment', ?3, ?4, ?5, ?6, 'dbpr', ?7, 'inactive') ON CONFLICT(dbpr_license) DO NOTHING`);
  const insInsp = db.prepare(`INSERT INTO inspections (visit_id, license_number, business_id, inspection_number, date, type, disposition, tone,
      total_violations, high_priority, intermediate, basic)
    VALUES (?1, ?2, (SELECT id FROM businesses WHERE dbpr_license = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
    ON CONFLICT(visit_id) DO UPDATE SET business_id = excluded.business_id, date = excluded.date, type = excluded.type, disposition = excluded.disposition,
      tone = excluded.tone, total_violations = excluded.total_violations, high_priority = excluded.high_priority,
      intermediate = excluded.intermediate, basic = excluded.basic`);
  const pending: D1PreparedStatement[] = [];
  const dispositions = new Map<string, number>();
  let read = 0, kept = 0, created = 0, sample = '';
  for await (const row of csvRows(await fetchCsv(url))) {
    read++;
    if (read === 1 && row.some((c) => /license number|county name/i.test(c))) continue; // header
    const county = clean(row[2]).toUpperCase();
    if (!county.includes('BROWARD')) continue;
    const license = lic(row[3], row[4]);
    const date = isoDate(row[14]);
    if (!license || !date) continue;
    if (!known.has(license)) {
      const city = normalizeCity(row[7]);
      const name = titleCase(clean(row[5]));
      const base = slugify(`${name} ${city?.name ?? ''}`) || `business-${license}`;
      let slug = slugs.has(base) ? `${base}-${license.slice(-4)}` : base;
      for (let i = 2; slugs.has(slug); i++) slug = `${base}-${license.slice(-4)}-${i}`;
      slugs.add(slug);
      pending.push(insBiz.bind(slug, name, titleCase(clean(row[6])) || null, city?.name ?? null, city?.slug ?? null, clean(row[8]).slice(0, 5) || null, license));
      known.set(license, -1);
      created++;
    }
    const visitId = clean(row[81]) || `${clean(row[9])}-${clean(row[10])}`;
    const disp = clean(row[13]);
    dispositions.set(disp, (dispositions.get(disp) ?? 0) + 1);
    if (!sample) sample = `first row: license=${license} date=${date} type=${clean(row[12])} disposition=${disp} visit=${visitId}`;
    pending.push(insInsp.bind(visitId, license, clean(row[9]) || null, date, clean(row[12]) || null, disp || null, dispositionTone(disp),
      int(row[17]), int(row[18]), int(row[19]), int(row[20])));
    kept++;
    if (pending.length >= BATCH) await flush(db, pending);
  }
  await flush(db, pending);
  // Roll the latest inspection onto each listing for fast list pages.
  await db.prepare(`UPDATE businesses SET
      last_inspection_date = (SELECT i.date FROM inspections i WHERE i.business_id = businesses.id ORDER BY i.date DESC, i.id DESC LIMIT 1),
      last_inspection_disposition = (SELECT i.disposition FROM inspections i WHERE i.business_id = businesses.id ORDER BY i.date DESC, i.id DESC LIMIT 1),
      last_inspection_tone = (SELECT i.tone FROM inspections i WHERE i.business_id = businesses.id ORDER BY i.date DESC, i.id DESC LIMIT 1)
    WHERE source = 'dbpr' AND COALESCE(record_file, '') != 'lodging'`).run();
  const dispNote = [...dispositions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${k}:${n}`).join(' | ');
  return { read, kept, note: `${sample}; ${created} listings created from inspections only; dispositions ${dispNote}` };
}

async function logRun(db: D1Database, kind: string, started: string, fn: () => Promise<{ read: number; kept: number; note: string }>) {
  const { meta } = await db.prepare(`INSERT INTO import_runs (kind, started_at) VALUES (?, ?)`).bind(kind, started).run();
  const id = meta.last_row_id;
  try {
    const r = await fn();
    await db.prepare(`UPDATE import_runs SET finished_at = datetime('now'), rows_read = ?, rows_kept = ?, note = ? WHERE id = ?`).bind(r.read, r.kept, r.note.slice(0, 2000), id).run();
    return r;
  } catch (err) {
    await db.prepare(`UPDATE import_runs SET finished_at = datetime('now'), note = ? WHERE id = ?`).bind(`FAILED: ${(err as Error).message}`.slice(0, 2000), id).run();
    throw err;
  }
}

// ---- Hotels, motels and bed & breakfasts (Florida DBPR lodging licenses and inspections) ----
// The lodging file also lists apartments, condos and vacation-rental homes; those are private residences and are never imported.
const LODGING_TYPES: Record<string, string> = { '2001': 'Hotel', '2002': 'Motel', '2005': 'Bed & breakfast' };

export async function ensureLodging(db: D1Database) {
  await db.prepare(`ALTER TABLE businesses ADD COLUMN record_file TEXT`).run().catch(() => {});
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS lodging_inspections (id INTEGER PRIMARY KEY, visit_id TEXT NOT NULL UNIQUE, license_number TEXT NOT NULL, business_id INTEGER,
      inspection_number TEXT, date TEXT NOT NULL, type TEXT, disposition TEXT, tone TEXT, total_violations INTEGER, high_priority INTEGER, intermediate INTEGER, basic INTEGER)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_linsp_biz ON lodging_inspections(business_id, date DESC)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_linsp_date ON lodging_inspections(date DESC, tone)`),
  ]);
}

export async function importLodging(env: Env, runStart: string) {
  const db = env.DB;
  await ensureLodging(db);
  const url = `${env.DBPR_BASE}/hrlodge${env.DBPR_DISTRICT}.csv`;
  const existing = new Map<string, string>();   // license -> slug
  const slugs = new Set<string>();
  // Hotels already listed from county records: the state license is attached to that listing instead of making a second one.
  const countyHotels = new Map<string, number>();
  {
    const { results } = await db.prepare(`SELECT id, slug, name, zip, category, status, dbpr_license FROM businesses`).all<{ id: number; slug: string; name: string; zip: string | null; category: string; status: string; dbpr_license: string | null }>();
    for (const r of results) {
      slugs.add(r.slug);
      if (r.dbpr_license) existing.set(r.dbpr_license, r.slug);
      else if (r.category === 'hotels' && r.status === 'active' && r.zip) countyHotels.set(`${nameKey(r.name)}|${r.zip.slice(0, 5)}`, r.id);
    }
  }
  const insert = db.prepare(`INSERT INTO businesses (slug, name, category, subtype, address, city, city_slug, zip, record_phone, source,
      dbpr_license, license_status, license_expires, seats, status, record_seen_at, record_file)
    VALUES (?1, ?2, 'hotels', ?3, ?4, ?5, ?6, ?7, ?8, 'dbpr', ?9, ?10, ?11, ?12, 'active', ?13, 'lodging')
    ON CONFLICT(dbpr_license) DO UPDATE SET license_status = excluded.license_status, license_expires = excluded.license_expires, seats = excluded.seats,
      record_seen_at = excluded.record_seen_at, record_file = 'lodging',
      status = CASE WHEN businesses.status = 'inactive' AND businesses.source = 'dbpr' THEN 'active' ELSE businesses.status END, updated_at = datetime('now')`);
  const attach = db.prepare(`UPDATE businesses SET dbpr_license = ?2, license_status = ?3, license_expires = ?4, seats = COALESCE(seats, ?5), record_seen_at = ?6, record_file = 'lodging',
      subtype = COALESCE(NULLIF(subtype, ''), ?7), updated_at = datetime('now') WHERE id = ?1 AND dbpr_license IS NULL`);
  const pending: D1PreparedStatement[] = [];
  let read = 0, kept = 0, attached = 0;
  let cols = { type: 1, name: 14, addr: 16, city: 19, zip: 21, county: 22, phone: 12, holder: 2, license: 27, status: 28, expires: 30, units: 32 };
  for await (const row of csvRows(await fetchCsv(url))) {
    if (read === 0 && row.some((c) => /license number/i.test(c))) {
      const idx = (re: RegExp, fb: number) => { const i = row.findIndex((c) => re.test(c)); return i >= 0 ? i : fb; };
      cols = { type: idx(/license type/i, cols.type), name: idx(/^business name/i, cols.name), addr: idx(/location street address/i, cols.addr), city: idx(/location city/i, cols.city),
        zip: idx(/location zip/i, cols.zip), county: idx(/location county code/i, cols.county), phone: idx(/primary phone|primary telephone/i, cols.phone), holder: idx(/licensee name/i, cols.holder),
        license: idx(/license number/i, cols.license), status: idx(/primary status/i, cols.status), expires: idx(/expir/i, cols.expires), units: idx(/seats|units/i, cols.units) };
      read++;
      continue;
    }
    read++;
    const kind = LODGING_TYPES[clean(row[cols.type])];
    if (!kind) continue;
    const license = lic(row[cols.type], row[cols.license]);
    const city = normalizeCity(row[cols.city]);
    if (!license || !city || !(clean(row[cols.county]) === env.BROWARD_COUNTY_CODE || CITY_NAMES[city.slug])) continue;
    const name = titleCase(clean(row[cols.name]) || clean(row[cols.holder]));
    const zip = clean(row[cols.zip]).slice(0, 5) || null;
    kept++;
    if (!existing.has(license)) {
      const hit = zip ? countyHotels.get(`${nameKey(name)}|${zip}`) : undefined;
      if (hit) {
        countyHotels.delete(`${nameKey(name)}|${zip}`);
        existing.set(license, '');
        pending.push(attach.bind(hit, license, clean(row[cols.status]) || null, isoDate(row[cols.expires]), int(row[cols.units]), runStart, kind));
        attached++;
        if (pending.length >= BATCH) await flush(db, pending);
        continue;
      }
    }
    let slug = existing.get(license);
    if (!slug) {
      const base = slugify(`${name} ${city.name}`) || `business-${license}`;
      slug = slugs.has(base) ? `${base}-${license.slice(-4)}` : base;
      for (let i = 2; slugs.has(slug); i++) slug = `${base}-${license.slice(-4)}-${i}`;
      slugs.add(slug);
      existing.set(license, slug);
    }
    pending.push(insert.bind(slug, name, kind, titleCase(clean(row[cols.addr])) || null, city.name, city.slug, zip, clean(row[cols.phone]) || null,
      license, clean(row[cols.status]) || null, isoDate(row[cols.expires]), int(row[cols.units]), runStart));
    if (pending.length >= BATCH) await flush(db, pending);
  }
  await flush(db, pending);
  // Dropped off the state's active list: mark inactive (only listings that exist because of the state record). Guard against a bad download.
  if (kept > 150) {
    await db.prepare(`UPDATE businesses SET status = 'inactive', updated_at = datetime('now')
      WHERE source = 'dbpr' AND record_file = 'lodging' AND status = 'active' AND (record_seen_at IS NULL OR record_seen_at < ?)`).bind(runStart).run();
  }
  return { read, kept, note: `hotels, motels and B&Bs on the state lodging file: ${kept} (${attached} attached to listings already here)` };
}

export async function importLodgingInspections(env: Env) {
  const db = env.DB;
  await ensureLodging(db);
  const url = `${env.DBPR_BASE}/${env.DBPR_DISTRICT}ldinspi.csv`;
  const known = new Set<string>();
  {
    const { results } = await db.prepare(`SELECT dbpr_license FROM businesses WHERE record_file = 'lodging' AND dbpr_license IS NOT NULL`).all<{ dbpr_license: string }>();
    for (const r of results) known.add(r.dbpr_license);
  }
  const ins = db.prepare(`INSERT INTO lodging_inspections (visit_id, license_number, business_id, inspection_number, date, type, disposition, tone, total_violations, high_priority, intermediate, basic)
    VALUES (?1, ?2, (SELECT id FROM businesses WHERE dbpr_license = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
    ON CONFLICT(visit_id) DO UPDATE SET business_id = excluded.business_id, date = excluded.date, type = excluded.type, disposition = excluded.disposition,
      tone = excluded.tone, total_violations = excluded.total_violations, high_priority = excluded.high_priority, intermediate = excluded.intermediate, basic = excluded.basic`);
  const pending: D1PreparedStatement[] = [];
  let read = 0, kept = 0;
  for await (const row of csvRows(await fetchCsv(url))) {
    read++;
    if (read === 1 && row.some((c) => /license number|county name/i.test(c))) continue;
    if (!clean(row[2]).toUpperCase().includes('BROWARD') || !LODGING_TYPES[clean(row[3])]) continue;
    const license = lic(row[3], row[4]);
    const date = isoDate(row[14]);
    if (!license || !date || !known.has(license)) continue;       // only places we list; never apartments or rental homes
    const visitId = `L-${clean(row[81]) || `${clean(row[9])}-${clean(row[10])}`}`;
    const disp = clean(row[13]);
    pending.push(ins.bind(visitId, license, clean(row[9]) || null, date, clean(row[12]) || null, disp || null, dispositionTone(disp), int(row[17]), int(row[18]), int(row[19]), int(row[20])));
    kept++;
    if (pending.length >= BATCH) await flush(db, pending);
  }
  await flush(db, pending);
  await db.prepare(`UPDATE businesses SET
      last_inspection_date = (SELECT i.date FROM lodging_inspections i WHERE i.business_id = businesses.id ORDER BY i.date DESC, i.id DESC LIMIT 1),
      last_inspection_disposition = (SELECT i.disposition FROM lodging_inspections i WHERE i.business_id = businesses.id ORDER BY i.date DESC, i.id DESC LIMIT 1),
      last_inspection_tone = (SELECT i.tone FROM lodging_inspections i WHERE i.business_id = businesses.id ORDER BY i.date DESC, i.id DESC LIMIT 1)
    WHERE record_file = 'lodging'`).run();
  return { read, kept, note: `lodging inspections kept for listed hotels, motels and B&Bs: ${kept}` };
}

export async function runLodging(env: Env) {
  const started = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const lic = await logRun(env.DB, 'dbpr-lodging', started, () => importLodging(env, started));
  const insp = await logRun(env.DB, 'dbpr-lodging-inspections', started, () => importLodgingInspections(env));
  return { lic, insp };
}

export async function runAll(env: Env) {
  const started = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const lic = await logRun(env.DB, 'dbpr-licenses', started, () => importLicenses(env, started));
  const insp = await logRun(env.DB, 'dbpr-inspections', started, () => importInspections(env, started));
  try { await runLodging(env); } catch (e) { console.log('lodging import failed', String(e)); }
  return { lic, insp };
}

const WEEKLY_DBPR = '17 11 * * 2';
/** Every five minutes: nothing but the HGS "what did you think?" note, so it lands minutes after someone reads their preview. */
const NUDGE_TICK = '*/5 * * * *';

async function countySlice(env: Env) {
  const started = new Date().toISOString().replace('T', ' ').slice(0, 19);
  // One time (Dec 21, 2026): read the county records from the top again so every listing gets its receipt number on file.
  // Owners with no website or phone on record prove a claim with that number, so it shouldn't wait for the monthly pass.
  if (!(await env.DB.prepare(`SELECT 1 FROM import_state WHERE key = 'btr_receipts_pass'`).first())) {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM import_state WHERE key = 'btr_done_at'`),
      env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('btr_offset', '0') ON CONFLICT(key) DO UPDATE SET value = '0'`),
      env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('btr_receipts_pass', datetime('now')) ON CONFLICT(key) DO NOTHING`),
    ]);
  }
  const peek = await env.DB.prepare(`SELECT value FROM import_state WHERE key = 'btr_done_at'`).first<{ value: string }>();
  if (peek && Date.now() - Date.parse(peek.value) < 30 * 864e5) return { skipped: true };
  return logRun(env.DB, 'county-business-tax', started, () => importCountySlice(env));
}

/** Every 20 minutes: county records until the pass is done, then enrichment and claim invitations. */
/** Once a day, tell IndexNow (Bing and partners) which public pages changed, so they are picked up in minutes instead of weeks. */
// IndexNow (Bing, Yandex, Seznam and others): every six hours while there is a backlog, one list of changed listings plus the next slice of hub
// pages (cities, trades in cities, inspections, news). It answered 429 ("slow down") to lists of 1,000+, so the list
// starts small, shrinks after a refusal and grows after each accepted day. Bookmarks only move forward when accepted.
async function pingIndexNow(env: Env) {
  const key = (env as unknown as { INDEXNOW_KEY?: string }).INDEXNOW_KEY;
  if (!key || !env.SITE_URL) return;
  const st = await env.DB.prepare(`SELECT key, value FROM import_state WHERE key IN ('indexnow_at', 'indexnow_tried2_at', 'indexnow_batch2', 'indexnow_pages_cursor', 'indexnow_pages_done_at', 'indexnow_biz_since', 'indexnow_blog_since')`).all<{ key: string; value: string }>();
  const val = (k: string) => st.results.find((r) => r.key === k)?.value ?? '';
  const at = (k: string) => (val(k) ? Date.parse(val(k)) : 0);
  if (Date.now() - at('indexnow_at') < 6 * 36e5 || Date.now() - at('indexnow_tried2_at') < 6 * 36e5) return;
  const batch = Math.min(2000, Math.max(20, Number(val('indexnow_batch2') || 100)));
  const site = env.SITE_URL.replace(/\/$/, '');
  // Changed listings first, oldest change first, so the bookmark can move past exactly what was sent.
  // Bookmark is "<updated_at>|<id>" so many listings changed in the same second are sent across days, not skipped.
  const [sinceAt, sinceId] = (val('indexnow_biz_since') || `${val('indexnow_at') ? val('indexnow_at').replace('T', ' ').slice(0, 19) : '2000-01-01 00:00:00'}|0`).split('|');
  const { results: biz } = await env.DB.prepare(`SELECT id, slug, updated_at FROM businesses WHERE status = 'active' AND (updated_at > ?1 OR (updated_at = ?1 AND id > ?2))
    AND (source != 'county' OR claimed = 1 OR description IS NOT NULL OR state_licenses IS NOT NULL OR dbpr_license IS NOT NULL
      OR EXISTS (SELECT 1 FROM reviews r WHERE r.business_id = businesses.id AND r.status = 'approved'))
    ORDER BY updated_at ASC, id ASC LIMIT ?3`).bind(sinceAt, Number(sinceId || 0), Math.ceil(batch * 0.6)).all<{ id: number; slug: string; updated_at: string }>();
  // Community blog posts written or edited since the last accepted ping, with the blog pages that list them.
  const blogSince = val('indexnow_blog_since') || '2000-01-01 00:00:00';
  const { results: posts } = await env.DB.prepare(`SELECT slug, topic, COALESCE(updated_at, created_at) AS at FROM blog_posts WHERE status = 'live' AND COALESCE(updated_at, created_at) > ? ORDER BY at ASC LIMIT 50`)
    .bind(blogSince).all<{ slug: string; topic: string; at: string }>().catch(() => ({ results: [] as { slug: string; topic: string; at: string }[] }));
  const blogUrls = posts.length ? [...new Set(['/blog', ...posts.map((x) => `/blog/topic/${x.topic}`), ...posts.map((x) => `/blog/${x.slug}`)])] : [];
  // Then the next slice of hub pages; a full pass restarts two weeks after the last one finished.
  let cursor = Number(val('indexnow_pages_cursor') || 0);
  const pagesDue = cursor > 0 || Date.now() - at('indexnow_pages_done_at') >= 14 * 864e5;
  const all = pagesDue ? (await sitePagePaths(env.DB)).filter(keepHubPath(await hubInfo(env.DB))) : [];
  if (cursor >= all.length) cursor = 0;
  const pages = all.slice(cursor, cursor + Math.max(10, batch - biz.length));
  const urlList = [...new Set([...blogUrls.map((u) => `${site}${u}`), ...biz.map((b) => `${site}/business/${b.slug}`), ...pages.map((u) => `${site}${u}`)])];
  if (!urlList.length) return;
  // The shared endpoint has refused every request from Cloudflare's network ("429") no matter how small the list, so try
  // the search engines' own endpoints in turn: whichever accepts passes the list on to all the others.
  const body = JSON.stringify({ host: new URL(site).hostname, key, keyLocation: `${site}/${key}.txt`, urlList });
  let res: Response | null = null, via = '';
  const tried: string[] = [];
  for (const ep of ['https://www.bing.com/indexnow', 'https://yandex.com/indexnow', 'https://search.seznam.cz/indexnow', 'https://api.indexnow.org/indexnow']) {
    try {
      const r = await fetch(ep, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body });
      via = new URL(ep).hostname; res = r; tried.push(`${via} ${r.status}`);
      if (r.ok) break;
    } catch (e) { tried.push(`${new URL(ep).hostname} failed`); }
  }
  if (!res) return;
  const now = new Date().toISOString();
  const set = (k: string, v: string) => env.DB.prepare(`INSERT INTO import_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')`).bind(k, v);
  const next = cursor + pages.length;
  const ops = res.ok
    ? [set('indexnow_at', now), set('indexnow_batch2', String(Math.round(batch * 2))),
       ...(biz.length ? [set('indexnow_biz_since', `${biz[biz.length - 1].updated_at}|${biz[biz.length - 1].id}`)] : []),
       ...(posts.length ? [set('indexnow_blog_since', posts[posts.length - 1].at)] : []),
       ...(pages.length ? [set('indexnow_pages_cursor', String(next >= all.length ? 0 : next))] : []),
       ...(pages.length && next >= all.length ? [set('indexnow_pages_done_at', now)] : [])]
    : [set('indexnow_tried2_at', now), ...(res.status === 429 ? [set('indexnow_batch2', String(Math.max(20, Math.round(batch / 2))))] : [])];
  await env.DB.batch(ops);
  await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('indexnow', datetime('now'), datetime('now'), ?, ?, ?)`)
    .bind(urlList.length, res.ok ? urlList.length : 0, `${posts.length ? `${posts.length} blog posts + ` : ''}${biz.length} listings + hub pages ${pages.length ? `${cursor + 1}-${next} of ${all.length}` : 'none due'}: ${res.ok ? `accepted by ${via} (${res.status})` : `refused (${tried.join(', ')})`}`).run();
}

async function routine(env: Env) {
  // Recount one category's city list pages (which have enough to show search engines); a full round takes about a day.
  try { await refreshHubInfo(env.DB); } catch (e) { console.log('hub counts failed', String(e)); }
  try { await pingIndexNow(env); } catch (e) { console.log('indexnow failed', String(e)); }
  // New and coming soon: the state's daily files on restaurant plans, new food licenses, owner changes and alcohol
  // licenses. Looked at every six hours; each file is read only when the state has replaced it.
  try {
    const at = await env.DB.prepare(`SELECT value FROM import_state WHERE key = 'openings_ran_at'`).first<{ value: string }>();
    if (!at || Date.now() - Date.parse(at.value) > 6 * 36e5) {
      const mark = (iso: string) => env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('openings_ran_at', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = datetime('now')`).bind(iso).run();
      await mark(new Date().toISOString());
      const started = new Date().toISOString().replace('T', ' ').slice(0, 19);
      try {
        const r = await importOpenings(env);
        if (r.kept || r.note.includes('FAILED')) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('openings', ?, datetime('now'), ?, ?, ?)`).bind(started, r.read, r.kept, r.note.slice(0, 900)).run();
      } catch (e) {
        // Try again in an hour, not in six.
        await mark(new Date(Date.now() - 5 * 36e5).toISOString());
        await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('openings', ?, datetime('now'), 0, 0, ?)`).bind(started, `FAILED: ${String((e as Error).message ?? e)}`.slice(0, 900)).run().catch(() => {});
      }
    }
  } catch (e) { console.log('openings failed', String(e)); }
  // Brand-new county business tax accounts, once a day, so a new business doesn't wait for the monthly pass.
  try {
    const at = await env.DB.prepare(`SELECT value FROM import_state WHERE key = 'btr_recent_at'`).first<{ value: string }>();
    if (!at || Date.now() - Date.parse(at.value) > 22 * 36e5) {
      await env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('btr_recent_at', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = datetime('now')`).bind(new Date().toISOString()).run();
      await logRun(env.DB, 'county-new-accounts', new Date().toISOString().replace('T', ' ').slice(0, 19), () => importCountySlice(env, 75));
    }
  } catch (e) { console.log('new county accounts failed', String(e)); }
  // City news and events from official city websites. Each run refreshes a few cities that are due.
  try {
    const started0 = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const r = await refreshCityFeeds(env.DB);
    if (r.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('city-feeds', ?, datetime('now'), ?, ?, ?)`).bind(started0, r.read, r.kept, r.note).run();
  } catch (e) { console.log('city feeds failed', String(e)); }
  // Broward headlines from local TV stations, every two hours.
  try {
    const started1 = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const r = await refreshStationNews(env.DB);
    if (r.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('station-news', ?, datetime('now'), ?, ?, ?)`).bind(started1, r.read, r.kept, r.note).run();
  } catch (e) { console.log('station news failed', String(e)); }
  // Public safety straight from the agencies: BSO press releases (every 30 minutes), FHP's live crash list and
  // weather service alerts (every run). Only runs that found something new are logged, so the admin list stays readable.
  try {
    const started = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const r = await refreshBso(env.DB);
    if (r.kept || (r.read === 0 && r.note !== 'not due')) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('bso-news', ?, datetime('now'), ?, ?, ?)`).bind(started, r.read, r.kept, r.note).run();
  } catch (e) { console.log('bso failed', String(e)); }
  try { await refreshRoadIncidents(env.DB); } catch (e) { console.log('fhp failed', String(e)); }
  try { await refreshWeatherAlerts(env.DB); } catch (e) { console.log('nws failed', String(e)); }
  // Harper Growth Systems: check a few listing websites for problems a better site would fix.
  try {
    const started2 = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const r = await hgsCheckBatch(env.DB, 10);
    if (r.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('site-checks', ?, datetime('now'), ?, ?, ?)`).bind(started2, r.read, r.kept, r.note).run();
  } catch (e) { console.log('site checks failed', String(e)); }
  try {
    const b = await sendBadgeEmails(env, env.SITE_URL.replace(/\/$/, ''));
    if (b.kept) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('badge-emails', datetime('now'), datetime('now'), ?, ?, ?)`).bind(b.read, b.kept, b.note).run();
  } catch (e) { console.log('badge emails failed', String(e)); }
  // Nothing waits on a person: any claim, review or report still sitting in a queue is decided by the same automatic rules.
  try {
    const s = await sweepQueues(env as any);
    // One-time note to verified owners about posting updates; a few per run, sending hours only.
    const told = await announceUpdates(env as any).catch(() => 0);
    if (told) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('owner-announce', datetime('now'), datetime('now'), ?, ?, ?)`).bind(told, told, `told ${told} verified owner${told === 1 ? '' : 's'} they can post updates`).run().catch(() => {});
    if (s.kept) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('autopilot', datetime('now'), datetime('now'), ?, ?, ?)`).bind(s.read, s.kept, s.note).run();
  } catch (e) { console.log('autopilot sweep failed', String(e)); }
  // Florida contractor licenses: when the state file on the site is newer than the last match (checked hourly).
  try {
    const st = await env.DB.prepare(`SELECT key, value FROM import_state WHERE key IN ('state_licenses_generated', 'state_licenses_checked_at')`).all<{ key: string; value: string }>();
    const val = (k: string) => st.results.find((r) => r.key === k)?.value ?? '';
    if (!val('state_licenses_checked_at') || Date.now() - Date.parse(val('state_licenses_checked_at')) > 36e5) {
      const r = await fetch(`${env.SITE_URL.replace(/\/$/, '')}/data/state-licenses.json`, { headers: { range: 'bytes=0-300' } });
      const gen = r.ok ? (await r.text()).slice(0, 600).match(/"generated":\s*"([\d\- :]+)"/)?.[1] : null;
      if (gen) {
        if (gen !== val('state_licenses_generated')) await logRun(env.DB, 'state-licenses', new Date().toISOString().replace('T', ' ').slice(0, 19), () => matchStateLicenses(env));
        // Only after a good match (or nothing new), so a failed match is tried again on the next run.
        await env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('state_licenses_checked_at', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(new Date().toISOString()).run();
      }
    }
  } catch (e) { console.log('state licenses failed', String(e)); }
  // Florida alcohol licenses (restaurants, bars, stores): same idea, from their own state file.
  try {
    const st = await env.DB.prepare(`SELECT key, value FROM import_state WHERE key IN ('alcohol_licenses_generated', 'alcohol_licenses_checked_at')`).all<{ key: string; value: string }>();
    const val = (k: string) => st.results.find((r) => r.key === k)?.value ?? '';
    if (!val('alcohol_licenses_checked_at') || Date.now() - Date.parse(val('alcohol_licenses_checked_at')) > 36e5) {
      const r = await fetch(`${env.SITE_URL.replace(/\/$/, '')}/data/alcohol-licenses.json`, { headers: { range: 'bytes=0-300' } });
      const gen = r.ok ? (await r.text()).slice(0, 600).match(/"generated":\s*"([\d\- :]+)"/)?.[1] : null;
      if (gen) {
        if (`${gen}|${ALCOHOL_MATCH_VERSION}` !== val('alcohol_licenses_generated')) await logRun(env.DB, 'alcohol-licenses', new Date().toISOString().replace('T', ' ').slice(0, 19), () => matchAlcoholLicenses(env));
        await env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('alcohol_licenses_checked_at', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(new Date().toISOString()).run();
      }
    }
  } catch (e) { console.log('alcohol licenses failed', String(e)); }
  // "You're featured" emails with a website badge (only when turned on in admin).
  try {
    const f = await sendFeaturedEmails(env);
    if (f.kept || f.note.startsWith('featured emails handed')) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('featured-emails', datetime('now'), datetime('now'), ?, ?, ?)`).bind(f.read, f.kept, f.note).run();
  } catch (e) { console.log('featured emails failed', String(e)); }
  // Harper Growth Systems: a wider look for a contact email on prospect sites that have none on file, so the autopilot can reach them.
  try {
    const f = await hgsFindEmails(env.DB, 6);
    if (f.kept) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('hgs-emails', datetime('now'), datetime('now'), ?, ?, ?)`).bind(f.read, f.kept, f.note).run();
  } catch (e) { console.log('hgs email search failed', String(e)); }
  // Harper Growth Systems autopilot: weekday mornings, build and send a few previews (only when turned on in admin).
  try {
    const a = await hgsAutopilot(env, 4);
    if (a.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('hgs-autopilot', datetime('now'), datetime('now'), ?, ?, ?)`).bind(a.read, a.kept, a.note.slice(0, 500)).run();
  } catch (e) { console.log('hgs autopilot failed', String(e)); }
  // Hand-built concept sites for new food businesses: weekday mornings, a few first emails a day (only when switched on in admin).
  try {
    const c = await conceptAutopilot(env, 2);
    if (c.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('hgs-concepts', datetime('now'), datetime('now'), ?, ?, ?)`).bind(c.read, c.kept, c.note.slice(0, 400)).run();
  } catch (e) { console.log('hgs concepts failed', String(e)); }
  // Follow-ups to preview recipients, written for what each one did with their preview (only when switched on in admin).
  try {
    const f = await runFollowups(env, 5);
    if (f.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('hgs-followups', datetime('now'), datetime('now'), ?, ?, ?)`).bind(f.read, f.kept, f.note.slice(0, 400)).run();
  } catch (e) { console.log('hgs follow-ups failed', String(e)); }
  // Listings people added that couldn't be confirmed at the time: look again once a day.
  try {
    const v = await recheckUnverified(env.DB);
    if (v.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('listing-recheck', datetime('now'), datetime('now'), ?, ?, ?)`).bind(v.read, v.kept, v.note).run();
  } catch (e) { console.log('listing recheck failed', String(e)); }
  // One business listed twice (same name and city, plus the same street, phone or website): combine them. Daily, until the backlog is done.
  try {
    const d = await dedupeListings(env.DB);
    if (d.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('duplicates', datetime('now'), datetime('now'), ?, ?, ?)`).bind(d.read, d.kept, d.note.slice(0, 500)).run();
  } catch (e) {
    console.log('duplicates failed', String(e));
    await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('duplicates', datetime('now'), datetime('now'), 0, 0, ?)`).bind(`failed: ${String(e)}`.slice(0, 500)).run().catch(() => {});
  }
  // Facebook and Instagram: queue closures, reopenings, newly verified businesses and city news into the day's posting slots.
  try {
    const s = await queueSocial(env.DB, env.SITE_URL.replace(/\/$/, ''));
    if (s.kept) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('social-queue', datetime('now'), datetime('now'), ?, ?, ?)`).bind(s.read, s.kept, s.note).run();
  } catch (e) { console.log('social queue failed', String(e)); }
  // A county run that fails is logged (it shows as FAILED in admin) and tried again next time. It must not hold up what
  // comes after it: reading business websites and sending claim invitations stopped for days in December 2026 because it did.
  let county: Awaited<ReturnType<typeof countySlice>> | { skipped: true };
  try { county = await countySlice(env); } catch (e) { console.log('county import failed', String(e)); county = { skipped: true }; }
  if (!(county as { skipped?: boolean }).skipped) return county;
  const started = new Date().toISOString().replace('T', ' ').slice(0, 19);
  // OpenStreetMap: whenever the monthly extract is newer than the last one matched (checked at most once a day), or every 30 days.
  const osmAt = await env.DB.prepare(`SELECT value FROM import_state WHERE key = 'osm_done_at'`).first<{ value: string }>();
  const osmGen = await env.DB.prepare(`SELECT value FROM import_state WHERE key = 'osm_generated'`).first<{ value: string }>();
  let newExtract = false;
  // Look for a new extract every 3 hours; a look only counts once the file is actually there.
  const osmChecked = await env.DB.prepare(`SELECT value FROM import_state WHERE key = 'osm_checked_at'`).first<{ value: string }>();
  if (!osmChecked || Date.now() - Date.parse(osmChecked.value) > 3 * 36e5) {
    try {
      const r = await fetch(`${env.SITE_URL.replace(/\/$/, '')}/data/osm-broward.json`, { method: 'GET', headers: { range: 'bytes=0-600' } });
      const head = r.ok ? (await r.text()).slice(0, 2000) : '';
      const gen = head.match(/"generated":"([\d-]+)"/)?.[1];
      if (gen) await env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('osm_checked_at', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(new Date().toISOString()).run();
      newExtract = !!gen && gen !== osmGen?.value;
    } catch { /* not there yet */ }
  }
  if (newExtract || !osmAt || Date.now() - Date.parse(osmAt.value) > 30 * 864e5) {
    const r = await logRun(env.DB, 'openstreetmap', started, () => enrichFromOsm(env));
    await env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('osm_done_at', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = datetime('now')`).bind(new Date().toISOString()).run();
    return r;
  }
  const sites = await logRun(env.DB, 'website-reader', started, () => enrichFromWebsites(env));
  const inv = await sendClaimInvites(env);
  if (inv.kept) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('claim-invites', ?, datetime('now'), ?, ?, ?)`).bind(started, inv.read, inv.kept, inv.note).run();
  return { sites, inv };
}

export default {
  async scheduled(c: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (c.cron === WEEKLY_DBPR) return ctx.waitUntil(runAll(env));
    if (c.cron === NUDGE_TICK) {
      return ctx.waitUntil((async () => {
        try {
          const n = await runNudges(env);
          // A heartbeat for admin: when this last looked and what it found. (It sends rarely, so "is it running?" needs an answer.)
          await env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_nudge_tick', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(JSON.stringify({ at: new Date().toISOString(), note: n.note.slice(0, 200) })).run();
          // Logged only when there was someone to look at, so the run list isn't filled with empty ticks.
          if (n.read) await env.DB.prepare(`INSERT INTO import_runs (kind, started_at, finished_at, rows_read, rows_kept, note) VALUES ('hgs-nudges', datetime('now'), datetime('now'), ?, ?, ?)`).bind(n.read, n.kept, n.note.slice(0, 400)).run();
        } catch (e) { console.log('hgs nudges failed', String(e)); }
      })());
    }
    // First run after deploy: load state records once right away instead of waiting for Tuesday.
    const done = await env.DB.prepare(`SELECT 1 FROM import_runs WHERE kind = 'dbpr-inspections' AND finished_at IS NOT NULL AND note NOT LIKE 'FAILED%' LIMIT 1`).first();
    const running = await env.DB.prepare(`SELECT 1 FROM import_runs WHERE finished_at IS NULL AND started_at > datetime('now', '-30 minutes') LIMIT 1`).first();
    if (running) return;
    // Hotels and motels: load once right after this was added (and again if a week goes by without a good load),
    // trying at most every six hours, and never holding up the regular work.
    if (done) {
      const ok = await env.DB.prepare(`SELECT 1 FROM import_runs WHERE kind = 'dbpr-lodging-inspections' AND started_at > datetime('now', '-8 days') AND finished_at IS NOT NULL AND note NOT LIKE 'FAILED%' LIMIT 1`).first();
      const tried = ok ? true : await env.DB.prepare(`SELECT 1 FROM import_runs WHERE kind = 'dbpr-lodging' AND started_at > datetime('now', '-6 hours') LIMIT 1`).first();
      if (!ok && !tried) return ctx.waitUntil(runLodging(env).catch((e) => console.log('lodging import failed', String(e))).then(() => routine(env)));
    }
    ctx.waitUntil(done ? routine(env) : runAll(env));
  },
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(req.url);
    if (req.method === 'POST' && (url.pathname === '/run' || url.pathname === '/run-county')) {
      if (!env.IMPORT_KEY || req.headers.get('x-import-key') !== env.IMPORT_KEY) return new Response('Forbidden', { status: 403 });
      const job = url.pathname === '/run' ? () => runAll(env) : () => routine(env);
      if (url.searchParams.get('wait')) return Response.json(await job());
      ctx.waitUntil(job());
      return new Response('Import started. Check /admin for results in a few minutes.');
    }
    return new Response('Broward Spotlight importer. State records every Tuesday; county business tax records in slices every 20 minutes until a full pass is done, then monthly.');
  },
};
