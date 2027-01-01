// Follow-up emails after a preview (or a "your site is down" note), written for what that business actually did with it.
//
// Up to three, on days 3, 7 and 14 after the first email, never closer together than three days, weekdays only.
// All three come from here (for first emails sent before Dec 21, 2026, HighLevel's own workflow sent the first one:
// see fu_hl). Each is chosen at the moment it goes out, from what a real person did on the preview (see
// lib/previewact.ts and lib/visitor.ts; email scanners are never counted):
//
//   unseen    no sign that anyone looked            -> assume it got buried: lead with the one problem, keep it short
//   glanced   opened it, left quickly               -> point at the one part worth a second look
//   read      stayed, read down the page            -> answer "what happens if I say yes", then "what would you change"
//   reached   tapped Email on the preview           -> make sure their message got through
//   tried     sent a test through the form or chat  -> they have seen it work; ask if they want it live
//
// The third is always the last note: "should I stop?" with three numbered answers, or a shorter sign-off. A "site is
// down" note gets its own three, and the site is checked again right before each: if it is back up, nothing more is sent.
//
// Nothing is sent to anyone who said yes, whose listing is closed, whose follow-ups were stopped in admin, or more than
// 30 days after the first email. A reply or a bounce stops them too: HighLevel reports each one to /api/hgs/stop (its
// workflows "HGS - Stop follow-ups (replied)" and "(bounced)"), tags the contact "hgs-stop", and its outreach workflow
// refuses the follow-up event for anyone with that tag. An unsubscribe or spam complaint is enforced by HighLevel itself,
// which won't email that contact again. Nothing goes out on Christmas Eve, Christmas Day, New Year's Day, July 4 or
// Thanksgiving.
//
// One more, outside the day count (added Jan 1, 2027, at Charles's request): the "what did you think?" note. About five
// minutes after a real person has opened their preview and scrolled it, they get one short email asking what they think.
// It goes out once per business, takes the place of their next follow-up (so nobody ever gets more than three), and the
// day-3/7/14 notes carry on after it, at least three days later. See runNudges at the bottom.
//
// Voice (Charles's rules for HGS outreach): short, one useful point, a lowercase subject tied to their site, one easy
// question at the end, no sign-off, no urgency, no guarantees, nothing invented.
import { hgsPost, hgsWebhook, cleanEmail, checkSite, scoreOf, ISSUES, quietDay } from './hgs';
import { displayName, previewProblemsFor } from './hgspreview';
import { activityOf, ensureActivity, summarize } from './previewact';
import { ensurePreviewLeads, leadEmailOn } from './previewlive';
import { CITY_NAMES } from './shared';

/** Days after the first email for follow-up 1, 2 and 3. */
export const FOLLOW_DAYS = [3, 7, 14];
const MIN_GAP_DAYS = 3, MAX_AGE_DAYS = 30;
/** Link opens only count as "a person opened it" for previews sent after scanner opens started being left out. */
const OPENS_TRUSTED_FROM = '2026-12-24';

export type FollowState = 'tried' | 'reached' | 'read' | 'glanced' | 'unseen';
export type FollowKind = 'preview' | 'site_down';
export const STATE_WORDS: Record<FollowState, string> = {
  unseen: 'no sign anyone looked', glanced: 'had a quick look', read: 'read it properly', reached: 'tapped Email on it', tried: 'tested the form or chat',
};

const ready = new WeakSet<object>();
export async function ensureFollowups(db: D1Database) {
  if (ready.has(db)) return;
  for (const col of ['fu_count INTEGER NOT NULL DEFAULT 0', 'fu_last_at TEXT', 'fu_log TEXT', 'fu_stop TEXT', 'fu_hl INTEGER', 'sent_kind TEXT', 'wants_at TEXT', 'wants_phone TEXT', 'replied_at TEXT', 'bounced_at TEXT', 'concept TEXT', 'fu_nudge_at TEXT'])
    await db.prepare(`ALTER TABLE hgs_prospects ADD COLUMN ${col}`).run().catch(() => {});
  await ensureActivity(db);
  await ensurePreviewLeads(db);
  ready.add(db);
}

export interface FollowSettings { on: boolean; per_day: number; ready: boolean; v2: boolean; /** The "what did you think?" note (on unless switched off in admin; only ever sends while follow-ups are on). */ nudge: boolean }
/**
 * `ready` means the HGS workflow in HighLevel has the email step for the "hgs_followup" event. Until it does, the switch
 * can't be turned on: an event the workflow doesn't know could be handled as something else.
 */
export async function followSettings(db: D1Database): Promise<FollowSettings> {
  const [a, b, c, d] = await db.batch([
    db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_followups'`),
    db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_followups_ready'`),
    db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_fu_v2'`),
    db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_nudge'`),
  ]).catch(() => [{ results: [] }, { results: [] }, { results: [] }, { results: [] }] as any);
  let s = { on: false, per_day: 30 };
  try { const v = (a.results[0] as { value?: string } | undefined)?.value; if (v) s = { ...s, ...JSON.parse(v) }; } catch { /* keep the defaults */ }
  const ready = (b.results[0] as { value?: string } | undefined)?.value === '1';
  // v2 (Dec 24, 2026): the HGS workflow in HighLevel no longer sends its own day-3 follow-up (unless a first email asks
  // it to with followup_by = "highlevel"), and has the "Last note" email with separate lines for the three answers.
  const v2 = (c?.results?.[0] as { value?: string } | undefined)?.value === '1';
  const nudge = (d?.results?.[0] as { value?: string } | undefined)?.value !== '0';
  return { on: !!s.on && ready, per_day: Math.max(1, Math.min(60, Number(s.per_day) || 30)), ready, v2, nudge };
}
export async function saveFollowSettings(db: D1Database, s: { on: boolean; per_day: number }) {
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_followups', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(JSON.stringify(s)).run();
}
/**
 * Whether a first email tells HighLevel to leave every follow-up to this file (true), or HighLevel still sends its own
 * fixed one three days later (false). True once the HighLevel workflow has been changed to allow it (v2): then all three
 * follow-ups come from here, on weekdays, never on a holiday, in the wording above.
 */
export const siteFollowsUp = async (db: D1Database) => (await followSettings(db)).v2;

/** What HighLevel can report about an inbox, and the words shown in admin for each. */
export const STOP_WORDS: Record<string, string> = { replied: 'they replied', bounced: 'the email bounced', unsubscribed: 'they unsubscribed', complained: 'they marked it as spam' };
/**
 * HighLevel says this inbox replied, bounced, unsubscribed or complained: no more follow-ups to it. A reply and a bounce are
 * also dated, so admin can show them. Only ever switches follow-ups off. Returns how many prospects it matched.
 */
export async function stopByEmail(db: D1Database, rawEmail: unknown, reason: string): Promise<number> {
  await ensureFollowups(db);
  const email = String(rawEmail ?? '').toLowerCase().trim();
  if (email.length > 120 || !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email)) return 0;
  const why = STOP_WORDS[reason] ?? 'HighLevel said to stop';
  const r = await db.prepare(`UPDATE hgs_prospects SET fu_stop = COALESCE(fu_stop, ?1),
      replied_at = CASE WHEN ?2 = 'replied' THEN COALESCE(replied_at, datetime('now')) ELSE replied_at END,
      bounced_at = CASE WHEN ?2 = 'bounced' THEN COALESCE(bounced_at, datetime('now')) ELSE bounced_at END
    WHERE sent_at IS NOT NULL AND lower(email) = ?3`).bind(why, reason, email).run();
  return r.meta?.changes ?? 0;
}

/** What the business did with its preview, from people only. */
export function followState(r: Record<string, any>): FollowState {
  const a = activityOf(r);
  if (Number(r.lead_count) > 0 || a?.taps.form_sent || a?.taps.chat_msg) return 'tried';
  if (a?.taps.email) return 'reached';
  if (a && (a.secs >= 45 || a.depth >= 50 || a.sections.includes('offer') || a.taps.call || a.taps.quote || a.taps.service || a.taps.form || a.taps.chat)) return 'read';
  const opens = Math.max(0, Number(r.views ?? 0) - Number(r.act_scan_opens ?? 0));
  if (a || (opens > 0 && String(r.sent_at ?? '') >= OPENS_TRUSTED_FROM)) return 'glanced';
  return 'unseen';
}

/** What the concept does about each problem, as a sentence a person would type. */
const FIXED: Record<string, (name: string) => string> = {
  no_mobile: (n) => `The one I built for ${n} is made for phones first, so it reads fine on a small screen.`,
  no_call: (n) => `On the one I built for ${n}, your number is one tap to call.`,
  no_quote: (n) => `The one I built for ${n} has a quote button right at the top.`,
  no_form: (n) => `The one I built for ${n} has a request form, so after-hours inquiries still reach you.`,
  old_copyright: (n) => `The one I built for ${n} looks current.`,
  no_https: (n) => `The one I built for ${n} loads securely, no browser warning.`,
};
const lowerFirst = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);
/**
 * Two or three wordings for each slot, so thirty businesses a day don't all get the same sentences. The pick depends only
 * on the business, so the same business always gets the same one.
 */
function pick<T>(seed: number, slot: number, options: T[]): T {
  // Listing numbers run in batches (a whole import can be all even), so mix the bits before choosing.
  let h = (Math.trunc(seed) + slot * 7919) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = (h ^ (h >>> 16)) >>> 0;
  return options[h % options.length];
}

export interface FollowCopy { subject: string; preheader: string; p1: string; p2: string; close: string; variant: string; list?: string[] }
export interface CopyInput { step: number; state: FollowState; kind: FollowKind; name: string; host: string | null; issues: string[]; hasPhone: boolean; leadOn: boolean; parked?: boolean; seed?: number;
  /** A hand-built concept for a place with no website (lib/concepts.ts): nothing may mention "your current site" or their own photos. */
  concept?: boolean;
  /** They already had the "what did you think?" note in place of follow-up 1. */
  afterNudge?: boolean }

/**
 * The words of one follow-up. Pure: same input, same email. Every claim in it comes from something on file.
 * Written the way Charles would type a quick note to another owner (wording he approved Dec 24, 2026): the first two
 * arrive as replies to his first email, and the last is a short "should I stop?" with three numbered answers (`list`),
 * or for one business in three a shorter sign-off.
 */
export function followCopy(i: CopyInput): FollowCopy {
  const { name } = i;
  let step = i.step;
  const seed = i.seed ?? 0;
  const re = `Re: quick idea for ${name}`;
  const make = (variant: string, subject: string, p1: string, close: string): FollowCopy => ({ variant, subject, preheader: close, p1, p2: '', close });
  if (i.kind === 'site_down') {
    const host = i.host ?? `the website for ${name}`;
    const now = i.parked ? 'showing a placeholder page instead of your business' : 'not loading';
    if (step === 1) return make('down-1', re, pick(seed, 1, [
      `Checked ${host} again just now and it's still ${now}, so anybody who clicks it from Google hits a dead end. Here's what I saw, and what I'd put up instead:`,
      `Just looked at ${host} again and it's still ${now}. Anyone who finds you on Google and clicks through gets nothing. Here's what I saw, and what I'd put in its place:`,
    ]), 'Is the site something you still want up?');
    if (step === 2) return make('down-2', re, pick(seed, 2, [
      `Me again. When I looked a minute ago ${host} was still ${now}. If the old site's gone for good, I can get a working one up on the same address, with your services and phone number right up top:`,
      `Quick follow-up. I checked ${host} again just now and it's still ${now}. If the old site isn't coming back, I can put a working one on the same address, services and phone number up top:`,
    ]), 'Want me to?');
    return make('down-3', `last one about ${host}`,
      `Last one from me. When I checked just now ${host} was still ${now}, so I wanted to flag it one more time. If you've already got somebody on it, ignore me. If not, here's what I'd put up:`, 'Should I leave it with you?');
  }
  // Someone whose first follow-up was the "what did you think?" note never got the first note written for what they did
  // on the preview (how it works and the price, or "saw your test come through"), so their second follow-up is that one.
  if (i.afterNudge && step === 2) step = 1;
  if (i.concept) return conceptFollowCopy({ ...i, step }, re, make);
  // The problems worth naming, biggest first. "No tap-to-call" is only raised when the concept can actually show their number.
  const ranked = i.issues.filter((k) => FIXED[k] && ISSUES[k] && k !== 'none' && (k !== 'no_call' || i.hasPhone)).sort((a, b) => ISSUES[b].weight - ISSUES[a].weight);
  const [i1, i2] = ranked;

  // The last note is the same whatever they did: nobody has answered, and it asks them to.
  if (step >= 3) {
    const v = pick(seed, 3, ['a', 'b', 'short']);
    if (v === 'short') return make('last-short', 'ok, last one',
      `Last one, promise. I'll quit filling up your inbox after this. The site I mocked up for ${name} is still here if you ever get curious:`, "If it's a no, just say so and I'll go bug somebody else.");
    return v === 'a'
      ? { variant: 'last-123a', subject: 'should I stop?', preheader: '', close: '',
          p1: "Last one from me, promise. Haven't heard back, so I'm guessing it's one of three:",
          list: ['1. Not interested', '2. Slammed right now, try me in a few months', "3. These went to spam and I've been talking to myself"],
          p2: "Reply with a number and I'll take it from there. The site's still up if you're curious:" }
      : { variant: 'last-123b', subject: '1, 2 or 3?', preheader: '', close: '',
          p1: "Last note, then I'll leave you alone. I haven't heard back, so I figure it's one of these:",
          list: ['1. Not for us', '2. Busy, check back in a few months', "3. My emails are in your spam folder and I'm talking to myself"],
          p2: `Just reply with the number. The site I mocked up for ${name} is still here in the meantime:` };
  }

  if (step === 1) {
    if (i.state === 'tried') return make('tried-1', re,
      `Saw a test come through on the ${name} mockup, so you've seen how a customer's request would reach you on the live version. It's still up:`, 'Want me to make it live?');
    if (i.state === 'reached') return make('reached-1', re,
      `If you tried to email me from the ${name} mockup and it didn't go through, replying here gets me directly. It's still up:`, 'What can I answer for you?');
    if (i.state === 'read') return make('read-1', re,
      `If you got a chance to go through the ${name} mockup, here's how it works if you want it: I finish it with your real info, hook up your domain, host it and keep it updated. $197 a month, nothing upfront. Still here:`, 'Any questions I can answer?');
    if (i.state === 'glanced') return i1
      ? make('glanced-1', re, `In case you only skimmed the mockup I sent: ${lowerFirst(FIXED[i1](name))} Your current site doesn't do that. Here it is again:`, "Is that something you'd want live?")
      : make('glanced-1b', re, `In case you only skimmed the mockup I sent for ${name}: it's built from your own services and photos, not a template. Here it is again:`, "Anything you'd change?");
    const [p1, close] = pick(seed, 4, [
      [`Bumping this in case it got buried. Here's that site I mocked up for ${name}:`, "Easy to change anything on it. Colors, services, whatever. Anything you'd want different?"],
      [`Floating this back up in case it slid down your inbox. Here's the site I mocked up for ${name}:`, 'Worth 20 seconds?'],
      [`Not sure my first note made it to you, so here's the site I mocked up for ${name} again:`, 'If something on it looks off, I can change it. Want me to?'],
    ]);
    return make('unseen-1', re, p1, close);
  }

  // Second follow-up. By now "tested it" and "tapped Email" have had their own note, so they get the "what would you change" one.
  const state = i.state === 'tried' || i.state === 'reached' ? 'read' : i.state;
  if (state === 'read') return make('read-2', re, pick(seed, 5, [
    `Quick one. Anything on the ${name} mockup you'd want different? Colors, wording, which services go up top, all easy to change before it goes live:`,
    `Quick question on the ${name} mockup: anything you'd change? Colors, wording, which services sit up top. All easy before it goes live:`,
  ]), "What's the first thing you'd fix?");
  if (state === 'glanced') return i.leadOn
    ? make('glanced-2', re, `One thing that's easy to miss on the ${name} mockup: the form and the chat actually work. Send yourself a test and it lands in your inbox like a customer's would:`, 'Want to try it?')
    : make('glanced-2b', re, `One thing that's easy to miss on the ${name} mockup: it's built from your own services and photos, not a template:`, "Anything you'd change?");
  const ask = pick(seed, 7, ['Worth a minute?', 'Want to take a look?']);
  return i2
    ? make('unseen-2', re, pick(seed, 6, [
        `Me again. One thing I didn't mention: ${ISSUES[i2].pitch}. ${FIXED[i2](name)} Here it is if you never got to it:`,
        `Quick follow-up. Something else I noticed on your current site: ${ISSUES[i2].pitch}. ${FIXED[i2](name)} Take a look:`,
      ]), ask)
    : make('unseen-2b', re, pick(seed, 6, [
        `Me again. Still have that site I mocked up for ${name}, built from your own services and photos. Here it is if you never got to it:`,
        `Quick follow-up. The site I mocked up for ${name} is still sitting here, built from your own services and photos:`,
      ]), ask);
}

/**
 * Follow-ups for a hand-built concept: a place that is new or about to open, with no website. The concept was designed by
 * hand, its menu, hours and photos are stand-ins, and its form is a demo, so nothing here says "your current site", "your
 * own photos" or "the form works". The last note is the shared one: it only says the mockup is still up.
 */
function conceptFollowCopy(i: CopyInput, re: string, make: (variant: string, subject: string, p1: string, close: string) => FollowCopy): FollowCopy {
  const { step, name } = i;
  const seed = i.seed ?? 0;
  if (step >= 3) return followCopy({ ...i, concept: false, issues: [] });
  if (step === 1) {
    if (i.state === 'reached') return make('c-reached-1', re,
      `If you tried to email me from the ${name} mockup and it didn't go through, replying here gets me directly. It's still up:`, 'What can I answer for you?');
    if (i.state === 'read' || i.state === 'tried') return make('c-read-1', re,
      `If you got a chance to go through the ${name} mockup, here's how it works if you want it: you send me the real menu, hours and photos, I finish it, hook up your domain, host it and keep it updated. $197 a month, nothing upfront. Still here:`, 'Any questions I can answer?');
    if (i.state === 'glanced') return make('c-glanced-1', re,
      `In case you only skimmed the mockup I sent for ${name}: the menu, hours and photos on it are placeholders until you send me the real ones, and the look is easy to change. Here it is again:`, "Anything you'd change?");
    const [p1, close] = pick(seed, 4, [
      [`Bumping this in case it got buried. Here's that site I mocked up for ${name}:`, "Easy to change anything on it. Colors, wording, whatever. Anything you'd want different?"],
      [`Floating this back up in case it slid down your inbox. Here's the site I mocked up for ${name}:`, 'Worth 20 seconds?'],
      [`Not sure my first note made it to you, so here's the site I mocked up for ${name} again:`, 'If something on it looks off, I can change it. Want me to?'],
    ]);
    return make('c-unseen-1', re, p1, close);
  }
  if (i.state === 'read' || i.state === 'tried' || i.state === 'reached') return make('c-read-2', re, pick(seed, 5, [
    `Quick one. Anything on the ${name} mockup you'd want different? Colors, wording, what goes on the menu, all easy to change before it goes live:`,
    `Quick question on the ${name} mockup: anything you'd change? Colors, wording, what goes on the menu. All easy before it goes live:`,
  ]), "What's the first thing you'd fix?");
  if (i.state === 'glanced') return make('c-glanced-2', re,
    `One more thing on the ${name} mockup: nothing on it is locked in. Send me your real menu and hours and I'll swap them in before you decide anything:`, 'Want me to?');
  return make('c-unseen-2', re, pick(seed, 6, [
    `Me again. Still have that site I mocked up for ${name}. If you're buried in getting the place ready, tell me when would be better and I'll check back then:`,
    `Quick follow-up. The site I mocked up for ${name} is still sitting here. If now's a bad time, tell me when to check back:`,
  ]), pick(seed, 7, ['Worth a minute?', 'Want to take a look?']));
}

/** The numbered last note as one paragraph, for when the email it goes into has no separate lines for the three answers. */
export function inlineList(c: FollowCopy): string {
  if (!c.list?.length) return c.p1;
  const items = c.list.map((x) => x.replace(/^(\d+)\.\s+(.)/, (_, n, ch) => `${n}) ${ch.toLowerCase()}`));
  return `${c.p1} ${items.slice(0, -1).join(', ')}, or ${items[items.length - 1]}. ${c.p2}`;
}

/**
 * The "what did you think?" note. It never says "I saw you looking": it asks the question and puts the link back in front
 * of them. Two exceptions say what happened, because the person did it on purpose and knows they did: a test sent through
 * the form or chat, and a tap on Email.
 */
export function nudgeCopy(i: { state: FollowState; name: string; seed?: number; concept?: boolean }): FollowCopy {
  const { name } = i, seed = i.seed ?? 0;
  const re = `Re: quick idea for ${name}`;
  const base = { step: 1, kind: 'preview' as FollowKind, name, host: null, issues: [], hasPhone: false, leadOn: false, seed };
  // A hand-built concept's form is a demo, so "saw a test come through" would promise something it doesn't do.
  if (i.state === 'tried' && !i.concept) return { ...followCopy({ ...base, state: 'tried' }), variant: 'nudge-tried' };
  if (i.state === 'reached') return { ...followCopy({ ...base, state: 'reached' }), variant: 'nudge-reached' };
  const [p1, close] = pick(seed, 8, [
    [`Quick one: what do you think of the site I mocked up for ${name}? Here it is again so it's handy:`, "Anything you'd change?"],
    [`Curious what you think of the ${name} mockup so far. Good, bad, not for you, all useful to hear. Here's the link again:`, "What's your take?"],
    [`Wanted to ask what you think of the site I put together for ${name}. Here it is again:`, "What's the first thing you'd change?"],
  ]);
  return { variant: 'nudge-think', subject: re, preheader: close, p1, p2: '', close };
}

const ms = (t: string | null | undefined) => (t ? Date.parse(String(t).replace(' ', 'T') + 'Z') : NaN);
const hostOf = (u: string | null | undefined) => { try { return u ? new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '').toLowerCase() : null; } catch { return null; } };

/** Which follow-up a prospect is on, and whether it is due. Follow-up 1 belongs to HighLevel's own workflow for older sends (fu_hl). */
export function nextStep(r: Record<string, any>, now = Date.now()): { step: number; due: boolean; dueAt: number } | null {
  const done = (r.fu_hl == null ? 1 : Number(r.fu_hl)) + Number(r.fu_count ?? 0);
  if (done >= FOLLOW_DAYS.length) return null;
  const sent = ms(r.sent_at);
  if (!Number.isFinite(sent) || now - sent > MAX_AGE_DAYS * 864e5) return null;
  const lastAt = ms(r.fu_last_at);
  const dueAt = Math.max(sent + FOLLOW_DAYS[done] * 864e5, Number.isFinite(lastAt) ? lastAt + MIN_GAP_DAYS * 864e5 : 0);
  return { step: done + 1, due: now >= dueAt, dueAt };
}

const CANDIDATES = `SELECT h.*, b.name, b.slug, b.city_slug, b.category, b.subtype, b.phone, b.website, b.contact_email,
    (SELECT COALESCE(SUM(l.delivered), 0) FROM preview_leads l WHERE l.business_id = h.business_id) AS lead_count
  FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id
  WHERE h.sent_at IS NOT NULL AND h.sent_at >= datetime('now', '-${MAX_AGE_DAYS} days') AND h.sent_at <= datetime('now', '-${FOLLOW_DAYS[0]} days')
    AND h.fu_stop IS NULL AND h.wants_at IS NULL AND (b.status = 'active' OR h.concept IS NOT NULL) AND h.email IS NOT NULL AND h.token IS NOT NULL
    AND (COALESCE(h.fu_hl, 1) + COALESCE(h.fu_count, 0)) < ${FOLLOW_DAYS.length}
    AND (h.fu_last_at IS NULL OR h.fu_last_at <= datetime('now', '-${MIN_GAP_DAYS} days'))
  ORDER BY (COALESCE(h.act_visits, 0) > 0) DESC, COALESCE(h.act_secs, 0) DESC, h.sent_at DESC LIMIT ?`;

/** What kind of follow-up fits, going by what is on file right now (not re-checking the live site). Null when there is nothing to point to. */
function kindOnFile(r: Record<string, any>): FollowKind | null {
  let kind: FollowKind | null = null;
  if (r.site_status === 'dead') kind = 'site_down';
  else { try { kind = previewProblemsFor(r as any).length ? null : 'preview'; } catch { kind = null; } }
  // What they were first sent no longer matches what is true now (a working site went down, or a dead one came back):
  // a follow-up would talk past the first email, so there isn't one.
  if (kind && r.sent_kind && r.sent_kind !== kind) return null;
  return kind;
}

/** Did this prospect's follow-ups so far include the plain "what did you think?" note? */
function hadThinkNudge(r: Record<string, any>): boolean {
  try { return (JSON.parse(r.fu_log ?? '[]') as { variant?: string }[]).some((x) => x?.variant === 'nudge-think'); } catch { return false; }
}
function copyFor(r: Record<string, any>, step: number, kind: FollowKind, leadOn: boolean, issues: string[]) {
  const state = followState(r);
  return { state, copy: followCopy({ step, state, kind, name: displayName(r.name), host: hostOf(r.final_url ?? r.website), issues, hasPhone: !!(r.phone || r.site_phone), leadOn, parked: issues.includes('parked'), seed: Number(r.business_id) || 0, concept: !!r.concept && kind === 'preview', afterNudge: hadThinkNudge(r) }) };
}

export interface PlannedFollowup { business_id: number; name: string; city: string; sent_at: string; step: number; state: FollowState; kind: FollowKind; subject: string; body: string; due: boolean; dueAt: number }

/** For the admin page: who is next and what each would get, without sending anything or touching their websites. */
export async function planFollowups(db: D1Database, limit = 200): Promise<PlannedFollowup[]> {
  await ensureFollowups(db);
  const leadOn = await leadEmailOn(db);
  const { results } = await db.prepare(CANDIDATES.replace(`AND h.sent_at <= datetime('now', '-${FOLLOW_DAYS[0]} days')`, '').replace(`AND (h.fu_last_at IS NULL OR h.fu_last_at <= datetime('now', '-${MIN_GAP_DAYS} days'))`, '')).bind(limit).all<any>();
  const out: PlannedFollowup[] = [];
  for (const r of results) {
    const n = nextStep(r);
    const kind = kindOnFile(r);
    if (!n || !kind) continue;
    let issues: string[] = [];
    try { issues = JSON.parse(r.issues ?? '[]'); } catch { /* none */ }
    const { state, copy } = copyFor(r, n.step, kind, leadOn, issues);
    out.push({ business_id: r.business_id, name: displayName(r.name), city: CITY_NAMES[r.city_slug] ?? 'Broward County', sent_at: r.sent_at, step: n.step, state, kind, subject: copy.subject,
      body: copy.list ? `${copy.p1} / ${copy.list.join(' / ')} / ${copy.p2} [link]` : `${copy.p1} [link] ${copy.close}`, due: n.due, dueAt: n.dueAt });
  }
  return out.sort((a, b) => Number(b.due) - Number(a.due) || a.dueAt - b.dueAt);
}

/** Weekdays, 10 am to 4 pm Eastern: after the morning's first emails have gone, and still inside the working day. */
export function inFollowupHours(now = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(now);
  const hour = Number(p.find((x) => x.type === 'hour')?.value) % 24, day = p.find((x) => x.type === 'weekday')?.value ?? '';
  return !['Sat', 'Sun'].includes(day) && hour >= 10 && hour < 16;
}

/** Sends the follow-ups that are due, a few per run, up to the day's limit. Does nothing until switched on in admin. */
export async function runFollowups(env: Env, perRun = 5, now = new Date()): Promise<{ read: number; kept: number; note: string }> {
  const db = env.DB;
  await ensureFollowups(db);
  const s = await followSettings(db);
  if (!s.on || !(await hgsWebhook(db))) return { read: 0, kept: 0, note: 'follow-ups off' };
  if (quietDay(now)) return { read: 0, kept: 0, note: 'holiday: no follow-ups today' };
  if (!inFollowupHours(now)) return { read: 0, kept: 0, note: 'outside follow-up hours' };
  // First emails for hand-built concepts (lib/concepts.ts) count toward the same daily limit.
  const today = await db.prepare(`SELECT COALESCE(SUM(fu_last_at >= datetime('now', '-14 hours')), 0) + COALESCE(SUM(concept IS NOT NULL AND sent_at >= datetime('now', '-14 hours')), 0) AS n FROM hgs_prospects`).first<{ n: number }>();
  let room = Math.min(perRun, Math.max(0, s.per_day - Number(today?.n ?? 0)));
  if (!room) return { read: 0, kept: 0, note: 'daily follow-up limit reached' };
  const leadOn = await leadEmailOn(db);
  const { results } = await db.prepare(CANDIDATES).bind(200).all<any>();
  const site = env.SITE_URL.replace(/\/$/, '');
  let read = 0, sent = 0;
  const notes: string[] = [];
  const stop = async (id: number, why: string) => { await db.prepare(`UPDATE hgs_prospects SET fu_stop = ? WHERE business_id = ? AND fu_stop IS NULL`).bind(why, id).run(); };
  for (const r of results) {
    if (!room) break;
    const n = nextStep(r, now.getTime());
    if (!n || !n.due) continue;
    read++;
    const email = cleanEmail(r.email);
    if (!email) { await stop(r.business_id, 'no usable email'); continue; }
    let kind = kindOnFile(r);
    if (!kind) { await stop(r.business_id, 'no preview to point to'); continue; }
    let issues: string[] = [];
    try { issues = JSON.parse(r.issues ?? '[]'); } catch { /* none */ }
    if (kind === 'site_down') {
      // Never say a site is down without looking again right now.
      const live = await checkSite(r.final_url ?? r.website).catch(() => null);
      if (!live || live.status === 'blocked') { notes.push(`${r.name}: couldn't check their site just now, will retry`); continue; }
      if (live.status !== 'dead') {
        await db.prepare(`UPDATE hgs_prospects SET checked_at = datetime('now'), site_status = ?, issues = ?, score = ?, final_url = ?, fu_stop = 'their site is back up' WHERE business_id = ?`)
          .bind(live.status, JSON.stringify(live.issues), scoreOf(live.issues), live.finalUrl, r.business_id).run();
        notes.push(`${r.name}: site is back up, follow-ups stopped`);
        continue;
      }
      issues = live.issues;
    }
    const { state, copy } = copyFor(r, n.step, kind, leadOn, issues);
    // Claim the send first, so two runs landing together can't both send it.
    const claim = await db.prepare(`UPDATE hgs_prospects SET fu_last_at = datetime('now') WHERE business_id = ? AND (fu_last_at IS NULL OR fu_last_at <= datetime('now', '-${MIN_GAP_DAYS} days')) AND fu_stop IS NULL AND wants_at IS NULL`).bind(r.business_id).run();
    if ((claim.meta?.changes ?? 0) !== 1) continue;
    const first = String(r.first_name ?? '').trim();
    // The numbered last note has its own email in HighLevel, with a line for each answer. Until that email exists (v2),
    // it goes through the ordinary one as a single paragraph.
    const asList = !!copy.list && s.v2;
    const ok = await hgsPost(db, asList ? 'hgs_followup_list' : 'hgs_followup', {
      email, first_name: first, greeting: first ? `Hey ${first},` : 'Hey,', business_name: displayName(r.name), city: r.city_slug ? CITY_NAMES[r.city_slug] : 'Broward',
      preview_url: `${site}/p/${r.token}`, subject: copy.subject, preheader: copy.preheader,
      p1: copy.list && !asList ? inlineList(copy) : copy.p1, p2: asList ? copy.p2 : '', close: copy.close,
      l1: asList ? copy.list![0] : '', l2: asList ? copy.list![1] : '', l3: asList ? copy.list![2] : '',
      step: n.step, state, kind, variant: copy.variant, tags: ['hgs-followup', `hgs-followup-${n.step}`],
    });
    if (!ok) {
      await db.prepare(`UPDATE hgs_prospects SET fu_last_at = ? WHERE business_id = ?`).bind(r.fu_last_at ?? null, r.business_id).run();
      notes.push(`${r.name}: HighLevel didn't accept it`);
      break;
    }
    let log: unknown[] = [];
    try { log = JSON.parse(r.fu_log ?? '[]'); } catch { /* start over */ }
    log.push({ n: n.step, at: now.toISOString(), state, kind, variant: copy.variant, subject: copy.subject });
    await db.prepare(`UPDATE hgs_prospects SET fu_count = COALESCE(fu_count, 0) + 1, fu_log = ? WHERE business_id = ?`).bind(JSON.stringify(log.slice(-6)), r.business_id).run();
    sent++; room--;
    notes.push(`${r.name}: #${n.step} (${STATE_WORDS[state]})`);
  }
  return { read, kept: sent, note: `follow-ups sent ${sent}${notes.length ? `; ${notes.slice(0, 6).join(' | ')}` : ''}`.slice(0, 400) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The "what did you think?" note

/** Minutes after their last activity on the preview before the note goes (so it never lands while they are still reading). */
export const NUDGE_WAIT_MIN = 5;
/** After this long the moment has passed: the ordinary follow-ups, which are also written for what they did, take over. */
const NUDGE_MAX_HOURS = 40;
/** How far down the page counts as "actually scrolled" (25 = past the top part). */
export const NUDGE_MIN_DEPTH = 25;
/** A ceiling for one day. Real readers are rare; many at once would mean scanners are being mistaken for people. */
const NUDGE_PER_DAY = 10;

/** 9 am to 7 pm Eastern, any day of the week: the hours Charles set for emails to owners. */
export function inNudgeHours(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(now)) % 24;
  return hour >= 9 && hour < 19;
}

/**
 * Has a real person opened this preview and scrolled it, recently enough and long enough ago, with a follow-up still
 * unsent and no note of this kind sent before? `from` is when this feature was switched on: earlier visits never count.
 */
export function nudgeDue(r: Record<string, any>, now = Date.now(), from = 0): { due: boolean; why: string } {
  const no = (why: string) => ({ due: false, why });
  if (r.fu_nudge_at) return no('already had one');
  if (r.fu_stop || r.wants_at || r.replied_at || r.bounced_at) return no('stopped');
  const a = activityOf(r);
  if (!a || !a.last_at) return no('no real visit');
  const touched = Object.values(a.taps).some((n) => (n ?? 0) > 0);
  if (a.depth < NUDGE_MIN_DEPTH && !touched) return no('saw the top only');
  const last = ms(a.last_at), sent = ms(r.sent_at);
  if (!Number.isFinite(last) || !Number.isFinite(sent) || last < sent) return no('no real visit');
  if (last < from) return no('visit was before this was switched on');
  if (now - sent > MAX_AGE_DAYS * 864e5) return no('first email is too old');
  if (now - last < NUDGE_WAIT_MIN * 60_000) return no('still on the page');
  if (now - last > NUDGE_MAX_HOURS * 3600_000) return no('too long ago');
  const done = (r.fu_hl == null ? 1 : Number(r.fu_hl)) + Number(r.fu_count ?? 0);
  if (done >= FOLLOW_DAYS.length) return no('all follow-ups sent');
  return { due: true, why: '' };
}

const NUDGE_CANDIDATES = `SELECT h.*, b.name, b.slug, b.city_slug, b.category, b.subtype, b.phone, b.website, b.contact_email,
    (SELECT COALESCE(SUM(l.delivered), 0) FROM preview_leads l WHERE l.business_id = h.business_id) AS lead_count
  FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id
  WHERE h.sent_at IS NOT NULL AND h.sent_at >= ?1 AND h.fu_nudge_at IS NULL
    AND h.fu_stop IS NULL AND h.wants_at IS NULL AND (b.status = 'active' OR h.concept IS NOT NULL) AND h.email IS NOT NULL AND h.token IS NOT NULL
    AND COALESCE(h.act_visits, 0) > 0 AND h.act_last_at IS NOT NULL
    AND h.act_last_at <= ?2 AND h.act_last_at >= ?3
    AND (COALESCE(h.fu_hl, 1) + COALESCE(h.fu_count, 0)) < ${FOLLOW_DAYS.length}
  ORDER BY h.act_last_at DESC LIMIT 20`;

/**
 * Sends the "what did you think?" note to anyone who is due one. Runs every five minutes, so it lands about five to ten
 * minutes after they stop looking. Only while follow-ups are on, 9 am to 7 pm Eastern, never on a holiday. Each visit is
 * judged person-or-scanner once more right before sending, and the note is claimed first so it can only go once.
 */
export async function runNudges(env: Env, now = new Date()): Promise<{ read: number; kept: number; note: string }> {
  const db = env.DB;
  await ensureFollowups(db);
  const s = await followSettings(db);
  if (!s.on || !s.nudge || !(await hgsWebhook(db))) return { read: 0, kept: 0, note: 'off' };
  // The first run marks the start: a visit from before this existed never triggers a note.
  let from = (await db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_nudge_from'`).first<{ value: string }>())?.value ?? null;
  if (!from) {
    from = now.toISOString();
    await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_nudge_from', ?1) ON CONFLICT(key) DO NOTHING`).bind(from).run();
  }
  if (quietDay(now)) return { read: 0, kept: 0, note: 'holiday' };
  if (!inNudgeHours(now)) return { read: 0, kept: 0, note: 'outside hours' };
  // Every time below is worked out from `now`, in the database's own "YYYY-MM-DD HH:MM:SS" (UTC) form.
  const at = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString().replace('T', ' ').slice(0, 19);
  const nowSql = at(0);
  const { results } = await db.prepare(NUDGE_CANDIDATES).bind(at(MAX_AGE_DAYS * 864e5), at(NUDGE_WAIT_MIN * 60_000), at(NUDGE_MAX_HOURS * 3600_000)).all<any>();
  if (!results.length) return { read: 0, kept: 0, note: 'nobody due' };
  const today = await db.prepare(`SELECT COUNT(*) AS n FROM hgs_prospects WHERE fu_nudge_at >= ?`).bind(at(24 * 3600_000)).first<{ n: number }>();
  let room = Math.max(0, NUDGE_PER_DAY - (today?.n ?? 0));
  const site = env.SITE_URL.replace(/\/$/, '');
  const fromMs = Date.parse(from);
  let read = 0, sent = 0;
  const notes: string[] = [];
  for (const row of results) {
    read++;
    if (!room) { notes.push('daily limit reached'); break; }
    // Judge the visits again with everything known now: a scanner can look like a person for its first half minute.
    const sum = await summarize(db, row.business_id, row.sent_at).catch(() => null);
    if (!sum) continue;
    const r = { ...row, act_visits: sum.visits, act_secs: sum.secs, act_depth: sum.depth, act_taps: JSON.stringify(sum.taps), act_sections: JSON.stringify(sum.sections), act_last_at: sum.last_at };
    const d = nudgeDue(r, now.getTime(), Number.isFinite(fromMs) ? fromMs : 0);
    if (!d.due) continue;
    const email = cleanEmail(r.email);
    if (!email || !kindOnFile(r)) continue;
    const n = nextStep(r, now.getTime());
    if (!n) continue;
    // Claim it first: two runs landing together can't both send, and it can never go twice. The claim also marks "an
    // email just went to this business", so the ordinary follow-up run can't send its own in the same minutes; and it
    // waits if one of those went out in the last half hour.
    const claim = await db.prepare(`UPDATE hgs_prospects SET fu_nudge_at = ?1, fu_last_at = ?1 WHERE business_id = ?2 AND fu_nudge_at IS NULL AND fu_stop IS NULL AND wants_at IS NULL
      AND (fu_last_at IS NULL OR fu_last_at <= ?3)`).bind(nowSql, r.business_id, at(30 * 60_000)).run();
    if ((claim.meta?.changes ?? 0) !== 1) continue;
    const state = followState(r);
    const copy = nudgeCopy({ state, name: displayName(r.name), seed: Number(r.business_id) || 0, concept: !!r.concept });
    const first = String(r.first_name ?? '').trim();
    const ok = await hgsPost(db, 'hgs_followup', {
      email, first_name: first, greeting: first ? `Hey ${first},` : 'Hey,', business_name: displayName(r.name), city: r.city_slug ? CITY_NAMES[r.city_slug] : 'Broward',
      preview_url: `${site}/p/${r.token}`, subject: copy.subject, preheader: copy.preheader, p1: copy.p1, p2: '', close: copy.close, l1: '', l2: '', l3: '',
      step: n.step, state, kind: 'preview', variant: copy.variant, tags: ['hgs-followup', `hgs-followup-${n.step}`, 'hgs-nudge'],
    });
    if (!ok) {
      await db.prepare(`UPDATE hgs_prospects SET fu_nudge_at = NULL, fu_last_at = ? WHERE business_id = ?`).bind(row.fu_last_at ?? null, r.business_id).run();
      notes.push(`${r.name}: HighLevel didn't accept it`);
      break;
    }
    // It takes the place of their next follow-up, and the one after waits at least three days from now.
    let log: unknown[] = [];
    try { log = JSON.parse(r.fu_log ?? '[]'); } catch { /* start over */ }
    log.push({ n: n.step, at: now.toISOString(), state, kind: 'preview', variant: copy.variant, subject: copy.subject });
    await db.prepare(`UPDATE hgs_prospects SET fu_count = COALESCE(fu_count, 0) + 1, fu_log = ? WHERE business_id = ?`).bind(JSON.stringify(log.slice(-6)), r.business_id).run();
    sent++; room--;
    notes.push(`${r.name}: asked what they think (${STATE_WORDS[state]})`);
  }
  return { read, kept: sent, note: `"what did you think?" notes sent ${sent}${notes.length ? `; ${notes.slice(0, 6).join(' | ')}` : ''}`.slice(0, 400) };
}
