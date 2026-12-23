import { cleanEmail } from './hgs';
export function env(locals: App.Locals): Env {
  return locals.runtime.env;
}

export function token(bytes = 24): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T12:00:00Z' : iso.replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
}

export function str(v: FormDataEntryValue | null, max = 2000): string {
  return (typeof v === 'string' ? v : '').trim().slice(0, max);
}

export function isEmail(s: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
}

export function normUrl(s: string): string | null {
  if (!s) return null;
  const v = /^https?:\/\//i.test(s) ? s : 'https://' + s;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function telHref(phone: string) {
  const d = phone.replace(/\D/g, '');
  return 'tel:+' + (d.length === 10 ? '1' + d : d);
}

export function fmtPhone(p: string | null | undefined) {
  const d = (p ?? '').replace(/\D/g, '');
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 11 && d[0] === '1') return `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  return p ?? '';
}

/** Send an event to the HighLevel inbound webhook. Never throws; the site works without it. */
/** Every event carries the same set of fields (blank when not relevant), so HighLevel can map them once from any sample. */
export const GHL_FIELDS = ['email', 'name', 'phone', 'business_name', 'city', 'category', 'website', 'claim_url', 'listing_url', 'verify_url',
  'owner_url', 'business_url', 'rating', 'interest', 'target', 'details', 'is_owner'] as const;
const ghlShape = (data: Record<string, unknown>) => {
  const out: Record<string, unknown> = Object.fromEntries(GHL_FIELDS.map((k) => [k, '']));
  for (const [k, v] of Object.entries(data)) out[k] = v ?? '';
  if (!Array.isArray(out.tags)) out.tags = [];
  return out;
};

export async function ghl(e: Env, event: string, data: Record<string, unknown>) {
  if (!e.GHL_WEBHOOK_URL) return false;
  // The owner sign-in email takes its subject line and the sentence about how long the link lasts from these fields,
  // so the same HighLevel email can carry a sign-in link, a mistake report or an announcement.
  if (event === 'owner_login') data = { subject: 'Your Broward Spotlight sign-in link', details: '',
    note: "The link works once and expires in 30 minutes. You'll stay signed in on this device for 60 days.", ...data };
  try {
    const res = await fetch(e.GHL_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event, source: 'browardspotlight.com', sent_at: new Date().toISOString(), ...ghlShape(data) }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Simple per-IP throttle using the leads table timestamps is overkill; use a honeypot + min fill time instead. */
export function looksLikeBot(form: FormData): boolean {
  if (str(form.get('website_hp'))) return true;
  const t = Number(str(form.get('t')));
  if (t && Date.now() - t < 2500) return true;
  return false;
}

export function mapsUrl(name: string, address?: string | null, city?: string | null) {
  const q = [name, address, city, 'FL'].filter(Boolean).join(', ');
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
}

/** When someone claims a listing, tell HighLevel so the invitation reminders stop for the address we invited. */
export async function stopInviteReminders(e: Env, businessId: number) {
  const b = await e.DB.prepare(`SELECT name, slug, contact_email, invited_at FROM businesses WHERE id = ?`).bind(businessId)
    .first<{ name: string; slug: string; contact_email: string | null; invited_at: string | null }>();
  if (!b?.contact_email || !b.invited_at) return false;
  // Same cleaned address the invitation went to, so HighLevel finds the right contact.
  return ghl(e, 'listing_claimed', { email: cleanEmail(b.contact_email) ?? b.contact_email, business_name: b.name, business_url: new URL(`/business/${b.slug}`, e.SITE_URL).toString(), tags: ['spotlight-owner'] });
}

/** Makes someone the verified owner and emails them their private owner link through HighLevel. */
export async function grantOwnership(e: Env, businessId: number, email: string, name?: string, notify = true) {
  const t = token(24);
  const b = await e.DB.prepare(`UPDATE businesses SET claimed = 1, owner_token = ?, owner_email = ?, updated_at = datetime('now') WHERE id = ? RETURNING name, slug, contact_email`)
    .bind(t, email, businessId).first<{ name: string; slug: string; contact_email: string | null }>();
  if (!b) return null;
  // New owners find "Post an update" in their editor from day one. The one-time announcement about it was for owners from
  // before it existed, so a new owner is marked as already told and doesn't get a second email minutes after the first.
  await e.DB.prepare(`UPDATE businesses SET updates_told_at = datetime('now') WHERE id = ? AND updates_told_at IS NULL`).bind(businessId).run().catch(() => {});
  const site = (p: string) => new URL(p, e.SITE_URL).toString();
  // The emailed link signs them in once (good for 7 days). After that they use Owner sign in, which emails a fresh link.
  const lt = token(32);
  await e.DB.prepare(`INSERT INTO owner_logins (token, email, expires_at) VALUES (?, ?, datetime('now', '+7 days'))`).bind(lt, email.toLowerCase()).run();
  if (notify) await ghl(e, 'owner_link', { email, name: name ?? '', business_name: b.name, owner_url: site(`/owner/signin?t=${lt}&to=${t}`), business_url: site(`/business/${b.slug}`), badge_img: site('/badge-verified.png'), badge_page: site(`/owner/${t}#badge`), tags: ['spotlight-owner'] });
  if (b.contact_email && b.contact_email.toLowerCase() !== email.toLowerCase()) await stopInviteReminders(e, businessId);
  return t;
}

/**
 * Lets the person who added a listing manage it, without calling them the verified owner: no badge, and the real owner can still claim it.
 * Emails a one-time sign-in link (good for 7 days) through the same "sign-in link" email owners already get.
 */
export async function grantAccess(e: Env, businessId: number, email: string, name?: string, words?: { subject?: string; details?: string; note?: string }) {
  const t = token(24);
  const b = await e.DB.prepare(`UPDATE businesses SET owner_token = ?, owner_email = ?, updated_at = datetime('now') WHERE id = ? RETURNING name`)
    .bind(t, email.toLowerCase(), businessId).first<{ name: string }>();
  if (!b) return null;
  const lt = token(32);
  await e.DB.prepare(`INSERT INTO owner_logins (token, email, expires_at) VALUES (?, ?, datetime('now', '+7 days'))`).bind(lt, email.toLowerCase()).run();
  // The link made here lasts 7 days, so the email says so (the sign-in email's own default sentence is about its 30-minute links).
  await ghl(e, 'owner_login', { email, name: name ?? '', business_name: b.name, owner_url: new URL(`/owner/signin?t=${lt}&to=${t}`, e.SITE_URL).toString(),
    note: 'The link works once and is good for 7 days. After that, sign in any time at browardspotlight.com/owner/login with this email address. No password needed.', ...(words ?? {}) });
  return t;
}

// Owner-given "in business since" date. Overrides the county tax start date on the listing; the county record is still shown beside it.
export async function ensureOwnerSince(db: D1Database) {
  await db.prepare(`ALTER TABLE businesses ADD COLUMN owner_since TEXT`).run().catch(() => {});
}
export function ownerSinceValue(raw: unknown): string | null {
  const v = String(raw ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(v + 'T12:00:00Z');
  if (isNaN(d.getTime()) || d.getUTCFullYear() < 1850 || d > new Date()) return null;
  return v;
}
