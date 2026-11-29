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

export const onRequest = defineMiddleware(async (ctx, next) => {
  const p = ctx.url.pathname;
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
