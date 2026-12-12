import type { APIRoute } from 'astro';
import { env, str, isEmail, looksLikeBot } from '../../lib/util';
import { applyClaim, decideClaim, ensureAutopilot, CLAIM_COLS, type ClaimBiz } from '../../lib/autopilot';

// Every claim is decided right here, with nobody in the loop (see lib/autopilot.ts):
//   verified     the inbox belongs to the business            -> owner with the Verified badge
//   manager      the details match the public record          -> can manage the listing, no badge yet
//   unconfirmed  nothing matches                              -> shown exactly how to verify
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  const slug = str(f.get('slug'), 120);
  if (looksLikeBot(f)) return redirect(`/business/${slug}?sent=claim-link`, 303);
  const b = await e.DB.prepare(`SELECT ${CLAIM_COLS} FROM businesses WHERE slug = ?`).bind(slug).first<ClaimBiz>();
  if (!b) return new Response('Business not found', { status: 404 });
  const name = str(f.get('name'), 80), role = str(f.get('role'), 40), email = str(f.get('email'), 200).toLowerCase(), phone = str(f.get('phone'), 40), note = str(f.get('note'), 1000);
  if (!name || !role || !isEmail(email) || !phone) return new Response('Please fill in your name, role, email and phone.', { status: 400 });
  if (b.claimed) return redirect(`/claim/${slug}`, 303);
  await ensureAutopilot(e.DB);
  let v = { outcome: 'unconfirmed', why: 'the automatic check could not run' } as Awaited<ReturnType<typeof decideClaim>>;
  try { v = await decideClaim(e, b, { name, email, phone }); } catch (err) { console.log('claim check failed', String(err)); }
  let domainMatch = 0;
  try { if (b.website && email.endsWith('@' + new URL(b.website).hostname.replace(/^www\./, ''))) domainMatch = 1; } catch { /* no usable website */ }
  const row = await e.DB.prepare(`INSERT INTO claims (business_id, name, role, email, phone, note, domain_match, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending') RETURNING id`)
    .bind(b.id, name, role, email, phone, note, domainMatch).first<{ id: number }>();
  if (row) await applyClaim(e, row.id, b, { name, email }, v);
  return redirect(`/business/${slug}?sent=${v.outcome === 'verified' ? 'claim-verified' : v.outcome === 'manager' ? 'claim-link' : 'claim-how'}`, 303);
};
