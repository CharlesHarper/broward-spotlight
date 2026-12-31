import { ghl, token } from './util';

/** Subscribers are kept here for counts (useful when selling a sponsor spot) and in HighLevel, which sends the email. */
// A sign-up is "pending" until the person presses the button on the page their confirmation email links to.
// Only then does it count, and only then is HighLevel told to tag them and send the welcome email.
// Everyone who signed up before the confirm step existed has pending = 0 (the column's default) and stays on the list.
let ready = false;
export async function ensureSubscribers(db: D1Database) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS subscribers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, city_slug TEXT, source TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  for (const col of ['pending INTEGER NOT NULL DEFAULT 0', 'confirm_token TEXT', 'confirm_sent_at TEXT', 'confirm_sends INTEGER NOT NULL DEFAULT 0', 'confirmed_at TEXT'])
    await db.prepare(`ALTER TABLE subscribers ADD COLUMN ${col}`).run().catch(() => {});
  // Only stop checking once the new columns are really there.
  ready = await db.prepare(`SELECT pending, confirm_token, confirm_sent_at, confirm_sends, confirmed_at FROM subscribers LIMIT 1`).first().then(() => true, () => false);
}

const signupEvent = (email: string, city: string | null, source: string | null) =>
  ({ email, city: city ?? '', signup_source: source ?? '', tags: ['weekly-newsletter', ...(city ? [`city-${city}`] : [])] });

/**
 * A sign-up from one of the boxes. Returns 'on' when the address is already on the list, 'pending' when it now waits
 * for the person to confirm. The confirmation email goes out through HighLevel (event `newsletter_confirm`, link in
 * `verify_url`). One address gets at most three of them ten minutes apart, then one a day, so the box can't be used
 * to flood somebody's inbox.
 */
export async function subscribe(e: Env, email: string, city: string | null, source: string): Promise<'on' | 'pending'> {
  await ensureSubscribers(e.DB);
  const before = await e.DB.prepare(`SELECT pending, city_slug, confirm_sends, confirmed_at,
      (confirm_sent_at IS NOT NULL AND confirm_sent_at > datetime('now', '-10 minutes')) AS just_sent,
      (confirm_sent_at IS NULL OR confirm_sent_at < datetime('now', '-1 day')) AS day_old
    FROM subscribers WHERE email = ?`).bind(email).first<{ pending: number; city_slug: string | null; confirm_sends: number; confirmed_at: string | null; just_sent: number; day_old: number }>();
  if (before && !before.pending) {
    // Already on the list. A newly picked city is saved; otherwise there is nothing to do.
    // HighLevel only hears about it for people who confirmed by email: there, every newsletter_signup event also adds
    // the tag newsletter-confirmed, which is the list issues are sent to. Sign-ups from before the confirm step
    // never confirmed, so they must not pick that tag up this way.
    if (city && city !== before.city_slug) {
      await e.DB.prepare(`UPDATE subscribers SET city_slug = ? WHERE email = ?`).bind(city, email).run();
      if (before.confirmed_at) await ghl(e, 'newsletter_signup', signupEvent(email, city, source));
    }
    return 'on';
  }
  const row = await e.DB.prepare(`INSERT INTO subscribers (email, city_slug, source, pending, confirm_token) VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(email) DO UPDATE SET city_slug = COALESCE(excluded.city_slug, city_slug), confirm_token = COALESCE(confirm_token, excluded.confirm_token)
      RETURNING pending, confirm_token`).bind(email, city, source, token(24)).first<{ pending: number; confirm_token: string }>();
  if (!row) return 'pending';
  if (!row.pending) return 'on';
  const maySend = !before || (!before.just_sent && before.confirm_sends < 3) || !!before.day_old;
  if (maySend) {
    const sent = await ghl(e, 'newsletter_confirm', { email, city: city ?? '', signup_source: source,
      verify_url: new URL(`/weekly/confirm?t=${row.confirm_token}`, e.SITE_URL).toString() });
    if (sent) await e.DB.prepare(`UPDATE subscribers SET confirm_sent_at = datetime('now'), confirm_sends = confirm_sends + 1 WHERE email = ?`).bind(email).run();
  }
  return 'pending';
}

/** Where the link in a confirmation email stands: waiting for the button, already confirmed, or not a link we sent. */
export async function confirmState(db: D1Database, t: string): Promise<'pending' | 'on' | 'bad'> {
  await ensureSubscribers(db);
  const row = await db.prepare(`SELECT pending FROM subscribers WHERE confirm_token = ?`).bind(t).first<{ pending: number }>();
  return !row ? 'bad' : row.pending ? 'pending' : 'on';
}

/** The person pressed Confirm: put them on the list and tell HighLevel (tag and welcome email). */
export async function confirmSubscriber(e: Env, t: string): Promise<'on' | 'bad' | 'retry'> {
  await ensureSubscribers(e.DB);
  const row = await e.DB.prepare(`UPDATE subscribers SET pending = 0, confirmed_at = datetime('now') WHERE confirm_token = ? AND pending = 1 RETURNING email, city_slug, source`)
    .bind(t).first<{ email: string; city_slug: string | null; source: string | null }>();
  if (!row) return (await confirmState(e.DB, t)) === 'on' ? 'on' : 'bad';
  // HighLevel sends the email, so a confirmation it never heard about would be a subscriber who gets nothing.
  // If it can't be reached, the sign-up goes back to waiting and the person is asked to press the button again.
  const told = !e.GHL_WEBHOOK_URL || (await ghl(e, 'newsletter_signup', signupEvent(row.email, row.city_slug, row.source)));
  if (!told) {
    await e.DB.prepare(`UPDATE subscribers SET pending = 1, confirmed_at = NULL WHERE confirm_token = ?`).bind(t).run();
    return 'retry';
  }
  return 'on';
}

export async function subscriberCount(db: D1Database) {
  await ensureSubscribers(db);
  // Confirmed subscribers only. (Falls back to everyone if the confirm columns could not be added, so pages that print the count never break.)
  const n = await db.prepare(`SELECT COUNT(*) AS n FROM subscribers WHERE pending = 0`).first<{ n: number }>()
    .catch(() => db.prepare(`SELECT COUNT(*) AS n FROM subscribers`).first<{ n: number }>());
  return n?.n ?? 0;
}

/** Monday 00:00 (Eastern, approximated as UTC-5) of the week containing `d`, as YYYY-MM-DD. */
export function weekStart(d = new Date()) {
  const et = new Date(d.getTime() - 5 * 3600e3);
  const dow = (et.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(et.getUTCFullYear(), et.getUTCMonth(), et.getUTCDate() - dow)).toISOString().slice(0, 10);
}

export const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const rfc822 = (s: string) => new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z').toUTCString();
