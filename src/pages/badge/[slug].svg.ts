import type { APIRoute } from 'astro';
import { env } from '../../lib/util';
import { CITY_NAMES } from '../../lib/shared';

// Badge a business puts on its own website, linking back to its listing: "Verified on Broward Spotlight" once the owner
// has verified, otherwise "Featured on Broward Spotlight", with a clean inspection or reviews when there are some.
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const GET: APIRoute = async ({ params, locals }) => {
  const e = env(locals);
  const b = await e.DB.prepare(`SELECT id, name, claimed, city_slug FROM businesses WHERE slug = ? AND status = 'active'`).bind(params.slug).first<{ id: number; name: string; claimed: number; city_slug: string | null }>();
  if (!b) return new Response('Not found', { status: 404 });
  const [r, i] = await Promise.all([
    e.DB.prepare(`SELECT COUNT(*) AS n, ROUND(AVG(rating), 1) AS avg FROM reviews WHERE business_id = ? AND status = 'approved'`).bind(b.id).first<{ n: number; avg: number | null }>(),
    e.DB.prepare(`SELECT date, total_violations, type, disposition FROM inspections WHERE business_id = ? ORDER BY date DESC, id DESC LIMIT 1`).bind(b.id).first<{ date: string; total_violations: number | null; type: string | null; disposition: string | null }>(),
  ]);
  // A clean routine inspection in the last year is worth saying on the badge; it updates itself if that changes.
  const spotless = i && i.total_violations === 0 && /^ROUTINE/i.test(i.type ?? '') && /NO FURTHER ACTION/i.test(i.disposition ?? '') && Date.parse(i.date) > Date.now() - 365 * 864e5;
  const month = spotless ? new Date(`${i!.date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
  const city = b.city_slug && CITY_NAMES[b.city_slug] && b.city_slug !== 'unincorporated-broward' ? CITY_NAMES[b.city_slug] : 'Broward County';
  const line1 = b.claimed ? 'Verified on' : 'Featured on';
  const line2 = r?.n ? `★ ${r.avg} · ${r.n} ${r.n === 1 ? 'review' : 'reviews'}` : spotless ? `0 violations · ${month} inspection` : b.claimed ? 'Owner verified listing' : `${city}, FL`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="64" viewBox="0 0 220 64" role="img" aria-label="${esc(`${b.name} is ${line1.toLowerCase()} Broward Spotlight`)}">
<rect width="220" height="64" rx="12" fill="#0F2A33"/>
<g transform="translate(12 12)"><rect width="40" height="40" rx="9" fill="#0F2A33" stroke="#E6EEEE" stroke-opacity=".25"/><path d="M6 34 L25 9 L32 16 Z" fill="#FFC72C"/><circle cx="29" cy="13" r="5" fill="#FFC72C"/><circle cx="29" cy="13" r="2" fill="#0F2A33"/></g>
<text x="62" y="27" font-family="Arial,Helvetica,sans-serif" font-size="13" font-weight="700" fill="#FFFFFF">${line1}</text>
<text x="62" y="43" font-family="Arial,Helvetica,sans-serif" font-size="13" font-weight="700" fill="#FFC72C">Broward Spotlight</text>
<text x="62" y="56" font-family="Arial,Helvetica,sans-serif" font-size="9.5" fill="#E6EEEE">${esc(line2)}</text>
</svg>`;
  return new Response(svg, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' } });
};
