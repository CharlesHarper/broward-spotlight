/**
 * Harper Growth Systems previews, start to finish: build a preview from the prospect's own website, check it's good enough
 * to send without anyone looking at it, and send it through HighLevel. Used by the admin page and by the autopilot
 * (importer, weekday mornings).
 */
import { CITY_NAMES, categoryLabel } from './shared';
import { ensureHgs, hgsPost, hgsWebhook, topPitch, ISSUES, cleanEmail, emailFits, BIG_NAMES, mailServer, checkSite, scoreOf, quietDay } from './hgs';
import { siteFollowsUp, ensureFollowups } from './followups';
import { grabSite, type SiteData, type Service } from './sitegrab';
import { subcatOf } from './subcats';

// Typical services for each kind of business, used only when their site mentions them (or they have no site).
export const SECTIONS: Record<string, string[]> = {
  'tint-wraps': ['Window tint', 'Paint protection film', 'Ceramic coating', 'Wraps'], detailing: ['Interior detail', 'Exterior detail', 'Ceramic coating', 'Maintenance plans'],
  repair: ['Diagnostics', 'Brakes and suspension', 'A/C service', 'Maintenance'], 'body-paint': ['Collision repair', 'Paint', 'Dents', 'Insurance claims'],
  tires: ['New tires', 'Alignment', 'Wheels', 'Repairs'], towing: ['Towing', 'Roadside help', 'Lockouts', 'Jump starts'], glass: ['Windshield replacement', 'Chip repair', 'Mobile service', 'Insurance claims'],
  plumbers: ['Leaks and repairs', 'Water heaters', 'Drains', 'Repipes'], electricians: ['Repairs', 'Panels', 'Lighting', 'Generators'], hvac: ['A/C repair', 'New systems', 'Maintenance', 'Duct cleaning'],
  roofing: ['Roof repair', 'Re-roofing', 'Inspections', 'Storm damage'], 'lawn-landscaping': ['Lawn care', 'Landscaping', 'Tree trimming', 'Irrigation'], pools: ['Weekly service', 'Repairs', 'Equipment', 'Resurfacing'],
  'pest-control': ['Pest control', 'Termites', 'Rodents', 'Lawn pests'], cleaning: ['Home cleaning', 'Deep cleaning', 'Move-out cleaning', 'Offices'], 'pressure-cleaning': ['Driveways', 'Roofs', 'Pavers', 'Houses'],
  painting: ['Interior', 'Exterior', 'Cabinets', 'Commercial'], movers: ['Local moves', 'Long distance', 'Packing', 'Storage'], barbers: ['Haircuts', 'Fades', 'Beard trims', 'Kids cuts'],
  nails: ['Manicures', 'Pedicures', 'Gel and acrylic', 'Nail art'], 'hair-salons': ['Cuts and styling', 'Color', 'Treatments', 'Special occasions'], 'lashes-brows': ['Lash extensions', 'Brows', 'Waxing', 'Lifts and tints'],
};
const BY_CATEGORY: Record<string, string[]> = {
  auto: ['Services', 'Repairs', 'Maintenance', 'Detailing'], 'home-services': ['Repairs', 'Installations', 'Maintenance', 'Emergency calls'],
  beauty: ['Cuts and styling', 'Color', 'Treatments', 'Special occasions'], restaurants: ['Menu', 'Catering', 'Private events', 'Takeout'],
  health: ['New patients', 'Services', 'Insurance', 'Appointments'],
};
export function tradeDefaults(category: string, subtype: string | null, name: string) {
  const sc = subcatOf(category, subtype, name);
  return (sc && SECTIONS[sc.slug]) || BY_CATEGORY[category] || ['Consultations', 'Quotes', 'Service calls', 'Support'];
}

type Env = { DB: D1Database; PHOTOS?: R2Bucket; SITE_URL: string };
const tok = () => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('');

const STOP = new Set(['service', 'services', 'and', 'the', 'for', 'our', 'with', 'your', 'from', 'more', 'other', 'general', 'new', 'all']);
const stem = (w: string) => w.replace(/(ies)$/, 'y').replace(/(ing|es|s)$/, '');
const keywords = (title: string) => title.toLowerCase().replace(/[^a-z0-9/ ]/g, ' ').split(/[\s/]+/).filter((w) => w.length > 2 && !STOP.has(w)).map(stem).filter((w) => w.length > 2);

/** A sentence from their own site that talks about this service, if there is one. */
export function sentenceFor(sd: SiteData | null, title: string, used: Set<string> = new Set()): string | null {
  const ws = keywords(title);
  if (!sd?.sentences?.length || !ws.length) return null;
  const has = (s: string, w: string) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(s);
  const hit = sd.sentences.find((s) => !used.has(s) && ws.every((w) => has(s, w))) ?? null;
  if (hit) used.add(hit);
  return hit;
}

/**
 * The service cards for a preview. Only real services: the ones their site lists, plus typical ones for the trade that their
 * site actually mentions, each described in their own words. Returns [] when there isn't enough to show (the section is hidden).
 * Businesses with no website get the trade's typical services with plain descriptions.
 */
export function previewServices(sd: SiteData | null, defaults: string[], city: string, name = ''): Service[] {
  if (!sd) {
    const lines = [(t: string) => `Fast, reliable ${t.toLowerCase()} in ${city} and nearby.`, (t: string) => `${t} done right the first time, with a clear quote up front.`,
      (t: string) => `Tell us what you need and we'll schedule ${t.toLowerCase()} at a time that works for you.`, (t: string) => `Upfront pricing and friendly service for ${t.toLowerCase()}.`];
    return defaults.map((t, i) => ({ title: t, text: lines[i % lines.length](t) }));
  }
  const used = new Set<string>(sd.services.map((x) => x.text).filter(Boolean));
  const nameKey = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const isName = (t: string) => { const k = t.toLowerCase().replace(/[^a-z0-9]/g, ''); return !!nameKey && (k === nameKey || nameKey.includes(k) || k.includes(nameKey)); };
  const own = sd.services.filter((x) => !isName(x.title)).map((x) => ({ ...x, text: x.text || sentenceFor(sd, x.title, used) || '' }));
  const seen = new Set(own.map((x) => x.title.toLowerCase()));
  const mentioned = defaults.filter((t) => !seen.has(t.toLowerCase())).map((t) => ({ title: t, text: sentenceFor(sd, t, used) ?? '' })).filter((x) => x.text);
  const out = [...own.filter((x) => x.text), ...mentioned, ...own.filter((x) => !x.text)].slice(0, 6);
  return out.filter((x) => x.text).length >= 2 ? out : [];
}

/**
 * Is there enough of the business's own content (photos, real services, a description) to build a preview that looks like
 * theirs? Returns the reasons it can't (empty means it can). A preview built from guesses (a dead site, no site, a thin
 * site) reads as a template with the name swapped in, and that does more harm than sending nothing, so those never go out.
 */
export function previewProblems(row: { site_status: string; website: string | null }, sd: SiteData | null, services: Service[]) {
  const out: string[] = [];
  if (!sd) {
    out.push(row.site_status === 'none' || !row.website ? 'no website to build from' : row.site_status === 'dead' ? "their website isn't loading, so there's nothing of theirs to build from" : 'could not read their website');
    return out;
  }
  const photos = sd.images.filter((x) => x.i !== sd.logo);
  if (!photos.length) out.push('no usable photos on their site');
  if (services.length < 2 && (sd.projects?.length ?? 0) < 2) out.push('not enough real services or projects on their site');
  if (!sd.about.length && !sd.tagline) out.push('no description of the business on their site');
  return out;
}

/** The same check for a prospect row as stored (used before sending and when showing the preview). */
export function previewProblemsFor(r: { site_status: string; website: string | null; site_data: string | null; category: string; subtype: string | null; name: string; city_slug: string | null; concept?: string | null }) {
  // A hand-built concept (lib/concepts.ts) was designed for this business by hand, so there is no website of theirs to judge it by.
  if (r.concept) return [];
  const sd: SiteData | null = r.site_data ? JSON.parse(r.site_data) : null;
  const city = r.city_slug && r.city_slug !== 'unincorporated-broward' ? CITY_NAMES[r.city_slug] : 'Broward County';
  return previewProblems(r, sd, previewServices(sd, tradeDefaults(r.category, r.subtype, r.name), city, r.name));
}

/** Business names from county records arrive in title case ("Cms Telecom", "Abc Hvac Llc"): put the acronyms back. */
const ACRONYMS: Record<string, string> = { hvac: 'HVAC', usa: 'USA', llc: 'LLC', pllc: 'PLLC', cpa: 'CPA', dds: 'DDS', dmd: 'DMD', ppf: 'PPF', diy: 'DIY', atm: 'ATM', bbq: 'BBQ' };
const NOT_ACRONYM = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'ft', 'mt', 'jr', 'sr', 'ltd', 'bros', 'pl', 'blvd', 'hwy']);
export function displayName(name: string) {
  return name.replace(/\b[A-Za-z]{2,4}\b/g, (w) => {
    const k = w.toLowerCase();
    if (ACRONYMS[k]) return ACRONYMS[k];
    if (w !== w[0].toUpperCase() + w.slice(1).toLowerCase() || NOT_ACRONYM.has(k) || /[aeiouy]/.test(k)) return w;
    return w.toUpperCase();
  });
}

/** Builds (or rebuilds) the preview for one prospect. Returns its token. */
export async function buildPreview(env: Env, businessId: number, opts: { first?: string | null; refresh?: boolean } = {}) {
  const db = env.DB;
  await ensureHgs(db);
  const r = await db.prepare(`SELECT h.*, b.website FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id WHERE h.business_id = ?`).bind(businessId).first<any>();
  if (!r) return null;
  const t = r.token ?? tok();
  await db.prepare(`UPDATE hgs_prospects SET token = ?, first_name = COALESCE(?, first_name), picked_at = COALESCE(picked_at, datetime('now')) WHERE business_id = ?`).bind(t, opts.first || null, businessId).run();
  const stale = r.site_data ? Date.parse(JSON.parse(r.site_data).fetched_at ?? 0) < Date.now() - 30 * 864e5 : true;
  if (r.website && r.site_status !== 'dead' && r.site_status !== 'blocked' && (opts.refresh || stale)) {
    try {
      const data = await grabSite(r.final_url ?? r.website, t, env.PHOTOS);
      if (data) await db.prepare(`UPDATE hgs_prospects SET site_data = ? WHERE business_id = ?`).bind(JSON.stringify(data), businessId).run();
    } catch (err) { console.log('site read failed', businessId, String(err)); }
  }
  return t;
}

/**
 * The sentences of the outreach email that differ by what we're sending. HighLevel's two emails (first note, follow-up
 * three days later) are built from these, so a preview and a "your site is down" note share one workflow and stay truthful.
 */
export function outreachCopy(kind: 'preview' | 'site_down', name: string, parked = false) {
  return kind === 'preview' ? {
    preheader: 'Made you a free concept, take a look',
    offer: 'So I put together a quick concept of what your site could look like instead, built around your business:',
    close: 'Worth a look? If you like it, tap "Yes, I want this" at the top of the page and I\'ll make it live for you.',
    followup: `Bumping this in case it got buried. Here's that site I mocked up for ${name}:`,
    followup_close: "Easy to change anything on it. Colors, services, whatever. Anything you'd want different?",
  } : {
    preheader: parked ? 'It shows a placeholder page, wanted you to know' : "It didn't load when I checked, wanted you to know",
    offer: 'I checked again today before writing. Here is what I saw, and what I would put in its place:',
    close: "If it's back up by the time you read this, ignore me. If not, I can get a working site live for you.",
    followup: `Just floating this back up. Here's what I saw when I checked the website for ${name}:`,
    followup_close: 'Is the website something you still want up and running? Happy to help if so.',
  };
}

/**
 * The same sentences for a hand-built concept (lib/concepts.ts): a place that is new or about to open and has no website.
 * They fill the same email in HighLevel ("I was looking up [name] and noticed [problem]. [offer] [link] [close]"), and
 * say only what is true of every one of them: the place is new, no website turned up, and the menu, hours and photos on
 * the concept are stand-ins.
 */
export function conceptCopy(city: string) {
  return {
    problem: `it's brand new in ${city}, with no website I could find`,
    preheader: 'Designed you a free concept site, take a look',
    offer: 'So I designed one for you. The menu, hours and photos on it are placeholders until you send me the real ones:',
    close: 'Worth a look? If you like it, tap "Yes, I want this" on the page and I\'ll finish it with your real details.',
  };
}

/**
 * Once every follow-up comes from lib/followups.ts (see siteFollowsUp), the first email tells HighLevel so: `followup_by`
 * says who follows up, and the fixed follow-up text is left empty. HighLevel's workflow only sends its own three-day
 * follow-up when followup_by is "highlevel".
 */
const NO_BUILT_IN_FOLLOWUP = { followup: '', followup_close: '', followup_by: 'site' };

/**
 * Sends the "your website is down" note. The site has already failed two nightly checks 12+ hours apart; it is checked
 * once more right here, and nothing is sent unless it is still down. The link opens a plain note, not a preview.
 */
export async function sendSiteDown(env: Env, businessId: number): Promise<'sent' | 'no_email' | 'duplicate' | 'failed' | 'recovered'> {
  const db = env.DB;
  await ensureFollowups(db);
  const r = await db.prepare(`SELECT h.*, b.name, b.city_slug, b.category, b.phone, b.website, b.contact_email FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id WHERE h.business_id = ?`).bind(businessId).first<any>();
  if (!r || !r.website || r.site_status !== 'dead') return 'failed';
  const now = await checkSite(r.final_url ?? r.website);
  // 'blocked' means we couldn't see it this time (a timeout or a refusal): not proof either way, so wait for the next run.
  if (now.status === 'blocked') { await db.prepare(`UPDATE hgs_prospects SET checked_at = datetime('now') WHERE business_id = ?`).bind(businessId).run(); return 'failed'; }
  if (now.status !== 'dead') {
    await db.prepare(`UPDATE hgs_prospects SET checked_at = datetime('now'), site_status = ?, issues = ?, score = ?, final_url = ?, email = COALESCE(?, email) WHERE business_id = ?`)
      .bind(now.status, JSON.stringify(now.issues), scoreOf(now.issues), now.finalUrl, now.email, businessId).run();
    return 'recovered';
  }
  await db.prepare(`UPDATE hgs_prospects SET checked_at = datetime('now'), issues = ? WHERE business_id = ?`).bind(JSON.stringify(now.issues), businessId).run();
  const email = cleanEmail(r.email ?? r.contact_email);
  if (!email) return 'no_email';
  const ms = await mailServer(email);
  if (ms === 'none') return 'no_email';
  if (ms === 'unknown') return 'failed';
  const already = await db.prepare(`SELECT 1 FROM hgs_prospects WHERE sent_at IS NOT NULL AND lower(email) = ? AND business_id != ? LIMIT 1`).bind(email, businessId).first();
  if (already) return 'duplicate';
  const token = r.token ?? (await buildPreview(env, businessId));
  if (!token) return 'failed';
  const site = env.SITE_URL.replace(/\/$/, '');
  const name = displayName(r.name);
  const own = await siteFollowsUp(db);
  const ok = await hgsPost(db, 'hgs_preview', {
    email, first_name: r.first_name ?? '', business_name: name, city: r.city_slug ? CITY_NAMES[r.city_slug] : 'Broward', category: categoryLabel(r.category),
    phone: r.phone ?? '', website: r.website ?? '', preview_url: `${site}/p/${token}`, problem: topPitch(now.issues),
    problems: now.issues.map((i) => ISSUES[i]?.label ?? i).join(', '), has_website: 'yes', kind: 'site_down',
    ...outreachCopy('site_down', name, now.issues.includes('parked')), ...(own ? NO_BUILT_IN_FOLLOWUP : {}),
    tags: ['hgs-preview', 'hgs-site-down', 'broward-prospect'],
  });
  if (!ok) return 'failed';
  await db.prepare(`UPDATE hgs_prospects SET sent_at = datetime('now'), email = ?, picked_at = COALESCE(picked_at, datetime('now')), sent_kind = 'site_down', fu_hl = ? WHERE business_id = ?`).bind(email, own ? 0 : 1, businessId).run();
  return 'sent';
}

/** Sends a built preview through HighLevel (or, for a site that is down, the note about that). Never sends twice to the same inbox. */
export async function sendPreview(env: Env, businessId: number): Promise<'sent' | 'no_email' | 'duplicate' | 'failed' | 'thin' | 'recovered'> {
  const db = env.DB;
  await ensureFollowups(db);
  const r = await db.prepare(`SELECT h.*, b.name, b.city_slug, b.category, b.subtype, b.phone, b.website, b.contact_email FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id WHERE h.business_id = ?`).bind(businessId).first<any>();
  if (r?.site_status === 'dead') return sendSiteDown(env, businessId);
  if (!r?.token) return 'failed';
  // Never send a preview that isn't built from their own content.
  if (previewProblemsFor(r).length) return 'thin';
  const email = cleanEmail(r.email ?? r.contact_email);
  if (!email) return 'no_email';
  const ms = await mailServer(email);
  if (ms === 'none') return 'no_email';
  if (ms === 'unknown') return 'failed';
  const already = await db.prepare(`SELECT 1 FROM hgs_prospects WHERE sent_at IS NOT NULL AND lower(email) = ? AND business_id != ? LIMIT 1`).bind(email, businessId).first();
  if (already) return 'duplicate';
  const issues: string[] = JSON.parse(r.issues ?? '[]');
  const site = env.SITE_URL.replace(/\/$/, '');
  const own = await siteFollowsUp(db);
  // A concept's follow-ups are worded for a place with no website, and only lib/followups.ts has those words. HighLevel's
  // own fixed follow-up talks about "your site", so a concept is never sent while HighLevel would still send that one.
  if (r.concept && !own) return 'failed';
  const cityName = r.city_slug && CITY_NAMES[r.city_slug] ? CITY_NAMES[r.city_slug] : 'Broward';
  const ok = await hgsPost(db, 'hgs_preview', {
    email, first_name: r.first_name ?? '', business_name: displayName(r.name), city: cityName, category: categoryLabel(r.category),
    phone: r.phone ?? '', website: r.website ?? '', preview_url: `${site}/p/${r.token}`, problem: topPitch(issues),
    problems: issues.map((i) => ISSUES[i]?.label ?? i).join(', '), has_website: r.site_status === 'none' ? 'no' : 'yes', kind: 'preview',
    ...outreachCopy('preview', displayName(r.name)), ...(r.concept ? conceptCopy(cityName === 'Broward' ? 'Broward County' : cityName) : {}), ...(own ? NO_BUILT_IN_FOLLOWUP : {}),
    tags: r.concept ? ['hgs-preview', 'hgs-concept', 'broward-prospect'] : ['hgs-preview', 'broward-prospect'],
  });
  if (!ok) return 'failed';
  await db.prepare(`UPDATE hgs_prospects SET sent_at = datetime('now'), email = ?, sent_kind = 'preview', fu_hl = ? WHERE business_id = ?`).bind(email, own ? 0 : 1, businessId).run();
  return 'sent';
}

// ---- Autopilot ----
export interface AutoSettings { on: boolean; per_day: number }
/** Lowest problem score the autopilot sends to. 25 is a site missing at least tap-to-call and a contact form (the same bar as the "To pick" list). */
export const AUTO_MIN_SCORE = 25;
export async function autoSettings(db: D1Database): Promise<AutoSettings> {
  const v = await db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_auto'`).first<{ value: string }>().catch(() => null);
  try { return { on: false, per_day: 10, ...(v ? JSON.parse(v.value) : {}) }; } catch { return { on: false, per_day: 10 }; }
}
/** Which prospects the autopilot may send to. One rule, shared with the admin page's "waiting to send" count. */
const AUTO_WHERE = `b.status = 'active' AND h.skip = 0 AND h.sent_at IS NULL AND h.site_status IN ('weak', 'dead', 'none') AND h.score >= ${AUTO_MIN_SCORE}
      AND b.category NOT IN ('hotels', 'restaurants', 'food-trucks')
      AND (h.site_status IN ('weak', 'dead') OR h.site_data IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.kind = 'correction' AND json_extract(l.payload, '$.slug') = b.slug AND l.created_at >= datetime('now', '-60 days'))`;
/** For the admin page: how many prospects are lined up, and what the autopilot said the last time it ran. */
export async function autoStatus(db: D1Database) {
  const [w, l, f] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(h.email, b.contact_email) IS NOT NULL), 0) AS with_email FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id WHERE ${AUTO_WHERE}`),
    db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_auto_last'`),
    db.prepare(`SELECT COALESCE(h.contact_form, 'not looked at yet') AS kind, COUNT(*) AS n FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id
      WHERE ${AUTO_WHERE} AND h.site_status = 'weak' AND COALESCE(h.email, b.contact_email) IS NULL GROUP BY 1`),
  ]);
  const a = (w.results[0] ?? {}) as { n?: number; with_email?: number };
  let last: { at: string; note: string } | null = null;
  try { const v = (l.results[0] as { value?: string } | undefined)?.value; last = v ? JSON.parse(v) : null; } catch { /* unreadable */ }
  const forms = Object.fromEntries((f.results as { kind: string; n: number }[]).map((x) => [x.kind, Number(x.n)])) as Record<string, number>;
  return { waiting: Number(a.n ?? 0), withEmail: Number(a.with_email ?? 0), last, forms };
}
export async function saveAutoSettings(db: D1Database, s: AutoSettings) {
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_auto', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify(s)).run();
}

/**
 * Weekday mornings (9 to noon Eastern), a few per run until the day's limit: pick the best prospects, build each preview,
 * check it, and send the good ones. Ones that fail the check are set aside with the reason.
 */
export async function hgsAutopilot(env: Env, perRun = 4) {
  // Charles asked for 20 a day instead of 10 (Dec 19, 2026). Applied once, and only if the limit is still the old default.
  const raised = await env.DB.prepare(`SELECT 1 FROM import_state WHERE key = 'hgs_per_day_20'`).first().catch(() => 1);
  if (!raised) {
    const cur = await autoSettings(env.DB);
    if (cur.per_day === 10) await saveAutoSettings(env.DB, { ...cur, per_day: 20 });
    await env.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_per_day_20', datetime('now')) ON CONFLICT(key) DO NOTHING`).run().catch(() => {});
  }
  const db = env.DB;
  await ensureHgs(db);
  const s = await autoSettings(db);
  if (!s.on || !(await hgsWebhook(db))) return { read: 0, kept: 0, note: 'autopilot off' };
  const now = new Date();
  const et = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(now);
  const hour = Number(et.find((p) => p.type === 'hour')?.value), day = et.find((p) => p.type === 'weekday')?.value ?? '';
  if (['Sat', 'Sun'].includes(day) || hour < 9 || hour >= 12) return { read: 0, kept: 0, note: 'outside sending hours' };
  if (quietDay(now)) return { read: 0, kept: 0, note: 'autopilot holiday: nothing sent today' };
  const today = await db.prepare(`SELECT COUNT(*) AS n FROM hgs_prospects WHERE sent_at >= datetime('now', '-14 hours')`).first<{ n: number }>();
  let room = Math.min(perRun, Math.max(0, s.per_day - (today?.n ?? 0)));
  if (!room) return { read: 0, kept: 0, note: 'daily limit reached' };
  const pick = `SELECT h.business_id, h.email, h.site_status, b.name, b.category, b.subtype, b.website, b.contact_email, b.city_slug, b.claimed
    FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id
    WHERE ${AUTO_WHERE} AND COALESCE(h.email, b.contact_email) IS NOT NULL`;
  // Two lines: sites that are down (they get a short note), and weak sites (they get a preview). Each run splits its
  // room between them, so neither kind crowds the other out.
  const [down, weak] = await db.batch([
    db.prepare(`${pick} AND h.site_status = 'dead' ORDER BY h.checked_at ASC, h.business_id LIMIT 12`),
    db.prepare(`${pick} AND h.site_status != 'dead' ORDER BY h.score DESC, b.claimed DESC, h.business_id LIMIT 40`),
  ]);
  let downRoom = weak.results.length ? Math.ceil(room / 2) : room;
  const results = [...(down.results as any[]), ...(weak.results as any[])];
  let read = 0, sent = 0;
  const notes: string[] = [];
  for (const r of results) {
    if (!room) break;
    if (r.site_status === 'dead' && !downRoom) continue;
    const email = cleanEmail(r.email ?? r.contact_email);
    const setAside = async (why: string) => { await db.prepare(`UPDATE hgs_prospects SET skip = 2, outcome = ? WHERE business_id = ?`).bind(`auto: ${why}`, r.business_id).run(); notes.push(`${r.name}: ${why}`); };
    // Chains and corporate records ("CVS Pharmacy #2848 Attn Licensing Dept") have a head office that buys their websites.
    if (BIG_NAMES.test(r.name)) { await setAside('big brand or chain'); continue; }
    if (!email) { await setAside('no usable email'); continue; }
    // An address at some other company's domain usually belongs to whoever built or hosts the site, not the business.
    // (A verified owner's address was proven when they claimed the listing, so it is taken as theirs.)
    if (!r.claimed && !emailFits(email, r.website, r.name)) { await setAside("the email on file looks like another company's address"); continue; }
    // A dead mail domain means a bounce, and bounces hurt the sending address. Check before doing any work.
    const ms = await mailServer(email);
    if (ms === 'none') { await setAside('email domain has no mail server'); continue; }
    if (ms === 'unknown') { notes.push(`${r.name}: couldn't check the email domain, will retry`); continue; }
    read++;
    if (r.site_status === 'dead') {
      // A site that is down gets a short, honest note instead of a preview (checked once more inside, right before sending).
      const res = await sendSiteDown(env, r.business_id);
      if (res === 'sent') { sent++; room--; downRoom--; }
      else if (res === 'recovered') notes.push(`${r.name}: site is back up, no note sent`);
      else if (res === 'duplicate') await setAside('that inbox already got a preview');
      else if (res === 'no_email') await setAside('no usable email');
      else notes.push(`${r.name}: couldn't confirm or send just now, will retry`);
      continue;
    }
    await buildPreview(env, r.business_id);
    const row = await db.prepare(`SELECT site_status, site_data FROM hgs_prospects WHERE business_id = ?`).bind(r.business_id).first<any>();
    const sd: SiteData | null = row?.site_data ? JSON.parse(row.site_data) : null;
    const city = r.city_slug && r.city_slug !== 'unincorporated-broward' ? CITY_NAMES[r.city_slug] : 'Broward County';
    const problems = previewProblems({ site_status: row.site_status, website: r.website }, sd, previewServices(sd, tradeDefaults(r.category, r.subtype, r.name), city, r.name));
    if (problems.length) { await setAside(problems.join('; ')); continue; }
    const res = await sendPreview(env, r.business_id);
    if (res === 'sent') { sent++; room--; }
    else if (res === 'duplicate') await setAside('that inbox already got a preview');
    else if (res === 'no_email') await setAside('no usable email');
    else if (res === 'thin') await setAside('not enough of their own content for a preview');
    else { notes.push(`${r.name}: HighLevel didn't accept it`); break; }
  }
  const note = !results.length ? 'nothing lined up: every prospect with an email that meets the bar has been sent or set aside' : `sent ${sent}${read ? `, built and checked ${read}` : ''}${notes.length ? `; ${notes.slice(0, 5).join(' | ')}` : ''}`;
  // Leave a note for the admin page, so "why didn't anything go out" always has an answer.
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_auto_last', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(JSON.stringify({ at: new Date().toISOString(), note: note.slice(0, 400) })).run().catch(() => {});
  return { read, kept: sent, note: `autopilot ${note}` };
}
