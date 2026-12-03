// A correction sent by the business itself doesn't need a person: hand them their listing editor so they fix it on the spot.
// "The business itself" uses the same proof as an instant claim: the owner's email, the email printed on its website,
// or an address at its own website's domain.
import { ghl, grantOwnership } from './util';
import { loginLink } from './owner';
import { siteHost, SHARED_HOST } from './vet';

export type FixRow = { id: number; name: string; claimed: number; owner_email: string | null; owner_token: string | null; website: string | null; contact_email: string | null };
export const FIX_COLS = 'id, name, claimed, owner_email, owner_token, website, contact_email';

export function fromBusiness(b: FixRow, email: string) {
  const em = email.toLowerCase(), host = siteHost(b.website);
  const isOwner = !!b.owner_email && b.owner_email.toLowerCase() === em;
  const isBusiness = isOwner || (!!b.contact_email && b.contact_email.toLowerCase() === em) || (!!host && !SHARED_HOST.test(host) && em.endsWith('@' + host));
  return { isOwner, isBusiness, canFix: isBusiness && ((isOwner && !!b.owner_token) || !b.claimed) };
}

/** Email the business its editor. Returns what happened, or '' when this email can't be trusted with the listing. */
export async function sendEditor(e: Env, b: FixRow, email: string): Promise<string> {
  const { isOwner, canFix } = fromBusiness(b, email);
  if (!canFix) return '';
  if (isOwner && b.owner_token) {
    const url = await loginLink(e.DB, e.SITE_URL, email.toLowerCase(), 7 * 24 * 60, b.owner_token);
    await ghl(e, 'owner_login', { email: email.toLowerCase(), name: '', business_name: b.name, owner_url: url });
    return 'sent the owner a link to their editor to fix it';
  }
  await grantOwnership(e, b.id, email.toLowerCase());
  return 'from the business itself: verified them as owner and sent their editor';
}
