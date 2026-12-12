import type { APIRoute } from 'astro';
import { env, str, isEmail, token, ghl, looksLikeBot } from '../../lib/util';
import { ensureAutopilot, publishReview, reviewNeedsConfirm, screenReview } from '../../lib/autopilot';

export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  const slug = str(f.get('slug'), 120);
  const back = `/business/${slug}`;
  if (looksLikeBot(f)) return redirect(`${back}?sent=review#reviews`, 303);
  const id = Number(str(f.get('business_id')));
  const rating = Number(str(f.get('rating')));
  const body = str(f.get('body'), 3000);
  const name = str(f.get('name'), 60);
  const email = str(f.get('email'), 200).toLowerCase();
  if (!id || !(rating >= 1 && rating <= 5) || body.length < 30 || !name || !isEmail(email) || !f.get('certify')) {
    return new Response('Please fill in every field, including the customer checkbox, and write at least 30 characters.', { status: 400 });
  }
  const biz = await e.DB.prepare(`SELECT id, name, slug, owner_email, website, contact_email FROM businesses WHERE id = ?`).bind(id)
    .first<{ id: number; name: string; slug: string; owner_email: string | null; website: string | null; contact_email: string | null }>();
  if (!biz) return new Response('Business not found', { status: 404 });
  if (biz.owner_email && biz.owner_email.toLowerCase() === email) {
    return new Response('Owners can respond to reviews from their owner page but cannot review their own business.', { status: 400 });
  }
  const dup = await e.DB.prepare(`SELECT 1 FROM reviews WHERE business_id = ? AND email = ? AND created_at > datetime('now','-180 days')`).bind(id, email).first();
  if (dup) return new Response('You have already reviewed this business in the last six months.', { status: 400 });
  // The review policy check happens right here, the same for every rating. A review that breaks it isn't saved:
  // the reviewer is told why and can fix it and send it again.
  const bad = screenReview({ body, name, email }, biz);
  if (bad) return new Response(`Your review can't be posted as written: ${bad}. Go back, edit it, and send it again.`, { status: 400 });
  await ensureAutopilot(e.DB);
  const hold = await reviewNeedsConfirm(e, email).catch(() => 'the automatic check could not run');
  const vt = token(16);
  const row = await e.DB.prepare(`INSERT INTO reviews (business_id, name, email, rating, body, verify_token, auto) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(id, name, email, rating, body, vt, hold ? `waiting for the reviewer to confirm their email: ${hold}` : null).first<{ id: number }>();
  if (row && !hold) await publishReview(e, row.id, 'posted: passed the policy check');
  await ghl(e, 'review_submitted', {
    email, name, business_name: biz.name, business_url: new URL(`/business/${biz.slug}`, e.SITE_URL).toString(),
    rating, verify_url: new URL(`/review/verify/${vt}`, e.SITE_URL).toString(), tags: ['spotlight-reviewer'],
  });
  return redirect(`${back}?sent=${hold ? 'review' : 'review-live'}#reviews`, 303);
};
