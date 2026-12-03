/**
 * Checks an "Add your business" submission with no person in the loop.
 *
 *   duplicate   the business is already in the directory: nothing is created, the submitter is pointed to it
 *   reject      spam, links stuffed into the text, or an address that can't receive mail: nothing is created
 *   verified    its own website is up and shows the same name or phone: published as a normal listing
 *   unverified  nothing to check it against (no website, or the site doesn't confirm it): published with a
 *               "not yet confirmed" note, kept out of Google and the sitemap, and re-checked later
 *
 * Unverified listings use source = 'unverified'; verified ones use source = 'owner'.
 */
import { CITY_NAMES } from './shared';
import { mailServer } from './hgs';

export const VET_UA = 'BrowardSpotlightBot/1.0 (+https://browardspotlight.com/about)';

export interface Submission {
  name: string; citySlug: string; phone: string; website: string | null; email: string;
  description?: string | null; subtype?: string | null; address?: string | null;
}
export type Vet =
  | { outcome: 'duplicate'; slug: string; name: string; claimed: boolean; why: string }
  | { outcome: 'reject'; why: string }
  | { outcome: 'verified' | 'unverified'; why: string; ownerProof: boolean };

// ---- Text screens ----
const SPAM = /\b(viagra|cialis|porn|xxx|escorts?|onlyfans|backlinks?|guest post|link building|casino online|online casino|sports ?betting|forex signals?|crypto (signals?|recovery)|telegram|t\.me\/|whatsapp me)\b/i;
const LINK = /(https?:\/\/|www\.|\[url|<a\s|\.(com|net|org|ru|cn|xyz|top|info)\/)/i;

export function screen(s: Submission): string | null {
  const text = [s.name, s.subtype, s.description, s.address].filter(Boolean).join(' \n ');
  if (SPAM.test(text)) return 'reads like spam';
  if (LINK.test([s.name, s.subtype, s.address].filter(Boolean).join(' '))) return 'link in the name or address';
  if ((s.description?.match(/https?:\/\/|www\./gi)?.length ?? 0) > 0) return 'link in the description';
  const letters = s.name.replace(/[^\p{L}]/gu, '');
  if (letters.length < 2) return 'no real business name';
  // Mostly non-Latin names are almost always spam on a Broward directory.
  if (letters.replace(/[\p{Script=Latin}]/gu, '').length > letters.length / 2) return 'name is not in Latin letters';
  if (/(.)\1{5,}/.test(s.name)) return 'no real business name';
  return null;
}

// ---- Duplicates ----
const STOP = new Set(['the', 'and', 'of', 'in', 'at', 'for', 'llc', 'inc', 'corp', 'co', 'company', 'ltd', 'pa', 'pllc', 'dba', 'usa', 'florida', 'fl']);
export const nameKey = (n: string) => n.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ')
  .split(' ').filter((w) => w && !STOP.has(w)).join(' ');
export const digits10 = (p: string | null | undefined) => { const d = (p ?? '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
/** Hosts lots of unrelated businesses share, so a match on them proves nothing. */
export const SHARED_HOST = /(^|\.)(facebook|instagram|linktr|linktree|google|goo|yelp|wixsite|square|squareup|godaddysites|business|weebly|wordpress|blogspot|shopify|myshopify|etsy|tiktok|youtube|x|twitter|linkedin|nextdoor|booksy|vagaro|setmore|calendly|canva|carrd|bio|beacons|doordash|ubereats|grubhub|toasttab|clover|opentable)\.[a-z.]+$/i;
export function siteHost(url: string | null | undefined): string {
  if (!url) return '';
  try { return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}
const STRIP_PHONE = (col: string) => `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(${col}, ''), '(', ''), ')', ''), '-', ''), ' ', ''), '.', ''), '+', '')`;

/**
 * Is this business already in the directory? A shared phone or website only counts in the same city (or under the same name),
 * because second locations of one business often share both.
 */
export async function findDuplicate(db: D1Database, s: Submission, exceptId = 0): Promise<{ slug: string; name: string; claimed: boolean; why: string } | null> {
  type Row = { id: number; slug: string; name: string; claimed: number; city_slug: string | null };
  const live = `status IN ('active', 'inactive') AND id != ?`;
  const key = nameKey(s.name);
  const sameBiz = (x: Row) => x.city_slug === s.citySlug || (!!key && nameKey(x.name) === key);
  const hit = (r: Row, why: string) => ({ slug: r.slug, name: r.name, claimed: !!r.claimed, why });
  const phone = digits10(s.phone);
  if (phone) {
    const { results } = await db.prepare(`SELECT id, slug, name, claimed, city_slug FROM businesses WHERE ${live} AND (${STRIP_PHONE('phone')} LIKE ? OR ${STRIP_PHONE('record_phone')} LIKE ?) ORDER BY claimed DESC, id LIMIT 20`)
      .bind(exceptId, `%${phone}`, `%${phone}`).all<Row>();
    const r = results.find(sameBiz);
    if (r) return hit(r, 'same phone number');
  }
  const host = siteHost(s.website);
  if (host && !SHARED_HOST.test(host)) {
    const { results } = await db.prepare(`SELECT id, slug, name, claimed, city_slug, website FROM businesses WHERE ${live} AND city_slug = ? AND website LIKE ? ORDER BY claimed DESC, id LIMIT 20`)
      .bind(exceptId, s.citySlug, `%${host}%`).all<Row & { website: string }>();
    const r = results.find((x) => siteHost(x.website) === host);
    if (r) return hit(r, 'same website in the same city');
  }
  const first = key.split(' ').sort((a, b) => b.length - a.length)[0];
  if (key && first && first.length >= 3) {
    const { results } = await db.prepare(`SELECT id, slug, name, claimed, city_slug FROM businesses WHERE ${live} AND city_slug = ? AND name LIKE ? ORDER BY claimed DESC, id LIMIT 300`)
      .bind(exceptId, s.citySlug, `%${first}%`).all<Row>();
    const r = results.find((x) => nameKey(x.name) === key);
    if (r) return hit(r, 'same name in the same city');
  }
  return null;
}

// ---- Website check ----
async function page(url: string, ms = 8000) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': VET_UA, accept: 'text/html,*/*;q=0.8' }, redirect: 'follow', signal: AbortSignal.timeout(ms) });
    const type = r.headers.get('content-type') ?? '';
    return { ok: r.ok, url: r.url || url, html: type.includes('html') || type.includes('text') ? (await r.text()).slice(0, 1_200_000) : '' };
  } catch { return { ok: false, url, html: '' }; }
}
const textOf = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;|&rsquo;/g, "'").replace(/&nbsp;/g, ' ');

/** Does this page belong to the business? Looks for its phone number or its name. */
export function pageConfirms(html: string, s: Submission): { name: boolean; phone: boolean; email: boolean } {
  const raw = textOf(html);
  const phone = digits10(s.phone);
  const phones = new Set([...raw.matchAll(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g)].map((m) => digits10(m[0])));
  const flat = ' ' + nameKey(raw.replace(/<[^>]+>/g, ' ')) + ' ';
  const words = nameKey(s.name).split(' ').filter((w) => w.length >= 3);
  const hit = words.filter((w) => flat.includes(` ${w} `)).length;
  // Short names need every word; longer ones can miss one ("Joe's Auto Repair of Davie" vs "Joe's Auto Repair").
  const nameOk = words.length > 0 && (words.length <= 2 ? hit === words.length : hit >= Math.ceil(words.length * 0.7));
  const squashed = nameKey(s.name).replace(/ /g, '');
  const nameSquashed = squashed.length >= 6 && nameKey(raw.replace(/<[^>]+>/g, ' ')).replace(/ /g, '').includes(squashed);
  return { name: nameOk || nameSquashed, phone: !!phone && phones.has(phone), email: raw.toLowerCase().includes(s.email.toLowerCase()) };
}

export async function checkWebsite(s: Submission): Promise<{ up: boolean; name: boolean; phone: boolean; email: boolean }> {
  const none = { up: false, name: false, phone: false, email: false };
  if (!s.website) return none;
  const start = /^https?:\/\//i.test(s.website) ? s.website : `https://${s.website}`;
  let home = await page(start);
  if (!home.ok && start.startsWith('https://')) home = await page(start.replace('https://', 'http://'));
  if (!home.ok || home.html.length < 300) return none;
  let got = pageConfirms(home.html, s);
  if (!got.phone && !got.email) {
    // The phone and email are often only on the contact page.
    const link = home.html.match(/href=["']([^"'#]*contact[^"'#]*)["']/i)?.[1];
    if (link) {
      try {
        const c = await page(new URL(link, home.url).toString(), 6000);
        if (c.ok) { const more = pageConfirms(c.html, s); got = { name: got.name || more.name, phone: more.phone, email: more.email }; }
      } catch { /* bad link */ }
    }
  }
  return { up: true, ...got };
}

/** The whole check, in order. `exceptId` skips one row (used when re-checking a listing that already exists). */
export async function vetSubmission(db: D1Database, s: Submission, exceptId = 0): Promise<Vet> {
  if (!CITY_NAMES[s.citySlug]) return { outcome: 'reject', why: 'not a Broward city' };
  const bad = screen(s);
  if (bad) return { outcome: 'reject', why: bad };
  if ((await mailServer(s.email)) === 'none') return { outcome: 'reject', why: "the email address can't receive mail" };
  const dup = await findDuplicate(db, s, exceptId);
  if (dup) return { outcome: 'duplicate', ...dup };
  const host = siteHost(s.website);
  if (!host) return { outcome: 'unverified', why: 'no website to check against', ownerProof: false };
  if (SHARED_HOST.test(host)) return { outcome: 'unverified', why: `${host} pages can't be checked automatically`, ownerProof: false };
  const site = await checkWebsite(s);
  if (!site.up) return { outcome: 'unverified', why: "the website didn't load", ownerProof: false };
  if (!site.name && !site.phone) return { outcome: 'unverified', why: "the website doesn't show this name or phone number", ownerProof: false };
  const ownerProof = emailAtHost(s.email, host) || site.email;
  // A matching name alone isn't enough: a common trick is to list a real business's name and website with someone else's phone.
  if (!site.phone && !ownerProof) return { outcome: 'unverified', why: 'the website shows this name but not this phone number', ownerProof: false };
  const proof = [site.phone && 'phone number', site.name && 'name'].filter(Boolean).join(' and ');
  return { outcome: 'verified', why: `its website shows the same ${proof}`, ownerProof };
}
const emailAtHost = (email: string, host: string) => { const e = email.toLowerCase(); return e.endsWith('@' + host) || e.endsWith('.' + host); };

/** Importer pass, once a day: give unverified listings another look, so adding a website later gets them confirmed with nobody involved. */
export async function recheckUnverified(db: D1Database, max = 25) {
  const day = new Date().toISOString().slice(0, 10);
  const last = await db.prepare(`SELECT value FROM import_state WHERE key = 'vet_recheck_day'`).first<{ value: string }>().catch(() => null);
  if (last?.value === day) return { read: 0, kept: 0, note: 'already re-checked today' };
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('vet_recheck_day', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(day).run();
  const { results } = await db.prepare(`SELECT id, name, city_slug, phone, website, owner_email, description, subtype, address FROM businesses
    WHERE source = 'unverified' AND status = 'active' AND website IS NOT NULL AND TRIM(website) != '' ORDER BY id DESC LIMIT ?`).bind(max).all<any>();
  let fixed = 0;
  for (const b of results) {
    const host = siteHost(b.website);
    if (!host || SHARED_HOST.test(host)) continue;
    const email = (b.owner_email ?? '').toLowerCase();
    const s: Submission = { name: b.name, citySlug: b.city_slug, phone: b.phone ?? '', website: b.website, email: email || 'nobody@invalid.invalid', description: b.description, subtype: b.subtype, address: b.address };
    const site = await checkWebsite(s);
    const ownerProof = !!email && (emailAtHost(email, host) || site.email);
    if (site.up && (site.phone || (site.name && ownerProof))) {
      await db.prepare(`UPDATE businesses SET source = 'owner', updated_at = datetime('now') WHERE id = ?`).bind(b.id).run();
      fixed++;
    }
  }
  return { read: results.length, kept: fixed, note: `unverified listings re-checked: ${results.length}; confirmed ${fixed}` };
}
