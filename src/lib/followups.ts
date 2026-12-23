// Follow-up emails after a preview (or a "your site is down" note), written for what that business actually did with it.
//
// Up to three, on days 3, 7 and 14 after the first email, never closer together than three days, weekdays only.
// The first is HighLevel's own: its workflow waits three days for a reply and then sends the short follow-up whose
// wording went along with the first email. The second and third come from here, and each is chosen at the moment it
// goes out, from what a real person did on the preview (see lib/previewact.ts and lib/visitor.ts; email scanners are
// never counted):
//
//   unseen    no sign that anyone looked            -> assume it got buried: lead with the one problem, keep it short
//   glanced   opened it, left quickly               -> point at the one part worth a second look
//   read      stayed, read down the page            -> answer "what happens if I say yes", then "what would you change"
//   reached   tapped Email on the preview           -> make sure their message got through
//   tried     sent a test through the form or chat  -> they have seen it work; ask if they want it live
//
// The third is always a plain last note. A "site is down" note gets its own three, and the site is checked again right
// before each: if it is back up, nothing more is sent.
//
// Nothing is sent to anyone who said yes, whose listing is closed, whose follow-ups were stopped in admin, or more than
// 30 days after the first email. A reply or a bounce stops them too: HighLevel reports each one to /api/hgs/stop (its
// workflows "HGS - Stop follow-ups (replied)" and "(bounced)"), tags the contact "hgs-stop", and its outreach workflow
// refuses the follow-up event for anyone with that tag. An unsubscribe or spam complaint is enforced by HighLevel itself,
// which won't email that contact again. Nothing goes out on Christmas Eve, Christmas Day, New Year's Day, July 4 or
// Thanksgiving.
//
// Voice (Charles's rules for HGS outreach): short, one useful point, a lowercase subject tied to their site, one easy
// question at the end, no sign-off, no urgency, no guarantees, nothing invented.
import { hgsPost, hgsWebhook, cleanEmail, checkSite, scoreOf, ISSUES, quietDay } from './hgs';
import { displayName, previewProblemsFor } from './hgspreview';
import { activityOf, ensureActivity } from './previewact';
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
  for (const col of ['fu_count INTEGER NOT NULL DEFAULT 0', 'fu_last_at TEXT', 'fu_log TEXT', 'fu_stop TEXT', 'fu_hl INTEGER', 'sent_kind TEXT', 'wants_at TEXT', 'wants_phone TEXT', 'replied_at TEXT', 'bounced_at TEXT'])
    await db.prepare(`ALTER TABLE hgs_prospects ADD COLUMN ${col}`).run().catch(() => {});
  await ensureActivity(db);
  await ensurePreviewLeads(db);
  ready.add(db);
}

export interface FollowSettings { on: boolean; per_day: number; ready: boolean }
/**
 * `ready` means the HGS workflow in HighLevel has the email step for the "hgs_followup" event. Until it does, the switch
 * can't be turned on: an event the workflow doesn't know could be handled as something else.
 */
export async function followSettings(db: D1Database): Promise<FollowSettings> {
  const [a, b] = await db.batch([
    db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_followups'`),
    db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_followups_ready'`),
  ]).catch(() => [{ results: [] }, { results: [] }] as any);
  let s = { on: false, per_day: 30 };
  try { const v = (a.results[0] as { value?: string } | undefined)?.value; if (v) s = { ...s, ...JSON.parse(v) }; } catch { /* keep the defaults */ }
  const ready = (b.results[0] as { value?: string } | undefined)?.value === '1';
  return { on: !!s.on && ready, per_day: Math.max(1, Math.min(60, Number(s.per_day) || 30)), ready };
}
export async function saveFollowSettings(db: D1Database, s: { on: boolean; per_day: number }) {
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_followups', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(JSON.stringify(s)).run();
}
/**
 * Whether a first email should ask HighLevel to skip its built-in follow-up (true) or leave it in place (false).
 * It stays in place: HighLevel's workflow sends that one on day 3 to anyone who hasn't replied, and can't be told to
 * skip it per email. So follow-up 1 is HighLevel's, and this file sends the second and third.
 */
export const siteFollowsUp = async (_db: D1Database) => false;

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

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** What the concept does about each problem, as a clause ("... is the part worth seeing: your number is one tap to call"). */
const FIX: Record<string, string> = {
  no_mobile: 'it is built for phones first, so it reads properly on a small screen', no_call: 'your number is one tap to call',
  no_quote: 'there is a clear quote button right at the top', no_form: 'there is a request form, so after-hours inquiries still reach you',
  old_copyright: 'it looks current', no_https: 'it loads securely, with no browser warning', none: 'people who search for you get a real site to look at',
};
const SUBJECT: Record<string, string> = {
  no_mobile: 'your site on a phone', no_call: 'calling you from your site', no_quote: 'a quote button for your site', no_form: 'after-hours requests',
  old_copyright: 'your site looks out of date', no_https: 'the "not secure" warning on your site',
};

export interface FollowCopy { subject: string; preheader: string; p1: string; p2: string; close: string; variant: string }
export interface CopyInput { step: number; state: FollowState; kind: FollowKind; name: string; host: string | null; issues: string[]; hasPhone: boolean; leadOn: boolean; parked?: boolean }

/** The words of one follow-up. Pure: same input, same email. Every claim in it comes from something on file. */
export function followCopy(i: CopyInput): FollowCopy {
  const { step, name } = i;
  const make = (variant: string, subject: string, p1: string, close: string, p2 = ''): FollowCopy => ({ variant, subject, preheader: close, p1, p2, close });
  if (i.kind === 'site_down') {
    const host = i.host ?? `the website for ${name}`;
    const now = i.parked ? 'shows a placeholder page instead of your business' : "isn't loading";
    if (step === 1) return make('down-1', `${host} still ${i.parked ? 'shows a placeholder' : "isn't loading"}`,
      `Checked again today and ${host} still ${now}, so anyone who clicks it from Google hits a dead end. What I saw, and what I'd put in its place:`, 'Is the website something you still want up?');
    if (step === 2) return make('down-2', `${host}, checked again`,
      `Looked at ${host} again today and it still ${now}. If the old site is gone for good, I can get a working one live on the same address, with your services and phone number up top:`, 'Want me to?');
    return make('down-3', `last note about ${host}`, `Last note from me. When I checked today, ${host} ${i.parked ? 'still showed a placeholder page' : "still wasn't loading"}. What I saw, and what I'd build, is here:`, 'Should I leave this with you?');
  }
  // The problems worth naming, biggest first. "No tap-to-call" is only raised when the concept can actually show their number.
  const ranked = i.issues.filter((k) => FIX[k] && ISSUES[k] && k !== 'none' && (k !== 'no_call' || i.hasPhone)).sort((a, b) => ISSUES[b].weight - ISSUES[a].weight);
  const [i1, i2] = ranked;
  const last = (variant: string, p1: string, close: string) => make(variant, `last note on the ${name} site`, p1, close);
  const state = step === 1 ? i.state : (i.state === 'tried' || i.state === 'reached' ? 'read' : i.state);

  if (state === 'tried') return make('tried-1', `your test on the ${name} concept`,
    `The request form or chat on the ${name} concept got a test, so you have seen how a customer's message would reach your inbox on the live version. It is still here:`, 'Want me to make it live?');
  if (state === 'reached') return make('reached-1', 'did your message come through?',
    `If you tried to reach me from the ${name} concept and it didn't go through, a reply to this email gets me directly. The concept is still here:`, 'What can I answer for you?');

  if (state === 'read') {
    if (step === 1) return make('read-1', `getting the ${name} site live`,
      `If you had time to go through the concept for ${name}, here is what saying yes looks like: I build it out with your real details, connect your domain, host it and keep it updated. $97 a month, nothing upfront. It is still here:`, 'Any questions I can answer?');
    if (step === 2) return make('read-2', `changes to the ${name} concept`,
      `Anything on the ${name} concept you'd want different? Colors, wording, which services sit up top: all easy to change before it goes live.`, 'What would you change first?');
    return last('read-3', `Last note from me. The concept for ${name} is still here, and the Yes button at the top is all it takes to get started:`, 'Is it a no for now, or should I check back later?');
  }

  if (state === 'glanced') {
    if (step === 1) return i1
      ? make('glanced-1', 'the part worth seeing', `If you got a quick look at the concept for ${name}, here is the part worth a second one: ${FIX[i1]}. Your current site is missing that.`, "Is that something you'd want live?")
      : make('glanced-1b', `the concept for ${name}`, `If you got a quick look at the concept for ${name}, it is worth a second one: it is built from your own services and photos, not a template.`, "Is that something you'd want live?");
    if (step === 2) return i.leadOn
      ? make('glanced-2', 'try the form on your concept', `Easy to miss on the ${name} concept: the request form and the chat really work. Send a test and it lands in your own inbox, the way a customer's would:`, 'Want to try it?')
      : make('glanced-2b', `the concept for ${name}`, `Easy to miss on the ${name} concept: it is built from your own services and photos, not a template:`, "Anything you'd change?");
    return last('glanced-3', `Last note from me on this. The concept I built for ${name} is still here if you want another look:`, 'Should I check back in a few months, or leave it?');
  }

  // unseen
  if (step === 1) return i1
    ? make('unseen-1', SUBJECT[i1] ?? `the concept for ${name}`, `Floating this back up in case it got buried. ${cap(ISSUES[i1].pitch)}. So I built a quick concept of a new site for ${name}, using your own services and photos:`, 'Worth 20 seconds of your time?')
    : make('unseen-1b', `the concept for ${name}`, `Floating this back up in case it got buried. I built a quick concept of a new site for ${name}, using your own services and photos:`, 'Worth 20 seconds of your time?');
  if (step === 2) return i2
    ? make('unseen-2', SUBJECT[i2] ?? `the concept for ${name}`, `One more thing I noticed on your current site: ${ISSUES[i2].pitch}. On the concept I built for ${name}, ${FIX[i2]}:`, 'Want me to change anything on it?')
    : make('unseen-2b', `the concept for ${name}`, `Second try, in case the first two missed you. Here is the concept I built for ${name}, using your own services and photos:`, 'Want me to change anything on it?');
  return last('unseen-3', `Last note from me on this. The concept I built for ${name} is still here if you ever want a look:`, 'Should I check back in a few months, or leave it?');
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
    AND h.fu_stop IS NULL AND h.wants_at IS NULL AND b.status = 'active' AND h.email IS NOT NULL AND h.token IS NOT NULL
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

function copyFor(r: Record<string, any>, step: number, kind: FollowKind, leadOn: boolean, issues: string[]) {
  const state = followState(r);
  return { state, copy: followCopy({ step, state, kind, name: displayName(r.name), host: hostOf(r.final_url ?? r.website), issues, hasPhone: !!(r.phone || r.site_phone), leadOn, parked: issues.includes('parked') }) };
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
      body: `${copy.p1} [link] ${copy.p2 ? copy.p2 + ' ' : ''}${copy.close}`, due: n.due, dueAt: n.dueAt });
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
  const today = await db.prepare(`SELECT COUNT(*) AS n FROM hgs_prospects WHERE fu_last_at >= datetime('now', '-14 hours')`).first<{ n: number }>();
  let room = Math.min(perRun, Math.max(0, s.per_day - (today?.n ?? 0)));
  if (!room) return { read: 0, kept: 0, note: 'daily follow-up limit reached' };
  const leadOn = await leadEmailOn(db);
  const { results } = await db.prepare(CANDIDATES).bind(60).all<any>();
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
    const ok = await hgsPost(db, 'hgs_followup', {
      email, first_name: first, greeting: first ? `Hi ${first},` : 'Hi,', business_name: displayName(r.name), city: r.city_slug ? CITY_NAMES[r.city_slug] : 'Broward',
      preview_url: `${site}/p/${r.token}`, subject: copy.subject, preheader: copy.preheader, p1: copy.p1, p2: copy.p2, close: copy.close,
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
