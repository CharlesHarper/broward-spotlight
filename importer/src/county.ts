// Broward County Local Business Tax records (every business with a county business tax receipt).
// Source: Broward County GIS (Records, Taxes & Treasury), public ArcGIS feature service.
// Runs in slices: each run reads PAGES pages of 1,000 records and saves its place, so a full pass
// of ~114,000 records takes a handful of runs. A new full pass starts every REFRESH_DAYS days.

import { normalizeCity, slugify, titleCase, btrCategory, cleanBizName, STOREFRONT_CATEGORIES, CITY_NAMES } from '../../src/lib/shared';

export interface CountyEnv {
  DB: D1Database;
  BTR_URL: string; // .../TaxDatabase2021/FeatureServer/12/query
}

const PAGE = 1000;
const PAGES = 8;
const REFRESH_DAYS = 30;
const BATCH = 90;
const FIELDS = 'OBJECTID,Year,Business_Name,DBA_Name,Owner_Name,Business_Address_Line_1,Business_Address_Line_2,Business_City,Business_Zip,Occupation_Desc_,Category_Name,Business_Start_Date,CITYNAME,Account__,Receipt_Num';
const FOOD = new Set(['restaurants', 'food-trucks']);

type Attr = Record<string, string | number | null>;
const s = (v: unknown) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
/** SQL: add one receipt number to a listing's short private list (a business gets one per category, and a new one each year). Newest kept. */
const addReceipt = (cur: string, add: string) => `CASE WHEN ${add} IS NULL OR ${add} = '' THEN ${cur} WHEN ${cur} IS NULL OR ${cur} = '' THEN ${add}
  WHEN instr(' ' || ${cur} || ' ', ' ' || ${add} || ' ') > 0 THEN ${cur} ELSE substr(${cur} || ' ' || ${add}, -160) END`;
const norm = (v: string) => v.toLowerCase().replace(/\b(llc|inc|corp|corporation|co|pa|llp|pllc|ltd|the|dba)\b/g, '').replace(/[^a-z0-9]/g, '');

async function getState(db: D1Database, key: string) {
  return (await db.prepare(`SELECT value FROM import_state WHERE key = ?`).bind(key).first<{ value: string }>())?.value ?? null;
}
function setState(db: D1Database, key: string, value: string) {
  return db.prepare(`INSERT INTO import_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`).bind(key, value);
}

/**
 * Saves a batch. If one row in it breaks a rule of the database, the whole batch is refused, so the rows are then
 * saved one at a time and only the bad one is left out. One odd county record must never stop the import again.
 */
async function flush(db: D1Database, pending: D1PreparedStatement[]): Promise<number> {
  const stmts = pending.splice(0);
  if (!stmts.length) return 0;
  try { await db.batch(stmts); return 0; } catch {
    let bad = 0;
    for (const st of stmts) { try { await st.run(); } catch { bad++; } }
    return bad;
  }
}

/**
 * With `recentDays`, reads only the accounts the county says started in that many days (a few hundred records) instead of
 * a slice of the whole file. That is how a brand-new business reaches the site within a day or two of appearing in the
 * county's records, not at the next monthly pass. A recent read never moves the monthly pass's place and never marks
 * anything inactive.
 */
export async function importCountySlice(env: CountyEnv, recentDays = 0) {
  const db = env.DB;
  const recent = recentDays > 0;
  // The number printed on the county receipt, kept privately so an owner can prove a claim with it. Never shown.
  await db.prepare(`ALTER TABLE businesses ADD COLUMN btr_receipt TEXT`).run().catch(() => {});
  const doneAt = recent ? null : await getState(db, 'btr_done_at');
  if (doneAt && Date.now() - Date.parse(doneAt) < REFRESH_DAYS * 864e5) return { read: 0, kept: 0, note: 'up to date', skipped: true };
  let offset = recent ? 0 : Number((await getState(db, 'btr_offset')) ?? 0);
  let passStart = recent ? new Date().toISOString().replace('T', ' ').slice(0, 19) : await getState(db, 'btr_pass_started');
  if (!passStart || (offset === 0 && !recent)) {
    passStart = new Date().toISOString().replace('T', ' ').slice(0, 19);
    await setState(db, 'btr_pass_started', passStart).run();
  }
  const where = recent ? encodeURIComponent(`Business_Start_Date >= DATE '${new Date(Date.now() - recentDays * 864e5).toISOString().slice(0, 10)}'`) : '1%3D1';

  // Lookups: existing slugs, existing county accounts, and state-record listings to merge with.
  const slugs = new Set<string>();
  const accounts = new Set<number>();
  const dbprByKey = new Map<string, number>();
  {
    const { results } = await db.prepare(`SELECT id, slug, name, zip, btr_account, dbpr_license FROM businesses`).all<{ id: number; slug: string; name: string; zip: string | null; btr_account: number | null; dbpr_license: string | null }>();
    for (const r of results) {
      slugs.add(r.slug);
      if (r.btr_account) accounts.add(r.btr_account);
      if (r.dbpr_license && !r.btr_account && r.zip) dbprByKey.set(`${norm(r.name)}|${r.zip.slice(0, 5)}`, r.id);
    }
  }

  const upsert = db.prepare(`INSERT INTO businesses (slug, name, category, subtype, address, city, city_slug, zip, source, btr_account, btr_category,
      started_on, lat, lng, hide_street, status, record_seen_at, btr_receipt)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'county', ?9, ?10, ?11, ?12, ?13, ?14, 'active', ?15, ?16)
    ON CONFLICT(btr_account) DO UPDATE SET address = excluded.address, city = excluded.city, city_slug = excluded.city_slug, zip = excluded.zip,
      btr_category = excluded.btr_category, started_on = excluded.started_on, lat = excluded.lat, lng = excluded.lng, record_seen_at = excluded.record_seen_at,
      btr_receipt = ${addReceipt('businesses.btr_receipt', 'excluded.btr_receipt')},
      status = CASE WHEN businesses.status = 'inactive' THEN 'active' ELSE businesses.status END, updated_at = datetime('now')`);
  const attach = db.prepare(`UPDATE businesses SET btr_account = ?1, btr_category = ?2, started_on = ?3, lat = ?4, lng = ?5, btr_receipt = ?7, updated_at = datetime('now') WHERE id = ?6 AND btr_account IS NULL`);
  const receiptOnly = db.prepare(`UPDATE businesses SET btr_receipt = ${addReceipt('btr_receipt', '?2')} WHERE btr_account = ?1 AND instr(' ' || COALESCE(btr_receipt, '') || ' ', ' ' || ?2 || ' ') = 0`);

  const pending: D1PreparedStatement[] = [];
  let read = 0, kept = 0, merged = 0, skippedPeople = 0, skippedType = 0, skippedOutside = 0, twice = 0, bad = 0, finished = false;

  for (let p = 0; p < PAGES; p++) {
    const url = `${env.BTR_URL}?where=${where}&outFields=${FIELDS}&orderByFields=OBJECTID&resultOffset=${offset}&resultRecordCount=${PAGE}&returnGeometry=true&outSR=4326&f=json`;
    const res = await fetch(url, { headers: { 'user-agent': 'BrowardSpotlightImporter/1.0 (+https://browardspotlight.com/how-it-works)' } });
    if (!res.ok) throw new Error(`County data request failed: ${res.status}`);
    const data = (await res.json()) as { features?: { attributes: Attr; geometry?: { x: number; y: number } }[]; error?: { message: string } };
    if (data.error) throw new Error(`County data error: ${data.error.message}`);
    const feats = data.features ?? [];
    for (const f of feats) {
      read++;
      const a = f.attributes;
      const account = Number(a.Account__);
      if (!account) continue;
      const category = btrCategory(s(a.Category_Name), s(a.Occupation_Desc_));
      if (!category) { skippedType++; continue; }
      const legal = s(a.Business_Name), dba = s(a.DBA_Name), owner = s(a.Owner_Name);
      // Privacy: a business registered under a person's own name, with no trade name, is skipped.
      if (!dba && (!/[a-z]/i.test(legal) || (owner && norm(legal) === norm(owner)))) { skippedPeople++; continue; }
      const name = cleanBizName(dba || legal);
      if (!name) continue;
      // Only businesses located in Broward: use the GIS municipality, else the mailing city if it is a Broward city.
      const c1 = normalizeCity(s(a.CITYNAME)), c2 = normalizeCity(s(a.Business_City));
      const city = c1 && CITY_NAMES[c1.slug] ? c1 : c2 && CITY_NAMES[c2.slug] ? c2 : null;
      if (!city) { skippedOutside++; continue; }
      const zip = s(a.Business_Zip).slice(0, 5) || null;
      const started = a.Business_Start_Date ? new Date(Number(a.Business_Start_Date)).toISOString().slice(0, 10) : null;
      const lat = f.geometry?.y ?? null, lng = f.geometry?.x ?? null;
      const receipt = s(a.Receipt_Num).replace(/\s+/g, '').slice(0, 40) || null;

      // Merge into the matching state-record listing when there is one (same name and ZIP).
      const match = zip ? dbprByKey.get(`${norm(name)}|${zip}`) ?? dbprByKey.get(`${norm(legal)}|${zip}`) : undefined;
      // A county account can sit on one listing only. When it is already on another listing (the same business listed
      // twice, once from each source), it stays where it is: moving it would break the database's one-account rule,
      // which used to stop the whole import. The daily duplicates job is what combines the two listings.
      const taken = accounts.has(account);
      if (match && taken) twice++;
      if (match && !taken) {
        pending.push(attach.bind(account, s(a.Category_Name), started, lat, lng, match, receipt));
        dbprByKey.delete(`${norm(name)}|${zip}`);
        dbprByKey.delete(`${norm(legal)}|${zip}`);
        accounts.add(account);
        merged++;
      } else if (FOOD.has(category)) {
        // Food businesses come from state inspection records; don't create duplicates from tax records.
        if (taken && receipt) pending.push(receiptOnly.bind(account, receipt));
        skippedType++;
        if (pending.length >= BATCH) bad += await flush(db, pending);
        continue;
      } else {
        const addr1 = s(a.Business_Address_Line_1), addr2 = s(a.Business_Address_Line_2);
        const address = titleCase([addr1, addr2].filter(Boolean).join(' ')) || null;
        const hide = !STOREFRONT_CATEGORIES.has(category) || /\b(APT|LOT|TRLR)\b/i.test(`${addr1} ${addr2}`) ? 1 : 0;
        let slug = '';
        if (!accounts.has(account)) {
          const base = slugify(`${name} ${city?.name ?? ''}`) || `business-${account}`;
          slug = slugs.has(base) ? `${base}-${account}` : base;
          for (let i = 2; slugs.has(slug); i++) slug = `${base}-${account}-${i}`;
          slugs.add(slug);
          accounts.add(account);
        } else slug = `__existing-${account}`; // slug ignored on update
        pending.push(upsert.bind(slug, name, category, titleCase(s(a.Occupation_Desc_)) || null, address, city.name,
          city.slug, zip, account, s(a.Category_Name) || null, started, lat, lng, hide, passStart, receipt));
      }
      kept++;
      if (pending.length >= BATCH) bad += await flush(db, pending);
    }
    offset += feats.length;
    if (feats.length < PAGE) { finished = true; break; }
  }
  bad += await flush(db, pending);
  if (recent) return { read, kept, note: `accounts started in the last ${recentDays} days: ${read} read, ${kept} kept${merged ? `, ${merged} merged with state records` : ''}${skippedPeople ? `, ${skippedPeople} personal-name registrations skipped` : ''}${bad ? `, ${bad} rows the database refused` : ''}` };

  if (finished) {
    // Businesses that no longer appear in the county records are marked inactive (never deleted).
    if (offset > 50000) {
      await db.prepare(`UPDATE businesses SET status = 'inactive', updated_at = datetime('now') WHERE source = 'county' AND status = 'active' AND record_seen_at < ?`).bind(passStart).run();
    }
    await db.batch([setState(db, 'btr_offset', '0'), setState(db, 'btr_done_at', new Date().toISOString()), setState(db, 'btr_last_total', String(offset))]);
  } else {
    await setState(db, 'btr_offset', String(offset)).run();
  }
  return { read, kept, note: `offset ${offset}${finished ? ' (pass complete)' : ''}; merged with state records ${merged}; skipped personal-name registrations ${skippedPeople}; skipped non-listing types or duplicate food ${skippedType}; skipped outside Broward ${skippedOutside}${twice ? `; already on another listing ${twice}` : ''}${bad ? `; rows the database refused ${bad}` : ''}` };
}
