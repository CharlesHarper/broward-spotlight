// Duplicate listings. The county issues one business tax receipt per license type, so one company can arrive as two or
// three listings (an A/C license and a plumbing license at the same address, say). Combining keeps one listing, moves
// everything people added (reviews, photos, ownership, paid placements) onto it, and turns the other address into a
// permanent redirect so links and search results keep working.
import { nameKey, digits10, siteHost, SHARED_HOST } from './vet';

export async function ensureMerge(db: D1Database) {
  await db.prepare(`ALTER TABLE businesses ADD COLUMN merged_into INTEGER`).run().catch(() => {});
}

type Row = Record<string, any> & { id: number; slug: string; name: string; status: string; source: string; claimed: number; owner_email: string | null };

/** "3901 NW 16th Street, Suite 2" -> "3901 nw 16 st": enough to tell two spellings of one street address apart from two addresses. */
export function streetKey(addr: string | null | undefined): string {
  let s = ` ${(addr ?? '').toLowerCase().replace(/[.,#]/g, ' ')} `;
  s = s.replace(/\s(ste|suite|unit|apt|bldg|building|rm|room|fl|floor|lot|bay|space|spc)\s+\S+/g, ' ');
  s = s.replace(/(\d+)(st|nd|rd|th)\b/g, '$1');
  const words: Record<string, string> = { street: 'st', avenue: 'ave', av: 'ave', boulevard: 'blvd', road: 'rd', drive: 'dr', court: 'ct', place: 'pl', terrace: 'ter', terr: 'ter', lane: 'ln', highway: 'hwy', parkway: 'pkwy', circle: 'cir', way: 'way', trail: 'trl',
    north: 'n', south: 's', east: 'e', west: 'w', northwest: 'nw', northeast: 'ne', southwest: 'sw', southeast: 'se' };
  s = s.split(/\s+/).filter(Boolean).map((w) => words[w] ?? w).join(' ');
  return /^\d+\s+\S+/.test(s) ? s : '';
}

const host = (u: string | null | undefined) => { const h = siteHost(u); return h && !SHARED_HOST.test(h) ? h : ''; };

/** Why two listings are the same business, or null when nothing proves it (a shared name alone never does: chains have many locations). */
export function sameBusiness(a: Row, b: Row): string | null {
  if (a.city_slug !== b.city_slug || nameKey(a.name) !== nameKey(b.name) || !nameKey(a.name)) return null;
  const sa = streetKey(a.address), sb = streetKey(b.address);
  if (sa && sa === sb) return 'same name and street address';
  const pa = [digits10(a.phone), digits10(a.record_phone)].filter(Boolean), pb = [digits10(b.phone), digits10(b.record_phone)].filter(Boolean);
  if (pa.some((p) => pb.includes(p))) return 'same name and phone number';
  const ha = host(a.website), hb = host(b.website);
  if (ha && ha === hb) return 'same name and website';
  return null;
}

/** Which of two listings to keep: the one with state inspections, then the owner's, then the one with the most on it. */
function score(r: Row, extra: { reviews: number; photos: number }) {
  return (r.dbpr_license ? 1e6 : 0) + (r.claimed ? 1e5 : 0) + extra.reviews * 100 + extra.photos * 100
    + (r.phone ? 10 : 0) + (r.website ? 10 : 0) + (r.description ? 5 : 0) + (r.status === 'active' ? 50 : 0);
}

/** Why these two can't be combined automatically or by an owner, or null when they can. */
export function cannotMerge(keep: Row, dup: Row): string | null {
  if (keep.id === dup.id) return 'that is the same listing';
  if (dup.status === 'merged' || keep.status === 'merged') return 'one of them was already combined';
  if (dup.dbpr_license) return 'the other listing carries a state license with inspections, so keep that one instead';
  const ka = keep.claimed ? (keep.owner_email ?? '').toLowerCase() : '', da = dup.claimed ? (dup.owner_email ?? '').toLowerCase() : '';
  if (ka && da && ka !== da) return 'each listing has a different verified owner';
  return null;
}

// Columns copied onto the kept listing when it has none of its own.
const FILL = ['phone', 'record_phone', 'website', 'email', 'facebook', 'instagram', 'description', 'hours', 'owner_since', 'contact_email',
  'google_place_id', 'owner_address', 'owner_zip', 'street_choice', 'service_area', 'license_holder'];

/** The statements that fold `dup` into `keep`. Run them in one batch so a combine happens completely or not at all. */
export function mergeStatements(db: D1Database, keep: Row, dup: Row): D1PreparedStatement[] {
  const set: string[] = [], vals: unknown[] = [];
  for (const c of FILL) if (c in dup && dup[c] != null && dup[c] !== '' && (keep[c] == null || keep[c] === '')) { set.push(`${c} = ?`); vals.push(dup[c]); }
  if (dup.started_on && (!keep.started_on || dup.started_on < keep.started_on)) { set.push('started_on = ?'); vals.push(dup.started_on); }
  if (dup.subtype && keep.subtype && dup.subtype !== keep.subtype && !String(keep.subtype).includes(dup.subtype) && `${keep.subtype} · ${dup.subtype}`.length <= 80) {
    set.push('subtype = ?'); vals.push(`${keep.subtype} · ${dup.subtype}`);
  }
  const s: D1PreparedStatement[] = [];
  // Ownership follows the business: a verified owner on the other listing becomes the owner here, with the same owner link.
  const moveOwner = (dup.claimed && !keep.claimed) || (!keep.claimed && !dup.claimed && dup.owner_email && !keep.owner_email && dup.owner_token);
  if (moveOwner && dup.owner_token) {
    s.push(db.prepare(`UPDATE businesses SET owner_token = NULL WHERE id = ?`).bind(dup.id));
    set.push('owner_token = ?', 'owner_email = ?'); vals.push(dup.owner_token, dup.owner_email);
    if (dup.claimed) set.push('claimed = 1');
  }
  set.push(`updated_at = datetime('now')`);
  s.push(db.prepare(`UPDATE businesses SET ${set.join(', ')} WHERE id = ?`).bind(...vals, keep.id));
  for (const t of ['reviews', 'photos', 'claims', 'mentions', 'placements', 'orders']) s.push(db.prepare(`UPDATE ${t} SET business_id = ? WHERE business_id = ?`).bind(keep.id, dup.id));
  s.push(db.prepare(`UPDATE businesses SET status = 'merged', merged_into = ?, claimed = 0, updated_at = datetime('now') WHERE id = ?`).bind(keep.id, dup.id));
  return s;
}

async function extras(db: D1Database, ids: number[]) {
  const m = new Map<number, { reviews: number; photos: number }>(ids.map((i) => [i, { reviews: 0, photos: 0 }]));
  if (!ids.length) return m;
  const q = ids.map(() => '?').join(',');
  const [r, p] = await db.batch([
    db.prepare(`SELECT business_id AS id, COUNT(*) AS n FROM reviews WHERE business_id IN (${q}) GROUP BY business_id`).bind(...ids),
    db.prepare(`SELECT business_id AS id, COUNT(*) AS n FROM photos WHERE business_id IN (${q}) AND status = 'live' GROUP BY business_id`).bind(...ids),
  ]);
  for (const x of r.results as { id: number; n: number }[]) m.get(x.id)!.reviews = x.n;
  for (const x of p.results as { id: number; n: number }[]) m.get(x.id)!.photos = x.n;
  return m;
}

/** Combine one listing into another (from admin or the owner's editor). */
export async function mergeListings(db: D1Database, keepId: number, dupId: number): Promise<{ ok: true; slug: string } | { ok: false; why: string }> {
  await ensureMerge(db);
  const [k, d] = await db.batch([db.prepare(`SELECT * FROM businesses WHERE id = ?`).bind(keepId), db.prepare(`SELECT * FROM businesses WHERE id = ?`).bind(dupId)]);
  const keep = k.results[0] as Row | undefined, dup = d.results[0] as Row | undefined;
  if (!keep || !dup) return { ok: false, why: 'listing not found' };
  const no = cannotMerge(keep, dup);
  if (no) return { ok: false, why: no };
  await db.batch(mergeStatements(db, keep, dup));
  await db.prepare(`UPDATE OR IGNORE hgs_prospects SET business_id = ? WHERE business_id = ?`).bind(keep.id, dup.id).run().catch(() => {});
  return { ok: true, slug: keep.slug };
}

/** Other listings that might be this business: same name in the same city, or the same phone or website anywhere. */
export async function possibleDuplicates(db: D1Database, b: Row, limit = 8) {
  const key = nameKey(b.name), word = key.split(' ').sort((x, y) => y.length - x.length)[0] ?? '';
  const phones = [digits10(b.phone), digits10(b.record_phone)].filter(Boolean);
  const h = host(b.website);
  const or: string[] = [], vals: unknown[] = [b.id];
  if (word.length >= 3 && b.city_slug) { or.push(`(city_slug = ? AND name LIKE ?)`); vals.push(b.city_slug, `%${word}%`); }
  for (const p of phones) { or.push(`phone LIKE ? OR record_phone LIKE ?`); vals.push(`%${p.slice(0, 3)}%${p.slice(3, 6)}%${p.slice(6)}`, `%${p.slice(0, 3)}%${p.slice(3, 6)}%${p.slice(6)}`); }
  if (h) { or.push(`website LIKE ?`); vals.push(`%${h}%`); }
  if (!or.length) return [];
  const { results } = await db.prepare(`SELECT * FROM businesses WHERE id != ? AND status IN ('active', 'inactive', 'pending') AND (${or.join(' OR ')}) LIMIT 300`).bind(...vals).all<Row>();
  return results
    .map((r) => {
      const why = sameBusiness(b, r)
        ?? (nameKey(r.name) === key && r.city_slug === b.city_slug ? 'same name in the same city, different address' : null)
        ?? (phones.length && [digits10(r.phone), digits10(r.record_phone)].some((p) => p && phones.includes(p)) ? 'same phone number' : null)
        ?? (h && host(r.website) === h ? 'same website' : null);
      return why ? { ...r, why, blocked: cannotMerge(b, r) } : null;
    })
    .filter(Boolean)
    .slice(0, limit) as (Row & { why: string; blocked: string | null })[];
}

/**
 * The automatic part, run by the importer: listings with the same name in the same city that also share a street address,
 * phone or website are one business. Only those; a shared name alone is left alone because chains have many locations.
 */
export async function dedupeListings(db: D1Database, maxMerges = 120) {
  await ensureMerge(db);
  const last = await db.prepare(`SELECT value FROM import_state WHERE key = 'dedupe_done_at'`).first<{ value: string }>().catch(() => null);
  if (last && Date.now() - Date.parse(last.value) < 20 * 3600e3) return { read: 0, kept: 0, note: '' };
  const { results: groups } = await db.prepare(`SELECT group_concat(id) AS ids FROM businesses WHERE status IN ('active', 'inactive') AND city_slug IS NOT NULL
    GROUP BY lower(trim(name)), city_slug HAVING COUNT(*) > 1 AND SUM(dbpr_license IS NULL) > 0`).all<{ ids: string }>();
  let merged = 0, checked = 0;
  const examples: string[] = [];
  // D1 takes at most 100 values per query, so read the groups in batches of up to 90 listings.
  // A name with more than 90 listings in one city is a chain; those are skipped.
  const batches: { ids: string }[][] = [];
  let cur: { ids: string }[] = [], n = 0;
  for (const grp of groups) {
    const k = grp.ids.split(',').length;
    if (k > 90) continue;
    if (n + k > 90) { batches.push(cur); cur = []; n = 0; }
    cur.push(grp); n += k;
  }
  if (cur.length) batches.push(cur);
  for (const chunk of batches) {
    if (merged >= maxMerges) break;
    const ids = chunk.flatMap((x) => x.ids.split(',').map(Number));
    const { results } = await db.prepare(`SELECT * FROM businesses WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<Row>();
    const byId = new Map(results.map((r) => [r.id, r]));
    const ex = await extras(db, ids);
    const stmts: D1PreparedStatement[] = [];
    const moved: number[][] = [];
    for (const grp of chunk) {
      checked++;
      const rows = grp.ids.split(',').map(Number).map((i) => byId.get(i)).filter((r): r is Row => !!r && r.status !== 'merged');
      rows.sort((a, b) => score(b, ex.get(b.id)!) - score(a, ex.get(a.id)!) || a.id - b.id);
      const gone = new Set<number>();
      for (let i = 0; i < rows.length; i++) {
        if (gone.has(rows[i].id)) continue;
        for (let j = i + 1; j < rows.length; j++) {
          const keep = rows[i], dup = rows[j];
          if (gone.has(dup.id) || !sameBusiness(keep, dup) || cannotMerge(keep, dup)) continue;
          stmts.push(...mergeStatements(db, keep, dup));
          moved.push([keep.id, dup.id]);
          gone.add(dup.id); merged++;
          { const ex1 = `${keep.name} (${keep.city_slug})`; if (examples.length < 4 && !examples.includes(ex1)) examples.push(ex1); }
          // What the kept listing now holds, so a third copy is folded in on top of the combined record.
          for (const c of [...FILL, 'started_on']) if ((keep[c] == null || keep[c] === '') && dup[c] != null) keep[c] = dup[c];
          if (dup.claimed && !keep.claimed) { keep.claimed = 1; keep.owner_email = dup.owner_email; keep.owner_token = dup.owner_token; }
        }
      }
    }
    for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
    for (const [k, d] of moved) await db.prepare(`UPDATE OR IGNORE hgs_prospects SET business_id = ? WHERE business_id = ?`).bind(k, d).run().catch(() => {});
  }
  if (merged < maxMerges) await db.prepare(`INSERT INTO import_state (key, value) VALUES ('dedupe_done_at', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = datetime('now')`).bind(new Date().toISOString()).run();
  return { read: checked, kept: merged, note: `checked ${checked} same-name groups; combined ${merged} duplicate listings${examples.length ? ` (e.g. ${examples.join(', ')})` : ''}${merged >= maxMerges ? '; more next run' : ''}` };
}
