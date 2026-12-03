// Makes a preview website behave like the real thing: the quote form and the chat assistant send real requests to the
// business's own inbox (through the HGS HighLevel workflow), so the owner can try it and watch it arrive.
// Nothing is ever emailed for a preview that hasn't been sent to that business, or when Charles views it (?me=1).
import { hgsPost } from './hgs';
import { previewServices, tradeDefaults } from './hgspreview';
import { CITY_NAMES, categoryLabel } from './shared';
import { subcatOf } from './subcats';
import type { SiteData } from './sitegrab';

export async function ensurePreviewLeads(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS preview_leads (id INTEGER PRIMARY KEY AUTOINCREMENT, business_id INTEGER NOT NULL, source TEXT NOT NULL,
      name TEXT, phone TEXT, email TEXT, service TEXT, message TEXT, ip TEXT, delivered INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_preview_leads_biz ON preview_leads(business_id, created_at)`),
  ]);
}

export type PreviewRow = Record<string, any> & { business_id: number; token: string; name: string; email: string | null; sent_at: string | null; picked_at: string | null };

export async function previewByToken(db: D1Database, t: string): Promise<PreviewRow | null> {
  if (!/^[a-f0-9]{20}$/.test(t)) return null;
  const r = await db.prepare(`SELECT h.*, b.name, b.city_slug, b.category, b.subtype, b.phone, b.website, b.hours, b.description FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id WHERE h.token = ?`)
    .bind(t).first<PreviewRow>();
  if (!r || (r.picked_at && Date.parse(r.picked_at.replace(' ', 'T') + 'Z') < Date.now() - 60 * 864e5)) return null;
  return r;
}

/** "doug@aaadvanceair.com" -> "d***@aaadvanceair.com": enough for the owner to recognize their own inbox. */
export const maskEmail = (e: string | null | undefined) => (e && e.includes('@') ? `${e[0]}***@${e.split('@')[1]}` : '');

/** Whether a lead from this preview reaches the business: only once the preview was sent to them, and never on Charles's own views. */
export const liveFor = (r: PreviewRow, me: boolean, on = true) => !!(on && r.sent_at && r.email && !me);

/** The switch for emailing preview requests to owners. On only once the "Preview lead" path exists in the HGS HighLevel workflow. */
export async function leadEmailOn(db: D1Database) {
  return (await db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_lead_email'`).first<{ value: string }>().catch(() => null))?.value === '1';
}

const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
export const ipKey = (req: Request) => sha(`${req.headers.get('cf-connecting-ip') ?? ''}|${new Date().toISOString().slice(0, 10)}`);

export interface Lead { source: 'form' | 'chat'; name: string; phone: string; email: string; service: string; message: string }

/** Saves the request and, when the preview is live for this business, emails it to them and alerts Charles. */
export async function sendPreviewLead(env: Env, r: PreviewRow, lead: Lead, ip: string, me: boolean, site: string) {
  const db = env.DB;
  await ensurePreviewLeads(db);
  // A real person tries it a few times; more than that from one preview or one connection is someone playing with it.
  const [a, b] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n FROM preview_leads WHERE business_id = ? AND created_at >= datetime('now', '-1 day')`).bind(r.business_id),
    db.prepare(`SELECT COUNT(*) AS n FROM preview_leads WHERE ip = ? AND created_at >= datetime('now', '-1 day')`).bind(ip),
  ]);
  const perPreview = (a.results[0] as { n: number }).n, perIp = (b.results[0] as { n: number }).n;
  const on = await leadEmailOn(db);
  const live = liveFor(r, me, on) && perPreview < 6 && perIp < 10;
  const city = r.city_slug && CITY_NAMES[r.city_slug] ? CITY_NAMES[r.city_slug] : 'Broward County';
  let delivered = false;
  if (live) {
    const dash = (s: string) => s || '—';
    const who = lead.name || 'A customer';
    delivered = await hgsPost(db, 'hgs_preview_lead', {
      email: r.email, first_name: r.first_name ?? '', business_name: r.name, city,
      subject: `New ${lead.source === 'chat' ? 'chat' : 'website'} request from ${who}${lead.service ? `: ${lead.service}` : ''}`,
      lead_name: dash(lead.name), lead_phone: dash(lead.phone), lead_email: dash(lead.email), lead_service: dash(lead.service), lead_message: dash(lead.message),
      lead_source: lead.source === 'chat' ? 'the chat on your website' : 'the request form on your website',
      lead_phone_link: lead.phone.replace(/\D/g, '').length >= 10 ? `tel:+1${lead.phone.replace(/\D/g, '').slice(-10)}` : '',
      preview_url: `${site}/p/${r.token}`, tested: perPreview + 1, tags: ['hgs-preview', 'hgs-preview-tested'],
    });
  }
  await db.prepare(`INSERT INTO preview_leads (business_id, source, name, phone, email, service, message, ip, delivered) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(r.business_id, lead.source, lead.name || null, lead.phone || null, lead.email || null, lead.service || null, lead.message || null, ip, delivered ? 1 : 0).run();
  return { delivered, to: delivered ? maskEmail(r.email) : '', reason: delivered ? '' : !liveFor(r, me, on) ? 'preview' : live ? 'failed' : 'limit' };
}

/** What the chat assistant is allowed to say: the business's own facts, from the listing and their current website. */
export function businessFacts(r: PreviewRow) {
  const sd: SiteData | null = r.site_data ? JSON.parse(r.site_data) : null;
  const city = r.city_slug && r.city_slug !== 'unincorporated-broward' && CITY_NAMES[r.city_slug] ? CITY_NAMES[r.city_slug] : 'Broward County';
  const sc = subcatOf(r.category, r.subtype, r.name);
  const services = previewServices(sd, tradeDefaults(r.category, r.subtype, r.name), city, r.name);
  const phone = (r.phone ?? '').replace(/\D/g, '').replace(/^1/, '');
  return {
    name: r.name as string, city, type: sc?.label ?? categoryLabel(r.category),
    phone: phone.length === 10 ? `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}` : '',
    hours: (r.hours ?? sd?.hours ?? '') as string,
    services: services.map((s) => ({ title: s.title, text: (s.text ?? '').slice(0, 220) })).slice(0, 8),
    about: (sd?.about?.[0] ?? r.description ?? '').slice(0, 600) as string,
    areas: (sd?.areas?.length ? sd.areas : [city, 'Broward County']).slice(0, 10) as string[],
    facts: (sd?.facts ?? []).slice(0, 6) as string[],
  };
}

const MODELS = ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct-fast', '@cf/meta/llama-3.1-8b-instruct'];
// Stays inside Workers AI's free daily allowance with room to spare; past this the assistant falls back to its scripted replies.
const DAILY_AI_REPLIES = 150;

/** One reply from the assistant, or null when AI isn't available (the page then uses its scripted reply). */
export async function chatReply(env: Env & { AI?: any }, r: PreviewRow, history: { role: 'user' | 'assistant'; content: string }[], ip: string) {
  if (!env.AI) return null;
  const db = env.DB;
  const day = new Date().toISOString().slice(0, 10);
  await db.prepare(`CREATE TABLE IF NOT EXISTS chat_usage (day TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, k))`).run();
  const { results } = await db.prepare(`SELECT k, n FROM chat_usage WHERE day = ? AND k IN ('all', ?, ?)`).bind(day, `ip:${ip}`, `p:${r.business_id}`).all<{ k: string; n: number }>();
  const n = (k: string) => results.find((x) => x.k === k)?.n ?? 0;
  if (n('all') >= DAILY_AI_REPLIES || n(`ip:${ip}`) >= 30 || n(`p:${r.business_id}`) >= 40) return null;
  const f = businessFacts(r);
  const system = [
    `You are the friendly website assistant for ${f.name}, a ${f.type.toLowerCase()} business in ${f.city}, Florida. You talk with potential customers on the business's website.`,
    `Facts you may use (and nothing else):`,
    `- Services: ${f.services.map((s) => (s.text ? `${s.title} (${s.text})` : s.title)).join('; ') || 'not listed'}`,
    f.about ? `- About: ${f.about}` : '',
    f.facts.length ? `- Highlights: ${f.facts.join('; ')}` : '',
    `- Service area: ${f.areas.join(', ')}`,
    f.phone ? `- Phone: ${f.phone}` : '',
    f.hours ? `- Hours: ${f.hours}` : '',
    `Rules: Answer in one to three short, warm sentences. Never invent prices, discounts, guarantees, licenses, availability, timelines or anything not in the facts above; when you don't know, say the team will confirm when they reach out.`,
    `Never claim to be a person. Do not discuss anything unrelated to ${f.name} and its services. When it fits, offer to have the team reach out and ask for their name and best phone number or email.`,
  ].filter(Boolean).join('\n');
  const messages = [{ role: 'system', content: system }, ...history.slice(-8).map((m) => ({ role: m.role, content: m.content.slice(0, 500) }))];
  for (const model of MODELS) {
    try {
      const out = await env.AI.run(model, { messages, max_tokens: 180, temperature: 0.4 });
      const text = String(out?.response ?? '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const bump = (k: string) => db.prepare(`INSERT INTO chat_usage (day, k, n) VALUES (?, ?, 1) ON CONFLICT(day, k) DO UPDATE SET n = n + 1`).bind(day, k);
      await db.batch([bump('all'), bump(`ip:${ip}`), bump(`p:${r.business_id}`), db.prepare(`DELETE FROM chat_usage WHERE day < date('now', '-3 days')`)]);
      return text.slice(0, 600);
    } catch (e) { console.log('chat model failed', model, String(e).slice(0, 200)); }
  }
  return null;
}
