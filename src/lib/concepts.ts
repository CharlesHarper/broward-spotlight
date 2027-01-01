/**
 * Hand-built concept websites for places that are new or about to open (the files live in public/concept/).
 *
 * The ordinary preview is built from a business's own website. These places have none yet, so each one gets a site designed
 * by hand instead, and joins the same system from there: its own private link (/p/<token>), the same visit tracking, the
 * same "Yes, I want this" alert, the same follow-ups (worded for a place with no website, see lib/followups.ts) and the same
 * stop rules. Nothing here sends on its own unless the switch in admin is on; it is off until Charles turns it on.
 *
 * A place that is not open has no listing, and every part of the preview system hangs off a listing. So each concept gets a
 * listing row that is hidden: it never shows on the site, in search or in the sitemap, and no import touches it.
 *
 * The email address comes from the state's plan record (see lib/openings.ts), read here and nowhere else. It is used only
 * when that address belongs to this one business; an address shared by several is an architect's or a permit company's.
 */
import { ensureHgs, cleanEmail, hgsWebhook, quietDay, mailServer, BIG_NAMES } from './hgs';
import { ensureOpenings, openingLeads, kindLabel } from './openings';
import { CITY_NAMES } from './shared';
import { trackerScript } from './previewact';
import { sendPreview } from './hgspreview';
import { ensureFollowups, followSettings } from './followups';

/** `dir` is the folder under public/concept/. `match` is how the place's name starts on the state record, in lower case. */
export interface Concept { dir: string; name: string; city_slug: string; match: string }
export const CONCEPTS: Concept[] = [
  { dir: 'poppy-lou-coffee-9c2dcf', name: 'Poppy Lou Coffee', city_slug: 'plantation', match: 'poppy lou coffee' },
  { dir: 'bundo-khan-halal-bbq-ba0655', name: 'Bundo Khan Halal BBQ', city_slug: 'oakland-park', match: 'bundo khan' },
  { dir: 'tacos-don-jorge-848634', name: 'Tacos Don Jorge', city_slug: 'deerfield-beach', match: 'tacos don jorge' },
  { dir: 'down-norf-cooking-5b6491', name: 'Down Norf Cooking', city_slug: 'sunrise', match: 'down norf' },
  { dir: 'cheese-please-charcuterie-e8e431', name: 'Cheese Please Charcuterie', city_slug: 'fort-lauderdale', match: 'cheese please' },
  { dir: 'honeybuns-kitchen-b5ed38', name: 'Honeybuns Kitchen', city_slug: 'lauderhill', match: 'honeybuns kitchen' },
  { dir: 'crumb-here-often-985801', name: 'Crumb Here Often', city_slug: 'pompano-beach', match: 'crumb here often' },
  { dir: 'yalla-smash-burger-846349', name: 'Yalla Smash Burger', city_slug: 'pembroke-pines', match: 'yalla smash' },
  { dir: 'olive-and-ember-216417', name: 'Olive & Ember', city_slug: 'dania-beach', match: 'olive & ember' },
  { dir: 'davids-country-kitchen-d09373', name: 'Davids Country Kitchen', city_slug: 'fort-lauderdale', match: 'davids country kitchen' },
  { dir: 'bbqtoni8ht-ecdac8', name: 'BBQTONI8HT', city_slug: 'pembroke-pines', match: 'bbqtoni8ht' },
  { dir: 'dulce-pecado-40732c', name: 'Dulce Pecado', city_slug: 'pembroke-pines', match: 'dulce pecado' },
  { dir: 'saveur-kitchen-c63d4d', name: 'Saveur Kitchen', city_slug: 'oakland-park', match: 'saveur kitchen' },
];
export const conceptDirOk = (dir: unknown): dir is string => typeof dir === 'string' && CONCEPTS.some((c) => c.dir === dir);

type Env = { DB: D1Database; SITE_URL: string };
const tok = () => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('');

const ready = new WeakSet<object>();
/** Makes sure the prospect table has every column this file reads, and the one that marks a prospect as a hand-built concept. */
export async function ensureConcepts(db: D1Database) {
  if (ready.has(db)) return;
  await ensureHgs(db);
  await ensureFollowups(db);
  await db.prepare(`ALTER TABLE hgs_prospects ADD COLUMN concept TEXT`).run().catch(() => {});
  ready.add(db);
}

/**
 * Puts each concept in the prospect list once: a hidden listing row, a private link, and the email from the state record
 * when it is that business's own. Safe to call on every page load; it does nothing once all of them are in.
 */
export async function seedConcepts(db: D1Database): Promise<{ added: number }> {
  await ensureConcepts(db);
  const { results } = await db.prepare(`SELECT concept FROM hgs_prospects WHERE concept IS NOT NULL`).all<{ concept: string }>();
  const have = new Set(results.map((r) => r.concept));
  const todo = CONCEPTS.filter((c) => !have.has(c.dir));
  if (!todo.length) return { added: 0 };
  await ensureOpenings(db);
  let added = 0;
  for (const c of todo) {
    const o = await db.prepare(`SELECT lower(COALESCE(o.record_email, o.contact_email)) AS email,
        (SELECT COUNT(DISTINCT lower(x.name)) FROM openings x WHERE lower(COALESCE(x.record_email, x.contact_email)) = lower(COALESCE(o.record_email, o.contact_email))) AS shared
      FROM openings o WHERE o.city_slug = ?1 AND lower(o.name) LIKE ?2 AND COALESCE(o.record_email, o.contact_email) IS NOT NULL
      ORDER BY COALESCE(o.licensed_on, o.filed_on) DESC, o.id DESC LIMIT 1`).bind(c.city_slug, `${c.match}%`).first<{ email: string | null; shared: number }>().catch(() => null);
    const email = o && Number(o.shared) <= 1 ? cleanEmail(o.email) : null;
    const slug = `concept-${c.dir}`;
    await db.prepare(`INSERT INTO businesses (slug, name, category, city, city_slug, status, source) VALUES (?, ?, 'restaurants', ?, ?, 'hidden', 'admin') ON CONFLICT(slug) DO NOTHING`)
      .bind(slug, c.name, CITY_NAMES[c.city_slug] ?? 'Broward County', c.city_slug).run();
    const b = await db.prepare(`SELECT id FROM businesses WHERE slug = ? AND status = 'hidden'`).bind(slug).first<{ id: number }>();
    if (!b) continue;
    const r = await db.prepare(`INSERT INTO hgs_prospects (business_id, checked_at, site_status, score, issues, email, picked_at, token, concept)
      VALUES (?, datetime('now'), 'none', 40, '["none"]', ?, datetime('now'), ?, ?) ON CONFLICT(business_id) DO NOTHING`).bind(b.id, email, tok(), c.dir).run();
    added += r.meta?.changes ?? 0;
  }
  return { added };
}

export interface ConceptRow { business_id: number; name: string; city_slug: string; concept: string; token: string; email: string | null; sent_at: string | null; views: number;
  act_visits: number | null; act_scan_opens: number | null; wants_at: string | null; replied_at: string | null; bounced_at: string | null; fu_count: number | null; fu_stop: string | null; skip: number }
/** For the admin page: every concept with where it stands. */
export async function conceptRows(db: D1Database): Promise<ConceptRow[]> {
  await ensureConcepts(db);
  const { results } = await db.prepare(`SELECT h.business_id, b.name, b.city_slug, h.concept, h.token, h.email, h.sent_at, h.views, h.act_visits, h.act_scan_opens, h.wants_at, h.replied_at, h.bounced_at,
      h.fu_count, h.fu_stop, h.skip FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id WHERE h.concept IS NOT NULL ORDER BY (h.sent_at IS NULL) DESC, h.sent_at DESC, b.name`).all<ConceptRow>();
  return results;
}

/** `per_week` is how many new concept sites get built each week (0 pauses building). Charles, Dec 31, 2026: start at 5, later 10, then 20; only he raises it. */
export interface ConceptSettings { on: boolean; per_day: number; per_week: number }
export async function conceptSettings(db: D1Database): Promise<ConceptSettings> {
  const v = await db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_concepts'`).first<{ value: string }>().catch(() => null);
  let s = { on: false, per_day: 2, per_week: 5 };
  try { if (v) s = { ...s, ...JSON.parse(v.value) }; } catch { /* keep it off */ }
  const w = Number(s.per_week);
  return { on: s.on === true, per_day: Math.max(1, Math.min(5, Number(s.per_day) || 2)), per_week: Number.isFinite(w) ? Math.max(0, Math.min(20, Math.round(w))) : 5 };
}
export async function saveConceptSettings(db: D1Database, s: ConceptSettings) {
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_concepts', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(JSON.stringify(s)).run();
}

/**
 * Weekday mornings (9 to noon Eastern), never on a quiet day: sends the first email for a few concepts, up to the day's
 * limit, oldest first, and always inside the day's follow-up limit. Off unless switched on in admin.
 */
export async function conceptAutopilot(env: Env, perRun = 2, now = new Date()): Promise<{ read: number; kept: number; note: string }> {
  const db = env.DB;
  await ensureConcepts(db);
  // New concept folders added since the last run join the list here, so nobody has to open the admin page first.
  await seedConcepts(db).catch((err) => console.log('concept seed failed', String(err)));
  const s = await conceptSettings(db);
  if (!s.on || !(await hgsWebhook(db))) return { read: 0, kept: 0, note: 'concept emails off' };
  const et = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(now);
  const hour = Number(et.find((p) => p.type === 'hour')?.value) % 24, day = et.find((p) => p.type === 'weekday')?.value ?? '';
  if (['Sat', 'Sun'].includes(day) || hour < 9 || hour >= 12) return { read: 0, kept: 0, note: 'outside sending hours' };
  if (quietDay(now)) return { read: 0, kept: 0, note: 'holiday: nothing sent today' };
  // These share the day's follow-up limit (Charles, Dec 31, 2026: "include those with the other five... daily"): a first
  // email here and a follow-up each take one of the same few sends a day, so the two together never go past that limit.
  const today = await db.prepare(`SELECT COALESCE(SUM(concept IS NOT NULL AND sent_at >= datetime('now', '-14 hours')), 0) AS n,
    COALESCE(SUM(fu_last_at >= datetime('now', '-14 hours')), 0) AS fu FROM hgs_prospects`).first<{ n: number; fu: number }>();
  const dayLimit = (await followSettings(db)).per_day;
  let room = Math.min(perRun, Math.max(0, s.per_day - Number(today?.n ?? 0)), Math.max(0, dayLimit - Number(today?.n ?? 0) - Number(today?.fu ?? 0)));
  if (!room) return { read: 0, kept: 0, note: 'daily limit reached' };
  const { results } = await db.prepare(`SELECT h.business_id, h.email, b.name FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id
    WHERE h.concept IS NOT NULL AND h.sent_at IS NULL AND h.skip = 0 AND h.email IS NOT NULL AND h.token IS NOT NULL ORDER BY h.picked_at, h.business_id LIMIT 8`).all<{ business_id: number; email: string; name: string }>();
  let read = 0, sent = 0;
  const notes: string[] = [];
  const setAside = async (id: number, name: string, why: string) => { await db.prepare(`UPDATE hgs_prospects SET skip = 2, outcome = ? WHERE business_id = ?`).bind(`auto: ${why}`, id).run(); notes.push(`${name}: ${why}`); };
  for (const r of results) {
    if (!room) break;
    read++;
    const email = cleanEmail(r.email);
    if (!email) { await setAside(r.business_id, r.name, 'no usable email'); continue; }
    // A dead mail domain means a bounce, and bounces hurt the sending address.
    const ms = await mailServer(email);
    if (ms === 'none') { await setAside(r.business_id, r.name, 'email domain has no mail server'); continue; }
    if (ms === 'unknown') { notes.push(`${r.name}: couldn't check the email domain, will retry`); continue; }
    const res = await sendPreview(env, r.business_id);
    if (res === 'sent') { sent++; room--; }
    else if (res === 'duplicate') await setAside(r.business_id, r.name, 'that inbox already got a preview');
    else if (res === 'no_email') await setAside(r.business_id, r.name, 'no usable email');
    else { notes.push(`${r.name}: couldn't send just now, will retry`); break; }
  }
  return { read, kept: sent, note: `concept emails sent ${sent}${notes.length ? `; ${notes.slice(0, 5).join(' | ')}` : ''}`.slice(0, 400) };
}

const esc = (x: string) => x.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
/** Script text that is safe inside a <script> tag. */
const inScript = (x: string) => x.replace(/<\/(script)/gi, '<\\/$1');

/**
 * Turns a concept's finished file into the page a prospect opens at their private link: the same "Yes, I want this" bar
 * as a built preview (top and bottom of the page), and the same visit tracking. Charles's own views (me) load no tracking
 * and never alert. Returns null when the file isn't a whole page.
 */
export function conceptPage(html: string, token: string, name: string, me: boolean): string | null {
  const open = /<body[^>]*>/i.exec(html);
  const close = html.toLowerCase().lastIndexOf('</body>');
  if (!open || close < 0 || close < open.index) return null;
  const n = esc(name);
  const bar = (where: string) => `<div class="hgs-yes" data-hgs-yes="${where}" role="region" aria-label="From Harper Growth Systems"><span><b>Like it?</b> We make it live for ${n} with your real menu, hours and your domain: $197 a month, nothing upfront.</span><button type="button" data-yes>Yes, I want this</button></div>`;
  const css = `<style>.hgs-yes{position:relative;z-index:5;display:flex;gap:12px;align-items:center;justify-content:center;flex-wrap:wrap;margin:0;padding:12px 16px;background:#12202b;color:#fff;font:500 15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center}.hgs-yes b{color:#ffd166}.hgs-yes button{background:#ffd166;color:#12202b;border:0;border-radius:999px;padding:10px 20px;font:800 15px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer}.hgs-yes form{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin:0}.hgs-yes input{border:0;border-radius:999px;padding:10px 14px;font:400 15px/1.2 system-ui,sans-serif;min-width:190px;color:#12202b;background:#fff}.hgs-yes[data-hgs-yes="end"]{padding-bottom:96px}</style>`;
  const js = `(function(){var T=${JSON.stringify(token)},ME=${me ? 'true' : 'false'},started=Date.now();
  var bars=document.querySelectorAll('.hgs-yes');
  function send(extra){var body={t:T,me:ME,ts:started};for(var k in extra)body[k]=extra[k];
    return fetch('/api/p/yes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})['catch'](function(){});}
  function each(fn){Array.prototype.forEach.call(bars,fn);}
  function done(){each(function(b){b.innerHTML='<span><b>Thanks.</b> Charles will call or text you today. Nothing is charged until you say so.</span>';});}
  function thanks(){each(function(b){
    b.innerHTML='<span><b>Got it.</b> Charles from Harper Growth Systems will reach out today. Best number to reach you?</span><form><input type="tel" name="phone" placeholder="Your phone number" autocomplete="tel" aria-label="Your phone number"><button type="submit">Send</button></form>';
    b.querySelector('form').addEventListener('submit',function(ev){ev.preventDefault();send({phone:ev.target.phone.value}).then(done);});});}
  each(function(b){var btn=b.querySelector('[data-yes]');if(btn)btn.addEventListener('click',function(){send({}).then(thanks);});});
})();`;
  const tail = `${bar('end')}<script>${inScript(js)}</script>${me ? '' : `<script>${inScript(trackerScript(token))}</script>`}`;
  const at = open.index + open[0].length;
  return `${html.slice(0, at)}${css}${bar('top')}${html.slice(at, close)}${tail}${html.slice(close)}`;
}

export interface ConceptCandidate { name: string; city: string; kind: string; stage: string }
/**
 * Which places should get a concept site next, and how many to build this week. A place qualifies when it is on the
 * coming-soon list or was licensed in the last 30 days, has an email of its own on the state record (the address itself
 * never leaves the database), is not a chain, and has no concept yet. Newest first. Only facts the public page already
 * shows are returned.
 */
export async function conceptNext(db: D1Database): Promise<{ per_week: number; built_last_7_days: number; build_now: number; candidates: ConceptCandidate[] }> {
  await ensureConcepts(db);
  await seedConcepts(db).catch(() => {});
  const s = await conceptSettings(db);
  const built = Number((await db.prepare(`SELECT COUNT(*) AS n FROM hgs_prospects WHERE concept IS NOT NULL AND picked_at >= datetime('now', '-150 hours')`).first<{ n: number }>())?.n ?? 0);
  const leads = await openingLeads(db);
  const has = (name: string, city: string) => CONCEPTS.some((c) => CITY_NAMES[c.city_slug] === city && name.toLowerCase().startsWith(c.match));
  const candidates = leads
    .filter((l) => l.email && Number(l.shared) <= 1 && cleanEmail(l.email) && !BIG_NAMES.test(l.name) && !has(l.name, l.city))
    .slice(0, 30).map((l) => ({ name: l.name, city: l.city, kind: kindLabel(l.kind, l.work), stage: l.licensed_on ? 'licensed' : 'plans on file' }));
  return { per_week: s.per_week, built_last_7_days: built, build_now: Math.max(0, Math.min(s.per_week - built, candidates.length)), candidates };
}
