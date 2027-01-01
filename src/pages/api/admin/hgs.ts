import type { APIRoute } from 'astro';
import { env, str, token } from '../../../lib/util';
import { CITY_NAMES, categoryLabel } from '../../../lib/shared';
import { ensureHgs, hgsPost, topPitch, ISSUES, cleanEmail } from '../../../lib/hgs';
import { buildPreview, sendPreview, saveAutoSettings } from '../../../lib/hgspreview';
import { ensureFollowups, followSettings, saveFollowSettings } from '../../../lib/followups';
import { conceptSettings, saveConceptSettings, ensureConcepts } from '../../../lib/concepts';

// One of every field any event sends, so HighLevel's trigger can offer them all when a step or condition is built.
const SAMPLE = { email: 'sample.prospect@example.com', first_name: 'Sam', business_name: 'Sample Plumbing Co', city: 'Davie', category: 'Home services', phone: '9545550100',
  website: 'sampleplumbing.example', preview_url: 'https://browardspotlight.com/p/sample', problem: 'there\'s no tap-to-call button, so people on their phone have to copy your number by hand',
  problems: 'No tap-to-call, No quote or booking button', has_website: 'yes', views: 1, tags: ['hgs-preview'],
  // The first email (event hgs_preview).
  offer: 'So I put together a quick concept of what your site could look like instead, built around your business:', followup: '', followup_close: '',
  // Who sends the follow-ups: "site" (lib/followups.ts) or "highlevel" (the workflow's own fixed one, three days later).
  followup_by: 'site',
  // Fields of a request sent from a preview's form or chat (event hgs_preview_lead), so HighLevel can offer them in emails.
  lead_name: 'Jane Rivera', lead_phone: '(954) 555-0177', lead_email: 'jane@example.com',
  lead_service: 'Water heater repair', lead_message: 'No hot water since this morning. Can someone come out today?', lead_source: 'the request form on your website',
  lead_phone_link: 'tel:+19545550177', tested: 1,
  // Fields of a follow-up (events hgs_followup and hgs_followup_list, see lib/followups.ts).
  subject: 'should I stop?', greeting: 'Hey Sam,', preheader: '', p1: "Last one from me, promise. Haven't heard back, so I'm guessing it's one of three:",
  l1: '1. Not interested', l2: '2. Slammed right now, try me in a few months', l3: "3. These went to spam and I've been talking to myself",
  p2: "Reply with a number and I'll take it from there. The site's still up if you're curious:", close: 'Worth a minute?', step: 3, state: 'unseen', kind: 'preview', variant: 'last-123a' };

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
  // First emails for the hand-built concept sites (new food businesses, see lib/concepts.ts). A few each weekday morning.
  if (action === 'concepts') {
    await ensureConcepts(db);
    const cur = await conceptSettings(db);
    const on = f.get('on') === '1';
    const per = Math.max(1, Math.min(5, Number(str(f.get('per_day'))) || cur.per_day));
    if (on && !(await followSettings(db)).v2) return back('These can\'t be switched on while HighLevel still sends its own fixed follow-up: that one talks about "your site", and these places have none.');
    const wk = Number(str(f.get('per_week')));
    const week = Number.isFinite(wk) && str(f.get('per_week')) !== '' ? Math.max(0, Math.min(20, Math.round(wk))) : cur.per_week;
    await saveConceptSettings(db, { on, per_day: per, per_week: week });
    return back(on ? `New food business emails on: up to ${per} each weekday morning, inside your daily follow-up limit. New sites built: ${week} a week.` : `New food business emails off. Nothing will be sent on its own. New sites built: ${week} a week.`);
  }
  if (action === 'concept_skip' || action === 'concept_unskip') {
    await ensureConcepts(db);
    const id = Number(str(f.get('id')));
    if (id) await db.prepare(`UPDATE hgs_prospects SET skip = ? WHERE business_id = ? AND concept IS NOT NULL AND sent_at IS NULL`).bind(action === 'concept_skip' ? 1 : 0, id).run();
    return back(action === 'concept_skip' ? 'Held back: that one will not be emailed.' : 'Back in line to be emailed.');
  }
  if (action === 'lead_email') {
    const on = f.get('on') === '1';
    await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_lead_email', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(on ? '1' : '0').run();
    return back(on ? 'Preview requests now email the owner.' : 'Preview requests are saved but not emailed.');
  }
  if (action === 'followups') {
    await ensureFollowups(db);
    const cur = await followSettings(db);
    if (!cur.ready) return back('Follow-ups can\'t be switched on yet: the email step for them isn\'t in the HighLevel HGS workflow.', 'sent');
    const on = f.get('on') === '1';
    const per = Math.max(1, Math.min(60, Number(str(f.get('per_day'))) || cur.per_day));
    await saveFollowSettings(db, { on, per_day: per });
    return back(on ? `Follow-ups on: up to ${per} a day, weekdays 10 to 4.` : 'Follow-ups off. Nothing more will be sent on its own.', 'sent');
  }
  // The "what did you think?" note that goes out minutes after a real person reads their preview.
  if (action === 'nudge') {
    const on = f.get('on') === '1';
    await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_nudge', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(on ? '1' : '0').run();
    return back(on ? 'The "what did you think?" note is on.' : 'The "what did you think?" note is off.', 'sent');
  }
  // Set once, after the "hgs_followup" email step exists in the HGS workflow in HighLevel. Without it the switch stays locked.
  if (action === 'followups_ready') {
    const yes = str(f.get('confirm')) === 'highlevel-step-added';
    await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_followups_ready', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(yes ? '1' : '0').run();
    if (!yes) await saveFollowSettings(db, { on: false, per_day: (await followSettings(db)).per_day });
    return back(yes ? 'Follow-ups can now be switched on.' : 'Follow-ups locked and off.', 'sent');
  }
  // Set once, after the HGS workflow in HighLevel (a) only sends its own three-day follow-up when followup_by is
  // "highlevel", (b) has the "Last note" email for event hgs_followup_list, and (c) has no canned line under the tailored
  // follow-up. From then on every follow-up comes from the site. Anyone whose three days weren't up yet when HighLevel
  // stopped sending its own gets that first follow-up from the site instead.
  if (action === 'followups_v2') {
    await ensureFollowups(db);
    const yes = str(f.get('confirm')) === 'highlevel-v2-done';
    await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_fu_v2', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1`).bind(yes ? '1' : '0').run();
    let moved = 0;
    if (yes) {
      const r = await db.prepare(`UPDATE hgs_prospects SET fu_hl = 0 WHERE sent_at IS NOT NULL AND (fu_hl IS NULL OR fu_hl = 1) AND COALESCE(fu_count, 0) = 0
        AND sent_at > datetime('now', '-4320 minutes')`).run();
      moved = r.meta?.changes ?? 0;
    }
    return back(yes ? `The site now sends every follow-up. ${moved} recent prospect${moved === 1 ? '' : 's'} will get the first one from here instead of HighLevel.` : 'Back to HighLevel sending its own three-day follow-up for new first emails.', 'sent');
  }
  if (action === 'fu_stop' || action === 'fu_resume') {
    await ensureFollowups(db);
    const id = Number(str(f.get('id')));
    if (id) await db.prepare(`UPDATE hgs_prospects SET fu_stop = ? WHERE business_id = ?`).bind(action === 'fu_stop' ? 'stopped by Charles' : null, id).run();
    return back(action === 'fu_stop' ? 'No more follow-ups for that business.' : 'Follow-ups resumed for that business.', 'sent');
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
