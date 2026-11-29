/**
 * Reads a prospect's current website so their concept preview is built from their own content:
 * logo, brand colors, services with descriptions, about text, testimonials, photos and facts like "since 1976".
 * Reads the homepage plus a few internal pages (services, about, reviews, gallery). Photos are copied into R2 so the preview
 * doesn't depend on their server. Only used for a private, noindexed pitch page made for that business.
 */
import { HGS_UA } from './hgs';

export interface Service { title: string; text: string; img?: number; src?: string }
export interface SiteData {
  v: 1; fetched_at: string; source: string;
  logo: number | null;          // index into images
  images: { i: number; w: number; h: number; alt: string }[];
  colors: string[];             // brand colors, most used first
  headline: string | null; tagline: string | null;
  services: Service[]; projects?: Service[]; about: string[]; sentences?: string[]; testimonials: string[]; facts: string[]; areas: string[];
  email: string | null; hours: string | null;
  debug?: string[];
}

const decode = (s: string) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&rsquo;|&lsquo;/g, "'")
  .replace(/&ldquo;|&rdquo;/g, '"').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&hellip;/g, '…').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
const text = (html: string) => decode(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find((x) => x !== undefined) ?? null;

async function get(url: string, ms = 9000, referer?: string) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    // Images are asked for the way a browser viewing their page does (with the page as referer); many sites refuse images otherwise.
    const headers: Record<string, string> = { 'user-agent': HGS_UA, accept: 'text/html,text/css,image/*,*/*' };
    if (referer) headers.referer = referer;
    const r = await fetch(url, { headers, redirect: 'follow', signal: ctl.signal });
    return r;
  } catch { return null; } finally { clearTimeout(t); }
}

/** Strips scripts, styles, nav, header, footer and forms, leaving the page's main content. */
function contentOf(html: string) {
  return html.replace(/<(script|style|noscript|svg|nav|form|iframe)[\s\S]*?<\/\1>/gi, ' ').replace(/<(header|footer)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
}

const UI_NAME = /(arrow|chevron|button|btn[-_]|[-_/]bg[-_.]|background|hover|bullet|divider|shadow|gradient|overlay|pattern|texture|placeholder|loader|spinner)/i;
const GENERIC = /^(home|menu|contact( us)?|about( us)?|services?|our services|reach us( quickly)?|recent (projects|posts|news)|news|blog|faqs?|testimonials?|reviews?|follow us|quick links|get in touch|call (us )?(now|today)|learn more|read more|request (a )?(quote|service)|schedule.*|search|login|cart|privacy|sitemap|copyright.*|welcome.*|gallery|photos|location|hours|map|directions|areas? (we )?serve[d]?|service areas?|why choose us\??|subscribe.*|newsletter|(our )?clients|(our )?partners|careers|jobs|employment|(our |meet the )?team|staff|specials|coupons|resources|links|portfolio|(recent |our )?(work|projects)|events|press|media|affiliations|certifications|payment.*|social|connect.*|stay connected|what we do|who we are|how it works|our (story|mission|vision|values)|mission|vision|values|why us|why choose .*)$/i;

function headingsWithText(html: string, resolve: (u: string | null) => string | null = () => null) {
  const c = contentOf(html);
  const out: Service[] = [];
  const re = /<h([2-4])[^>]*>([\s\S]*?)<\/h\1>([\s\S]{0,2500}?)(?=<h[1-4][\s>]|$)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(c))) {
    let title = text(m[2]).replace(/[:.!]+$/, '');
    // ALL-CAPS headings read as shouting; title-case them. Slogans aren't services.
    if (/[A-Z]/.test(title) && title === title.toUpperCase()) title = title.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    if (/\b(no job too|call (us|now|today)|free (estimate|quote)s?|satisfaction|guarantee[d]?|we('re| are) (here|the)|best in|#1|number one|years of experience|powered by|recommendations?|trusted by|serving .* since)\b/i.test(title)) continue;
    if (title.length < 3 || title.length > 60 || GENERIC.test(title) || /\d{3}.\d{3}.\d{4}/.test(title)) continue;
    const paras = [...m[3].matchAll(/<(p|li|div)[^>]*>([\s\S]*?)<\/\1>/gi)].map((x) => text(x[2])).filter((t) => t.length >= 40 && t.length < 900);
    // The photo that goes with this heading: the first image right after it (or just before it).
    const imgTag = m[3].match(/<img\b[^>]*>/i)?.[0] ?? c.slice(Math.max(0, m.index - 700), m.index).match(/<img\b[^>]*>(?![\s\S]*<img)/i)?.[0];
    const src = imgTag ? resolve(attr(imgTag, 'data-src') ?? attr(imgTag, 'src')) ?? undefined : undefined;
    out.push({ title, text: paras[0] ?? '', src });
  }
  return out;
}

function paragraphs(html: string) {
  const c = contentOf(html);
  return [...c.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => text(m[1]))
    .filter((t) => t.length >= 90 && t.length <= 1200 && !/cookie|javascript|all rights reserved|copyright|privacy policy|©/i.test(t) && (t.match(/ [–|-] /g) ?? []).length < 4);
}

function testimonialsOf(html: string) {
  const c = contentOf(html);
  const found = [
    ...[...c.matchAll(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi)].map((m) => text(m[1])),
    ...[...c.matchAll(/<(div|p)[^>]*class=["'][^"']*(testimonial|review|quote)[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => text(m[3])),
    ...paragraphs(html).filter((t) => /^["“]/.test(t)),
  ].map((t) => t.replace(/^["“\s]+|["”\s]+$/g, '')).filter((t) => t.length >= 50 && t.length <= 420 && !/\b(said|says|stated|according to|founder|president|ceo)\b/i.test(t));
  return [...new Set(found)];
}

function colorsOf(css: string) {
  const counts = new Map<string, number>();
  for (const m of css.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    let h = m[1].toLowerCase();
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : (max - min) / max;
    if (sat < 0.35 || max < 50 || (max > 235 && min > 200)) continue; // grays, near-black, near-white
    counts.set(`#${h}`, (counts.get(`#${h}`) ?? 0) + 1);
  }
  for (const m of css.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi)) {
    const [r, g, b] = [m[1], m[2], m[3]].map(Number);
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (max === 0 || (max - min) / max < 0.35 || max < 50) continue;
    const h = `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
    counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([h]) => h);
}

/** Width and height from a PNG, JPEG, GIF or WebP header. */
export function imageSize(b: Uint8Array): { w: number; h: number; type: string } | null {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19], h: (b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23], type: 'image/png' };
  if (b[0] === 0x47 && b[1] === 0x49) return { w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8), type: 'image/gif' };
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) {
    const f = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (f === 'VP8X') return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)), type: 'image/webp' };
    if (f === 'VP8 ') return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff, type: 'image/webp' };
    if (f === 'VP8L') { const n = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return { w: (n & 0x3fff) + 1, h: ((n >> 14) & 0x3fff) + 1, type: 'image/webp' }; }
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      const len = (b[i + 2] << 8) | b[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: (b[i + 7] << 8) | b[i + 8], h: (b[i + 5] << 8) | b[i + 6], type: 'image/jpeg' };
      i += 2 + len;
    }
  }
  return null;
}

const FACTS: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/\b(?:since|established|est\.?|founded in|serving [^.]{0,40} since)\s*(19[5-9]\d|20[0-2]\d)\b/i, (m) => `Since ${m[1]}`],
  [/\b(?:over|more than)\s+(\d{2})\s+years\b/i, (m) => `${m[1]}+ years`],
  [/\blicensed(?:,)?\s*(?:&|and)\s*insured\b/i, () => 'Licensed & insured'],
  [/\bfamily[- ]owned\b/i, () => 'Family-owned'],
  [/\blocally[- ]owned\b/i, () => 'Locally owned'],
  [/\b24\s*\/\s*7\b|\b24 hours a day\b|\bopen 24 hours\b/i, () => '24/7 service'],
  [/\bfree (?:estimates?|quotes?)\b/i, () => 'Free estimates'],
  [/\baward[- ]winning\b/i, () => 'Award-winning'],
  [/\bveteran[- ]owned\b/i, () => 'Veteran-owned'],
  [/\b(?:bbb|better business bureau)\b/i, () => 'BBB accredited'],
  [/\b(?:CAC|CFC|EC|CGC|CBC|CCC|CPC|CRC|CMC|ES|ER)\s?#?\s?\d{5,8}\b/, (m) => `License ${m[0].replace(/\s+/g, ' ')}`],
];
const CITIES = ['Fort Lauderdale', 'Hollywood', 'Pembroke Pines', 'Coral Springs', 'Miramar', 'Pompano Beach', 'Davie', 'Plantation', 'Sunrise', 'Weston', 'Deerfield Beach',
  'Boca Raton', 'Miami', 'Margate', 'Coconut Creek', 'Tamarac', 'Lauderhill', 'Hallandale', 'Dania Beach', 'Parkland', 'Cooper City', 'Lighthouse Point', 'Oakland Park',
  'Wilton Manors', 'North Lauderdale', 'Lauderdale Lakes', 'Palm Beach', 'Broward', 'Miami-Dade'];

/**
 * Reads the site and copies photos into R2 under `hgs/<token>/<n>`. Returns null when the site can't be read.
 */
export async function grabSite(website: string, token: string, bucket: R2Bucket | undefined): Promise<SiteData | null> {
  const start = /^https?:\/\//i.test(website) ? website : `https://${website}`;
  let home = await get(start);
  if (!home?.ok && start.startsWith('https://')) home = await get(start.replace('https://', 'http://'));
  if (!home?.ok) return null;
  const base = home.url || start;
  const host = new URL(base).host.replace(/^www\./, '');
  const html = (await home.text()).slice(0, 2_000_000);
  const abs = (u: string | null) => { if (!u || /^(data:|javascript:|mailto:|tel:|#)/i.test(u)) return null; try { return new URL(decode(u.trim()), base).toString(); } catch { return null; } };
  const sameSite = (u: string) => { try { return new URL(u).host.replace(/^www\./, '') === host; } catch { return false; } };

  // Internal pages worth reading, best first.
  const links = [...html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)].map((m) => ({ href: abs(attr(m[0], 'href')), label: text(m[0]) })).filter((l) => l.href && sameSite(l.href!)) as { href: string; label: string }[];
  const want: [RegExp, number][] = [[/servic|what we do|residential|commercial|repair|install|menu|treatment|practice areas?/i, 3], [/about|company|our story|who we are|history/i, 1], [/testimonial|review/i, 1], [/gallery|projects|portfolio|our work/i, 1]];
  const pages: { url: string; kind: number }[] = [];
  want.forEach(([re, n], kind) => {
    for (const l of links) {
      if (pages.length >= 6 || pages.filter((p) => p.kind === kind).length >= n) break;
      const u = l.href.split('#')[0];
      if (u === base || pages.some((p) => p.url === u) || !(re.test(l.label) || re.test(new URL(u).pathname))) continue;
      pages.push({ url: u, kind });
    }
  });
  const sub = await Promise.all(pages.map(async (p) => { const r = await get(p.url, 7000); return r?.ok && (r.headers.get('content-type') ?? '').includes('html') ? { ...p, html: (await r.text()).slice(0, 1_000_000) } : null; }));
  const all = [{ url: base, kind: -1, html }, ...sub.filter(Boolean) as { url: string; kind: number; html: string }[]];

  // Colors: theme-color, inline styles, and the first two same-site stylesheets.
  const sheets = [...html.matchAll(/<link\b[^>]*rel=["']?stylesheet[^>]*>/gi)].map((m) => abs(attr(m[0], 'href'))).filter((u): u is string => !!u && sameSite(u) && !/font|icon|bootstrap|jquery|wp-includes/i.test(u)).slice(0, 2);
  const cssText = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n') + [...html.matchAll(/style=["']([^"']+)["']/gi)].map((m) => m[1]).join(';');
  const sheetText = (await Promise.all(sheets.map(async (u) => { const r = await get(u, 6000); return r?.ok ? (await r.text()).slice(0, 400_000) : ''; }))).join('\n');
  const theme = html.match(/<meta[^>]+name=["']theme-color["'][^>]*content=["'](#[0-9a-f]{3,6})/i)?.[1];
  const colors = [...new Set([...(theme ? [theme.toLowerCase()] : []), ...colorsOf(cssText + '\n' + sheetText)])].slice(0, 4);

  // Text
  const meta = (name: string) => decode(html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']*)`, 'i'))?.[1] ?? '').trim() || null;
  const h1 = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => text(m[1])).find((t) => t.length >= 6 && t.length <= 90) ?? null;
  const firstHeading = headingsWithText(html)[0]?.title ?? null;
  const tagline = meta('description') ?? meta('og:description');
  const serviceSrc = [...all.filter((p) => p.kind === 0), all[0]];
  const svcSeen = new Set<string>();
  const norm = (t: string) => t.replace(/^(our|the)\s+/i, '').replace(/\b\w/, (c) => c.toUpperCase());
  const heads = [...serviceSrc, ...all.filter((p) => p.kind === 3)].flatMap((p) => headingsWithText(p.html, abs).map((x) => ({ ...x, title: norm(x.title), kind: p.kind })))
    .filter((s) => { const k = s.title.toLowerCase().replace(/s$/, ''); if (svcSeen.has(k)) return false; svcSeen.add(k); return true; });
  // Named jobs ("Bank of America Las Olas – 19th Floor Remodel") are projects, not services.
  const isProject = (h: { title: string; kind: number }) => h.kind === 3 || /\s[–—-]\s|\bproject\b/i.test(h.title);
  const projects: Service[] = heads.filter(isProject).slice(0, 6).map(({ title, text: t, src }) => ({ title, text: t, src }));
  let services: Service[] = heads.filter((h) => !isProject(h)).map(({ title, text: t, src }) => ({ title, text: t, src }));
  services = [...services.filter((s) => s.text), ...services.filter((s) => !s.text)].slice(0, 6);
  // When pages have no headings, use the services menu links.
  if (services.length < 3) {
    const menu = links.filter((l) => /servic|repair|install|residential|commercial|maintenance|cleaning|treatment/i.test(l.label) && l.label.length >= 4 && l.label.length <= 40 && !GENERIC.test(l.label));
    for (const l of menu) { const t = l.label.replace(/\b\w/g, (c) => c.toUpperCase()); if (!svcSeen.has(t.toLowerCase()) && services.length < 6) { svcSeen.add(t.toLowerCase()); services.push({ title: t, text: '' }); } }
  }
  const aboutSrc = [...all.filter((p) => p.kind === 1), all[0]];
  const about = [...new Set(aboutSrc.flatMap((p) => paragraphs(p.html)))].slice(0, 3);
  const testimonials = [...new Set(all.flatMap((p) => testimonialsOf(p.html)))].slice(0, 3);
  const bodyText = all.map((p) => text(contentOf(p.html))).join(' ');
  // Their own sentences, used to describe services in their words.
  const sentences = [...new Set(all.flatMap((p) => paragraphs(p.html).concat([...contentOf(p.html).matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => text(m[1]))))
    .flatMap((t) => t.split(/(?<=[.!?])\s+(?=[A-Z])/)).map((t) => t.trim())
    .filter((t) => t.length >= 40 && t.length <= 240 && /[a-z]/.test(t) && !/\d{3}[-. )]+\d{3}[-. ]\d{4}|@|copyright|©|cookie|click here/i.test(t) && (t.match(/ [–|-] /g) ?? []).length < 3))].slice(0, 300);
  const facts = [...new Set(FACTS.map(([re, f]) => { const m = bodyText.match(re); return m ? f(m) : null; }).filter((x): x is string => !!x))].slice(0, 5);
  const areas = CITIES.filter((c) => new RegExp(`\\b${c}\\b`, 'i').test(bodyText)).slice(0, 12);
  const email = (bodyText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? null);
  const hoursM = bodyText.match(/((?:mon|monday)[^.]{0,120}?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm))[^.]{0,80}?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)))/i);

  // Images: logo first, then the biggest real photos (img tags, og:image and CSS backgrounds).
  type Cand = { url: string; alt: string; logo: boolean };
  const cands: Cand[] = [];
  const addC = (u: string | null, alt: string, logo = false) => { if (u && !cands.some((c) => c.url === u) && !/\.svg(\?|$)|sprite|spacer|pixel|blank\.|facebook|twitter|instagram|linkedin|yelp|google|bbb|paypal|visa|mastercard|icon/i.test(u)) cands.push({ url: u, alt, logo }); };
  for (const p of all) {
    for (const m of p.html.matchAll(/<img\b[^>]*>/gi)) {
      const t = m[0];
      const src = abs(attr(t, 'data-src') ?? attr(t, 'data-lazy-src') ?? attr(t, 'src') ?? (attr(t, 'srcset') ?? '').split(/[\s,]+/)[0]);
      const alt = decode(attr(t, 'alt') ?? '');
      const isLogo = /logo/i.test(`${attr(t, 'class') ?? ''} ${attr(t, 'id') ?? ''} ${src ?? ''} ${alt}`);
      addC(src, alt, isLogo);
    }
    for (const m of p.html.matchAll(/background(?:-image)?\s*:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)) addC(abs(m[1]), '');
  }
  for (const m of (cssText + sheetText).matchAll(/background(?:-image)?\s*:[^;]*url\(\s*['"]?([^'")]+\.(?:jpe?g|png|webp))['"]?\s*\)/gi)) {
    try { addC(new URL(m[1], sheets[0] ?? base).toString(), ''); } catch { /* bad url */ }
  }
  addC(abs(meta('og:image')), '');
  const logos = cands.filter((c) => c.logo).slice(0, 1);
  // Photos that belong to a service or project first, so each card gets its own picture.
  const wanted = new Set([...services, ...projects].map((x) => x.src).filter(Boolean) as string[]);
  for (const u of wanted) if (!cands.some((c) => c.url === u)) addC(u, '');
  const photos = [...cands.filter((c) => !c.logo && wanted.has(c.url)), ...cands.filter((c) => !c.logo && !wanted.has(c.url))].slice(0, 20);
  const byUrl = new Map<string, number>();
  const images: SiteData['images'] = [];
  const debug: string[] = [`pages ${all.length}`, `candidates ${cands.length} (logos ${logos.length})`];
  let logo: number | null = null;
  let n = 0;
  for (const c of [...logos, ...photos]) {
    if (images.length >= 14) break;
    const r = await get(c.url, 7000, base);
    if (!r?.ok) { debug.push(`fail ${r?.status ?? 'net'} ${c.url.slice(-60)}`); continue; }
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > 4_000_000) continue;
    const size = imageSize(buf);
    if (!size) { debug.push(`unknown ${c.url.slice(-60)}`); continue; }
    // Flat graphics (arrows, buttons, backgrounds) compress far smaller than photos.
    const flat = size.type !== 'image/jpeg' && buf.length / (size.w * size.h) < 0.3;
    if (!c.logo && (flat || UI_NAME.test(c.url))) { debug.push(`graphic ${c.url.slice(-50)}`); continue; }
    if (!c.logo && (size.w < 200 || size.h < 120 || size.w / size.h > 5 || size.h / size.w > 2.5)) { debug.push(`small ${size.w}x${size.h} ${c.url.slice(-50)}`); continue; } // icons, badges, thin banners
    const i = n++;
    if (bucket) await bucket.put(`hgs/${token}/${i}`, buf, { httpMetadata: { contentType: size.type } });
    images.push({ i, w: size.w, h: size.h, alt: c.alt.slice(0, 120) });
    if (c.logo && logo === null) logo = i;
    byUrl.set(c.url, i);
  }
  for (const x of [...services, ...projects]) { if (x.src && byUrl.has(x.src)) x.img = byUrl.get(x.src); delete x.src; }
  // Biggest photos first (logo stays where it is).
  const ordered = [...images.filter((x) => x.i === logo), ...images.filter((x) => x.i !== logo).sort((a, b) => b.w * b.h - a.w * a.h)];

  return {
    v: 1, fetched_at: new Date().toISOString(), source: base, logo, images: ordered, colors,
    headline: h1 ?? firstHeading, tagline: tagline && tagline.length >= 30 ? tagline.slice(0, 300) : null,
    services, projects, about, sentences, testimonials, facts, areas, email, hours: hoursM ? hoursM[1].slice(0, 200) : null, debug: debug.slice(0, 30),
  };
}
