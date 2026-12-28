/**
 * The community blog: anyone in Broward can write a post and file it under a topic. No account, no cost.
 * Nothing waits on a person. A post is checked the moment it is sent and either goes live or the writer is told what to
 * change, and one that two different visitors report comes down on its own. Posts carry no links, email addresses or
 * phone numbers, so there is nothing in it for spammers and nothing a search engine could read as a sold link.
 * The writer gets a private page address for editing or removing the post later: no sign-in and no email needed.
 */
import { CITY_NAMES, CATEGORIES, slugify } from './shared';
import { LINK, EMAIL_IN, SPAM, HATE } from './autopilot';

/** What a post can be filed under. `category` ties a topic to the matching part of the directory, for links both ways. */
/** `h1` is the topic page's headline and search title: the topic with the place in it, the way people search ("things to do in Broward"). */
export interface BlogTopic { slug: string; label: string; h1: string; blurb: string; category?: string }
export const BLOG_TOPICS: BlogTopic[] = [
  { slug: 'food-drink', label: 'Food & drink', h1: 'Food & drink in Broward', blurb: 'Favorite spots, new openings, recipes and where to eat.', category: 'restaurants' },
  { slug: 'things-to-do', label: 'Things to do', h1: 'Things to do in Broward', blurb: 'Weekends, parks, beaches, festivals and days out.', category: 'events' },
  { slug: 'neighborhood', label: 'Neighborhood life', h1: 'Neighborhood life in Broward', blurb: 'What is going on where you live.' },
  { slug: 'home-garden', label: 'Home & garden', h1: 'Home & garden in Broward', blurb: 'Repairs, storms, yards, pools and projects.', category: 'home-services' },
  { slug: 'cars', label: 'Cars & getting around', h1: 'Cars & getting around Broward', blurb: 'Driving, repairs, commutes and boats.', category: 'auto' },
  { slug: 'health-wellness', label: 'Health & wellness', h1: 'Health & wellness in Broward', blurb: 'Staying well, fitness and care in Broward.', category: 'health' },
  { slug: 'beauty-style', label: 'Beauty & style', h1: 'Beauty & style in Broward', blurb: 'Hair, nails, skin and style.', category: 'beauty' },
  { slug: 'money-law', label: 'Money, law & taxes', h1: 'Money, law & taxes in Broward', blurb: 'Plain-language advice from people who do this for a living.', category: 'professional' },
  { slug: 'real-estate', label: 'Real estate & moving here', h1: 'Real estate & moving to Broward', blurb: 'Buying, renting, HOAs and settling in.', category: 'real-estate' },
  { slug: 'family-schools', label: 'Family & schools', h1: 'Family & schools in Broward', blurb: 'Kids, schools, camps and childcare.', category: 'education' },
  { slug: 'pets', label: 'Pets', h1: 'Pets in Broward', blurb: 'Vets, parks, adoption and pet life.', category: 'pets' },
  { slug: 'shopping', label: 'Shopping & local makers', h1: 'Shopping & local makers in Broward', blurb: 'Markets, shops and things made here.', category: 'retail' },
  { slug: 'local-business', label: 'Running a local business', h1: 'Running a local business in Broward', blurb: 'Lessons from owners, for owners.' },
  { slug: 'history', label: 'Broward history', h1: 'Broward history', blurb: 'How things used to be, and who remembers.' },
];
export const blogTopic = (slug: string | null | undefined) => BLOG_TOPICS.find((t) => t.slug === slug) ?? null;
export const topicCategory = (t: BlogTopic | null) => (t?.category ? CATEGORIES.find((c) => c.slug === t.category) ?? null : null);

export interface BlogPost { id: number; slug: string; title: string; body: string; author: string; topic: string; city_slug: string | null; status: string; created_at: string; updated_at: string | null }
const COLS = 'id, slug, title, body, author, topic, city_slug, status, created_at, updated_at';

export const BLOG_TITLE_MIN = 10, BLOG_TITLE_MAX = 90, BLOG_BODY_MIN = 400, BLOG_BODY_MAX = 8000, NAME_MIN = 2, NAME_MAX = 40;
/** How many posts one visitor can put up in a day, and how many the whole blog takes in a day before it waits for tomorrow. */
export const PER_VISITOR_DAY = 2, SITE_DAY = 40;
export const BLOG_PAGE = 20;

let ready = false;
/** Makes sure the table is there. Checked once each time the site's worker starts, then skipped. */
export async function ensureBlog(db: D1Database) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS blog_posts (id INTEGER PRIMARY KEY, slug TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, body TEXT NOT NULL, author TEXT NOT NULL,
      topic TEXT NOT NULL, city_slug TEXT, manage_token TEXT NOT NULL, ip TEXT, reports INTEGER NOT NULL DEFAULT 0, reported_by TEXT, kept INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'live', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_blog_posts ON blog_posts(status, id DESC)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_blog_token ON blog_posts(manage_token)`),
  ]);
  ready = true;
}

/** New posts can be paused from the admin page without taking the blog down. */
export async function blogOpen(db: D1Database): Promise<boolean> {
  const r = await db.prepare(`SELECT value FROM import_state WHERE key = 'blog_closed'`).first<{ value: string }>().catch(() => null);
  return r?.value !== '1';
}

const PHONE = /\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
/** A web address written without the http or www: "bestroofs.com". */
const DOMAIN = /\b[a-z0-9-]{2,}\.(com|net|org|biz|info|io|co|us|xyz|top|site|online|shop|store|app|ru|cn)\b/i;
const NAME_OK = /^\p{L}[\p{L}\p{M} .'’-]*$/u;
/** Names that would make a post look official. */
const OFFICIAL = /\b(broward\s*spotlight|admin(istrator)?|moderator|editor(ial)?|staff|official|city of|town of|county|police|sheriff|bso|mayor|commissioner)\b/i;
const STRONG = /\b(f+u+c+k+\w*|motherf\w+|sh[i1]t+\w*|b[i1]tch\w*|assholes?|c[u*]nts?|d[i1]ckheads?|pussy|whores?|sluts?)\b/i;
/**
 * A threat against a person. Narrower than the one reviews use, because a blog is full of harmless sentences such as
 * "you should kill the power at the breaker" and "I'll shoot some photos next time".
 */
const BLOG_THREAT = /\b(?:i(?:['’]| a)?m going to|i(?:['’]| wi)?ll|gonna|should|deserves? to|hope (?:you|they|he|she)) (?:kill|shoot|stab|rape|bomb) (?:you|u|ya|him|her|them|that (?:guy|man|woman|kid)|the (?:owner|manager|guy|man|woman|cashier|driver|neighbor|landlord))\b|\b(?:kill yourself|kys|burn (?:it|this place|the place) down)\b/i;
/** Calling a person or a business a criminal. Advice about avoiding a scam is welcome; "they're thieves" is a complaint, and belongs in a review. */
const ACCUSE = /\b(?:he|she|they|this (?:guy|man|woman|person|company|business|place|shop|store|restaurant|contractor|dealer|dealership|landlord|doctor|lawyer)|these (?:guys|people)|the (?:owner|manager|staff)s?)(?:[’']s|[’']re| is| are| was| were)\s+(?:an?\s+|the\s+)?(?:[\w-]+\s+){0,2}(?:scammers?|scam artists?|frauds?|fraudsters?|thie(?:f|ves)|crooks?|con ?(?:artists?|m[ae]n)|liars?|criminals?|pedophiles?|predators?|rapists?|molesters?|racists?)\b/i;

/** Why a post can't go up as written, in words the writer can act on. Null when it is fine. */
export function screenBlog(p: { author: string; title: string; body: string; topic: string; city: string }): string | null {
  const { author, title, body } = p;
  if (title.length < BLOG_TITLE_MIN) return `the title is too short. Give it at least ${BLOG_TITLE_MIN} characters`;
  if (title.length > BLOG_TITLE_MAX) return `the title is too long. Keep it under ${BLOG_TITLE_MAX} characters`;
  if (!blogTopic(p.topic)) return 'no topic was picked. Choose one from the list';
  if (p.city && !CITY_NAMES[p.city]) return 'the city is not one on the list. Pick one, or leave it on All of Broward';
  if (body.length < BLOG_BODY_MIN) return `the post is too short to be useful to readers (${body.length} characters). Write at least ${BLOG_BODY_MIN}, about three short paragraphs`;
  if (body.length > BLOG_BODY_MAX) return `the post is too long. Keep it under ${BLOG_BODY_MAX.toLocaleString()} characters`;
  if (author.length < NAME_MIN || author.length > NAME_MAX) return `your name should be ${NAME_MIN} to ${NAME_MAX} characters. A first name is fine`;
  if (!NAME_OK.test(author) || DOMAIN.test(author)) return 'your name should be letters only, the way you want it shown on the post';
  if (OFFICIAL.test(author) || HATE.test(author) || STRONG.test(author)) return "that name can't be used. Use your own name or first name";
  const text = `${title}\n${body}`;
  if (/<\/?[a-z][^>]*>/i.test(text)) return 'it has web page code in it (things like <b> or <script>). Posts are plain text, so take that out';
  if (LINK.test(text) || EMAIL_IN.test(text) || DOMAIN.test(text)) return 'it includes a web address or email address. Posts are text only, so leave those out';
  if (PHONE.test(text)) return 'it includes a phone number. Leave phone numbers out';
  if (SPAM.test(text)) return 'it reads like an ad or spam';
  if (BLOG_THREAT.test(text)) return 'it contains a threat';
  if (HATE.test(text)) return 'it contains a slur';
  if (STRONG.test(text)) return 'it has strong language. Please keep it clean enough for a family to read';
  if (ACCUSE.test(text)) return 'it calls someone a scammer, thief or similar. Say what happened instead of labeling the person, and put a complaint about one business in a review on its listing';
  const letters = body.replace(/[^\p{L}]/gu, '');
  if (/(.)\1{7,}/.test(body) || new Set(body.toLowerCase().split(/\s+/)).size < 40) return 'it repeats itself too much to read as a real post';
  if (letters.replace(/[\p{Lu}]/gu, '').length < letters.length / 2) return 'it is written mostly in capital letters. Please use normal sentences';
  const titleLetters = title.replace(/[^\p{L}]/gu, '');
  if (titleLetters.length >= 12 && titleLetters === titleLetters.toUpperCase()) return 'the title is in all capital letters. Please write it normally';
  if (letters.replace(/[\p{Script=Latin}]/gu, '').length > letters.length / 2) return "it isn't written in a language we can check";
  return null;
}

/** Tidies what was typed: one space between words, at most one blank line between paragraphs. */
export const cleanBody = (s: string) => s.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000);
export const cleanLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export async function createBlogPost(db: D1Database, p: { author: string; title: string; body: string; topic: string; city: string; token: string; ip: string }): Promise<BlogPost> {
  const r = await db.prepare(`INSERT INTO blog_posts (title, body, author, topic, city_slug, manage_token, ip) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(p.title, p.body, p.author, p.topic, p.city || null, p.token, p.ip).first<{ id: number }>();
  const slug = `${slugify(p.title).slice(0, 70).replace(/-+$/, '') || 'post'}-${r!.id}`;
  await db.prepare(`UPDATE blog_posts SET slug = ? WHERE id = ?`).bind(slug, r!.id).run();
  return (await db.prepare(`SELECT ${COLS} FROM blog_posts WHERE id = ?`).bind(r!.id).first<BlogPost>())!;
}

export async function blogPost(db: D1Database, slug: string): Promise<BlogPost | null> {
  if (!/^[a-z0-9-]{1,90}$/.test(slug)) return null;
  return db.prepare(`SELECT ${COLS} FROM blog_posts WHERE slug = ? AND status = 'live'`).bind(slug).first<BlogPost>().catch(() => null);
}

/** The newest live posts, optionally for one topic or one city. Never throws: a blog with nothing in it is an empty list. */
export async function blogList(db: D1Database, o: { topic?: string | null; city?: string | null; page?: number; per?: number; not?: number } = {}): Promise<{ posts: BlogPost[]; total: number }> {
  const per = o.per ?? BLOG_PAGE, page = Math.max(1, Math.floor(o.page ?? 1));
  const where = [`status = 'live'`], binds: (string | number)[] = [];
  if (o.topic) { where.push('topic = ?'); binds.push(o.topic); }
  if (o.city) { where.push('city_slug = ?'); binds.push(o.city); }
  if (o.not) { where.push('id != ?'); binds.push(o.not); }
  try {
    const [rows, n] = await Promise.all([
      db.prepare(`SELECT ${COLS} FROM blog_posts WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...binds, per, (page - 1) * per).all<BlogPost>(),
      db.prepare(`SELECT COUNT(*) AS n FROM blog_posts WHERE ${where.join(' AND ')}`).bind(...binds).first<{ n: number }>(),
    ]);
    return { posts: rows.results, total: n?.n ?? 0 };
  } catch { return { posts: [], total: 0 }; }
}

/** A few recent posts for one city's page, or for the part of the directory a topic belongs to. Empty until someone has written one. */
export async function blogFor(db: D1Database, o: { city?: string; category?: string }, per = 3): Promise<BlogPost[]> {
  if (o.city) return (await blogList(db, { city: o.city, per })).posts;
  const t = o.category ? BLOG_TOPICS.find((x) => x.category === o.category) : null;
  return t ? (await blogList(db, { topic: t.slug, per })).posts : [];
}

/** Every blog address worth a search result right now: the write page always; the front page, topics and posts once there are posts. */
export async function blogPaths(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare(`SELECT slug, topic FROM blog_posts WHERE status = 'live' ORDER BY id DESC LIMIT 5000`).all<{ slug: string; topic: string }>().catch(() => ({ results: [] as { slug: string; topic: string }[] }));
  return ['/blog/write', ...(results.length ? ['/blog', ...new Set(results.map((p) => `/blog/topic/${p.topic}`)), ...results.map((p) => `/blog/${p.slug}`)] : [])];
}

/** A post's title for search results: the city is added only when the title doesn't already say it, and only if it still fits. */
export function searchTitle(p: { title: string; city_slug: string | null }): string {
  const city = p.city_slug ? CITY_NAMES[p.city_slug] : null;
  return city && !p.title.toLowerCase().includes(city.toLowerCase()) && `${p.title} (${city})`.length <= 62 ? `${p.title} (${city})` : p.title;
}

/** How many live posts each topic has. */
export async function topicCounts(db: D1Database): Promise<Record<string, number>> {
  const { results } = await db.prepare(`SELECT topic, COUNT(*) AS n FROM blog_posts WHERE status = 'live' GROUP BY topic`).all<{ topic: string; n: number }>().catch(() => ({ results: [] as { topic: string; n: number }[] }));
  return Object.fromEntries(results.map((r) => [r.topic, r.n]));
}

/** A visitor reports a post. Two different visitors and it comes down; the same visitor twice counts once; a post the site owner put back stays up. */
export async function reportBlogPost(db: D1Database, id: number, visitor: string): Promise<void> {
  const row = await db.prepare(`SELECT reports, reported_by, kept FROM blog_posts WHERE id = ? AND status = 'live'`).bind(id).first<{ reports: number; reported_by: string | null; kept: number }>();
  if (!row || row.kept || (row.reported_by ?? '').includes(visitor)) return;
  const n = row.reports + 1;
  await db.prepare(`UPDATE blog_posts SET reports = ?, reported_by = ?, status = ? WHERE id = ?`).bind(n, `${row.reported_by ?? ''} ${visitor}`.trim(), n >= 2 ? 'reported' : 'live', id).run();
}

/** One visitor, without keeping their address: a short one-way code made from it. The same visitor gets the same code every day. */
export async function visitorKey(req: Request): Promise<string> {
  const data = new TextEncoder().encode(`blog|${req.headers.get('cf-connecting-ip') ?? ''}`);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const byline = (p: { author: string; city_slug: string | null }) => `${p.author}${p.city_slug && CITY_NAMES[p.city_slug] ? `, ${CITY_NAMES[p.city_slug]}` : ''}`;
