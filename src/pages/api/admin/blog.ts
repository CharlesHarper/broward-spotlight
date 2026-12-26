import type { APIRoute } from 'astro';
import { env, str } from '../../../lib/util';
import { ensureBlog } from '../../../lib/blog';

/** The site owner's controls for the community blog: take a post down, put one back for good, or pause new posts. */
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  await ensureBlog(e.DB);
  const action = str(f.get('action'), 20);
  const id = Number(str(f.get('id'))) || 0;
  let msg = 'Nothing changed.';
  if (action === 'down' && id) {
    await e.DB.prepare(`UPDATE blog_posts SET status = 'removed', updated_at = datetime('now') WHERE id = ?`).bind(id).run();
    msg = 'Post taken down.';
  } else if (action === 'up' && id) {
    // Put back by the site owner: reader reports no longer take it down.
    await e.DB.prepare(`UPDATE blog_posts SET status = 'live', kept = 1, reports = 0, reported_by = NULL WHERE id = ?`).bind(id).run();
    msg = 'Post is back up and will stay up.';
  } else if (action === 'pause' || action === 'resume') {
    await e.DB.prepare(`INSERT INTO import_state (key, value) VALUES ('blog_closed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(action === 'pause' ? '1' : '0').run();
    msg = action === 'pause' ? 'New posts are paused. Existing posts stay up.' : 'The blog is taking new posts again.';
  }
  return redirect(`/admin/blog?msg=${encodeURIComponent(msg)}`, 303);
};
