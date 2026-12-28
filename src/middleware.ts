import { defineMiddleware } from 'astro:middleware';

function unauthorized() {
  return new Response('Admin sign-in required', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Broward Spotlight admin", charset="UTF-8"' } });
}

const MAIN_HOST = 'browardspotlight.com';
// Addresses from the earlier GoHighLevel site, sent to their new homes.
const LEGACY: Record<string, string> = {
  '/home': '/', '/contact-us': '/about#contact', '/spotlights': '/stories', '/featured-businesses': '/categories', '/get-featured': '/advertise',
  '/spotlights/category/automotive': '/category/auto', '/spotlights/category/home-services': '/category/home-services',
  '/spotlights/category/health-wellness': '/category/health', '/spotlights/category/beauty': '/category/beauty',
  '/spotlights/category/food-drink': '/category/restaurants', '/spotlights/category/professional-services': '/category/professional',
};

// Columns added after launch that page queries rely on: make sure they exist once per worker start (a no-op after the first time).
let columnsReady = false;

export const onRequest = defineMiddleware(async (ctx, next) => {
  const p = ctx.url.pathname;
  if (!columnsReady) {
    columnsReady = true;
    await ctx.locals.runtime?.env?.DB?.prepare(`ALTER TABLE businesses ADD COLUMN state_licenses TEXT`).run().catch(() => {});
    await ctx.locals.runtime?.env?.DB?.prepare(`ALTER TABLE businesses ADD COLUMN alcohol_license TEXT`).run().catch(() => {});
    // One time only (Dec 17, 2026), asked for by the verified owner of CJ Exclusive Cleaning Services and confirmed against
    // Florida's Sunbiz record (CJ CLEANING JOHANA LLC, document L26000045074, active): her listing's Sunbiz link opens her own
    // record, and Google stays off for it until she asks for a new match, because a name search lands on a different company.
    // Owners can now do both themselves in their editor, so this never needs repeating by hand.
    const db = ctx.locals.runtime?.env?.DB;
    try {
      if (db && !(await db.prepare(`SELECT 1 FROM import_state WHERE key = 'fix_cj_exclusive_links'`).first())) {
        await db.prepare(`ALTER TABLE businesses ADD COLUMN sunbiz_url TEXT`).run().catch(() => {});
        await db.prepare(`ALTER TABLE businesses ADD COLUMN google_place_id TEXT`).run().catch(() => {});
        await db.prepare(`ALTER TABLE businesses ADD COLUMN google_off INTEGER NOT NULL DEFAULT 0`).run().catch(() => {});
        await db.prepare(`UPDATE businesses SET sunbiz_url = ?, google_place_id = NULL, google_off = 2, updated_at = datetime('now') WHERE slug = 'cj-exclusive-cleaning-services-plantation' AND claimed = 1`)
          .bind('https://search.sunbiz.org/Inquiry/CorporationSearch/SearchResultDetail?inquirytype=EntityName&directionType=Initial&searchNameOrder=CJCLEANINGJOHANA+L260000450740&aggregateId=flal-l26000045074-76d76ef5-bef4-4379-b3bf-a22f076761da&searchTerm=CJ+Cleaning+Johana+LLC&listNameOrder=CJCLEANINGJOHANA+L260000450740').run();
        await db.prepare(`INSERT INTO import_state (key, value) VALUES ('fix_cj_exclusive_links', datetime('now')) ON CONFLICT(key) DO NOTHING`).run();
      }
    } catch { /* tried again on the next worker start */ }
  }
  // A page that a browser or Google saved before the latest update still asks for the previous stylesheet by its old
  // name. That file is gone (a request for a file that exists never reaches this code), so answer with the current
  // stylesheet instead of nothing. Without this the saved page shows with no styling: a giant logo and bare links.
  const oldCss = p.match(/^\/_astro\/([^/]+?)\.[A-Za-z0-9_-]{8}\.css$/);
  if (oldCss) {
    const assets = (ctx.locals.runtime?.env as unknown as { ASSETS?: { fetch: (u: URL | string) => Promise<Response> } } | undefined)?.ASSETS;
    for (const name of [oldCss[1], '_main']) {
      const r = assets ? await assets.fetch(new URL(`/css-current/${name}.css`, ctx.url)).catch(() => null) : null;
      if (r?.ok) return new Response(r.body, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=300' } });
    }
  }
  const host = ctx.url.hostname;
  // The public address is whatever SITE_URL says. Our other hostnames forward to it.
  const canonicalHost = (() => { try { return new URL(ctx.locals.runtime?.env?.SITE_URL ?? '').hostname; } catch { return ''; } })();
  const ours = host === MAIN_HOST || host === `www.${MAIN_HOST}` || host === `directory.${MAIN_HOST}`;
  // Plain http visits go to https, so Google keeps one copy of each page (it had been indexing http copies).
  const plainHttp = ctx.url.protocol === 'http:' && ctx.request.headers.get('x-forwarded-proto') !== 'https';
  if (ours && (plainHttp || (canonicalHost && host !== canonicalHost))) {
    return Response.redirect(`https://${canonicalHost || host}${p}${ctx.url.search}`, 301);
  }
  const legacy = LEGACY[p.replace(/\/$/, '') || '/'];
  if (legacy && p !== '/') return Response.redirect(new URL(legacy, ctx.url).toString(), 301);
  // Any other old GoHighLevel blog address (author pages, old posts) goes to Stories instead of a 404.
  if (p.startsWith('/spotlights/') || p === '/post/new-blog-post') return Response.redirect(new URL('/stories', ctx.url).toString(), 301);
  // "broward" was once used as a city in news links; countywide news lives at /news.
  if (p === '/city/broward' || p.startsWith('/city/broward/')) return Response.redirect(new URL('/news', ctx.url).toString(), 301);
  if (p.startsWith('/admin') || p.startsWith('/api/admin')) {
    const pw = ctx.locals.runtime?.env?.ADMIN_PASSWORD;
    if (!pw) return new Response('Set the ADMIN_PASSWORD secret to use the admin.', { status: 503 });
    const h = ctx.request.headers.get('authorization') ?? '';
    const [scheme, enc] = h.split(' ');
    if (scheme !== 'Basic' || !enc) return unauthorized();
    let user = '', pass = '';
    try { [user, pass] = atob(enc).split(/:(.*)/s); } catch { return unauthorized(); }
    if (user !== 'admin' || pass !== pw) return unauthorized();
    const res = await next();
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex');
    return res;
  }
  const res = await next();
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Browsers remember to use https for this address (this host only, not subdomains).
  if (ours && ctx.url.protocol === 'https:') res.headers.set('Strict-Transport-Security', 'max-age=15552000');
  return res;
});
