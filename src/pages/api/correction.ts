import type { APIRoute } from 'astro';
import { env, str, isEmail, looksLikeBot } from '../../lib/util';
import { sendEditor } from '../../lib/ownerfix';
import { guessKind, handleReport, REPORT_COLS, REPORT_KINDS, type ReportBiz, type ReportKind } from '../../lib/autopilot';

// Every "report a mistake" form is handled on the spot (see lib/autopilot.ts): fixed automatically when the fix is safe,
// handed to the business when it's theirs to fix, and otherwise answered with why the listing stays as the public record has it.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const e = env(locals);
  const f = await request.formData();
  const slug = str(f.get('slug'), 120);
  if (looksLikeBot(f)) return redirect(`/business/${slug}?sent=kept`, 303);
  const picked = str(f.get('kind'), 12) as ReportKind;
  const hide = !!f.get('hide_street') || picked === 'home';
  const details = str(f.get('details'), 2000) || (hide ? 'The street address is a home address. Please hide it.' : picked === 'website' ? 'The website is wrong.' : picked === 'phone' ? 'The phone number is wrong.' : ''), email = str(f.get('email'), 200).toLowerCase();
  if (!details || !isEmail(email)) return new Response('Please describe the mistake and add your email.', { status: 400 });
  const kind: ReportKind = hide ? 'home' : REPORT_KINDS.includes(picked) ? picked : guessKind(details);
  const b = await e.DB.prepare(`SELECT ${REPORT_COLS} FROM businesses WHERE slug = ?`).bind(slug).first<ReportBiz>();
  // More than a few reports a day from one address is not a customer.
  const today = await e.DB.prepare(`SELECT COUNT(*) AS n FROM leads WHERE kind = 'correction' AND email = ? AND created_at >= datetime('now', '-1 day')`).bind(email).first<{ n: number }>();
  let res: { status: 'done' | 'owner'; outcome: string; sent: string } = { status: 'done', outcome: 'the listing was not found', sent: 'kept' };
  if (b && (today?.n ?? 0) >= 5) res = { status: 'done', outcome: 'not applied: too many reports from one email today', sent: 'kept' };
  else if (b) {
    // A report from the business itself doesn't need anyone: they get their listing editor and fix it on the spot.
    const own = kind === 'home' ? '' : await sendEditor(e, b, email);
    res = own ? { status: 'done', outcome: own, sent: 'owner-fix' } : await handleReport(e, b, { kind, details, email });
  }
  await e.DB.prepare(`INSERT INTO leads (kind, email, business_name, payload, status) VALUES ('correction', ?, ?, ?, ?)`)
    .bind(email, b?.name ?? slug, JSON.stringify({ slug, kind, details, outcome: res.outcome }), res.status).run();
  return redirect(`/business/${b?.slug ?? slug}?sent=${res.sent}`, 303);
};
