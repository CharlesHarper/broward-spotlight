/**
 * Harper Growth Systems prospecting, built on Broward Spotlight's listings.
 * Each night a few listing websites are checked for problems a better site would fix. Charles picks prospects in admin,
 * each pick gets a personal concept preview page, and HighLevel (HGS account) sends the email and the follow-ups.
 */

export const HGS_UA = 'HarperGrowthSiteCheck/1.0 (+https://tryharpergrowth.com)';

export async function ensureHgs(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS hgs_prospects (
      business_id INTEGER PRIMARY KEY, checked_at TEXT, site_status TEXT, final_url TEXT, score INTEGER NOT NULL DEFAULT 0, issues TEXT,
      email TEXT, builder TEXT, picked_at TEXT, sent_at TEXT, token TEXT UNIQUE, first_name TEXT, views INTEGER NOT NULL DEFAULT 0,
      viewed_at TEXT, outcome TEXT, skip INTEGER NOT NULL DEFAULT 0)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_hgs_score ON hgs_prospects(skip, sent_at, score DESC)`),
  ]);
  // Added later: what was read from their website for the preview (JSON, see sitegrab.ts). Fails harmlessly once it exists.
  await db.prepare(`ALTER TABLE hgs_prospects ADD COLUMN site_data TEXT`).run().catch(() => {});
  // Added later: when the site was last searched for a contact email (see hgsFindEmails).
  await db.prepare(`ALTER TABLE hgs_prospects ADD COLUMN email_checked_at TEXT`).run().catch(() => {});
  // What kind of contact form the site has, for prospects with no email (see contactFormKind).
  await db.prepare(`ALTER TABLE hgs_prospects ADD COLUMN contact_form TEXT`).run().catch(() => {});
}

/** Problems we look for, the weight each adds, and how it reads in plain words to an owner. */
export const ISSUES: Record<string, { weight: number; label: string; pitch: string }> = {
  dead: { weight: 50, label: 'Site down or parked', pitch: 'your website isn\'t loading right now, so anyone who clicks it from Google hits a dead end' },
  parked: { weight: 0, label: 'Shows a placeholder page', pitch: 'your web address shows a placeholder page instead of your business, so anyone who clicks it from Google hits a dead end' },
  none: { weight: 40, label: 'No website', pitch: 'people searching for you can find your phone number but not a website to check you out' },
  no_mobile: { weight: 30, label: 'Not built for phones', pitch: 'your site isn\'t set up for phones, so it shows up tiny and hard to tap on mobile' },
  no_call: { weight: 15, label: 'No tap-to-call', pitch: 'there\'s no tap-to-call button, so people on their phone have to copy your number by hand' },
  no_quote: { weight: 15, label: 'No quote or booking button', pitch: 'there\'s no clear "get a quote" or "book now" button, so visitors have to hunt for how to reach you' },
  no_form: { weight: 10, label: 'No contact form', pitch: 'there\'s no form, so after hours the only option is to call and hope someone picks up' },
  old_copyright: { weight: 10, label: 'Looks out of date', pitch: 'the copyright at the bottom is a few years old, which makes the site look unattended' },
  no_https: { weight: 10, label: 'No secure (https) connection', pitch: 'the site isn\'t secure (no https), so some browsers warn people before they open it' },
};

export function topPitch(issues: string[]) {
  if (issues.includes('parked')) return ISSUES.parked.pitch;
  const best = [...issues].sort((a, b) => (ISSUES[b]?.weight ?? 0) - (ISSUES[a]?.weight ?? 0))[0];
  return best ? ISSUES[best]?.pitch ?? '' : '';
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BAD_EMAIL = /(example\.|sentry|wixpress|godaddy|domain\.com|email\.com|yourdomain|\.png|\.jpg|\.gif|\.webp|@2x|noreply|no-reply|u003e)/i;
/** Placeholder or role inboxes nobody reads, and big companies that aren't website prospects. */
const JUNK_INBOX = /^(name\d*|email|user|your|yourname|test|copyright|privacy|legal|abuse|webmaster|postmaster|hostmaster|dmca)@/i;
const BIG_DOMAINS = /@(autonation|lithia|penskeautomotive|groupauto|publix|walgreens|cvs|walmart|homedepot|lowes|marriott|hilton)\./i;
export const BIG_NAMES = /\b(Mercedes-Benz|AutoNation|Toyota|Honda|Ford|Chevrolet|Nissan|Hyundai|Kia|BMW|Lexus|Audi|Volkswagen|Subaru|Jeep|Publix|Walgreens|CVS|Walmart|Target|Home Depot|Lowe's|Marriott|Hilton|Hyatt|Wyndham|Holiday Inn|Best Western|Starbucks|McDonald's|Burger King|Wendy's|Subway|Dunkin|Chick-fil-A|Taco Bell|Domino's|Pizza Hut|Papa John's|7-Eleven|Wawa|RaceTrac|Shell|Chevron|Exxon|Mobil|Sunoco|Speedway|Circle K|Dollar General|Dollar Tree|Family Dollar|Winn-Dixie|Aldi|Costco|BJ's|Sam's Club|Bank of America|Chase|Wells Fargo|TD Bank|Truist|Citibank|PNC|AutoZone|O'Reilly|Advance Auto|Pep Boys|Jiffy Lube|Valvoline|Firestone|Goodyear|Midas|Meineke|Planet Fitness|LA Fitness|Orangetheory|Great Clips|Supercuts|Sport Clips|UPS Store|FedEx|H&R Block|Jackson Hewitt|State Farm|Allstate|GEICO|Progressive|Keller Williams|Coldwell Banker|RE\/MAX|Century 21|Sherwin-Williams|Verizon|T-Mobile|AT&T|Metro by T-Mobile|Cricket|Boost Mobile|GameStop|Petco|PetSmart|Banfield|Ulta|Sally Beauty)\b|\bAttn\b|#\s?\d{2,}/i;

/** Scripts and stylesheets leave strings like "swiper@11.css" in a page. Those are file names, not inboxes. */
const FILE_NAME = /\.(css|scss|less|js|mjs|cjs|ts|jsx|tsx|json|map|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|eot|otf|html?|php|aspx?|xml|txt|pdf|mp4|webm|mp3|zip|min)$/i;
/** Sample addresses that ship inside website templates ("123@abc.com", "you@yourcompany.com", "john.doe@..."). */
const SAMPLE_DOMAIN = /@(abc|xyz|business|biz|test|testing|sample|demo|mysite|my-site|mywebsite|yoursite|your-site|yourwebsite|yourcompany|yourbusiness|yourname|mydomain|mycompany|company|companyname|businessname|website|site|domain|address|emailaddress|youremail|foo|bar|foobar|none|placeholder|changeme)\.(com|net|org|co|io|tld)$/i;
const SAMPLE_INBOX = /^(\d+|x{2,}|john\.?doe|jane\.?doe|someone|somebody|username|firstname|first\.last|sample|demo|example|youremail|your\.email|myemail|emailaddress|null|undefined|nobody|donotreply|do-not-reply|mailer-daemon|bounces?|unsubscribe)@/i;
/**
 * Addresses that belong to the company that built or hosts the site, takes its orders or bookings, or lists it,
 * and not to the business itself. Writing to them reaches a stranger's help desk.
 */
const VENDOR_DOMAIN = /@([a-z0-9-]+\.)*(webador|ehungry|wix|wixsite|squarespace|weebly|shopify|myshopify|wordpress|wpengine|webflow|duda|dudaone|site123|jimdo|strikingly|secureserver|bluehost|hostgator|hostinger|namecheap|ionos|1and1|siteground|dreamhost|networksolutions|web|vistaprint|hibu|yext|thryv|yellowpages|scorpion|townsquareinteractive|toasttab|clover|squareup|square|chownow|grubhub|doordash|ubereats|uber|slicelife|menufy|bentobox|getbento|popmenu|olo|opentable|resy|yelp|tripadvisor|vagaro|mindbodyonline|booksy|styleseat|fresha|glossgenius|zocdoc|calendly|acuityscheduling|jotform|typeform|zendesk|freshdesk|intercom|hubspot|mailchimp|constantcontact|google|facebook|instagram|twitter|linkedin|tiktok|apple|microsoft|adobe|cloudflare|github|jquery|w3|schema|gravatar|fontawesome|leadconnectorhq|gohighlevel|msgsndr|zillow|realtor|carfax|cargurus|autotrader|dealerinspire|dealeron|dealersocket|homeadvisor|angi|thumbtack|houzz|nextdoor|bbb)\.(com|net|org|co|io|app)$/i;

const decodeEntities = (s: string) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&amp;/g, '&');
/** A usable outreach email, or null: entity-decoded, lowercased, junk and big-company inboxes dropped. */
export function cleanEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const e = decodeEntities(raw).toLowerCase().trim();
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e) || BAD_EMAIL.test(e) || JUNK_INBOX.test(e) || BIG_DOMAINS.test(e)) return null;
  if (FILE_NAME.test(e) || SAMPLE_DOMAIN.test(e) || SAMPLE_INBOX.test(e) || VENDOR_DOMAIN.test(e)) return null;
  return e;
}

const GENERIC_WORDS = new Set(['services', 'service', 'group', 'company', 'florida', 'broward', 'south', 'north', 'east', 'west', 'american', 'america', 'national', 'international', 'global', 'solutions', 'systems', 'associates', 'consulting', 'enterprises', 'properties', 'management', 'construction', 'cleaning', 'insurance', 'marine', 'design', 'designs', 'studio', 'center', 'shop', 'store', 'home', 'homes', 'care', 'auto', 'medical', 'dental', 'legal', 'realty', 'beach', 'city', 'info', 'contact', 'sales', 'support', 'office', 'admin', 'hello', 'mail', 'team']);
/**
 * Does this address plausibly belong to this business? Yes when it is a personal mailbox (Gmail and the like), sits at the
 * business's own website address, or its domain shares a distinctive word with the business name or website. An address at
 * some other company's domain usually belongs to whoever built the site, and a cold email there lands on a stranger.
 */
export function emailFits(email: string, website: string | null | undefined, name: string): boolean {
  if (FREE_MAIL.test(email)) return true;
  const domain = email.split('@')[1] ?? '';
  const root = (h: string) => h.replace(/^www\./, '').split('.').slice(-2).join('.');
  let host = '';
  try { host = website ? new URL(/^https?:/i.test(website) ? website : `https://${website}`).hostname.toLowerCase() : ''; } catch { /* no usable website */ }
  if (host && root(host) === root(domain)) return true;
  const label = (domain.split('.').slice(-2)[0] ?? '').replace(/[^a-z0-9]/g, '');
  if (label.length < 3) return false;
  const squeeze = (v: string) => v.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
  const words = name.toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC_WORDS.has(w));
  if (words.some((w) => label.includes(w))) return true;
  // The whole domain name sits inside the business name ("hitmusic" in "The Hit Music Studio"), or the other way round.
  const whole = squeeze(name);
  if (label.length >= 5 && (whole.includes(label) || label.includes(whole))) return true;
  // A shortened form of the name: "archall" for Architectural Alliance, "cbdhcc" for CBD Healthcare Company.
  const short = label.replace(/(corp|inc|llc|co|fl|usa|group|hq|online|official)$/, '');
  const inOrder = (a: string, b: string) => { let i = 0; for (const ch of b) if (ch === a[i]) i++; return i === a.length; };
  if (short.length >= 4 && whole[0] === short[0] && inOrder(short, whole)) return true;
  // Initials: "spg" for Seaside Properties Group.
  const initials = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !['the', 'of', 'and', 'llc', 'inc'].includes(w)).map((w) => w[0]).join('');
  if (initials.length >= 3 && (label === initials || label.startsWith(initials))) return true;
  const hostLabel = host ? (host.replace(/^www\./, '').split('.').slice(-2)[0] ?? '').replace(/[^a-z0-9]/g, '') : '';
  return hostLabel.length >= 5 && (label.includes(hostLabel) || hostLabel.includes(label));
}

/** Days nobody wants a sales email: Christmas Eve, Christmas Day, New Year's Day, July 4 and Thanksgiving (Eastern date). */
export function quietDay(now = new Date()): boolean {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'numeric', day: 'numeric', weekday: 'short' }).formatToParts(now);
  const m = Number(p.find((x) => x.type === 'month')?.value), d = Number(p.find((x) => x.type === 'day')?.value), wd = p.find((x) => x.type === 'weekday')?.value;
  if ((m === 12 && (d === 24 || d === 25)) || (m === 1 && d === 1) || (m === 7 && d === 4)) return true;
  return m === 11 && wd === 'Thu' && d >= 22 && d <= 28;
}

export const FREE_MAIL = /@(gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|aol|icloud|me|comcast|att|bellsouth|verizon|protonmail|proton)\.(com|net|me)$/;
/**
 * Does this address's domain accept mail? Asks public DNS for its mail (MX) records, so dead domains don't bounce.
 * 'none' = the domain doesn't exist or publishes no mail server; 'unknown' = the lookup itself failed (don't send, don't write it off).
 */
export async function mailServer(email: string): Promise<'ok' | 'none' | 'unknown'> {
  if (FREE_MAIL.test(email)) return 'ok';
  const domain = email.split('@')[1];
  const ask = async (type: string) => {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${type}`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`dns ${r.status}`);
    return (await r.json()) as { Status: number; Answer?: { type: number; data: string }[] };
  };
  try {
    const mx = await ask('MX');
    if (mx.Status === 3) return 'none';                                   // domain doesn't exist
    if (mx.Status !== 0) return 'unknown';
    const hosts = (mx.Answer ?? []).filter((a) => a.type === 15).map((a) => a.data.trim().split(/\s+/).pop() ?? '');
    if (hosts.length) return hosts.every((h) => h === '.' || h === '') ? 'none' : 'ok';   // "0 ." means "we take no mail"
    // No MX at all: mail falls back to the domain's own address, if it has one.
    const a = await ask('A');
    if (a.Status === 0 && (a.Answer ?? []).some((x) => x.type === 1)) return 'ok';
    return a.Status === 0 || a.Status === 3 ? 'none' : 'unknown';
  } catch { return 'unknown'; }
}

/** Cloudflare hides emails on many small-business sites as a hex string (first byte is the key). The business published it; this reads it. */
function cfEmails(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/(?:data-cfemail=["']|email-protection#)([0-9a-f]{10,200})/gi)) {
    const hex = m[1];
    const key = parseInt(hex.slice(0, 2), 16);
    let e = '';
    for (let i = 2; i + 1 < hex.length; i += 2) e += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
    if (e.includes('@')) out.push(e);
  }
  return out;
}

/**
 * The page as a visitor gets it. Scripts, stylesheets and comments carry other people's addresses (a theme's author, a
 * font's designer, a plugin's support desk), and writing to those bounces or reaches a stranger. Structured data stays:
 * that is where a business lists its own email.
 */
export const visibleHtml = (html: string) => html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
  .replace(/<script\b(?![^>]*application\/ld\+json)[\s\S]*?<\/script>/gi, ' ').replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ');

function pickEmail(fullHtml: string, host: string): string | null {
  const rawHtml = visibleHtml(fullHtml);
  const html = decodeEntities(rawHtml) + ' ' + cfEmails(rawHtml).join(' ');
  const mailtos = [...html.matchAll(/mailto:([^"'?>\s]+)/gi)].map((m) => { try { return decodeURIComponent(m[1]); } catch { return m[1]; } });
  const found = [...mailtos, ...(html.match(EMAIL_RE) ?? [])].map((x) => cleanEmail(x)).filter((x): x is string => Boolean(x) && x!.length < 80);
  const base = host.replace(/^www\./, '');
  return found.find((x) => x.endsWith(`@${base}`)) ?? found[0] ?? null;
}

async function get(url: string, ms = 9000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'user-agent': HGS_UA, accept: 'text/html,*/*' }, redirect: 'follow', signal: ctl.signal });
    const type = r.headers.get('content-type') ?? '';
    const body = type.includes('html') || type.includes('text') ? (await r.text()).slice(0, 1_500_000) : '';
    return { ok: r.ok, status: r.status, url: r.url || url, html: body, timeout: false };
  } catch {
    return { ok: false, status: 0, url, html: '', timeout: ctl.signal.aborted };
  } finally { clearTimeout(t); }
}

/** The first US phone number in a page: a tap-to-call link if there is one, otherwise a South Florida number in the text, then any number. */
export function phoneIn(html: string): string | null {
  const fmt = (m: RegExpMatchArray | null) => (m ? `(${m[1]}) ${m[2]}-${m[3]}` : null);
  const tel = html.match(/href=["']tel:\s*(?:\+?1)?[\s().-]*([2-9]\d{2})[\s().-]*(\d{3})[\s().-]*(\d{4})/i);
  if (tel) return fmt(tel);
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return fmt(text.match(/\(?\b(954|754|305|786|561)\)?[\s.-]{1,2}(\d{3})[\s.-](\d{4})\b/)) ?? fmt(text.match(/\(?\b([2-9]\d{2})\)?[\s.-]{1,2}(\d{3})[\s.-](\d{4})\b/));
}
/** The phone number a business prints on its own website (home page, then its contact page), or null. For the admin call list only. */
export async function sitePhone(website: string): Promise<string | null> {
  const home = await get(/^https?:/i.test(website) ? website : `https://${website}`, 6000);
  if (!home.ok) return null;
  const found = phoneIn(home.html);
  if (found) return found;
  const link = home.html.match(/href=["']([^"'#]*contact[^"'#]*)["']/i)?.[1];
  if (!link) return null;
  try { const c = await get(new URL(link, home.url).toString(), 6000); return c.ok ? phoneIn(c.html) : null; } catch { return null; }
}

/** True when robots.txt tells every crawler to stay off the whole site. */
function blocksAll(txt: string) {
  let agents: string[] = []; let inRules = false; let star = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') { if (inRules) { agents = []; inRules = false; } agents.push(v); continue; }
    inRules = true;
    if (agents.includes('*') && k === 'disallow' && v === '/') star = true;
    if (agents.includes('*') && k === 'allow' && v === '/') return false;
  }
  return star;
}

/** Checks one homepage. Respects robots.txt "Disallow: /" for all agents. */
export async function checkSite(website: string) {
  const start = /^https?:\/\//i.test(website) ? website : `https://${website}`;
  let host = '';
  try { host = new URL(start).host; } catch { return { status: 'dead', issues: ['dead'], email: null, finalUrl: start, builder: null }; }
  const robots = await get(`https://${host}/robots.txt`, 5000);
  if (robots.ok && blocksAll(robots.html)) {
    return { status: 'blocked', issues: [] as string[], email: null, finalUrl: start, builder: null };
  }
  let page = await get(start);
  if (!page.ok && start.startsWith('https://')) page = await get(start.replace('https://', 'http://'));
  const html = page.html;
  const parked = /(domain (is|may be) for sale|buy this domain|parked free|this domain has expired|account suspended|coming soon|under construction)/i.test(html) && html.length < 60_000;
  // Only call a site dead when it plainly is: no such domain or no server answering, a missing page or server error, or a
  // parking page. A refusal (bot protection, 401/403/429), a slow answer, or a page built entirely in JavaScript means
  // "we couldn't see it", which is not the same thing, so those are never pitched as down.
  if (!parked) {
    if (page.timeout || [401, 403, 406, 429].includes(page.status) || (page.status === 503 && /cloudflare|captcha|challenge/i.test(html))) {
      return { status: 'blocked', issues: [] as string[], email: null, finalUrl: page.url, builder: null };
    }
    if (page.ok && html.length < 400) return { status: 'blocked', issues: [] as string[], email: null, finalUrl: page.url, builder: null };
  }
  // 'parked' rides along so the owner is told what is actually there: a placeholder page, not an error.
  if (!page.ok || parked) return { status: 'dead', issues: parked ? ['dead', 'parked'] : ['dead'], email: null, finalUrl: page.url, builder: null };
  if (/leadconnectorhq|msgsndr|gohighlevel/i.test(html)) return { status: 'on_ghl', issues: [] as string[], email: pickEmail(html, host), finalUrl: page.url, builder: 'HighLevel' };
  const issues: string[] = [];
  if (!/<meta[^>]+name=["']?viewport/i.test(html)) issues.push('no_mobile');
  if (!/href=["']?tel:/i.test(html)) issues.push('no_call');
  if (!/(get (a |your )?(free )?(quote|estimate)|request (a )?(quote|estimate|service)|free (quote|estimate)|book (now|online|an appointment|today)|schedule (now|online|service|an appointment)|order online|reserv)/i.test(html)) issues.push('no_quote');
  if (!/<form[\s>]/i.test(html)) issues.push('no_form');
  const years = [...html.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map((m) => Number(m[1])).filter((y) => y > 1995 && y < 2100);
  if (years.length && Math.max(...years) <= new Date().getUTCFullYear() - 3) issues.push('old_copyright');
  if (page.url.startsWith('http://')) issues.push('no_https');
  const builder = /wix\.com|wixstatic/i.test(html) ? 'Wix' : /squarespace/i.test(html) ? 'Squarespace' : /godaddy|wsimg\.com/i.test(html) ? 'GoDaddy' : /weebly/i.test(html) ? 'Weebly' : /wp-content|wordpress/i.test(html) ? 'WordPress' : /shopify/i.test(html) ? 'Shopify' : null;
  const email = pickEmail(html, host) ?? (await emailFromContactPages(html, page.url, host));
  return { status: issues.length ? 'weak' : 'ok', issues, email, finalUrl: page.url, builder };
}

/** Looks for a contact email on the pages a visitor would try: the site's own contact and about links, then the usual addresses. At most three pages. */
async function emailFromContactPages(homeHtml: string, homeUrl: string, host: string, pages?: string[]): Promise<string | null> {
  const urls: string[] = [];
  const add = (href: string) => { try { const u = new URL(href, homeUrl); if (u.host === new URL(homeUrl).host && /^https?:$/.test(u.protocol)) { u.hash = ''; const k = u.toString(); if (!urls.includes(k) && k !== homeUrl) urls.push(k); } } catch { /* bad link */ } };
  for (const m of homeHtml.matchAll(/href=["']([^"'#]*(?:contact|about|get-in-touch|reach-us|location)[^"']*)["']/gi)) { if (!/\.(pdf|jpe?g|png|webp|css|js)(\?|$)/i.test(m[1]) && !/^(mailto|tel):/i.test(m[1])) add(m[1]); if (urls.length >= 2) break; }
  for (const p of ['/contact', '/contact-us', '/about']) add(p);
  for (const u of urls.slice(0, 3)) {
    const c = await get(u, 7000);
    if (c.ok && pages) pages.push(c.html);
    const e = c.ok ? pickEmail(c.html, host) : null;
    if (e) return e;
  }
  return null;
}

/**
 * What kind of contact form a site has, read from its home and contact pages. Only measured, never submitted to:
 *   plain      an ordinary HTML form with a message box and no bot check
 *   protected  a form behind a CAPTCHA or a spam trap (the owner is asking automated senders to stay out)
 *   app        a form drawn by the site builder's own script (Wix, Squarespace, GoDaddy, HubSpot, ...), which only works in a real browser
 *   none       no contact form found
 */
export function contactFormKind(htmls: string[]): 'plain' | 'protected' | 'app' | 'none' {
  const all = htmls.join('\n');
  const hasForm = htmls.some((h) => [...h.matchAll(/<form[\s>][\s\S]{0,8000}?<\/form>/gi)].some((m) => /<textarea/i.test(m[0])));
  const app = /(wix-?forms|wixstatic\.com|static\.parastorage|sqs-block-form|squarespace\.com\/universal|wsimg\.com|hsforms\.(net|com)|hs-form|jotform\.com|typeform\.com|docs\.google\.com\/forms|formstack\.com|cognitoforms\.com)/i.test(all);
  const guarded = /(g-recaptcha|grecaptcha|recaptcha\/api|hcaptcha|cf-turnstile|turnstile\/v0|akismet|honeypot|hp[-_]field|_gotcha|wpforms-field-hp|ak_hp_textarea|data-netlify-honeypot|wpcf7-quiz|captcha)/i.test(all);
  if (hasForm) return guarded ? 'protected' : 'plain';
  return app ? 'app' : 'none';
}

/**
 * Importer pass: prospects with a weak website and no email on file get one more, wider look for a contact email
 * (contact and about pages, and addresses hidden behind Cloudflare's email protection). An email is what lets the
 * autopilot reach them, so the ones it set aside for "no usable email" come back when one is found.
 */
export async function hgsFindEmails(db: D1Database, perRun = 6) {
  await ensureHgs(db);
  const { results } = await db.prepare(`SELECT h.business_id, h.final_url, h.skip, h.outcome, b.website FROM hgs_prospects h JOIN businesses b ON b.id = h.business_id
    WHERE b.status = 'active' AND h.site_status = 'weak' AND h.sent_at IS NULL AND h.score >= 25 AND h.email IS NULL AND (b.contact_email IS NULL OR h.skip = 2)
      AND b.category NOT IN ('hotels', 'restaurants', 'food-trucks')
      AND (h.skip = 0 OR (h.skip = 2 AND h.outcome = 'auto: no usable email'))
      AND (h.email_checked_at IS NULL OR h.contact_form IS NULL OR h.email_checked_at < datetime('now', '-45 days'))
    ORDER BY h.score DESC, h.business_id LIMIT ?`).bind(perRun).all<{ business_id: number; final_url: string | null; skip: number; outcome: string | null; website: string | null }>();
  let found = 0;
  for (const r of results) {
    const url = r.final_url ?? r.website;
    let email: string | null = null;
    let form: string | null = null;
    try {
      if (url) {
        const home = await get(/^https?:\/\//i.test(url) ? url : `https://${url}`);
        if (home.ok) {
          const host = new URL(home.url).host;
          const pages = [home.html];
          email = pickEmail(home.html, host) ?? (await emailFromContactPages(home.html, home.url, host, pages));
          form = email ? null : contactFormKind(pages);
        }
      }
    } catch { /* unreachable: try again next cycle */ }
    if (email) found++;
    await db.prepare(`UPDATE hgs_prospects SET email_checked_at = datetime('now'), email = COALESCE(?1, email), contact_form = ?3,
      skip = CASE WHEN ?1 IS NOT NULL AND skip = 2 AND outcome = 'auto: no usable email' THEN 0 ELSE skip END,
      outcome = CASE WHEN ?1 IS NOT NULL AND skip = 2 AND outcome = 'auto: no usable email' THEN NULL ELSE outcome END WHERE business_id = ?2`).bind(email, r.business_id, form ?? (email ? null : 'unreachable')).run();
  }
  return { read: results.length, kept: found, note: `looked for a contact email on ${results.length} prospect sites, found ${found}` };
}

export const scoreOf = (issues: string[]) => issues.reduce((s, i) => s + (ISSUES[i]?.weight ?? 0), 0);

/** Categories worth prospecting for a website. Restaurants get far more value from Spotlight than a site rebuild, but are included. */
const SKIP_CATS = `('hotels')`;

/** One importer pass: list no-website businesses, then check a handful of websites. */
export async function hgsCheckBatch(db: D1Database, perRun = 10) {
  await ensureHgs(db);
  // Businesses with a phone but no website, once a day.
  const last = await db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_nosite_at'`).first<{ value: string }>().catch(() => null);
  if (!last || Date.now() - Date.parse(last.value) > 864e5) {
    await db.batch([
      db.prepare(`INSERT INTO hgs_prospects (business_id, checked_at, site_status, score, issues)
        SELECT id, datetime('now'), 'none', 40, '["none"]' FROM businesses WHERE status = 'active' AND (website IS NULL OR TRIM(website) = '') AND phone IS NOT NULL AND TRIM(phone) != ''
        AND category NOT IN ${SKIP_CATS} ON CONFLICT(business_id) DO NOTHING`),
      db.prepare(`INSERT INTO import_state (key, value) VALUES ('hgs_nosite_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(new Date().toISOString()),
    ]);
  }
  // Websites not checked in 30 days. Skip chains: a website shared by 3+ listings.
  const { results } = await db.prepare(`SELECT b.id, b.website, h.site_status AS prev FROM businesses b LEFT JOIN hgs_prospects h ON h.business_id = b.id
    WHERE b.status = 'active' AND b.website IS NOT NULL AND TRIM(b.website) != '' AND b.category NOT IN ${SKIP_CATS}
      AND (h.business_id IS NULL OR (h.sent_at IS NULL AND (h.checked_at < datetime('now', '-30 days') OR (h.site_status = 'dead?' AND h.checked_at < datetime('now', '-12 hours')))))
      AND b.website NOT IN (SELECT website FROM businesses WHERE website IS NOT NULL AND TRIM(website) != '' GROUP BY website HAVING COUNT(*) >= 3)
    ORDER BY h.business_id IS NOT NULL, b.claimed DESC, b.id LIMIT ?`).bind(perRun).all<{ id: number; website: string; prev: string | null }>();
  const stmts: D1PreparedStatement[] = [];
  let weak = 0;
  for (const b of results) {
    const r = await checkSite(b.website);
    // A site has to fail twice, at least 12 hours apart, before it's called dead ("dead?" waits for the second look).
    if (r.status === 'dead' && b.prev !== 'dead?' && b.prev !== 'dead') { r.status = 'dead?'; r.issues = []; }
    if (r.status === 'weak' || r.status === 'dead') weak++;
    stmts.push(db.prepare(`INSERT INTO hgs_prospects (business_id, checked_at, site_status, final_url, score, issues, email, builder) VALUES (?, datetime('now'), ?, ?, ?, ?, ?, ?)
      ON CONFLICT(business_id) DO UPDATE SET checked_at = excluded.checked_at, site_status = excluded.site_status, final_url = excluded.final_url, score = excluded.score,
        issues = excluded.issues, email = COALESCE(excluded.email, hgs_prospects.email), builder = excluded.builder`)
      .bind(b.id, r.status, r.finalUrl, scoreOf(r.issues), JSON.stringify(r.issues), r.email, r.builder));
  }
  if (stmts.length) await db.batch(stmts);
  return { read: results.length, kept: weak, note: `checked ${results.length}, ${weak} with problems` };
}

export async function hgsWebhook(db: D1Database) {
  return (await db.prepare(`SELECT value FROM import_state WHERE key = 'hgs_webhook_url'`).first<{ value: string }>().catch(() => null))?.value ?? null;
}

export async function hgsPost(db: D1Database, event: string, data: Record<string, unknown>) {
  const url = await hgsWebhook(db);
  if (!url) return false;
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event, source: 'hgs-prospects', sent_at: new Date().toISOString(), ...data }) });
    return r.ok;
  } catch { return false; }
}
