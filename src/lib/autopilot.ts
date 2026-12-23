// Nothing waits on a person. Ownership claims, reviews and "report a mistake" forms are each decided on the spot by the
// rules below, with the same proof a careful person would ask for, and anything a business has to fix goes to the business.
//
//   Claims       verified (inbox belongs to the business) -> owner with the Verified badge
//                confirmed against the public record       -> can manage the listing, no badge, can't replace contact details
//                nothing matches                           -> told exactly how to verify; nobody else is needed
//   Reviews      screened against the published review policy -> live at once, or sent back with the reason
//   Reports      fixed automatically when the fix is safe (home address, an auto-matched website or phone that's wrong),
//                otherwise handed to the owner in their editor with a sign-in link
import { checkWebsite, digits10, nameKey, siteHost, vetSubmission, SHARED_HOST } from './vet';
import { mailServer, FREE_MAIL } from './hgs';
import { loginLink } from './owner';
import { inSendingHours } from './sendhours';
import { ensureWhere } from './db';
import { ghl, grantAccess, grantOwnership, stopInviteReminders } from './util';

type E = Env;
const site = (e: E, p: string) => new URL(p, e.SITE_URL).toString();
const sq = (s: string) => nameKey(s).replace(/ /g, '');

export async function ensureAutopilot(db: D1Database) {
  await db.prepare(`ALTER TABLE businesses ADD COLUMN auto_block TEXT`).run().catch(() => {});
  await db.prepare(`ALTER TABLE claims ADD COLUMN auto TEXT`).run().catch(() => {});
  await db.prepare(`ALTER TABLE reviews ADD COLUMN auto TEXT`).run().catch(() => {});
  // The number on a business's county tax receipt, filled in by the county import. Private: it is only ever compared, never shown.
  await db.prepare(`ALTER TABLE businesses ADD COLUMN btr_receipt TEXT`).run().catch(() => {});
}

// ---------------------------------------------------------------- Claims

export interface ClaimBiz { id: number; name: string; slug: string; city_slug: string | null; website: string | null; phone: string | null; record_phone: string | null;
  contact_email: string | null; license_holder: string | null; claimed: number; owner_email: string | null; btr_account?: number | null; btr_receipt?: string | null }
export const CLAIM_COLS = 'id, name, slug, city_slug, website, phone, record_phone, contact_email, license_holder, claimed, owner_email, btr_account, btr_receipt';
const NO_MATCH = 'nothing given matches the public record';
export const WRONG_NUMBER = 'the receipt number given does not match the county record';

/**
 * Does the number a claimant typed match this listing's county business tax record? Accepts the account number, a receipt
 * number as printed ("262-256131"), or the part after the dash. Most Broward businesses come from county records with no
 * phone, website or owner name on file, so before this their owners had nothing they could be matched on.
 */
export function receiptMatches(given: string | null | undefined, b: { btr_account?: number | null; btr_receipt?: string | null }): boolean {
  const typed = String(given ?? '').replace(/\D/g, '');
  if (typed.length < 5 || !b.btr_account) return false;
  const receipts = String(b.btr_receipt ?? '').split(/\s+/).filter(Boolean);
  const known = new Set<string>([String(b.btr_account)]);
  for (const r of receipts) {
    const all = r.replace(/\D/g, ''), tail = (r.split('-').pop() ?? '').replace(/\D/g, '');
    if (all.length >= 6) known.add(all);
    if (tail.length >= 5) known.add(tail);
  }
  return known.has(typed);
}
export type ClaimVerdict = { outcome: 'verified' | 'manager' | 'unconfirmed'; why: string; words?: { subject?: string; details?: string } };

/** Decide a claim. Never grants anything itself. */
const NAME_FILLER = new Set(['the', 'and', 'for', 'inc', 'llc', 'corp', 'ltd', 'company', 'services', 'service', 'group', 'florida', 'broward', 'south', 'north', 'miami', 'lauderdale', 'usa']);
/**
 * Does the email address carry most of the business name? "info@top-car.miami" for Top Car Performance, or
 * "kissesgrooming@gmail.com" for Kisses Dog Grooming. At a domain of its own, two of the name's own words in the domain are
 * enough. In a free mailbox anyone can open (Gmail and the like) the part before the @ has to hold more of the name.
 * Either way the words found must be at least half of the name's own words. This only ever gives manage-only access.
 */
export function emailCarriesName(email: string, name: string): boolean {
  const [local = '', domain = ''] = email.toLowerCase().split('@');
  const words = [...new Set(nameKey(name).split(' ').filter((w) => w.length >= 3 && !NAME_FILLER.has(w)))];
  if (words.length < 2) return false;
  const free = FREE_MAIL.test(email.toLowerCase());
  const hay = sq(free ? local : domain.split('.').slice(-2)[0] ?? '');
  const hits = words.filter((w) => hay.includes(w));
  const letters = hits.reduce((n, w) => n + w.length, 0);
  return hits.length >= 2 && hits.length * 2 >= words.length && letters >= (free ? 10 : 6);
}

export async function decideClaim(e: E, b: ClaimBiz, c: { name: string; email: string; phone: string; receipt?: string | null }): Promise<ClaimVerdict> {
  const email = c.email.toLowerCase();
  const host = siteHost(b.website);
  if (b.contact_email && b.contact_email.toLowerCase() === email) return { outcome: 'verified', why: 'the email is the one on the business website' };
  if (host && !SHARED_HOST.test(host) && email.endsWith('@' + host)) return { outcome: 'verified', why: "the email is at the business website's own domain" };
  // Someone else already runs this listing: only proof that the inbox is the business's can replace them.
  if (b.owner_email && b.owner_email.toLowerCase() !== email) return { outcome: 'unconfirmed', why: 'another person already manages this listing' };
  if ((await mailServer(email).catch(() => 'unknown')) === 'none') return { outcome: 'unconfirmed', why: "that email address can't receive mail" };
  // One person claiming many unrelated businesses is not an owner.
  const { results: mine } = await e.DB.prepare(`SELECT DISTINCT b.name FROM claims c JOIN businesses b ON b.id = c.business_id WHERE lower(c.email) = ? AND c.created_at >= datetime('now', '-7 days')`)
    .bind(email).all<{ name: string }>();
  if (new Set(mine.map((m: { name: string }) => nameKey(m.name)).filter((k: string) => k !== nameKey(b.name))).size >= 3) return { outcome: 'unconfirmed', why: 'too many different businesses claimed from one email this week' };
  // The number on the county business tax receipt: the business holds that paper, and the number isn't shown on the listing.
  // Guessing is capped: after a handful of tries on one listing in a day, the number stops being looked at.
  const typedNumber = String(c.receipt ?? '').replace(/\D/g, '').length >= 5;
  if (typedNumber && b.btr_account) {
    const tries = await e.DB.prepare(`SELECT COUNT(*) AS n FROM claims WHERE business_id = ? AND created_at >= datetime('now', '-1 day')`).bind(b.id).first<{ n: number }>().catch(() => null);
    if ((tries?.n ?? 0) < 8 && receiptMatches(c.receipt, b)) return { outcome: 'manager', why: 'the county business tax receipt number matches the record' };
  }
  // The business's own website, read right now: the claimant's email printed on it is proof of the inbox.
  let onSite = { up: false, name: false, phone: false, email: false };
  if (b.website && host && !SHARED_HOST.test(host)) {
    try { onSite = await checkWebsite({ name: b.name, citySlug: b.city_slug ?? '', phone: c.phone, website: b.website, email }); } catch { /* site down: fall through */ }
  }
  if (onSite.up && onSite.email) return { outcome: 'verified', why: "the email is printed on the business's website" };
  // Not proof of the inbox, but the details line up with what the public record already says.
  const phone = digits10(c.phone);
  if (phone && [b.phone, b.record_phone].some((p) => digits10(p) === phone)) return { outcome: 'manager', why: 'the phone number matches the one on record' };
  if (onSite.up && onSite.phone) return { outcome: 'manager', why: "the phone number is on the business's website" };
  const holder = new Set(nameKey(b.license_holder ?? '').split(' ').filter((w) => w.length >= 3));
  const person = nameKey(c.name).split(' ').filter((w) => w.length >= 3);
  const shared = person.filter((w) => holder.has(w));
  if (shared.length >= 2 || (person.length >= 2 && holder.has(person[person.length - 1]) && person[person.length - 1].length >= 4)) return { outcome: 'manager', why: 'the name matches the owner on the public record' };
  const biz = sq(b.name);
  if (biz.length >= 6 && (sq(email.split('@')[0]).includes(biz) || sq(email.split('@')[1].split('.')[0]).includes(biz))) return { outcome: 'manager', why: 'the email address carries the business name' };
  if (emailCarriesName(email, b.name)) return { outcome: 'manager', why: 'the email address carries most of the business name' };
  return { outcome: 'unconfirmed', why: typedNumber && b.btr_account ? WRONG_NUMBER : NO_MATCH };
}

/** Carry out a verdict: grant, email the link, close the claim and any other open claim on the same listing. */
export async function applyClaim(e: E, claimId: number, b: ClaimBiz, c: { name: string; email: string }, v: ClaimVerdict) {
  await ensureAutopilot(e.DB);
  if (v.outcome === 'verified') await grantOwnership(e, b.id, c.email.toLowerCase(), c.name);
  else if (v.outcome === 'manager') { await grantAccess(e, b.id, c.email.toLowerCase(), c.name, v.words); await stopInviteReminders(e, b.id); }
  await e.DB.prepare(`UPDATE claims SET status = ?, auto = ? WHERE id = ?`).bind(v.outcome === 'unconfirmed' ? 'rejected' : 'approved', `${v.outcome}: ${v.why}`, claimId).run();
  if (v.outcome !== 'unconfirmed') await e.DB.prepare(`UPDATE claims SET status = 'rejected', auto = COALESCE(auto, 'closed: another claim on this listing was accepted') WHERE business_id = ? AND status = 'pending' AND id != ?`).bind(b.id, claimId).run();
}

// ---------------------------------------------------------------- Reviews

export const SPAM = /\b(viagra|cialis|porn|xxx|escorts?|onlyfans|backlinks?|online casino|sports ?betting|forex signals?|crypto (signals?|recovery)|telegram|whatsapp me|promo code|discount code|coupon code|click here|visit (my|our) (site|website|page))\b/i;
// A real link (not just naming a site like "found them on yelp.com").
export const LINK = /(https?:\/\/|www\.|\b[a-z0-9-]{3,}\.(com|net|org|biz|info|ru|cn|xyz|top)\/\S)/i;
export const EMAIL_IN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE_IN = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/;
export const THREAT = /\b(i('| a)?m going to|i('| wi)?ll|gonna|should|deserves? to|hope (you|they|he|she)) (kill|shoot|stab|rape|bomb)\b|\b(kill yourself|kys|burn (it|this place|the place) down)\b/i;
// Slurs only: a short list, matched as whole words. Rough language about bad service is allowed.
export const HATE = /\b(n[i1]gg(er|a)s?|f[a@]gg?(ot)?s?|sp[i1]cs?|k[i1]kes?|ch[i1]nks?|wetbacks?|tr[a@]nn(y|ies)|retards?)\b/i;

/** Why a review can't be posted as written, in words the reviewer can act on. Null means it passes. Matches the published review policy. */
export function screenReview(r: { body: string; name: string; email: string }, b: { website: string | null; contact_email: string | null; owner_email: string | null }): string | null {
  const text = `${r.name}\n${r.body}`;
  if (LINK.test(text) || EMAIL_IN.test(r.body)) return 'it includes a web link or email address, which reads as an ad. Please remove it';
  if (PHONE_IN.test(r.body)) return "it includes a phone number, which could be someone's private information. Please remove it";
  if (SPAM.test(text)) return 'it reads like an ad or spam';
  if (THREAT.test(r.body)) return 'it contains a threat. Describe what happened instead';
  if (HATE.test(text)) return 'it contains a slur';
  const letters = r.body.replace(/[^\p{L}]/gu, '');
  if (letters.length < 20 || /(.)\1{7,}/.test(r.body)) return "it doesn't describe a visit. Tell readers what happened";
  if (letters.replace(/[\p{Script=Latin}]/gu, '').length > letters.length / 2) return "it isn't written in a language we can check";
  const em = r.email.toLowerCase(), host = siteHost(b.website);
  if ([b.contact_email, b.owner_email].some((x) => x && x.toLowerCase() === em) || (host && !SHARED_HOST.test(host) && em.endsWith('@' + host))) {
    return "that email belongs to the business itself, and owners and staff can't review their own business";
  }
  return null;
}

/** Signs that a review should wait for the reviewer to confirm their email before it shows (the same for every rating). */
export async function reviewNeedsConfirm(e: E, email: string): Promise<string | null> {
  const ms = await mailServer(email).catch(() => 'unknown');
  if (ms !== 'ok') return ms === 'none' ? "the email address can't receive mail" : "the email address couldn't be checked";
  const day = await e.DB.prepare(`SELECT COUNT(*) AS n FROM reviews WHERE email = ? AND created_at >= datetime('now', '-1 day')`).bind(email).first<{ n: number }>();
  if ((day?.n ?? 0) >= 1) return 'more than one review from this email today';
  const hour = await e.DB.prepare(`SELECT COUNT(*) AS n FROM reviews WHERE created_at >= datetime('now', '-1 hour')`).first<{ n: number }>();
  if ((hour?.n ?? 0) >= 8) return 'unusually many reviews this hour';
  return null;
}

/** Make a review live and tell the owner (or note it for an unclaimed listing), exactly as the admin Publish button did. */
export async function publishReview(e: E, id: number, why: string) {
  await ensureAutopilot(e.DB);
  const r = await e.DB.prepare(`UPDATE reviews SET status = 'approved', auto = ? WHERE id = ? AND status != 'approved' RETURNING business_id, rating`).bind(why, id).first<{ business_id: number; rating: number }>();
  if (!r) return false;
  const b = await e.DB.prepare(`SELECT name, slug, owner_email, owner_token FROM businesses WHERE id = ?`).bind(r.business_id).first<{ name: string; slug: string; owner_email: string | null; owner_token: string | null }>();
  if (b?.owner_email) await ghl(e, 'new_review_for_owner', { email: b.owner_email, business_name: b.name, rating: r.rating, owner_url: b.owner_token ? site(e, `/owner/${b.owner_token}`) : null, tags: ['spotlight-owner'] });
  await e.DB.prepare(`UPDATE businesses SET updated_at = datetime('now') WHERE id = ?`).bind(r.business_id).run();
  return true;
}

// ---------------------------------------------------------------- Reports ("report a mistake")

export const REPORT_KINDS = ['phone', 'website', 'home', 'closed', 'other'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export interface ReportBiz { id: number; slug: string; name: string; category: string; claimed: number; owner_email: string | null; owner_token: string | null; website: string | null;
  website_source: string | null; phone: string | null; contact_email: string | null; osm_id: string | null; source: string; facebook: string | null; instagram: string | null }
export const REPORT_COLS = 'id, slug, name, category, claimed, owner_email, owner_token, website, website_source, phone, contact_email, osm_id, source, facebook, instagram';
/** Categories where hiding the address would hurt a real storefront, so a stranger's request isn't applied. */
const STOREFRONT = new Set(['restaurants', 'hotels', 'retail', 'fitness', 'education', 'health']);

/** When the form's free text says what kind of report it is ("wrong number"), use that. */
export function guessKind(details: string): ReportKind {
  const t = details.toLowerCase();
  if (/\b(home|house|residence|residential|apartment|private) (address|residence)|my (home|house)|i live (here|there)|lives? (here|there)\b/.test(t)) return 'home';
  if (/\b(wrong|not (the|our|my|their)|incorrect|different|someone else'?s?|isn'?t (the|our|my)) (web ?site|site|url|link)|web ?site (is|isn'?t|is not|belongs|goes)\b/.test(t)) return 'website';
  if (/\b(wrong|incorrect|old|disconnected|not (the|our|my|their)|my (personal|cell|private)|personal|private) (phone|number|cell)|phone (number )?(is|isn'?t) (wrong|incorrect|not|mine|my|out of date|disconnected)|stop calling|keep getting calls\b/.test(t)) return 'phone';
  if (/\b(closed|out of business|no longer (in business|open|exists?|here|at)|shut down|went out|moved (to|out|away)|relocated|sold the business|retired)\b/.test(t)) return 'closed';
  return 'other';
}

/** Hand a report to whoever runs the listing: it shows at the top of their editor, and they get a sign-in link. */
async function toOwner(e: E, b: ReportBiz, what: string): Promise<boolean> {
  if (!b.owner_email || !b.owner_token) return false;
  const url = await loginLink(e.DB, e.SITE_URL, b.owner_email.toLowerCase(), 7 * 24 * 60, b.owner_token);
  return ghl(e, 'owner_login', { email: b.owner_email.toLowerCase(), name: '', business_name: b.name, owner_url: url,
    subject: `Someone reported a possible mistake on ${b.name}'s listing`, note: SEVEN_DAY_NOTE,
    details: `A visitor to your Broward Spotlight listing reported a possible mistake (${what}). The report is at the top of your listing editor: sign in below to fix it or dismiss it.` });
}
const SEVEN_DAY_NOTE = 'The link works once and is good for 7 days. After that, sign in any time at browardspotlight.com/owner/login with this email address. No password needed.';

/**
 * One-time note telling verified owners they can now post updates (Charles said yes, Dec 18, 2026). It rides on the
 * owner sign-in email with its own subject and a line on top saying what's new. Each owner gets it once, during
 * sending hours, a few per run so they don't all leave in the same minute. Owners verified after the feature shipped
 * aren't sent it: they see "Post an update" in their dashboard from day one.
 */
export async function announceUpdates(e: E, perRun = 8): Promise<number> {
  if (!inSendingHours()) return 0;
  const db = e.DB;
  await db.prepare(`ALTER TABLE businesses ADD COLUMN updates_told_at TEXT`).run().catch(() => {});
  const { results } = await db.prepare(`SELECT id, name, lower(owner_email) AS email, owner_token FROM businesses
      WHERE claimed = 1 AND status = 'active' AND owner_email IS NOT NULL AND owner_token IS NOT NULL AND updates_told_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.business_id = businesses.id AND c.created_at >= '2026-12-18 03:30:00')
        AND created_at < '2026-12-18 03:30:00'
      ORDER BY id LIMIT ?`).bind(perRun * 3).all<{ id: number; name: string; email: string; owner_token: string }>()
    .catch(() => ({ results: [] as { id: number; name: string; email: string; owner_token: string }[] }));
  let sent = 0;
  const done = new Set<string>();
  for (const b of results) {
    if (sent >= perRun) break;
    if (done.has(b.email)) continue;
    done.add(b.email);
    // Someone with several listings hears about it once.
    const told = await db.prepare(`SELECT 1 FROM businesses WHERE lower(owner_email) = ? AND updates_told_at IS NOT NULL LIMIT 1`).bind(b.email).first();
    if (!told) {
      const url = await loginLink(db, e.SITE_URL, b.email, 7 * 24 * 60, b.owner_token);
      const ok = await ghl(e, 'owner_login', { email: b.email, name: '', business_name: b.name, owner_url: url,
        subject: `New: post updates about ${b.name} on Broward Spotlight`, note: SEVEN_DAY_NOTE,
        details: `New on Broward Spotlight: you can now post updates about ${b.name}, such as a new service, an event, a seasonal offer or advice from your trade. Each update gets its own page under your listing that search engines can find, and we share it on our Facebook and Instagram. It's free for verified owners, once a month. Sign in below, then choose "Post an update".` });
      if (!ok) continue;
      sent++;
    }
    await db.prepare(`UPDATE businesses SET updates_told_at = datetime('now') WHERE lower(owner_email) = ? AND claimed = 1`).bind(b.email).run();
  }
  return sent;
}

/**
 * Decide and carry out a report. Returns what happened and how the report is filed:
 *   done   handled, nothing more to do      owner  waiting on the business, shown in its editor
 */
export async function handleReport(e: E, b: ReportBiz, r: { kind: ReportKind; details: string; email: string }): Promise<{ status: 'done' | 'owner'; outcome: string; sent: string }> {
  await ensureAutopilot(e.DB);
  const db = e.DB;
  const em = r.email.toLowerCase();
  const isOwner = !!b.owner_email && b.owner_email.toLowerCase() === em;
  const managed = !!b.owner_email && !!b.owner_token;
  const label: Record<ReportKind, string> = { phone: 'the phone number', website: 'the website', home: 'the street address', closed: 'whether the business is open', other: 'a detail on the page' };
  const block = (field: string) => db.prepare(`UPDATE businesses SET auto_block = TRIM(COALESCE(auto_block, '') || ' ' || ?1) WHERE id = ?2 AND COALESCE(auto_block, '') NOT LIKE '%' || ?1 || '%'`).bind(field, b.id);

  if (r.kind === 'home') {
    // A home address comes down right away: privacy first, and the owner can put it back.
    if (isOwner || (!managed && !STOREFRONT.has(b.category))) {
      await ensureWhere(db);
      await db.prepare(`UPDATE businesses SET street_choice = 'hide', service_area = COALESCE(service_area, ?), updated_at = datetime('now') WHERE id = ?`).bind(isOwner ? 'county' : 'city', b.id).run();
      return { status: 'done', outcome: 'street address hidden automatically', sent: 'hidden' };
    }
  }
  if (r.kind === 'website' && !b.claimed && !managed && b.website && (b.website_source === 'auto' || b.website_source === 'osm')) {
    // The website was matched by our own lookup, not given by the business, so a report that it's wrong takes it down.
    // Details read from that site go with it, and the lookup won't put it back.
    const host = siteHost(b.website);
    const fromSite = b.website_source === 'auto' && !b.osm_id;
    await db.batch([
      db.prepare(`UPDATE businesses SET website = NULL, website_source = 'reported', updated_at = datetime('now'),
        contact_email = CASE WHEN ?2 != '' AND lower(COALESCE(contact_email, '')) LIKE '%@' || ?2 THEN NULL ELSE contact_email END,
        phone = CASE WHEN ?3 = 1 AND source = 'county' THEN NULL ELSE phone END,
        facebook = CASE WHEN ?3 = 1 THEN NULL ELSE facebook END, instagram = CASE WHEN ?3 = 1 THEN NULL ELSE instagram END WHERE id = ?1`).bind(b.id, host, fromSite ? 1 : 0),
      block('website'),
    ]);
    return { status: 'done', outcome: `removed the automatically matched website (${host})${fromSite ? ' and the contact details read from it' : ''}`, sent: 'fixed' };
  }
  if (r.kind === 'phone' && !b.claimed && !managed && b.phone && (b.osm_id || b.website_source === 'auto') && b.source === 'county') {
    // Same idea: a phone number we matched in automatically comes off when someone says it's wrong (often a private number).
    await db.batch([db.prepare(`UPDATE businesses SET phone = NULL, updated_at = datetime('now') WHERE id = ?`).bind(b.id), block('phone')]);
    return { status: 'done', outcome: 'removed the automatically matched phone number', sent: 'fixed' };
  }
  // Everything else is the business's call. If someone runs the listing, it goes to them.
  if (managed && !isOwner && (await toOwner(e, b, label[r.kind]))) return { status: 'owner', outcome: 'sent to the owner to fix in their editor', sent: 'to-owner' };
  if (r.kind === 'home') return { status: 'done', outcome: 'not applied: a storefront keeps its public address until its owner changes it', sent: 'kept' };
  return { status: 'done', outcome: b.contact_email ? 'kept for the owner: the listing follows the public record until the business claims it and changes it' : 'no owner on file: the listing follows the public record', sent: 'kept' };
}

// ---------------------------------------------------------------- Sweep (anything left in a queue, e.g. from before this existed)

export async function sweepQueues(e: E) {
  await ensureAutopilot(e.DB);
  const db = e.DB;
  let claims = 0, reviews = 0, reports = 0;
  // One time only: the single claim that was sent minutes before the automatic check went live (Dec 12, 2026) and was
  // closed by the first pass without the person hearing back. Reopen it so the rule below answers it.
  if (!(await db.prepare(`SELECT 1 FROM import_state WHERE key = 'autopilot_legacy_claims'`).first())) {
    await db.prepare(`UPDATE claims SET status = 'pending', auto = NULL WHERE status = 'rejected' AND auto = ?1 AND created_at < '2026-12-12 16:24:00' AND created_at > '2026-12-12 14:00:00'`).bind(`unconfirmed: ${NO_MATCH}`).run();
    await db.prepare(`INSERT INTO import_state (key, value) VALUES ('autopilot_legacy_claims', datetime('now')) ON CONFLICT(key) DO NOTHING`).run();
  }
  // One time (Dec 23, 2026): claims turned away in the last 14 days are looked at again under the rule added that day (an
  // email address that carries most of the business name). Only for listings nobody has got into since, newest claim per
  // listing. Anyone it now confirms gets the usual sign-in link with a line saying their claim was looked at again. A claim
  // it still can't confirm is left exactly as it was. Waits for daytime, so the email doesn't land at night.
  if (inSendingHours() && !(await db.prepare(`SELECT 1 FROM import_state WHERE key = 'claims_rejudged_1'`).first())) {
    const { results: old } = await db.prepare(`SELECT c.id, c.business_id, c.name, c.email, c.phone FROM claims c JOIN businesses b ON b.id = c.business_id
      WHERE c.status = 'rejected' AND c.auto = ?1 AND c.created_at >= datetime('now', '-14 days') AND b.claimed = 0 AND COALESCE(b.owner_email, '') = '' AND b.status = 'active'
      ORDER BY c.id DESC LIMIT 20`).bind(`unconfirmed: ${NO_MATCH}`).all<{ id: number; business_id: number; name: string; email: string; phone: string }>();
    const seen = new Set<number>();
    for (const c of old) {
      if (seen.has(c.business_id)) continue;
      seen.add(c.business_id);
      const b = await db.prepare(`SELECT ${CLAIM_COLS} FROM businesses WHERE id = ?`).bind(c.business_id).first<ClaimBiz>();
      if (!b || b.claimed || b.owner_email) continue;
      const v = await decideClaim(e, b, c).catch(() => null);
      if (!v || v.outcome === 'unconfirmed') continue;
      await applyClaim(e, c.id, b, c, { ...v, words: { subject: `Your claim for ${b.name} on Broward Spotlight is confirmed`,
        details: `We looked again at your claim for ${b.name} and could confirm it from your email address, so there is nothing more you need to send us.` } });
      claims++;
    }
    await db.prepare(`INSERT INTO import_state (key, value) VALUES ('claims_rejudged_1', datetime('now')) ON CONFLICT(key) DO NOTHING`).run();
  }
  const { results: C } = await db.prepare(`SELECT c.id, c.business_id, c.name, c.email, c.phone FROM claims c WHERE c.status = 'pending' ORDER BY c.id LIMIT 20`).all<{ id: number; business_id: number; name: string; email: string; phone: string }>();
  for (const c of C) {
    const b = await db.prepare(`SELECT ${CLAIM_COLS} FROM businesses WHERE id = ?`).bind(c.business_id).first<ClaimBiz>();
    if (!b || b.claimed) { await db.prepare(`UPDATE claims SET status = 'rejected', auto = 'closed: the listing already has a verified owner' WHERE id = ?`).bind(c.id).run(); claims++; continue; }
    let v = await decideClaim(e, b, c);
    // A claim only reaches this pass when the on-the-spot check never answered the person (it was sent before that check
    // existed, or the check broke). They aren't on the page to read how to verify, so a clean claim that simply couldn't be
    // matched gets manage-only access: no badge, and the phone and website already on the listing stay locked.
    if (v.outcome === 'unconfirmed' && (v.why === NO_MATCH || v.why === WRONG_NUMBER)) v = { outcome: 'manager', why: 'waited without an answer, so given manage-only access (no badge, contact details locked)' };
    await applyClaim(e, c.id, b, c, v); claims++;
  }
  // Reviews held for an email confirmation that never came are dropped after two weeks; confirmed ones go live.
  const { results: R } = await db.prepare(`SELECT r.id, r.name, r.email, r.body, r.email_verified, r.created_at, b.website, b.contact_email, b.owner_email FROM reviews r JOIN businesses b ON b.id = r.business_id
    WHERE r.status = 'pending' ORDER BY r.id LIMIT 30`).all<{ id: number; name: string; email: string; body: string; email_verified: number; created_at: string; website: string | null; contact_email: string | null; owner_email: string | null }>();
  for (const r of R) {
    const bad = screenReview(r, r);
    if (bad) { await db.prepare(`UPDATE reviews SET status = 'rejected', auto = ? WHERE id = ?`).bind(`not posted: ${bad}`, r.id).run(); reviews++; }
    else if (r.email_verified) { await publishReview(e, r.id, 'posted: passed the policy check, email confirmed'); reviews++; }
    else if (r.created_at < new Date(Date.now() - 14 * 864e5).toISOString().replace('T', ' ').slice(0, 19)) { await db.prepare(`UPDATE reviews SET status = 'rejected', auto = 'dropped: the email was never confirmed' WHERE id = ?`).bind(r.id).run(); reviews++; }
  }
  const { results: L } = await db.prepare(`SELECT id, email, payload FROM leads WHERE kind = 'correction' AND status = 'new' ORDER BY id LIMIT 20`).all<{ id: number; email: string; payload: string }>();
  for (const l of L) {
    let p: { slug?: string; details?: string; kind?: ReportKind } = {};
    try { p = JSON.parse(l.payload ?? '{}'); } catch { /* unreadable */ }
    const b = p.slug ? await db.prepare(`SELECT ${REPORT_COLS} FROM businesses WHERE slug = ?`).bind(p.slug).first<ReportBiz>() : null;
    const res = b ? await handleReport(e, b, { kind: p.kind ?? guessKind(p.details ?? ''), details: p.details ?? '', email: l.email ?? '' }) : { status: 'done' as const, outcome: 'the listing no longer exists' };
    await db.prepare(`UPDATE leads SET status = ?, payload = json_set(payload, '$.outcome', ?) WHERE id = ?`).bind(res.status, res.outcome, l.id).run(); reports++;
  }
  // "Add your business" forms that were held because the automatic check couldn't run at the time (or during a burst):
  // run the same check again. Past the daily burst limit they simply wait for the next pass.
  let adds = 0;
  const { results: P } = await db.prepare(`SELECT id, slug, name, city_slug, phone, website, description, subtype, address, owner_email FROM businesses WHERE status = 'pending' ORDER BY id LIMIT 10`)
    .all<{ id: number; slug: string; name: string; city_slug: string | null; phone: string | null; website: string | null; description: string | null; subtype: string | null; address: string | null; owner_email: string | null }>();
  for (const p of P) {
    const lead = await db.prepare(`SELECT id, email, name FROM leads WHERE kind = 'add-business' AND json_extract(payload, '$.slug') = ? ORDER BY id DESC LIMIT 1`).bind(p.slug).first<{ id: number; email: string | null; name: string | null }>();
    const email = (lead?.email ?? p.owner_email ?? '').toLowerCase();
    let v: Awaited<ReturnType<typeof vetSubmission>> | null = null;
    try { v = await vetSubmission(db, { name: p.name, citySlug: p.city_slug ?? '', phone: p.phone ?? '', website: p.website, email, description: p.description, subtype: p.subtype, address: p.address }, p.id); } catch { /* try again next pass */ }
    if (!v) continue;
    if (v.outcome === 'unverified' && ((await db.prepare(`SELECT COUNT(*) AS n FROM businesses WHERE source = 'unverified' AND created_at >= datetime('now', '-1 day')`).first<{ n: number }>())?.n ?? 0) >= 15) continue;
    let outcome = '';
    if (v.outcome === 'reject' || v.outcome === 'duplicate') {
      await db.prepare(`UPDATE businesses SET status = 'hidden', updated_at = datetime('now') WHERE id = ?`).bind(p.id).run();
      outcome = v.outcome === 'reject' ? 'rejected' : 'already listed';
    } else {
      await db.prepare(`UPDATE businesses SET status = 'active', source = ?, owner_email = NULL, updated_at = datetime('now') WHERE id = ?`).bind(v.outcome === 'unverified' ? 'unverified' : 'owner', p.id).run();
      if (p.owner_email) { if (v.outcome === 'verified' && v.ownerProof) await grantOwnership(e, p.id, p.owner_email, lead?.name ?? undefined); else await grantAccess(e, p.id, p.owner_email, lead?.name ?? undefined); }
      outcome = v.outcome === 'verified' ? 'live' : 'live, not yet confirmed';
    }
    if (lead) await db.prepare(`UPDATE leads SET status = 'done', payload = json_set(payload, '$.outcome', ?, '$.why', ?) WHERE id = ?`).bind(outcome, v.why, lead.id).run();
    adds++;
  }
  return { read: C.length + R.length + L.length + P.length, kept: claims + reviews + reports + adds, note: `handled automatically: ${claims} claims, ${reviews} reviews, ${reports} reports, ${adds} added businesses` };
}
