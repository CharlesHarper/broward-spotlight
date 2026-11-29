import type { APIRoute } from 'astro';
import { env, str } from '../../../lib/util';
import { ensureSocial, queueSocial } from '../../../lib/social';

export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const db = e.DB;
  await ensureSocial(db);
  const f = await request.formData();
  const action = str(f.get('action'));
  const id = Number(str(f.get('id'))) || 0;
  const back = (msg: string) => redirect(`/admin/social?msg=${encodeURIComponent(msg)}`, 303);
  if (action === 'hide' || action === 'show') {
    await db.prepare(`UPDATE social_queue SET hidden = ? WHERE id = ?`).bind(action === 'hide' ? 1 : 0, id).run();
    return back(action === 'hide' ? 'Post hidden. It won\'t go out.' : 'Post back in the queue.');
  }
  if (action === 'edit') {
    const title = str(f.get('title'), 280), description = str(f.get('description'), 900);
    if (!title) return back('The post text can\'t be empty.');
    await db.prepare(`UPDATE social_queue SET title = ?, description = ? WHERE id = ? AND post_at > datetime('now')`).bind(title, description, id).run();
    return back('Post updated.');
  }
  if (action === 'reset') {
    // Clears every upcoming post that isn't hidden and lays them out again with the current rules.
    await db.prepare(`DELETE FROM social_queue WHERE post_at > datetime('now') AND hidden = 0`).run();
    const r = await queueSocial(db, e.SITE_URL.replace(/\/$/, ''));
    return back(`Re-planned: ${r.kept} upcoming post${r.kept === 1 ? '' : 's'}.`);
  }
  if (action === 'queue') {
    const r = await queueSocial(db, e.SITE_URL.replace(/\/$/, ''));
    return back(r.kept ? `Queued ${r.kept} new post${r.kept === 1 ? '' : 's'}.` : 'Nothing new to queue right now.');
  }
  return back('Unknown action.');
};
