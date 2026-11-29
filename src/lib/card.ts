/**
 * Picture for each Facebook/Instagram post: 1080×1350 (Instagram's tall size, so the profile grid doesn't crop it).
 * The top is a photo (the city's credited Wikimedia photo or the owner's own), the bottom is the story in big type.
 * Built as SVG here and turned into a PNG by resvg. Text is wrapped using the fonts' real letter widths.
 */
export interface Card { badge: string; tone: 'alert' | 'ok' | 'warn' | 'spot' | 'brand'; headline: string; sub?: string; detail?: string; city?: string; photoKey?: string }

export const W = 1080, H = 1350;
const PHOTO_H = 640;
const PAD = 72;
const C = { night: '#0F2A33', onNight: '#E6EEEE', muted: '#A9BEC2', spot: '#FFC72C', brand: '#0D5563', alert: '#C63D2F', ok: '#1E8A55', warn: '#D98E04' };

/** Advance widths (in em) read from a TrueType font's cmap and hmtx tables. */
export function fontMetrics(buf: ArrayBuffer) {
  const v = new DataView(buf);
  const tables: Record<string, number> = {};
  const n = v.getUint16(4);
  for (let i = 0; i < n; i++) { const o = 12 + i * 16; tables[String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3))] = v.getUint32(o + 8); }
  const upm = v.getUint16(tables.head + 18);
  const numH = v.getUint16(tables.hhea + 34);
  const hmtx = tables.hmtx;
  const adv = (g: number) => v.getUint16(hmtx + 4 * Math.min(g, numH - 1));
  // cmap format 4 (BMP)
  const cmap = tables.cmap; let sub = 0;
  for (let i = 0; i < v.getUint16(cmap + 2); i++) {
    const r = cmap + 4 + i * 8; const pid = v.getUint16(r), eid = v.getUint16(r + 2), off = v.getUint32(r + 4);
    if (pid === 3 && eid === 1 && v.getUint16(cmap + off) === 4) sub = cmap + off;
  }
  const segX2 = v.getUint16(sub + 6);
  const ends = sub + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
  const glyph = (code: number) => {
    for (let s = 0; s < segX2; s += 2) {
      if (code > v.getUint16(ends + s)) continue;
      const start = v.getUint16(starts + s); if (code < start) return 0;
      const delta = v.getInt16(deltas + s), ro = v.getUint16(ranges + s);
      if (!ro) return (code + delta) & 0xffff;
      const g = v.getUint16(ranges + s + ro + 2 * (code - start));
      return g ? (g + delta) & 0xffff : 0;
    }
    return 0;
  };
  const cache = new Map<number, number>();
  return (text: string, size: number) => {
    let w = 0;
    for (const ch of text) { const c = ch.codePointAt(0)!; let a = cache.get(c); if (a === undefined) { a = adv(glyph(c)) / upm; cache.set(c, a); } w += a; }
    return w * size;
  };
}
type Measure = (text: string, size: number) => number;

function wrap(text: string, size: number, max: number, measure: Measure) {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = []; let line = '';
  for (const word of words) {
    const t = line ? `${line} ${word}` : word;
    if (measure(t, size) <= max || !line) line = t; else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}
function clip(lines: string[], n: number, size: number, max: number, measure: Measure) {
  if (lines.length <= n) return lines;
  const out = lines.slice(0, n);
  let last = out[n - 1];
  while (last && measure(last + '…', size) > max) last = last.replace(/\s*\S+$/, '');
  out[n - 1] = last + '…';
  return out;
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function cardSvg(card: Card, fonts: { display: Measure; body: Measure }, photo?: { href: string; credit?: string }) {
  const maxW = W - PAD * 2;
  // Headline: as big as fits in four lines.
  let hs = 84, hl: string[] = [];
  for (const s of [84, 76, 68, 60, 54]) { hs = s; hl = wrap(card.headline, s, maxW, fonts.display); if (hl.length <= 4) break; }
  hl = clip(hl, 4, hs, maxW, fonts.display);
  const lh = Math.round(hs * 1.08);
  const sl = card.sub ? clip(wrap(card.sub, 38, maxW, fonts.body), 2, 38, maxW, fonts.body) : [];
  const top = PHOTO_H + 64, bottom = H - 160;
  const headH = hs * 0.8 + (hl.length - 1) * lh;
  const subH = sl.length ? 70 + (sl.length - 1) * 48 : 0;
  const detailRoom = Math.max(0, Math.floor((bottom - top - headH - subH - 60) / 44));
  const dl = card.detail && detailRoom > 0 ? clip(wrap(card.detail, 32, maxW, fonts.body), Math.min(detailRoom, 4), 32, maxW, fonts.body) : [];
  const detH = dl.length ? 64 + (dl.length - 1) * 44 : 0;
  // Center the story between the photo and the footer.
  let y = top + Math.max(0, (bottom - top - (headH + subH + detH)) / 2) + hs * 0.8;
  const parts: string[] = [];
  parts.push(`<rect width="${W}" height="${H}" fill="${C.night}"/>`);
  if (photo) {
    parts.push(`<image href="${photo.href}" x="0" y="0" width="${W}" height="${PHOTO_H}" preserveAspectRatio="xMidYMid slice"/>`);
    parts.push(`<rect x="0" y="${PHOTO_H - 260}" width="${W}" height="262" fill="url(#fade)"/>`);
    if (photo.credit) parts.push(`<text x="${W - 24}" y="${PHOTO_H - 18}" text-anchor="end" font-family="Public Sans" font-size="20" fill="#E6EEEE" fill-opacity="0.75">${esc(photo.credit)}</text>`);
  } else {
    parts.push(`<rect width="${W}" height="${PHOTO_H}" fill="${C.brand}"/>`);
    parts.push(`<g transform="translate(${W / 2 - 150} ${PHOTO_H / 2 - 170}) scale(4.7)"><path d="M10 54 L40 15 L51 26 Z" fill="${C.spot}"/><circle cx="46" cy="20" r="8" fill="${C.spot}"/><circle cx="46" cy="20" r="3.2" fill="${C.brand}"/></g>`);
  }
  // Badge
  const bs = 30, bw = fonts.display(card.badge, bs) + bs * 0.12 * card.badge.length + 56;
  const bg = { alert: C.alert, ok: C.ok, warn: C.warn, spot: C.spot, brand: C.brand }[card.tone];
  const fg = card.tone === 'spot' ? C.night : '#FFFFFF';
  parts.push(`<rect x="${PAD}" y="${PAD}" width="${Math.round(bw)}" height="64" rx="32" fill="${bg}"/>`);
  parts.push(`<text x="${PAD + 28}" y="${PAD + 43}" font-family="Archivo" font-weight="800" font-size="${bs}" letter-spacing="${(bs * 0.12).toFixed(1)}" fill="${fg}">${esc(card.badge)}</text>`);
  // Story
  parts.push(`<text font-family="Archivo" font-weight="800" font-size="${hs}" fill="#FFFFFF">${hl.map((l, i) => `<tspan x="${PAD}" y="${Math.round(y + i * lh)}">${esc(l)}</tspan>`).join('')}</text>`);
  y += (hl.length - 1) * lh;
  if (sl.length) {
    y += 70;
    parts.push(`<text font-family="Public Sans" font-weight="600" font-size="38" fill="${C.spot}">${sl.map((l, i) => `<tspan x="${PAD}" y="${Math.round(y + i * 48)}">${esc(l)}</tspan>`).join('')}</text>`);
    y += (sl.length - 1) * 48;
  }
  if (dl.length) {
    y += 64;
    parts.push(`<text font-family="Public Sans" font-weight="400" font-size="32" fill="${C.muted}">${dl.map((l, i) => `<tspan x="${PAD}" y="${Math.round(y + i * 44)}">${esc(l)}</tspan>`).join('')}</text>`);
  }
  // Footer
  const fy = H - 112;
  parts.push(`<line x1="${PAD}" y1="${fy - 26}" x2="${W - PAD}" y2="${fy - 26}" stroke="#26464F" stroke-width="2"/>`);
  parts.push(`<g transform="translate(${PAD} ${fy}) scale(0.875)"><rect width="64" height="64" rx="14" fill="${C.brand}"/><path d="M10 54 L40 15 L51 26 Z" fill="${C.spot}"/><circle cx="46" cy="20" r="8" fill="${C.spot}"/><circle cx="46" cy="20" r="3.2" fill="${C.brand}"/></g>`);
  parts.push(`<text x="${PAD + 74}" y="${fy + 40}" font-family="Archivo" font-weight="800" font-size="34" fill="#FFFFFF">Broward Spotlight</text>`);
  parts.push(`<text x="${W - PAD}" y="${fy + 39}" text-anchor="end" font-family="Public Sans" font-weight="600" font-size="28" fill="${C.spot}">browardspotlight.com</text>`);
  parts.push(`<rect x="0" y="${H - 10}" width="${W}" height="10" fill="${C.spot}"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.night}" stop-opacity="0"/><stop offset="1" stop-color="${C.night}" stop-opacity="1"/></linearGradient></defs>${parts.join('')}</svg>`;
}

export function toBase64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf); let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
