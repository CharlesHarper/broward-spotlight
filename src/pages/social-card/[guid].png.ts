import type { APIRoute } from 'astro';
// @ts-expect-error: Cloudflare compiles .wasm?module imports into a WebAssembly.Module
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm?module';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { cardSvg, fontMetrics, toBase64, type Card } from '../../lib/card';
import { getCityPhoto } from '../../lib/cityphoto';
import { CITY_INFO } from '../../data/cities';
import { ensureSocial } from '../../lib/social';

// The picture for one Facebook/Instagram post, drawn once and kept in R2.
const VERSION = 'v1';
let ready: Promise<void> | null = null;
let fonts: { buffers: Uint8Array[]; display: ReturnType<typeof fontMetrics>; body: ReturnType<typeof fontMetrics> } | null = null;

const KIND_CARD: Record<string, Pick<Card, 'badge' | 'tone'>> = {
  closure: { badge: 'ORDERED CLOSED', tone: 'alert' }, reopen: { badge: 'BACK OPEN', tone: 'ok' }, case: { badge: 'POSSIBLE STATE FINE', tone: 'warn' },
  claim: { badge: 'NEW ON SPOTLIGHT', tone: 'spot' }, news: { badge: 'IN THE NEWS', tone: 'brand' }, weekly: { badge: 'THIS WEEK', tone: 'spot' },
};

export const GET: APIRoute = async ({ params, locals, request }) => {
  const env = locals.runtime.env;
  const guid = String(params.guid ?? '');
  if (!/^[a-z0-9-]{3,80}$/i.test(guid)) return new Response('Not found', { status: 404 });
  const headers = { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' };
  const key = `social/${guid}-${VERSION}.png`;
  const cached = await env.PHOTOS?.get(key);
  if (cached) return new Response(cached.body, { headers });

  await ensureSocial(env.DB);
  const row = await env.DB.prepare(`SELECT kind, title, card FROM social_queue WHERE guid = ?`).bind(guid).first<{ kind: string; title: string; card: string | null }>();
  if (!row) return new Response('Not found', { status: 404 });
  const card: Card = row.card ? JSON.parse(row.card) : { ...(KIND_CARD[row.kind] ?? KIND_CARD.news), headline: row.title };

  ready ??= initWasm(resvgWasm);
  await ready;
  if (!fonts) {
    const get = async (f: string) => (await env.ASSETS.fetch(new URL(`/fonts/${f}`, request.url))).arrayBuffer();
    const [d, b4, b6] = await Promise.all([get('Archivo_800ExtraBold.ttf'), get('PublicSans_400Regular.ttf'), get('PublicSans_600SemiBold.ttf')]);
    fonts = { buffers: [new Uint8Array(d), new Uint8Array(b4), new Uint8Array(b6)], display: fontMetrics(d), body: fontMetrics(b4) };
  }

  let photo: { href: string; credit?: string } | undefined;
  if (card.photoKey && /^[a-z0-9]{16,40}$/i.test(card.photoKey)) {
    const obj = await env.PHOTOS?.get(`photos/${card.photoKey}.jpg`);
    let data: ArrayBuffer | null = obj ? await obj.arrayBuffer() : null;
    if (!data) {
      const r = await env.DB.prepare(`SELECT d.data FROM photos p JOIN photo_data d ON d.photo_id = p.id WHERE p.key = ? AND p.status = 'live'`).bind(card.photoKey).first<{ data: ArrayBuffer | number[] }>();
      if (r) data = r.data instanceof ArrayBuffer ? r.data : new Uint8Array(r.data).buffer;
    }
    if (data) photo = { href: `data:image/jpeg;base64,${toBase64(data)}`, credit: 'Photo: the business' };
  }
  if (!photo && card.city) {
    const p = await getCityPhoto(env, card.city, 1280);
    const info = CITY_INFO[card.city]?.photo;
    if (p) photo = { href: `data:${p.type};base64,${toBase64(p.data)}`, credit: info ? `Photo: ${info.credit} · ${info.license}` : undefined };
  }

  const svg = cardSvg(card, fonts, photo);
  const png = new Resvg(svg, { font: { fontBuffers: fonts.buffers, loadSystemFonts: false, defaultFontFamily: 'Public Sans' } }).render().asPng();
  if (env.PHOTOS) await env.PHOTOS.put(key, png, { httpMetadata: { contentType: 'image/png' } });
  return new Response(png, { headers });
};
