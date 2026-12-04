// "You're featured on Broward Spotlight" emails: good news a business wants to share, with a free badge for its own
// website that links back to its listing. Links from real local business websites are what the site needs most to
// rank. Sent once per business (and once per inbox), a few a day, in business hours, through the HighLevel workflow.
//   1. Spotless: a routine state food inspection in the last three weeks with zero violations.
//   2. Second note: an unclaimed listing whose claim invitation went out 14+ days ago and got no answer.
// Only businesses with their own website (somewhere to put the badge), never big chains, never addresses set aside.
import { BIG_NAMES, cleanEmail, mailServer } from './hgs';
import { inSendingHours } from './sendhours';
import { CITY_NAMES } from './shared';
import { subcatOf, tradeName } from './subcats';

export const FEATURED_PER_DAY = 15;

export async function featuredEmailOn(db: D1Database) {
  return (await db.prepare(`SELECT value FROM import_state WHERE key = 'featured_email'`).first<{ value: string }>().catch(() => null))?.value === '1';
}

const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

type Row = { id: number; slug: string; name: string; city_slug: string | null; category: string; subtype: string | null; claimed: number;
  email: string; website: string | null; insp_date?: string | null };

export async function sendFeaturedEmails(env: { DB: D1Database; GHL_WEBHOOK_URL?: string; SITE_URL: string }, opts: { force?: boolean } = {}) {
  const db = env.DB;
  await db.prepare(`ALTER TABLE businesses ADD COLUMN featured_sent_at TEXT`).run().catch(() => {});
  await db.prepare(`ALTER TABLE businesses ADD COLUMN invite_skip TEXT`).run().catch(() => {});
  if (!env.GHL_WEBHOOK_URL) return { read: 0, kept: 0, note: 'no webhook' };
  if (!opts.force && !(await featuredEmailOn(db))) return { read: 0, kept: 0, note: 'turned off' };
  if (!opts.force && !inSendingHours()) return { read: 0, kept: 0, note: 'outside 9am-7pm Eastern' };
  const sentToday = (await db.prepare(`SELECT COUNT(*) AS n FROM businesses WHERE featured_sent_at GLOB '2[0-9][0-9][0-9]-*' AND featured_sent_at >= date('now')`).first<{ n: number }>())?.n ?? 0;
  const room = Math.min(5, FEATURED_PER_DAY - sentToday);
  if (room <= 0) return { read: 0, kept: 0, note: `daily limit reached (${FEATURED_PER_DAY})` };
  const since = new Date(Date.now() - 21 * 864e5).toISOString().slice(0, 10);
  const notYet = `b.status = 'active' AND b.featured_sent_at IS NULL AND b.website IS NOT NULL AND b.website != '' AND COALESCE(b.invite_skip, '') = ''`;
  const [spotless, second] = await db.batch([
    // Latest inspection (by date) is a clean routine one from the last three weeks.
    db.prepare(`SELECT b.id, b.slug, b.name, b.city_slug, b.category, b.subtype, b.claimed, COALESCE(CASE WHEN b.claimed = 1 THEN b.owner_email END, b.contact_email) AS email,
        b.website, i.date AS insp_date
      FROM businesses b JOIN inspections i ON i.business_id = b.id
      WHERE ${notYet} AND COALESCE(CASE WHEN b.claimed = 1 THEN b.owner_email END, b.contact_email) IS NOT NULL
        AND i.date >= ?1 AND COALESCE(i.total_violations, -1) = 0 AND UPPER(COALESCE(i.type, '')) LIKE 'ROUTINE%'
        AND UPPER(COALESCE(i.disposition, '')) LIKE '%NO FURTHER ACTION%'
        AND i.date = (SELECT MAX(date) FROM inspections WHERE business_id = b.id)
      ORDER BY i.date DESC LIMIT ?2`).bind(since, room * 4),
    db.prepare(`SELECT b.id, b.slug, b.name, b.city_slug, b.category, b.subtype, b.claimed, b.contact_email AS email, b.website, NULL AS insp_date
      FROM businesses b WHERE ${notYet} AND b.claimed = 0 AND b.contact_email IS NOT NULL
        AND b.invited_at IS NOT NULL AND b.invited_at < datetime('now', '-14 days')
      ORDER BY b.invited_at ASC LIMIT ?1`).bind(room * 4),
  ]);
  const candidates = [...(spotless.results as Row[]), ...(second.results as Row[])];
  const site = env.SITE_URL.replace(/\/$/, '');
  let sent = 0, skipped = 0;
  const seen = new Set<string>();
  const setAside = (id: number, why: string) => db.prepare(`UPDATE businesses SET featured_sent_at = ?, invite_skip = COALESCE(invite_skip, ?) WHERE id = ?`).bind(`skipped: ${why}`, why, id).run();
  for (const b of candidates) {
    if (sent >= room) break;
    const email = cleanEmail(b.email);
    if (!email || BIG_NAMES.test(b.name)) { skipped++; await db.prepare(`UPDATE businesses SET featured_sent_at = 'skipped' WHERE id = ?`).bind(b.id).run(); continue; }
    if (seen.has(email)) continue;
    seen.add(email);
    // One featured email per inbox, ever: a business with several listings hears from us once.
    const already = await db.prepare(`SELECT 1 FROM businesses WHERE featured_sent_at IS NOT NULL AND featured_sent_at NOT LIKE 'skipped%'
      AND lower(COALESCE(CASE WHEN claimed = 1 THEN owner_email END, contact_email)) = ? LIMIT 1`).bind(email).first();
    if (already) { await db.prepare(`UPDATE businesses SET featured_sent_at = 'skipped: inbox already emailed' WHERE id = ?`).bind(b.id).run(); continue; }
    const ms = await mailServer(email);
    if (ms === 'none') { skipped++; await setAside(b.id, 'email domain has no mail server'); continue; }
    if (ms === 'unknown') continue;
    const city = b.city_slug && CITY_NAMES[b.city_slug] && b.city_slug !== 'unincorporated-broward' ? CITY_NAMES[b.city_slug] : 'Broward County';
    const sc = subcatOf(b.category, b.subtype, b.name);
    const kind = b.insp_date ? 'spotless' : 'listed';
    const subject = kind === 'spotless' ? `${b.name}: zero violations on your latest state inspection` : `${b.name} is featured on Broward Spotlight`;
    const reason = kind === 'spotless'
      ? `${b.name} passed its routine Florida state food inspection on ${fmtDay(b.insp_date!)} with zero violations, and we featured it on Broward Spotlight, the Broward County business directory built from public records. Not many restaurants get a perfect score, so congratulations.${b.city_slug && CITY_NAMES[b.city_slug] && b.city_slug !== 'unincorporated-broward' ? ` You're on our list of spotless restaurants in ${city}: ${site}/city/${b.city_slug}/inspections#spotless` : ''}`
      : `${b.name} is featured on Broward Spotlight, the Broward County business directory built from public records, among ${sc ? tradeName(b.category, sc).toLowerCase() : 'local businesses'} in ${city}.`;
    const ok = await fetch(env.GHL_WEBHOOK_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'featured_share', source: 'browardspotlight.com', sent_at: new Date().toISOString(),
        email, name: '', phone: '', business_name: b.name, city, category: b.category, website: b.website ?? '',
        subject, reason, kind,
        listing_url: `${site}/business/${b.slug}`, business_url: `${site}/business/${b.slug}`, share_url: `${site}/share/${b.slug}`,
        badge_img: `${site}/${kind === 'spotless' ? 'badge-spotless' : 'badge-featured'}.png`,
        claim_line: b.claimed ? '' : `It's your listing, so you can also verify it for free and add your hours, photos and a description: ${site}/claim/${b.slug}`,
        claim_url: b.claimed ? '' : `${site}/claim/${b.slug}`, tags: ['spotlight-featured'] }),
    }).then((r) => r.ok).catch(() => false);
    if (!ok) break;
    await db.prepare(`UPDATE businesses SET featured_sent_at = datetime('now') WHERE id = ?`).bind(b.id).run();
    sent++;
  }
  return { read: candidates.length, kept: sent, note: `featured emails handed to HighLevel: ${sent}${skipped ? `; skipped ${skipped}` : ''}` };
}
