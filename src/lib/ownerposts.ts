/**
 * Owner updates: short posts a verified owner writes about their own business (news, offers, events, advice from their trade).
 * Each one gets its own page under the listing, shows on the listing, and is shared on Broward Spotlight's Facebook and Instagram.
 * Nothing waits on a person: a post is checked automatically the moment it is submitted, and either goes live or the owner is
 * told exactly what to change. Posts carry no web links (the listing already links to the owner's site), which keeps them
 * from turning into ads and keeps the site clear of search engines' rules against selling links.
 */
import { slugify } from './shared';
import { LINK, EMAIL_IN, SPAM, THREAT, HATE } from './autopilot';

export interface OwnerPost { id: number; business_id: number; slug: string; title: string; body: string; status: string; created_at: string }
export const TITLE_MIN = 10, TITLE_MAX = 90, BODY_MIN = 400, BODY_MAX = 6000;
/** Days between posts: verified owners once a month, Featured listings once a week. */
export const WAIT_DAYS = { free: 30, featured: 7 };

export async function ensurePosts(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS owner_posts (id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'live', created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_owner_posts_biz ON owner_posts(business_id, status, created_at DESC)`),
  ]);
}

/** Why a post can't go up as written, in words the owner can act on. Null when it is fine. */
export function screenPost(title: string, body: string): string | null {
  const text = `${title}\n${body}`;
  if (title.length < TITLE_MIN) return `the title is too short. Give it at least ${TITLE_MIN} characters`;
  if (title.length > TITLE_MAX) return `the title is too long. Keep it under ${TITLE_MAX} characters`;
  if (body.length < BODY_MIN) return `the post is too short to be useful to readers (${body.length} characters). Write at least ${BODY_MIN}, about three short paragraphs`;
  if (body.length > BODY_MAX) return `the post is too long. Keep it under ${BODY_MAX.toLocaleString()} characters`;
  if (LINK.test(text) || EMAIL_IN.test(text)) return 'it includes a web link or email address. Your listing already shows your website and contact details, so leave them out of the post';
  if (SPAM.test(text)) return 'it reads like an ad or spam';
  if (THREAT.test(text)) return 'it contains a threat';
  if (HATE.test(text)) return 'it contains a slur';
  const letters = body.replace(/[^\p{L}]/gu, '');
  if (/(.)\1{7,}/.test(body) || new Set(body.toLowerCase().split(/\s+/)).size < 40) return "it repeats itself too much to read as a real update";
  if (letters.replace(/[\p{Lu}]/gu, '').length < letters.length / 2) return 'it is written mostly in capital letters. Please use normal sentences';
  if (letters.replace(/[\p{Script=Latin}]/gu, '').length > letters.length / 2) return "it isn't written in a language we can check";
  return null;
}

/** The date the owner can post again (YYYY-MM-DD), or null when they can post now. */
export async function nextPostDate(db: D1Database, businessId: number, featured: boolean): Promise<string | null> {
  await ensurePosts(db);
  const last = await db.prepare(`SELECT created_at FROM owner_posts WHERE business_id = ? AND status = 'live' ORDER BY created_at DESC LIMIT 1`).bind(businessId).first<{ created_at: string }>();
  if (!last) return null;
  const next = new Date(new Date(last.created_at.replace(' ', 'T') + 'Z').getTime() + (featured ? WAIT_DAYS.featured : WAIT_DAYS.free) * 864e5);
  return next.getTime() > Date.now() ? next.toISOString().slice(0, 10) : null;
}

export async function postsFor(db: D1Database, businessId: number, limit = 3): Promise<OwnerPost[]> {
  await ensurePosts(db);
  return (await db.prepare(`SELECT * FROM owner_posts WHERE business_id = ? AND status = 'live' ORDER BY created_at DESC LIMIT ?`).bind(businessId, limit).all<OwnerPost>()).results;
}

export async function createPost(db: D1Database, businessId: number, title: string, body: string): Promise<OwnerPost> {
  await ensurePosts(db);
  const r = await db.prepare(`INSERT INTO owner_posts (business_id, slug, title, body) VALUES (?, '', ?, ?) RETURNING id`).bind(businessId, title, body).first<{ id: number }>();
  const slug = `${slugify(title).slice(0, 60).replace(/-+$/, '') || 'update'}-${r!.id}`;
  await db.prepare(`UPDATE owner_posts SET slug = ? WHERE id = ?`).bind(slug, r!.id).run();
  return (await db.prepare(`SELECT * FROM owner_posts WHERE id = ?`).bind(r!.id).first<OwnerPost>())!;
}

export const paragraphs = (body: string) => body.replace(/\r/g, '').split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
export const excerpt = (body: string, max = 180) => { const t = body.replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : t; };
export const postDate = (s: string) => new Date(s.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'long', day: 'numeric', year: 'numeric' });
