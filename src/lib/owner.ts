// Owner sign-in: a one-time link by email starts a session kept in an HttpOnly cookie.
// The /owner/<token> address only says WHICH listing; it never opens the owner page by itself.
// Opening or changing anything needs a signed-in session for that listing's owner email, so a leaked or
// forwarded link is useless without access to the owner's inbox.
import type { AstroCookies } from 'astro';

export const SESSION_COOKIE = 'bs_owner';
export const SESSION_DAYS = 60;
export const LOGIN_MINUTES = 30;

/** The signed-in owner's email, or null. */
export async function ownerEmail(db: D1Database, cookies: AstroCookies): Promise<string | null> {
  const id = cookies.get(SESSION_COOKIE)?.value;
  if (!id || !/^[a-f0-9]{40,80}$/.test(id)) return null;
  const row = await db.prepare(`SELECT email FROM owner_sessions WHERE id = ? AND expires_at > datetime('now')`).bind(id).first<{ email: string }>().catch(() => null);
  return row?.email ?? null;
}

/** Claimed listings this email manages. */
export async function ownedListings(db: D1Database, email: string) {
  const { results } = await db.prepare(`SELECT id, slug, name, city, category, owner_token FROM businesses WHERE claimed = 1 AND lower(owner_email) = lower(?) AND status NOT IN ('hidden', 'merged') ORDER BY name`)
    .bind(email).all<{ id: number; slug: string; name: string; city: string | null; category: string; owner_token: string }>();
  return results;
}

/** A one-time sign-in link for an owner email. `to` (an owner token) sends them straight to that listing afterwards. */
export async function loginLink(db: D1Database, site: string, email: string, minutes = LOGIN_MINUTES, to?: string) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const t = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  await db.prepare(`INSERT INTO owner_logins (token, email, expires_at) VALUES (?, ?, datetime('now', '+${Math.round(minutes)} minutes'))`).bind(t, email.toLowerCase()).run();
  return `${site.replace(/\/$/, '')}/owner/signin?t=${t}${to ? `&to=${to}` : ''}`;
}

/** The listing behind an owner token, and whether the signed-in person is its owner. */
export async function ownerAccess<T = { id: number; owner_email: string | null }>(db: D1Database, cookies: AstroCookies, ownerToken: string, cols = 'id, owner_email') {
  if (!ownerToken || !/^[a-f0-9]{20,100}$/.test(ownerToken)) return { b: null as T | null, ok: false, email: null as string | null };
  const b = await db.prepare(`SELECT ${cols} FROM businesses WHERE owner_token = ?`).bind(ownerToken).first<T & { owner_email: string | null }>();
  if (!b) return { b: null, ok: false, email: null };
  const email = await ownerEmail(db, cookies);
  return { b: b as T, ok: !!email && !!b.owner_email && email.toLowerCase() === b.owner_email.toLowerCase(), email };
}

/** "j•••@example.com": enough for the owner to recognise their inbox, not enough to leak it. */
export const maskEmail = (e: string) => e.replace(/^(.)[^@]*(@.*)$/, '$1•••$2');
