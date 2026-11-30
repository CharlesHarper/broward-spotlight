import type { APIRoute } from 'astro';
import { env, ghl, str } from '../../../lib/util';
import { loginLink } from '../../../lib/owner';

// Someone opened an owner page address without being signed in: email a one-time sign-in link to the owner on file.
// The link only ever goes to the owner's own inbox, so knowing the page address isn't enough to get in.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  const t = str(f.get('token'), 100);
  if (!/^[a-f0-9]{20,100}$/.test(t)) return redirect('/owner/login', 303);
  const b = await e.DB.prepare(`SELECT name, owner_email FROM businesses WHERE owner_token = ? AND claimed = 1`).bind(t).first<{ name: string; owner_email: string | null }>();
  const done = redirect(`/owner/${t}?sent=1`, 303);
  if (!b?.owner_email) return done;
  const email = b.owner_email.toLowerCase();
  // At most 5 links per email per hour.
  const recent = await e.DB.prepare(`SELECT COUNT(*) AS n FROM owner_logins WHERE email = ? AND created_at > datetime('now', '-1 hour')`).bind(email).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 5) return done;
  await ghl(e, 'owner_login', { email, business_name: b.name, owner_url: await loginLink(e.DB, e.SITE_URL, email, 30, t) });
  return done;
};
