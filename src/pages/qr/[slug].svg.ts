import type { APIRoute } from 'astro';
import qrcode from 'qrcode-generator';
import { env } from '../../lib/util';

// QR code that opens a listing's review form (browardspotlight.com/r/<slug>).
export const GET: APIRoute = async ({ params, locals }) => {
  const e = env(locals);
  const slug = String(params.slug ?? '');
  if (!/^[a-z0-9-]{2,140}$/.test(slug)) return new Response('Not found', { status: 404 });
  const b = await e.DB.prepare(`SELECT 1 FROM businesses WHERE slug = ? AND status = 'active'`).bind(slug).first();
  if (!b) return new Response('Not found', { status: 404 });
  const qr = qrcode(0, 'M');
  qr.addData(`${e.SITE_URL.replace(/\/$/, '')}/r/${slug}`);
  qr.make();
  const n = qr.getModuleCount(), q = 4, size = n + q * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size * 8}" height="${size * 8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  return new Response(svg, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=604800' } });
};
