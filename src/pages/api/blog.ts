import type { APIRoute } from 'astro';
import { env, str, token, isEmail, looksLikeBot } from '../../lib/util';
import { CITY_NAMES } from '../../lib/shared';
import { subscribe } from '../../lib/newsletter';
import { ensureBlog, blogOpen, screenBlog, cleanBody, cleanLine, createBlogPost, reportBlogPost, visitorKey, PER_VISITOR_DAY, SITE_DAY } from '../../lib/blog';

/** A plain page saying what happened. `fixable` adds the way back to the form, for things the writer can change. */
const page = (title: string, msg: string, status = 400, fixable = status === 400 || status === 409) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<body style="font:17px/1.5 system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px"><h1 style="font-size:22px">${title}</h1><p>${msg}</p>${fixable ? `<p>Press your browser's Back button to fix it. Your text is still there.</p>` : `<p><a href="/blog">Back to the blog</a></p>`}</body>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

/**
 * The community blog's one address for everything a visitor can do: write a post, change or remove their own
 * (with the private address they were given when they posted), or report someone else's. All of it is decided on the spot.
 */
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  await ensureBlog(e.DB);
  const action = str(f.get('action'), 20);
  const visitor = await visitorKey(request);

  if (action === 'report') {
    const id = Number(str(f.get('id'))) || 0;
    const slug = str(f.get('slug'), 100);
    if (!looksLikeBot(f)) await reportBlogPost(e.DB, id, visitor);
    return redirect(/^[a-z0-9-]+$/.test(slug) ? `/blog/${slug}?reported=1` : '/blog', 303);
  }

  // Changing or removing a post needs the private address its writer was given.
  const key = str(f.get('key'), 80);
  const mine = (action === 'edit' || action === 'remove') && /^[A-Za-z0-9_-]{20,80}$/.test(key)
    ? await e.DB.prepare(`SELECT id, slug, status FROM blog_posts WHERE manage_token = ?`).bind(key).first<{ id: number; slug: string; status: string }>() : null;
  if (action === 'edit' || action === 'remove') {
    if (!mine) return page('Post not found', 'That editing address is not one we recognize.', 404);
    if (action === 'remove') {
      if (mine.status !== 'removed') await e.DB.prepare(`UPDATE blog_posts SET status = 'removed', updated_at = datetime('now') WHERE id = ?`).bind(mine.id).run();
      return redirect(`/blog/manage/${key}?removed=1`, 303);
    }
    if (mine.status !== 'live') return page('This post is not up', 'A post that has been taken down cannot be edited. You are welcome to write a new one.', 409, false);
  } else {
    if (looksLikeBot(f)) return redirect('/blog?sent=1', 303);
    if (!(await blogOpen(e.DB))) return page('The blog is not taking new posts right now', 'Please try again in a day or two.', 503);
    if (!f.get('ok')) return page('Not posted yet', 'Please tick the box confirming the post is your own writing and follows the rules.');
  }

  const p = {
    author: cleanLine(str(f.get('author'), 80)),
    title: cleanLine(str(f.get('title'), 200)),
    body: cleanBody(String(f.get('body') ?? '')),
    topic: str(f.get('topic'), 40),
    city: str(f.get('city'), 60),
  };
  const why = screenBlog(p);
  if (why) return page(action === 'edit' ? 'Not saved yet' : 'Not posted yet', `This can't go up as written because ${why}.`);

  if (action === 'edit' && mine) {
    const dup = await e.DB.prepare(`SELECT 1 FROM blog_posts WHERE id != ? AND status = 'live' AND (lower(title) = lower(?) OR body = ?) LIMIT 1`).bind(mine.id, p.title, p.body).first();
    if (dup) return page('Not saved yet', 'Another post already has that title or that text. Change the title to make this one its own.');
    // The address of the post stays the same after an edit, so links to it keep working.
    await e.DB.prepare(`UPDATE blog_posts SET title = ?, body = ?, author = ?, topic = ?, city_slug = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(p.title, p.body, p.author, p.topic, p.city || null, mine.id).run();
    return redirect(`/blog/manage/${key}?saved=1`, 303);
  }

  const [own, all, dup] = await Promise.all([
    e.DB.prepare(`SELECT COUNT(*) AS n FROM blog_posts WHERE ip = ? AND created_at >= datetime('now', '-1 day')`).bind(visitor).first<{ n: number }>(),
    e.DB.prepare(`SELECT COUNT(*) AS n FROM blog_posts WHERE created_at >= datetime('now', '-1 day')`).first<{ n: number }>(),
    e.DB.prepare(`SELECT 1 FROM blog_posts WHERE status = 'live' AND (lower(title) = lower(?) OR body = ?) LIMIT 1`).bind(p.title, p.body).first(),
  ]);
  if ((own?.n ?? 0) >= PER_VISITOR_DAY) return page('That is plenty for today', `You can put up ${PER_VISITOR_DAY} posts a day. Come back tomorrow to add more.`, 429);
  if ((all?.n ?? 0) >= SITE_DAY) return page('The blog is full for today', 'A lot of posts came in today. Please come back tomorrow and post it then.', 429);
  if (dup) return page('Already posted', 'A post with that title or that text is already up. Change the title if this one is different.', 409);

  const key2 = token(24);
  await createBlogPost(e.DB, { ...p, token: key2, ip: visitor });
  // Only when the writer asked for the weekly email: the address goes to the newsletter list and nowhere else.
  const email = str(f.get('email'), 200).toLowerCase();
  if (f.get('weekly') && isEmail(email)) await subscribe(e, email, CITY_NAMES[p.city] ? p.city : null, 'blog-write').catch(() => {});
  return redirect(`/blog/manage/${key2}?posted=1`, 303);
};
