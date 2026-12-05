import type { APIRoute } from 'astro';
import { env, str, token } from '../../../lib/util';
import { CITY_NAMES, categoryLabel } from '../../../lib/shared';
import { ensureHgs, hgsPost, topPitch, ISSUES, cleanEmail } from '../../../lib/hgs';
import { buildPreview, sendPreview, saveAutoSettings } from '../../../lib/hgspreview';

const SAMPLE = { email: 'sample.prospect@example.com', first_name: 'Sam', business_name: 'Sample Plumbing Co', city: 'Davie', category: 'Home services', phone: '9545550100',
  website: 'sampleplumbing.example', preview_url: 'https://browardspotlight.com/p/sample', problem: 'there\'s no tap-to-call button, so people on their phone have to copy your number by hand',
  problems: 'No tap-to-call, No quote or booking button', has_website: 'yes', views: 1, tags: ['hgs-preview'],
  // Fields of a request sent from a preview's form or chat (event hgs_preview_lead), so HighLevel can offer them in emails.
  subject: 'New website request from Jane Rivera: Water heater repair', lead_name: 'Jane Rivera', lead_phone: '(954) 555-0177', lead_email: 'jane@example.com',
  lead_service: 'Water heater repair', lead_message: 'No hot water since this morning. Can someone come out today?', lead_source: 'the request form on your website',
  lead_phone_link: 'tel:+19545550177', tested: 1 };

export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const db = e.DB;
  await ensureHgs(db);
  const f = await request.formData();
  const back = (msg: string, view = 'new') => redirect(`/admin/hgs?view=${view}&msg=${encodeURIComponent(msg)}`, 303);
  const action = str(f.get('action'));
  if (action === 'hook') {
    const url = str(f.get('url'), 400);
    if (url && !/^https:\/\/[a-z0-9.-]*(leadconnectorhq|gohighlevel|msgsndr)\.com\//i.test(url)) return back('That doesn\'t look like a HighLevel webhook URL.');
    if (url) await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_webhook_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(url).run();
    else await db.prepare(`DELETE FROM import_state WHERE key = 'hgs_webhook_url'`).run();
    // A sample with every field, so HighLevel's trigger can map them. The workflow ignores event "hgs_sample".
    if (url) await hgsPost(db, 'hgs_sample', SAMPLE);
    return back(url ? 'HighLevel connected. A sample was sent so the workflow can map the fields.' : 'HighLevel disconnected.');
  }
  if (action === 'auto') {
    const on = f.get('on') === '1';
    const per = Math.max(1, Math.min(40, Number(str(f.get('per_day'))) || 10));
    await saveAutoSettings(db, { on, per_day: per });
    return back(on ? `Autopilot on: up to ${per} previews each weekday morning.` : 'Autopilot off. Nothing will be sent on its own.');
  }
  if (action === 'lead_email') {
    const on = f.get('on') === '1';
    await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_lead_email', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(on ? '1' : '0').run();
    return back(on ? 'Preview requests now email the owner.' : 'Preview requests are saved but not emailed.');
  }
  if (action === 'sample') { const ok = await hgsPost(db, 'hgs_sample', SAMPLE); return back(ok ? 'Sample sent to HighLevel.' : 'Couldn\'t reach HighLevel. Check the webhook URL.'); }
  // Each preview reads the business's website, so keep batches small.
  const ids = f.getAll('id').map((x) => Number(x)).filter(Boolean).slice(0, 12);
  if (!ids.length) return back('Pick at least one business.');
  const go = str(f.get('go'));
  if (go === 'skip') {
    await db.batch(ids.map((id) => db.prepare(`UPDATE hgs_prospects SET skip = 1 WHERE business_id = ?`).bind(id)));
    return back(`Skipped ${ids.length}.`);
  }
  let sent = 0, built = 0, noEmail = 0, dupes = 0, failed = 0, thin = 0;
  for (const id of ids) {
    const t = await buildPreview(e, id, { first: str(f.get(`first_${id}`), 40) || null, refresh: go === 'refresh' });
    if (!t) continue;
    built++;
    if (go !== 'send') continue;
    const res = await sendPreview(e, id);
    if (res === 'sent') sent++; else if (res === 'no_email') noEmail++; else if (res === 'duplicate') dupes++; else if (res === 'thin') thin++; else failed++;
  }
  if (go !== 'send') return back(go === 'refresh' ? `Re-read ${built} website${built === 1 ? '' : 's'} and rebuilt the preview.` : `Built ${built} preview${built === 1 ? '' : 's'} from their websites. Links are under "Previews built".`, 'ready');
  const extra = [thin ? `${thin} held back: their website didn't give enough of their own photos, services and description to build a preview worth sending` : '', noEmail ? `${noEmail} had no email (preview built; send it yourself)` : '', dupes ? `${dupes} skipped because that inbox already got one` : '', failed ? 'some didn\'t go out: check the HighLevel connection' : ''].filter(Boolean).join('; ');
  return back(`Sent ${sent} preview${sent === 1 ? '' : 's'}.${extra ? ` ${extra}.` : ''}`, 'sent');
};
