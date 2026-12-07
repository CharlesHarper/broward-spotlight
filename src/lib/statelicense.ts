// Florida state licenses on listings. The state (DBPR) publishes every contractor, salon, barbershop, veterinary and
// real estate company license; a GitHub job cuts that down to Broward (public/data/state-licenses.json) and the importer matches it to
// listings by business name. A listing then shows its license number, kind, status and dates: the thing people most
// want to know before hiring a contractor, and something the big review sites don't show. Only positive matches are
// shown; a listing without a match says nothing (a missing match is not proof of no license).
import { nameKey } from './vet';

/** src: which state file it came from (c construction, e electrical, s salons, b barbershops, v veterinary, r real estate). */
export interface StateLicense { lic: string; occ: string; src?: string; active: boolean; since: string | null; exp: string | null }

const KIND: Record<string, string> = {
  CGC: 'Certified General Contractor', CBC: 'Certified Building Contractor', CRC: 'Certified Residential Contractor', CCC: 'Certified Roofing Contractor',
  CAC: 'Certified Air Conditioning Contractor', CMC: 'Certified Mechanical Contractor', CFC: 'Certified Plumbing Contractor', CPC: 'Certified Pool/Spa Contractor',
  CUC: 'Certified Underground Utility Contractor', CVC: 'Certified Solar Contractor', SCC: 'Certified Specialty Contractor', PCC: 'Certified Pollutant Storage Contractor',
  CSC: 'Certified Sheet Metal Contractor',
  RG: 'Registered General Contractor', RB: 'Registered Building Contractor', RR: 'Registered Residential Contractor', RC: 'Registered Roofing Contractor',
  RA: 'Registered Air Conditioning Contractor', RM: 'Registered Mechanical Contractor', RF: 'Registered Plumbing Contractor', RP: 'Registered Pool/Spa Contractor',
  RU: 'Registered Underground Utility Contractor', RS: 'Registered Sheet Metal Contractor', RX: 'Registered Specialty Contractor',
  EC: 'Certified Electrical Contractor', ER: 'Registered Electrical Contractor', EF: 'Certified Alarm System Contractor', EG: 'Certified Alarm System Contractor',
  ES: 'Certified Specialty Electrical Contractor',
  QB: 'Qualified Contractor Business',
};
// Codes repeat across boards ("CE" is a cosmetology salon, not a contractor), so non-contractor kinds are keyed by file too.
const OTHER: Record<string, string> = {
  's:CE': 'Cosmetology Salon License', 's:MCS': 'Mobile Cosmetology Salon License', 'b:BS': 'Barbershop License',
  'v:VE': 'Veterinary Establishment Permit', 'v:VL': 'Limited-Service Veterinary Permit',
  'r:CQ': 'Real Estate Company License', 'r:BO': 'Real Estate Branch Office License', 'r:PR': 'Real Estate Partnership License',
};
const isContractor = (l: { occ: string; src?: string }) => !l.src || l.src === 'c' || l.src === 'e';
export const licenseKind = (l: { occ: string; src?: string }) => isContractor(l)
  ? KIND[l.occ] ?? (l.src === 'e' || l.occ.startsWith('E') ? 'Electrical Specialty Contractor' : 'State Contractor License')
  : OTHER[`${l.src}:${l.occ}`] ?? (l.src === 'r' ? 'Real Estate Company License' : 'State Business License');
/** "Certified" contractor licenses are good statewide; "registered" ones only in the counties that issued a local competency card. */
export const licenseScope = (l: { occ: string; src?: string }) => (!isContractor(l) || l.occ === 'QB' ? '' : /^(C|S|P|E[CFGS])/.test(l.occ) ? 'valid statewide' : 'registered for specific counties');
/** What to call the holder in a sentence: "licensed contractor" for the trades, otherwise just "licensed by the state". */
export const isContractorLicense = isContractor;
export const parseLicenses = (v: string | null | undefined): StateLicense[] => { try { return v ? (JSON.parse(v) as StateLicense[]) : []; } catch { return []; } };
/** The one to lead with: an active trade license, then any trade license, then the business registration. */
const rank = (l: StateLicense) => (l.occ === 'QB' ? 2 : 0) + (l.active ? 0 : 1);
export const sortLicenses = (ls: StateLicense[]) => [...ls].sort((a, b) => rank(a) - rank(b) || (b.exp ?? '').localeCompare(a.exp ?? ''));
export const hasActiveLicense = (v: string | null | undefined) => parseLicenses(v).some((l) => l.active && (!l.exp || l.exp >= new Date().toISOString().slice(0, 10)));

interface FileRow { lic: string; occ: string; src?: string; name: string; city: string; zip: string; active: boolean; since: string | null; exp: string | null }
const citySlug = (c: string) => c.toLowerCase().replace(/\bft\.?\b/, 'fort').replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '').replace(/^dania$/, 'dania-beach').replace(/^hallandale$/, 'hallandale-beach');

/** Match the state file to listings and store the result on each. Runs when the file changes (and at most weekly). */
export async function matchStateLicenses(env: { DB: D1Database; SITE_URL: string }) {
  const db = env.DB;
  await db.prepare(`ALTER TABLE businesses ADD COLUMN state_licenses TEXT`).run().catch(() => {});
  const res = await fetch(`${env.SITE_URL.replace(/\/$/, '')}/data/state-licenses.json`, { headers: { 'user-agent': 'BrowardSpotlight/1.0 (importer)' } });
  if (!res.ok) return { read: 0, kept: 0, note: `license file not available (${res.status})` };
  const file = (await res.json()) as { generated: string; licenses: FileRow[] };
  if (!file.licenses?.length || typeof file.licenses[0].name !== 'string' || typeof file.licenses[0].active !== 'boolean') throw new Error('license file is in an older layout; waiting for the next extract');
  const byKey = new Map<string, FileRow[]>();
  // Placeholders the state file uses when a license isn't tied to a business name.
  const NOT_A_NAME = new Set(['individual', 'none', 'n a', 'na', 'self', 'self employed', 'sole proprietor', 'owner', 'unknown', 'not applicable']);
  for (const l of file.licenses) { const k = nameKey(l.name); if (k.length >= 5 && !NOT_A_NAME.has(k) && l.occ !== 'QB') byKey.set(k, [...(byKey.get(k) ?? []), l]); }

  const { results: biz } = await db.prepare(`SELECT id, name, city_slug, zip, state_licenses FROM businesses WHERE status = 'active'`).all<{ id: number; name: string; city_slug: string | null; zip: string | null; state_licenses: string | null }>();
  const listingsPerKey = new Map<string, number>();
  const keys = biz.map((b) => nameKey(b.name));
  for (const k of keys) listingsPerKey.set(k, (listingsPerKey.get(k) ?? 0) + 1);

  const stmts: D1PreparedStatement[] = [];
  let matched = 0;
  biz.forEach((b, i) => {
    const k = keys[i];
    const cands = k.length >= 5 ? byKey.get(k) ?? [] : [];
    const zip = (b.zip ?? '').slice(0, 5);
    // Same name and same city or ZIP; or a distinctive name (two or more words) that only one Broward listing carries.
    const distinctive = k.length >= 10 && k.includes(' ') && listingsPerKey.get(k) === 1;
    // A license at the same ZIP beats one elsewhere in the city (chains have a license per location).
    const atZip = zip ? cands.filter((l) => l.zip === zip) : [];
    const hits = atZip.length ? atZip : cands.filter((l) => (b.city_slug && citySlug(l.city) === b.city_slug) || distinctive);
    const seen = new Set<string>();
    const mine = sortLicenses(hits.filter((l) => !seen.has(l.lic) && !!seen.add(l.lic)).map((l) => ({ lic: l.lic, occ: l.occ, ...(l.src ? { src: l.src } : {}), active: l.active, since: l.since, exp: l.exp }))).slice(0, 4);
    const next = mine.length ? JSON.stringify(mine) : null;
    if (mine.length) matched++;
    if (next !== (b.state_licenses ?? null)) stmts.push(db.prepare(`UPDATE businesses SET state_licenses = ?, updated_at = datetime('now') WHERE id = ?`).bind(next, b.id));
  });
  for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('state_licenses_generated', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = datetime('now')`).bind(file.generated).run();
  return { read: file.licenses.length, kept: matched, note: `state licenses matched to ${matched} listings (${stmts.length} changed), file of ${file.generated}` };
}
