import type { APIRoute } from 'astro';
import { ownerAccess } from '../../../lib/owner';
import { env, str } from '../../../lib/util';
import { screenPost, nextPostDate, createPost, ensurePosts } from '../../../lib/ownerposts';

const page = (msg: string, status = 400) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not posted yet</title>
<body style="font:17px/1.5 system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px"><h1 style="font-size:22px">Not posted yet</h1><p>${msg}</p><p>Press your browser's Back button to fix it. Your text is still there.</p></body>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

/** A verified owner posts an update about their business, or takes one down. Checked automatically; nothing waits for approval. */
export const POST: APIRoute = async ({ request, locals, redirect, cookies }) => {
  const e = env(locals);
  const f = await request.formData();
  const t = str(f.get('token'), 100);
  const { b, ok } = await ownerAccess<{ id: number; slug: string; claimed: number; status: string }>(e.DB, cookies, t, 'id, slug, claimed, status');
  if (!b || !ok) return new Response('Please sign in again to post.', { status: 403 });
  await ensurePosts(e.DB);
  if (str(f.get('action')) === 'remove') {
    await e.DB.prepare(`UPDATE owner_posts SET status = 'removed' WHERE id = ? AND business_id = ?`).bind(Number(str(f.get('id'))) || 0, b.id).run();
    return redirect(`/owner/${t}?saved=post-removed#updates`, 303);
  }
  if (!b.claimed || b.status !== 'active') return page('Updates are for verified owners. Verify your listing first, then come back to post.', 403);
  const title = str(f.get('title'), 200).replace(/\s+/g, ' ').trim();
  const body = String(f.get('body') ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000);
  const featured = !!(await e.DB.prepare(`SELECT 1 FROM orders WHERE business_id = ? AND kind = 'featured' AND status = 'paid' AND paid_through >= date('now') LIMIT 1`).bind(b.id).first().catch(() => null));
  const wait = await nextPostDate(e.DB, b.id, featured);
  if (wait) return page(`You can post again on ${new Date(wait + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}.${featured ? '' : ' Featured listings can post every week.'}`, 429);
  const why = screenPost(title, body);
  if (why) return page(`This can't go up as written because ${why}.`);
  const post = await createPost(e.DB, b.id, title, body);
  return redirect(`/business/${b.slug}/updates/${post.slug}?posted=1`, 303);
};
