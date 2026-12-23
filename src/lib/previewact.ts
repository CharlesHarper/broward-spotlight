// What a real person does on their preview website.
//
// A link "open" says very little: email security scanners fetch every link in a message, so a preview can show dozens of
// opens with no person behind them. This records, per visit, how long the page was actually being looked at, how far down
// they got, which parts they reached, and what they tapped. A visit only starts being recorded after real input (a touch, a
// key, mouse movement, the scroll wheel) and a few seconds on screen.
//
// That alone is not enough: the better scanners open the link in a real browser and move the mouse (see lib/visitor.ts).
// So every recorded visit is then judged person or scanner, and only people count toward the numbers, the call list, the
// alert to Charles and the follow-up emails. Scanner visits are kept, marked, and shown as ignored.
//
// Privacy: no cookies, no IP addresses, no device fingerprint, nothing personal. A visit is a random id kept in the tab's
// own session storage, which is gone when the tab closes; the only thing kept about the connection is the name of the
// network it came in on (a carrier or company name). Charles's own views (?me=1) never load the script.
import { ghl } from './util';
import { CITY_NAMES } from './shared';
import type { PreviewRow } from './previewlive';
import { scannerReason, type Net, type NetKind, type VisitFacts } from './visitor';

export const ACT_SECTIONS = ['services', 'about', 'work', 'reviews', 'contact', 'offer'] as const;
export const ACT_TAPS = ['yes', 'email', 'call', 'form_sent', 'chat_msg', 'form', 'chat', 'quote', 'service', 'photos', 'menu', 'link'] as const;
type Taps = Partial<Record<(typeof ACT_TAPS)[number], number>>;

/** One visit can't claim more than an hour, one prospect can't hold more than this many visits, one visit this many updates. */
const MAX_SECS = 3600, MAX_VISITS = 40, MAX_HITS = 90, MAX_TAPS = 20, MAX_BODY = 2000;
const BOT_UA = /bot|crawl|spider|preview|scanner|proofpoint|mimecast|barracuda|safelinks|headless|curl|python|go-http/i;

// Checked once per database per running copy of the site, not on every update.
const ready = new WeakSet<object>();
export async function ensureActivity(db: D1Database) {
  if (ready.has(db)) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS hgs_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, business_id INTEGER NOT NULL, vid TEXT NOT NULL,
    started_at TEXT NOT NULL DEFAULT (datetime('now')), last_at TEXT NOT NULL DEFAULT (datetime('now')), secs INTEGER NOT NULL DEFAULT 0, depth INTEGER NOT NULL DEFAULT 0,
    sections TEXT, taps TEXT, device TEXT, hits INTEGER NOT NULL DEFAULT 1, UNIQUE (business_id, vid))`).run();
  for (const col of ['act_visits INTEGER', 'act_secs INTEGER', 'act_depth INTEGER', 'act_taps TEXT', 'act_sections TEXT', 'act_device TEXT', 'act_last_at TEXT', 'act_alert_at TEXT', 'act_scans INTEGER', 'act_scan_opens INTEGER'])
    await db.prepare(`ALTER TABLE hgs_prospects ADD COLUMN ${col}`).run().catch(() => {});
  // Person or scanner: the network a visit came in on, its first real input, and (when it is a scanner) why.
  for (const col of ['net TEXT', 'net_kind TEXT', 'sig TEXT', 'scan TEXT'])
    await db.prepare(`ALTER TABLE hgs_activity ADD COLUMN ${col}`).run().catch(() => {});
  ready.add(db);
}

/**
 * `visits` and everything after it describe people only. `scans` is how many scanner visits were set aside, and `scanOpens`
 * how many of those were also counted as link opens (scanners on security networks never are; see the preview page).
 */
export interface Activity { visits: number; secs: number; depth: number; taps: Taps; sections: string[]; device: string | null; last_at: string | null; scans?: number; scanOpens?: number }

const parse = <T>(s: unknown, fallback: T): T => { try { const v = JSON.parse(String(s ?? '')); return v && typeof v === 'object' ? v : fallback; } catch { return fallback; } };

/** The saved summary on a prospect row, or null when no real person has been seen on that preview. */
export function activityOf(row: Record<string, any>): Activity | null {
  if (!row || !(Number(row.act_visits) > 0)) return null;
  return { visits: Number(row.act_visits), secs: Number(row.act_secs) || 0, depth: Number(row.act_depth) || 0, taps: parse<Taps>(row.act_taps, {}),
    sections: parse<string[]>(row.act_sections, []), device: row.act_device ?? null, last_at: row.act_last_at ?? null, scans: Number(row.act_scans) || 0 };
}

const ms = (t: string | null | undefined) => (t ? Date.parse(String(t).replace(' ', 'T') + 'Z') : NaN);

/**
 * Judges every visit to one preview (person or scanner), saves the verdicts, and rebuilds the prospect's summary from the
 * people only. Run after every update, because a verdict can change as a visit goes on: someone who clicks two minutes
 * after the email arrives looks like a scanner for the first half minute and like a person after that.
 */
export async function summarize(db: D1Database, businessId: number, sentAt: string | null): Promise<Activity> {
  const { results } = await db.prepare(`SELECT id, started_at, secs, depth, sections, taps, device, last_at, net_kind, sig, scan FROM hgs_activity WHERE business_id = ? ORDER BY last_at DESC, id DESC`).bind(businessId).all<any>();
  const sent = ms(sentAt);
  const facts: VisitFacts[] = results.map((v: any) => ({ afterSend: Number.isFinite(sent) ? Math.round((ms(v.started_at) - sent) / 1000) : null, secs: v.secs, depth: v.depth,
    device: v.device, sig: v.sig, netKind: (v.net_kind ?? null) as NetKind | null, startedMs: ms(v.started_at) }));
  const sum: Activity = { visits: 0, secs: 0, depth: 0, taps: {}, sections: [], device: null, last_at: null, scans: 0, scanOpens: 0 };
  const changed: D1PreparedStatement[] = [];
  results.forEach((v: any, i: number) => {
    const why = scannerReason(facts[i], facts);
    if ((v.scan ?? null) !== why) changed.push(db.prepare(`UPDATE hgs_activity SET scan = ? WHERE id = ?`).bind(why, v.id));
    if (why) { sum.scans!++; if (why !== 'net' && why !== 'relay') sum.scanOpens!++; return; }
    sum.visits++; sum.secs += v.secs; sum.depth = Math.max(sum.depth, v.depth);
    if (!sum.last_at) { sum.last_at = v.last_at; sum.device = v.device; }
    for (const x of parse<string[]>(v.sections, [])) if (!sum.sections.includes(x)) sum.sections.push(x);
    const t = parse<Taps>(v.taps, {});
    for (const k of ACT_TAPS) if (t[k]) sum.taps[k] = Math.min(MAX_TAPS * 5, (sum.taps[k] ?? 0) + t[k]!);
  });
  if (changed.length) await db.batch(changed);
  await db.prepare(`UPDATE hgs_prospects SET act_visits = ?, act_secs = ?, act_depth = ?, act_taps = ?, act_sections = ?, act_device = ?, act_last_at = ?, act_scans = ?, act_scan_opens = ? WHERE business_id = ?`)
    .bind(sum.visits, sum.secs, sum.depth, JSON.stringify(sum.taps), JSON.stringify(sum.sections), sum.device, sum.last_at, sum.scans, sum.scanOpens, businessId).run();
  return sum;
}

/**
 * One time (Dec 23, 2026): the visits recorded before scanners were told apart from people are judged again, and an alert
 * that went out for a scanner is cleared so the first real visitor still triggers one.
 */
export async function rejudgeOnce(db: D1Database) {
  if (await db.prepare(`SELECT 1 FROM import_state WHERE key = 'hgs_act_rejudged_1'`).first().catch(() => 1)) return;
  await ensureActivity(db);
  const { results } = await db.prepare(`SELECT DISTINCT a.business_id, h.sent_at FROM hgs_activity a JOIN hgs_prospects h ON h.business_id = a.business_id`).all<{ business_id: number; sent_at: string | null }>();
  for (const r of results) {
    const sum = await summarize(db, r.business_id, r.sent_at);
    if (!sum.visits || !clearInterest(sum)) await db.prepare(`UPDATE hgs_prospects SET act_alert_at = NULL WHERE business_id = ?`).bind(r.business_id).run();
  }
  await db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_act_rejudged_1', datetime('now')) ON CONFLICT(key) DO NOTHING`).run();
}

const TAP_WORDS: Record<(typeof ACT_TAPS)[number], string> = {
  yes: 'tapped "Yes, I want this"', email: 'tapped Email Charles', call: 'tried the Call button', form_sent: 'pressed Send on the request form', chat_msg: 'typed in the chat',
  form: 'started the request form', chat: 'opened the chat', quote: 'tapped the quote button', service: 'tapped a service', photos: 'tapped the photos', menu: 'used the menu', link: 'tapped a link',
};
export const timeWords = (secs: number) => (secs < 60 ? `${Math.max(1, Math.round(secs))} sec` : `${Math.round(secs / 60)} min`);

/** "2 real visits · 3 min on the page · read to the bottom · tried the Call button · on a phone". Plain words, most telling first. */
export function describeActivity(a: Activity, withVisits = true): string[] {
  const out: string[] = [];
  if (withVisits) out.push(`${a.visits} real visit${a.visits === 1 ? '' : 's'}`);
  out.push(`${timeWords(a.secs)} on the page`);
  out.push(a.depth >= 90 ? 'read to the bottom' : a.depth >= 50 ? 'read past halfway' : a.depth >= 25 ? 'read the top part' : 'saw the top only');
  if (a.sections.includes('offer') && a.depth < 90) out.push('reached the price');
  // "Started the form" and "opened the chat" add nothing once they went further with the same thing.
  const taps = ACT_TAPS.filter((k) => (a.taps[k] ?? 0) > 0 && !(k === 'form' && a.taps.form_sent) && !(k === 'chat' && a.taps.chat_msg));
  for (const k of taps.slice(0, 4)) out.push(TAP_WORDS[k]);
  if (a.device) out.push(a.device === 'p' ? 'on a phone' : 'on a computer');
  return out;
}

/** How much a real person engaged, for sorting the call list: time and depth, with anything they tapped counting for more. */
export function engagement(a: Activity | null): number {
  if (!a) return 0;
  const t = a.taps;
  return Math.min(a.secs, 600) + a.depth + (t.yes ? 2000 : 0) + (t.email ? 600 : 0) + (t.call ? 300 : 0) + (t.form_sent || t.chat_msg ? 300 : 0) + (t.form || t.chat || t.quote ? 80 : 0) + (a.visits - 1) * 60;
}

/** Clear interest from a real person: they stayed and read, or they reached for the phone or the email button. */
export const clearInterest = (a: Activity) => (a.secs >= 45 && a.depth >= 50) || !!a.taps.call || !!a.taps.email;

const int = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));

/**
 * Takes one update from the preview page. Returns what happened, mostly for tests:
 *   counted  the update was saved as (part of) a real visit
 *   alerted  this update is the one that told Charles
 */
export async function recordActivity(e: Env, r: PreviewRow, raw: string, ua: string, net?: Net): Promise<{ ok: boolean; counted: boolean; alerted: boolean; why?: string }> {
  const no = (why: string) => ({ ok: true, counted: false, alerted: false, why });
  if (raw.length > MAX_BODY) return no('too big');
  const j = parse<Record<string, any>>(raw, {});
  // Not a person, not a sent preview, or Charles's own view: nothing is written.
  if (j.me === true || j.me === '1' || j.me === 1) return no('admin view');
  if (!r.sent_at) return no('not sent yet');
  if (BOT_UA.test(ua)) return no('scanner');
  const vid = String(j.v ?? '');
  if (!/^[a-f0-9]{16}$/.test(vid)) return no('no visit id');
  const ts = Number(j.ts) || 0, age = ts ? (Date.now() - ts) / 1000 : 0;
  const secs = int(j.s, MAX_SECS);
  if (j.h !== 1 || secs < 3 || age < 2.5) return no('no sign of a person');
  // The page can't have been looked at for longer than it has been open.
  if (secs > age + 5) return no('time does not add up');
  const depth = int(j.d, 100);
  const sections = (Array.isArray(j.sec) ? j.sec : []).filter((x: unknown) => (ACT_SECTIONS as readonly string[]).includes(String(x))).slice(0, ACT_SECTIONS.length) as string[];
  const taps: Taps = {};
  for (const k of ACT_TAPS) { const n = int(j.taps?.[k], MAX_TAPS); if (n) taps[k] = n; }
  const device = j.w === 'p' ? 'p' : 'c';
  const sig = ['t', 'm', 'k', 'w'].includes(j.g) ? String(j.g) : null;

  const db = e.DB;
  await ensureActivity(db);
  const prev = await db.prepare(`SELECT secs, depth, sections, taps, hits FROM hgs_activity WHERE business_id = ? AND vid = ?`).bind(r.business_id, vid).first<any>();
  if (prev) {
    if (prev.hits >= MAX_HITS) return no('visit is full');
    // Numbers only ever go up within a visit; sections and taps are merged.
    const s2 = [...new Set([...parse<string[]>(prev.sections, []), ...sections])];
    const t2: Taps = { ...parse<Taps>(prev.taps, {}) };
    for (const k of ACT_TAPS) if (taps[k]) t2[k] = Math.max(t2[k] ?? 0, taps[k]!);
    await db.prepare(`UPDATE hgs_activity SET secs = MAX(secs, ?), depth = MAX(depth, ?), sections = ?, taps = ?, device = ?, hits = hits + 1, last_at = datetime('now') WHERE business_id = ? AND vid = ?`)
      .bind(secs, depth, JSON.stringify(s2), JSON.stringify(t2), device, r.business_id, vid).run();
  } else {
    const n = await db.prepare(`SELECT COUNT(*) AS n FROM hgs_activity WHERE business_id = ?`).bind(r.business_id).first<{ n: number }>();
    if ((n?.n ?? 0) >= MAX_VISITS) return no('prospect is full');
    await db.prepare(`INSERT INTO hgs_activity (business_id, vid, secs, depth, sections, taps, device, net, net_kind, sig) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(business_id, vid) DO UPDATE SET secs = MAX(secs, excluded.secs), depth = MAX(depth, excluded.depth), hits = hits + 1, last_at = datetime('now')`)
      .bind(r.business_id, vid, secs, depth, JSON.stringify(sections), JSON.stringify(taps), device, net?.org || null, net?.kind ?? null, sig).run();
  }

  // Person or scanner, for this visit and its neighbours, and the prospect's summary rebuilt from the people only.
  const sum = await summarize(db, r.business_id, r.sent_at);
  const mine = await db.prepare(`SELECT scan FROM hgs_activity WHERE business_id = ? AND vid = ?`).bind(r.business_id, vid).first<{ scan: string | null }>();

  // Tell Charles once per prospect, the moment a real person shows clear interest. Claiming the alert first (one UPDATE that
  // only one request can win) keeps two updates landing together from both sending it.
  let alerted = false;
  if (sum.visits > 0 && clearInterest(sum)) {
    const won = await db.prepare(`UPDATE hgs_prospects SET act_alert_at = datetime('now') WHERE business_id = ? AND act_alert_at IS NULL`).bind(r.business_id).run();
    if ((won.meta?.changes ?? 0) === 1) {
      const site = e.SITE_URL.replace(/\/$/, '');
      const city = r.city_slug && CITY_NAMES[r.city_slug] ? CITY_NAMES[r.city_slug] : 'Broward County';
      const best = r.wants_phone || r.phone || r.site_phone || '';
      alerted = await ghl(e, 'hgs_preview_interest', { name: r.name, email: (r.email ?? '').toLowerCase(), phone: best, business_name: r.name,
        interest: `Someone is looking at the preview website for ${r.name}: ${describeActivity(sum, false).join(', ')}. Counted as a person, not an email scanner: it did not come from a security or hosting network, it was not one of several opening at once, and it stayed longer than a scanner does. Good time to call.`,
        target: `${city} · best number: ${best || 'none on file'} · preview: ${site}/p/${r.token}?me=1`,
        tags: ['hgs-interest', 'hgs-real-visit'] });
      // HighLevel didn't take it: free the alert so the next update tries again.
      if (!alerted) await db.prepare(`UPDATE hgs_prospects SET act_alert_at = NULL WHERE business_id = ?`).bind(r.business_id).run().catch(() => {});
    }
  }
  return { ok: true, counted: !mine?.scan, alerted, why: mine?.scan ? `scanner: ${mine.scan}` : undefined };
}

/**
 * The script the preview page runs. Plain old JavaScript so it works on any phone. It reports nothing until there has been
 * real input and a few seconds on screen, then sends small updates: on a timer while the person is active, and when they leave.
 */
export function trackerScript(token: string): string {
  return `(function(){
  var T=${JSON.stringify(token)};
  if(navigator.webdriver)return;
  var KEY='hgsv:'+T,st=null;
  try{st=JSON.parse(sessionStorage.getItem(KEY)||'null');}catch(e){}
  if(!st||!/^[a-f0-9]{16}$/.test(st.v||'')){
    var a=[],v='',i;
    try{a=new Uint8Array(8);crypto.getRandomValues(a);}catch(e){a=[];for(i=0;i<8;i++)a.push(Math.floor(Math.random()*256));}
    for(i=0;i<8;i++)v+=('0'+a[i].toString(16)).slice(-2);
    st={v:v,t0:Date.now(),s:0,d:0,sec:[],taps:{}};
  }
  var human=false,moves=0,lastActive=0,pre=0,dirty=false,sentAt=0,sends=0;
  function save(){try{sessionStorage.setItem(KEY,JSON.stringify(st));}catch(e){}}
  function depth(){
    var h=Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0)||1;
    var d=Math.round(((window.pageYOffset||0)+window.innerHeight)/h*100);
    if(d>100)d=100;
    if(d>st.d){st.d=d;dirty=true;}
  }
  function active(g){
    lastActive=Date.now();
    if(!human){human=true;if(!st.g)st.g=(typeof g==='string'&&g)||'m';st.s+=Math.min(pre,30);dirty=true;depth();}
  }
  function kind(ev){return ev&&ev.pointerType==='touch'?'t':'m';}
  function moved(ev){if(++moves>=4)active(kind(ev));}
  var opt={passive:true};
  window.addEventListener('pointermove',moved,opt);
  window.addEventListener('mousemove',moved,opt);
  window.addEventListener('pointerdown',function(ev){active(kind(ev));},opt);
  window.addEventListener('touchstart',function(){active('t');},opt);
  window.addEventListener('keydown',function(){active('k');},opt);
  window.addEventListener('wheel',function(){active('w');},opt);
  window.addEventListener('scroll',function(){depth();if(human)lastActive=Date.now();},opt);
  function send(leaving){
    if(!human||st.s<3||!dirty||sends>=80)return;
    var body=JSON.stringify({t:T,v:st.v,ts:st.t0,h:1,s:st.s,d:st.d,sec:st.sec,taps:st.taps,g:st.g||'',w:(window.innerWidth||0)<=760?'p':'c'});
    sends++;sentAt=Date.now();dirty=false;save();
    try{if(leaving&&navigator.sendBeacon){navigator.sendBeacon('/api/p/act',body);return;}}catch(e){}
    try{fetch('/api/p/act',{method:'POST',headers:{'content-type':'text/plain'},body:body,keepalive:true})['catch'](function(){});}catch(e){}
  }
  setInterval(function(){
    if(document.visibilityState&&document.visibilityState!=='visible')return;
    if(!human){if(pre<30)pre++;return;}
    if(Date.now()-lastActive>30000)return;
    st.s++;dirty=true;
    if(st.s>=3&&(sends===0||Date.now()-sentAt>=(st.s<120?15000:60000)))send(false);
    else if(st.s%5===0)save();
  },1000);
  var map={services:'services',about:'about',work:'work',reviews:'reviews',contact:'contact',hgs:'offer'};
  if('IntersectionObserver' in window){
    var io=new IntersectionObserver(function(es){es.forEach(function(en){
      var k=map[en.target.id];
      if(en.isIntersecting&&k&&st.sec.indexOf(k)<0){st.sec.push(k);dirty=true;}
    });},{rootMargin:'-40% 0px -40% 0px'});
    for(var id in map){var el=document.getElementById(id);if(el)io.observe(el);}
  }
  var now=['yes','email','call','form_sent','chat_msg'];
  function tap(k){
    st.taps[k]=Math.min((st.taps[k]||0)+1,20);dirty=true;active();
    if(now.indexOf(k)>=0)setTimeout(function(){send(false);},st.s<3?3200:50);
  }
  document.addEventListener('click',function(ev){
    var el=ev.target;if(!el||!el.closest)return;
    if(el.closest('[data-yes]'))return tap('yes');
    var link=el.closest('a');
    if(link){
      var h=link.getAttribute('href')||'';
      if(h.indexOf('tel:')===0)return tap('call');
      if(h.indexOf('mailto:')===0)return tap('email');
      if(h==='#quote')return tap(el.closest('.svc')?'service':'quote');
      if(el.closest('.menu'))return tap('menu');
      if(/^https?:/i.test(h))return tap('link');
      return;
    }
    if(el.closest('#chat-launch')||el.closest('#chat-teaser'))return tap('chat');
    if(el.closest('.svc'))return tap('service');
    if(el.closest('.gallery'))return tap('photos');
  },true);
  document.addEventListener('focusin',function(ev){var el=ev.target;if(el&&el.closest&&el.closest('#quote')&&!st.taps.form)tap('form');});
  document.addEventListener('submit',function(ev){var f=ev.target;if(!f)return;if(f.id==='quote')tap('form_sent');else if(f.id==='chat-in')tap('chat_msg');},true);
  document.addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden')send(true);});
  window.addEventListener('pagehide',function(){send(true);});
})();`;
}
