// Reads the state's daily public files about food businesses that are about to open or have just changed:
//   HR_plan_review.csv  plans every new or remodeled restaurant and food truck files before it is licensed
//   newfood.csv         food businesses licensed since July 1
//   chgownr_food.csv    changes of owner since July 1
//   daily.csv           yesterday's alcohol license activity (one day only, so it has to be read every day)
// Source: Florida DBPR public records downloads. Each file is read only when the state has replaced it.
// What is kept and what is shown: see src/lib/openings.ts.
import { csvRows } from './csv';
import { normalizeCity, titleCase, cleanBizName, CITY_NAMES } from '../../src/lib/shared';
import { ensureOpenings, liquorWords } from '../../src/lib/openings';

export interface OpeningsEnv { DB: D1Database; DBPR_BASE: string; BROWARD_COUNTY_CODE: string }
type Result = { read: number; kept: number; note: string };

const UA = 'BrowardSpotlightImporter/1.0 (+https://browardspotlight.com/how-it-works)';
const BATCH = 60;
const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const digits = (s: string | undefined) => (s ?? '').replace(/\D/g, '');
function isoDate(s: string | undefined): string | null {
  const m = clean(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
}
function email(s: string | undefined): string | null {
  const v = clean(s).toLowerCase();
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v) && v.length <= 120 ? v : null;
}
function phone(s: string | undefined): string | null { const d = digits(s); return d.length === 10 ? d : d.length === 11 && d[0] === '1' ? d.slice(1) : null; }
const BIZ_WORD = /\b(LLC|INC|CORP|CO|COMPANY|RESTAURANTE?|KITCHEN|GRILL|CAFE|COFFEE|FOODS?|PIZZA|PIZZERIA|BBQ|TACOS?|BAR|CATERING|TRUCK|BAKERY|ICE|CREAM|BURGERS?|WINGS|SUSHI|DELI|EATERY|BISTRO|CUISINE|JUICE|EXPRESS|MARKET|GROUP|ENTERPRISES?|SERVICES?|CONCESSIONS?|MOBILE|CHICKEN|SEAFOOD|TREATS|SWEETS|DOGS?|EMPANADAS?|AREPAS?)\b/;
/** A filing under a person's own name (the trade name is the same as the name the mail goes to, and reads like a name). */
function looksPersonal(name: string, mailName: string): boolean {
  const n = name.toUpperCase().replace(/[^A-Z0-9& ]/g, ' ').replace(/\s+/g, ' ').trim(), m = mailName.toUpperCase().replace(/[^A-Z0-9& ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n || /\d/.test(n) || BIZ_WORD.test(n)) return false;
  const words = n.split(' ').length;
  return words >= 2 && words <= 4 && n === m;
}

async function getState(db: D1Database, key: string) { return (await db.prepare(`SELECT value FROM import_state WHERE key = ?`).bind(key).first<{ value: string }>())?.value ?? null; }
const setState = (db: D1Database, key: string, value: string) =>
  db.prepare(`INSERT INTO import_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')`).bind(key, value).run();
async function flush(db: D1Database, pending: D1PreparedStatement[]): Promise<number> {
  const stmts = pending.splice(0);
  if (!stmts.length) return 0;
  try { await db.batch(stmts); return 0; } catch {
    let bad = 0;
    for (const st of stmts) { try { await st.run(); } catch { bad++; } }
    return bad;
  }
}

/** Downloads a state file, or returns null when it is the same copy that was read last time. */
async function fetchIfNew(db: D1Database, url: string, key: string): Promise<{ body: ReadableStream<Uint8Array>; stamp: string } | null> {
  // The state's server sometimes stalls; give up after a minute and a half so the rest of the importer's work is never held up.
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/csv,*/*' }, signal: AbortSignal.timeout(90_000) });
  if (!res.ok || !res.body) throw new Error(`Download failed ${res.status} for ${url}`);
  const stamp = res.headers.get('last-modified') ?? res.headers.get('etag') ?? '';
  if (stamp && stamp === (await getState(db, key))) { await res.body.cancel().catch(() => {}); return null; }
  return { body: res.body, stamp: stamp || new Date().toISOString().slice(0, 13) };
}

type Place = { name: string; slug: string };
type Finder = (city: string, zip: string) => Place | null;
/** The Broward city for a row: the city as written, else the city most listings in that ZIP code are in. */
async function cityFinder(db: D1Database): Promise<Finder> {
  const { results } = await db.prepare(`SELECT zip, city_slug, COUNT(*) AS n FROM businesses WHERE zip IS NOT NULL AND status = 'active' GROUP BY zip, city_slug`).all<{ zip: string; city_slug: string; n: number }>();
  const best = new Map<string, { slug: string; n: number }>();
  for (const r of results) { const z = r.zip.slice(0, 5); if (CITY_NAMES[r.city_slug] && (best.get(z)?.n ?? 0) < r.n) best.set(z, { slug: r.city_slug, n: r.n }); }
  return (city, zip) => {
    const c = normalizeCity(city);
    if (c && CITY_NAMES[c.slug]) return { slug: c.slug, name: CITY_NAMES[c.slug] };
    const z = best.get(zip.slice(0, 5));
    return z ? { slug: z.slug, name: CITY_NAMES[z.slug] } : null;
  };
}

const FIXED = new Set(['restaurant', 'takeout']);
const showStreet = (kind: string, address: string) => (FIXED.has(kind) && address && !/\b(APT|LOT|TRLR)\b/i.test(address) ? 1 : 0);

/** Plans filed before opening. One row per application; later runs update its status. */
async function plans(env: OpeningsEnv, finder: () => Promise<Finder>, runStart: string): Promise<Result> {
  const db = env.DB;
  const file = await fetchIfNew(db, `${env.DBPR_BASE}/HR_plan_review.csv`, 'openings_plans_stamp');
  if (!file) return { read: 0, kept: 0, note: 'plans: no new file' };
  const find = await finder();
  const stmt = db.prepare(`INSERT INTO openings (ref, name, kind, work, address, city, city_slug, zip, show_street, personal, status, filed_on, reviewed_on, license,
      record_phone, record_email, contact_email, seen_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
    ON CONFLICT(ref) DO UPDATE SET name = excluded.name, kind = excluded.kind, work = excluded.work, address = excluded.address, city = excluded.city,
      city_slug = excluded.city_slug, zip = excluded.zip, show_street = excluded.show_street, personal = excluded.personal, status = excluded.status,
      filed_on = excluded.filed_on, reviewed_on = excluded.reviewed_on, license = excluded.license, record_phone = excluded.record_phone,
      record_email = excluded.record_email, contact_email = excluded.contact_email, seen_at = excluded.seen_at`);
  const pending: D1PreparedStatement[] = [];
  let read = 0, kept = 0, outside = 0, bad = 0;
  let col: Record<string, number> | null = null;
  for await (const row of csvRows(file.body)) {
    if (!col) {
      const idx = (re: RegExp) => row.findIndex((c) => re.test(c.trim()));
      col = { county: idx(/^county$/i), name: idx(/DBA/i), addr: idx(/facility location address/i), city: idx(/facility location city/i), zip: idx(/facility location zip/i),
        phone: idx(/facility phone/i), email: idx(/facility email/i), status: idx(/review status/i), filed: idx(/application date/i), reviewed: idx(/date of review/i),
        type: idx(/type of plan review/i), rank: idx(/type of facility/i), file: idx(/^file number/i), app: idx(/^application number/i), license: idx(/^license number/i),
        trans: idx(/^transaction/i), mail: idx(/^mailing name/i), cemail: idx(/^contact email/i) };
      const missing = ['county', 'name', 'city', 'filed', 'app', 'license'].filter((k) => col![k] < 0);
      if (missing.length) throw new Error(`Plan review file is not in the expected layout (missing ${missing.join(', ')})`);
      continue;
    }
    read++;
    if (!/^broward$/i.test(clean(row[col.county]))) continue;
    const app = digits(row[col.app]), fileNo = digits(row[col.file]);
    const raw = clean(row[col.name]);
    if (!app || !raw) continue;
    const place = find(clean(row[col.city]), clean(row[col.zip]));
    if (!place) { outside++; continue; }
    const trans = clean(row[col.trans]), rank = clean(row[col.rank]), type = clean(row[col.type]);
    const hint = `${rank} ${trans}`;
    const kind = /MFDV|mobile/i.test(hint) ? 'truck' : /hot dog/i.test(hint) ? 'cart' : /cater/i.test(hint) ? 'caterer' : /NOST|non-seating/i.test(hint) ? 'takeout' : /SEAT/i.test(hint) ? 'restaurant' : 'food';
    const work = /change owner/i.test(trans) ? 'owner' : /remodel/i.test(type) ? 'remodel' : /vehicle/i.test(type) || kind === 'truck' || kind === 'cart' ? 'vehicle' : /^3027\b/.test(trans) && !type ? 'remodel' : 'new';
    const address = titleCase(clean(row[col.addr]));
    pending.push(stmt.bind(`pr:${fileNo || '0'}-${app}`, cleanBizName(raw) || titleCase(raw), kind, work, address || null, place.name, place.slug, clean(row[col.zip]).slice(0, 5) || null,
      showStreet(kind, address), looksPersonal(raw, clean(row[col.mail])) ? 1 : 0, clean(row[col.status]) || null, isoDate(row[col.filed]), isoDate(row[col.reviewed]),
      digits(row[col.license]) || null, phone(row[col.phone]), email(row[col.email]), email(row[col.cemail]), runStart));
    kept++;
    if (pending.length >= BATCH) bad += await flush(db, pending);
  }
  bad += await flush(db, pending);
  if (!col) throw new Error('Plan review file was empty');
  // No Broward rows at all means the file is not what it should be: leave it to be read again.
  if (kept > 0) await setState(db, 'openings_plans_stamp', file.stamp);
  return { read, kept, note: `plans: ${kept} Broward applications of ${read}${outside ? `, ${outside} with no Broward city` : ''}${bad ? `, ${bad} rows refused` : ''}` };
}

const RANKS: Record<string, string> = { SEAT: 'restaurant', NOST: 'takeout', MFDV: 'truck', HTDG: 'cart', CATR: 'caterer' };

/** Newly licensed food businesses, or changes of owner: both files share one layout. */
async function licenseFile(env: OpeningsEnv, finder: () => Promise<Finder>, name: string, kind: 'licensed' | 'owner'): Promise<Result> {
  const db = env.DB;
  const file = await fetchIfNew(db, `${env.DBPR_BASE}/${name}`, `openings_${kind}_stamp`);
  if (!file) return { read: 0, kept: 0, note: `${kind}: no new file` };
  const find = await finder();
  const stmt = db.prepare(`INSERT INTO biz_changes (ref, kind, what, name, detail, address, city, city_slug, zip, show_street, on_date, license, lic_digits)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
    ON CONFLICT(ref) DO UPDATE SET what = excluded.what, name = excluded.name, detail = excluded.detail, address = excluded.address, city = excluded.city,
      city_slug = excluded.city_slug, zip = excluded.zip, show_street = excluded.show_street, on_date = excluded.on_date, license = excluded.license, lic_digits = excluded.lic_digits`);
  const pending: D1PreparedStatement[] = [];
  let read = 0, kept = 0, bad = 0;
  let col: Record<string, number> | null = null;
  for await (const row of csvRows(file.body)) {
    if (!col) {
      const idx = (re: RegExp) => row.findIndex((c) => re.test(c.trim()));
      col = { app: idx(/^application number/i), appType: idx(/^application type/i), on: idx(/approval date/i), type: idx(/^license type code/i), holder: idx(/^licensee name/i),
        rank: idx(/^rank code/i), name: idx(/^business name/i), addr: idx(/^location street address/i), city: idx(/^location city/i), zip: idx(/^location zip/i),
        code: idx(/^location county code/i), county: idx(/^location county$/i), license: idx(/^license number/i) };
      const missing = ['app', 'on', 'city', 'license'].filter((k) => col![k] < 0);
      if (missing.length) throw new Error(`${name} is not in the expected layout (missing ${missing.join(', ')})`);
      continue;
    }
    read++;
    if (!/^broward$/i.test(clean(row[col.county])) && clean(row[col.code]) !== env.BROWARD_COUNTY_CODE) continue;
    const app = digits(row[col.app]), on = isoDate(row[col.on]), lic = digits(row[col.license]);
    const what = RANKS[clean(row[col.rank]).toUpperCase()];
    const raw = clean(row[col.name]) || clean(row[col.holder]);
    if (!app || !on || !lic || !what || !raw) continue; // vending machines and rows without a date are left out
    const place = find(clean(row[col.city]), clean(row[col.zip]));
    if (!place) continue;
    const address = titleCase(clean(row[col.addr]));
    pending.push(stmt.bind(`${kind === 'licensed' ? 'lic' : 'own'}:${app}`, kind, what, cleanBizName(raw) || titleCase(raw), clean(row[col.appType]) || null, address || null, place.name, place.slug,
      clean(row[col.zip]).slice(0, 5) || null, showStreet(what, address), on, `${clean(row[col.type]) || '0'}-${lic}`, lic));
    kept++;
    if (pending.length >= BATCH) bad += await flush(db, pending);
  }
  bad += await flush(db, pending);
  if (!col) throw new Error(`${name} was empty`);
  if (kept > 0) await setState(db, `openings_${kind}_stamp`, file.stamp);
  return { read, kept, note: `${kind}: ${kept} in Broward of ${read}${bad ? `, ${bad} rows refused` : ''}` };
}

/**
 * Yesterday's alcohol license activity. The file has no header: board, county, license number, series, class, trade name,
 * legal name, three address lines, city, state, ZIP, date, activity code, activity. Only retail licenses (board 4006) and
 * only the two things a reader cares about: a new license on its way, and a license changing hands.
 */
async function liquor(env: OpeningsEnv, finder: () => Promise<Finder>): Promise<Result> {
  const db = env.DB;
  const file = await fetchIfNew(db, `${env.DBPR_BASE}/daily.csv`, 'openings_liquor_stamp');
  if (!file) return { read: 0, kept: 0, note: 'alcohol: no new file' };
  const find = await finder();
  const stmt = db.prepare(`INSERT INTO biz_changes (ref, kind, what, name, detail, address, city, city_slug, zip, show_street, on_date, license, lic_digits)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?11, ?11)
    ON CONFLICT(ref) DO UPDATE SET what = excluded.what, name = excluded.name, detail = excluded.detail, address = excluded.address, on_date = excluded.on_date`);
  const pending: D1PreparedStatement[] = [];
  let read = 0, kept = 0, bad = 0, shaped = 0;
  for await (const row of csvRows(file.body)) {
    read++;
    if (row.length < 16 || !/^\d{4}$/.test(clean(row[0]))) continue;
    shaped++;
    if (clean(row[0]) !== '4006' || !/^broward$/i.test(clean(row[1]))) continue;
    const act = clean(row[15]), series = clean(row[3]).toUpperCase(), lic = digits(row[2]), on = isoDate(row[13]);
    const words = liquorWords(series);
    if (!words || !lic || !on) continue;
    const kind = /transfer/i.test(act) ? (/^approve transfer/i.test(act) ? 'liquor-transfer' : null)
      : /change|extension|sketch|print|address|closed|add a |upgrade|renew|delinquen|permit/i.test(act) ? null
      : /^(temporary|initial|application approval|issue permanent)/i.test(act) ? 'liquor-new' : null;
    if (!kind) continue;
    const place = find(clean(row[10]), clean(row[12]));
    const raw = clean(row[5]) || clean(row[6]);
    if (!place || !raw) continue;
    const address = titleCase(clean(row[7]));
    pending.push(stmt.bind(`abt:${lic}:${kind}`, kind, `${series}|${words}`, cleanBizName(raw) || titleCase(raw), act, address || null, place.name, place.slug, clean(row[12]).slice(0, 5) || null, on, lic));
    kept++;
    if (pending.length >= BATCH) bad += await flush(db, pending);
  }
  bad += await flush(db, pending);
  if (read > 20 && !shaped) throw new Error('Alcohol activity file is not in the expected layout');
  await setState(db, 'openings_liquor_stamp', file.stamp);
  return { read, kept, note: `alcohol: ${kept} Broward retail license events of ${read}${bad ? `, ${bad} rows refused` : ''}` };
}

/**
 * Ties each record to its listing once the weekly license file has made one, and marks plans whose license has been issued.
 * Each step runs on its own, so one that fails never holds back the others. (No LIKE here: the database refuses a LIKE
 * pattern longer than 50 bytes, and business names run longer than that.)
 */
async function link(db: D1Database): Promise<string[]> {
  const steps: [string, string][] = [
    ['changes to listings', `UPDATE biz_changes SET business_id = (SELECT b.id FROM businesses b WHERE b.dbpr_license = biz_changes.license)
      WHERE business_id IS NULL AND kind IN ('licensed', 'owner') AND license IS NOT NULL`],
    ['plans to listings', `UPDATE openings SET business_id = (SELECT b.id FROM businesses b WHERE b.dbpr_license IN ('2010-' || openings.license, '2014-' || openings.license, '2013-' || openings.license, '2015-' || openings.license) LIMIT 1)
      WHERE business_id IS NULL AND license IS NOT NULL`],
    ['plans to new licenses', `UPDATE openings SET licensed_on = (SELECT MIN(c.on_date) FROM biz_changes c WHERE c.kind = 'licensed' AND c.lic_digits = openings.license)
      WHERE licensed_on IS NULL AND license IS NOT NULL`],
    // A plan filed with no license number yet, for a place that has since been licensed: same name at the same street number in the same city.
    ['plans to listings by name', `UPDATE openings SET business_id = (SELECT b.id FROM businesses b WHERE b.city_slug = openings.city_slug AND b.source = 'dbpr' AND b.status = 'active'
        AND (lower(b.name) = lower(openings.name) OR substr(lower(b.name), 1, length(openings.name) + 1) = lower(openings.name) || ' ')
        AND substr(b.address, 1, instr(b.address || ' ', ' ')) = substr(openings.address, 1, instr(openings.address || ' ', ' ')) LIMIT 1)
      WHERE business_id IS NULL AND licensed_on IS NULL AND work IN ('new', 'vehicle') AND address IS NOT NULL AND seen_at >= datetime('now', '-5 days')`],
  ];
  const failed: string[] = [];
  for (const [label, sql] of steps) await db.prepare(sql).run().catch((e) => failed.push(`${label}: ${(e as Error).message}`));
  return failed;
}

/** One pass over all four files. A file that fails is reported and does not stop the others. */
export async function importOpenings(env: OpeningsEnv): Promise<Result> {
  const db = env.DB;
  await ensureOpenings(db);
  const runStart = new Date().toISOString().replace('T', ' ').slice(0, 19);
  // Worked out once, and only when a file is actually new.
  let finding: Promise<Finder> | null = null;
  const find = () => (finding ??= cityFinder(db));
  const parts: Result[] = [];
  const failed: string[] = [];
  for (const [label, job] of [
    ['plans', () => plans(env, find, runStart)],
    ['licensed', () => licenseFile(env, find, 'newfood.csv', 'licensed')],
    ['owner', () => licenseFile(env, find, 'chgownr_food.csv', 'owner')],
    ['alcohol', () => liquor(env, find)],
  ] as [string, () => Promise<Result>][]) {
    try { parts.push(await job()); } catch (e) { failed.push(`${label}: ${(e as Error).message}`); }
  }
  failed.push(...(await link(db)).map((f) => `linking ${f}`));
  // A file unchanged for a few days leaves its rows' "seen" date behind; refresh it so they stay on the page while the state's copy is still current.
  if (parts.some((p) => p.note === 'plans: no new file')) await db.prepare(`UPDATE openings SET seen_at = ?1 WHERE seen_at >= datetime(?1, '-5 days')`).bind(runStart).run().catch(() => {});
  const read = parts.reduce((a, p) => a + p.read, 0), kept = parts.reduce((a, p) => a + p.kept, 0);
  const note = [...parts.map((p) => p.note), ...failed.map((f) => `FAILED ${f}`)].join('; ');
  if (failed.length && !kept && failed.length === 4) throw new Error(note);
  return { read, kept, note };
}
