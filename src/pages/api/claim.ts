import type { APIRoute } from 'astro';
import { env, str, isEmail, looksLikeBot } from '../../lib/util';
import { applyClaim, decideClaim, ensureAutopilot, CLAIM_COLS, WRONG_NUMBER, type ClaimBiz } from '../../lib/autopilot';
import { subscribe } from '../../lib/newsletter';

// Every claim is decided right here, with nobody in the loop (see lib/autopilot.ts):
//   verified     the inbox belongs to the business            -> owner with the Verified badge
//   manager      the details match the public record          -> can manage the listing, no badge yet
//   manager      the county tax receipt number matches        -> same (the way in for businesses with no website or phone on file)
//   unconfirmed  nothing matches                              -> shown exactly how to verify
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  const slug = str(f.get('slug'), 120);
  if (looksLikeBot(f)) return redirect(`/business/${slug}?sent=claim-link`, 303);
  await ensureAutopilot(e.DB);
  const b = await e.DB.prepare(`SELECT ${CLAIM_COLS} FROM businesses WHERE slug = ?`).bind(slug).first<ClaimBiz>();
  if (!b) return new Response('Business not found', { status: 404 });
  const name = str(f.get('name'), 80), role = str(f.get('role'), 40), email = str(f.get('email'), 200).toLowerCase(), phone = str(f.get('phone'), 40), note = str(f.get('note'), 1000);
  // The number from the county business tax receipt (optional). Used once for the check below and not saved.
  const receipt = str(f.get('receipt'), 40);
  if (!name || !role || !isEmail(email) || !phone) return new Response('Please fill in your name, role, email and phone.', { status: 400 });
  if (b.claimed) return redirect(`/claim/${slug}`, 303);
  let v = { outcome: 'unconfirmed', why: 'the automatic check could not run' } as Awaited<ReturnType<typeof decideClaim>>;
  try { v = await decideClaim(e, b, { name, email, phone, receipt }); } catch (err) { console.log('claim check failed', String(err)); }
  let domainMatch = 0;
  try { if (b.website && email.endsWith('@' + new URL(b.website).hostname.replace(/^www\./, ''))) domainMatch = 1; } catch { /* no usable website */ }
  const row = await e.DB.prepare(`INSERT INTO claims (business_id, name, role, email, phone, note, domain_match, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending') RETURNING id`)
    .bind(b.id, name, role, email, phone, note, domainMatch).first<{ id: number }>();
  if (row) await applyClaim(e, row.id, b, { name, email }, v);
  // Only when the person ticked the box for the weekly email (it starts unticked). Like every other sign-up, the address
  // is on the list only after they press Confirm in the email it gets. The row keeps when they asked and when they confirmed.
  if (f.get('weekly')) await subscribe(e, email, null, 'owner-claim').catch(() => {});
  // Couldn't be confirmed, and this listing can be confirmed with the county receipt number: straight back to the form with
  // that one field asked for, instead of a notice on the listing and a link to find. (Nothing personal goes in the address.)
  if (v.outcome === 'unconfirmed' && b.btr_account && !/another person already manages|can't receive mail|too many/.test(v.why))
    return redirect(`/claim/${slug}?need=${v.why === WRONG_NUMBER ? 'recheck' : 'number'}`, 303);
  return redirect(`/business/${slug}?sent=${v.outcome === 'verified' ? 'claim-verified' : v.outcome === 'manager' ? 'claim-link' : v.why === WRONG_NUMBER ? 'claim-number' : 'claim-how'}`, 303);
};
