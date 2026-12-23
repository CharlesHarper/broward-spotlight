// Who is on the other end of a visit to a preview: a person, or an email security scanner.
//
// Company mail systems (Microsoft Defender, Proofpoint, Mimecast, Barracuda and others) open every link in an incoming
// email inside a real browser, move the mouse, scroll, and leave. They pass any "was the page touched" test. Seen on
// Dec 22-23, 2026: every one of the first 31 recorded visits started 28 to 183 seconds after the email went out, lasted 5 to
// 18 seconds, on a computer, often several in the same second. No person does that.
//
// So a visit is judged on what scanners can't easily fake together: the network it comes from, how soon after the email
// it starts, how many arrive at once, and how fast it "reads". No IP address is read or kept; the network name comes from
// Cloudflare's own lookup of the connection (for example "Comcast Cable" or "Microsoft Corporation").

/** Cloud hosts and email security companies: where scanners run. People browse from home, office and phone networks. */
const HOSTING = /microsoft|azure|amazon|\baws\b|google(?!\s*fiber)|oracle|digitalocean|linode|akamai connected cloud|\bovh\b|hetzner|vultr|constant company|choopa|leaseweb|proofpoint|mimecast|barracuda|ironport|\bcisco\b|opendns|fortinet|forcepoint|symantec|broadcom|messagelabs|trend micro|sophos|zscaler|palo alto|check point|mcafee|trellix|musarubra|fireeye|kaspersky|bitdefender|avast|\beset\b|cloudmark|hornetsecurity|darktrace|abnormal security|\bibm\b|softlayer|rackspace|godaddy|hostinger|contabo|scaleway|alibaba|tencent|datacamp|\bm247\b|psychz|colocrossing|quadranet|servermania|hivelocity|equinix|zenlayer|ionos|hostgator|bluehost|unified layer|namecheap|liquid web|dreamhost|netskope|menlo security|ironscales|avanan|perception point|sentinelone|crowdstrike|urlscan|virustotal|censys|shodan/i;
/** Networks that carry both people (iPhone Private Relay, VPN apps) and machines. Counted as a person only on a phone with a real touch. */
const RELAY = /cloudflare|akamai|fastly|\bapple\b/i;

export type NetKind = 'hosting' | 'relay' | 'isp' | 'unknown';
export interface Net { org: string; kind: NetKind }

export function netKind(org: string | null | undefined): NetKind {
  const o = String(org ?? '').trim();
  if (!o) return 'unknown';
  if (HOSTING.test(o)) return 'hosting';
  if (RELAY.test(o)) return 'relay';
  return 'isp';
}

/** The network a request came in on, from Cloudflare. Nothing about the person: just the carrier or company that owns the connection. */
export function networkOf(request: Request, locals: unknown): Net {
  const cf = ((locals as { runtime?: { cf?: Record<string, unknown> } } | undefined)?.runtime?.cf ?? (request as unknown as { cf?: Record<string, unknown> }).cf ?? {}) as Record<string, unknown>;
  const org = String(cf.asOrganization ?? '').slice(0, 60);
  return { org, kind: netKind(org) };
}

export interface VisitFacts {
  /** Seconds between the email going out and this visit starting. Null when unknown. */
  afterSend: number | null;
  secs: number; depth: number;
  /** 'p' phone-sized screen, 'c' computer. */
  device: string | null;
  /** First real input: t touch, m mouse, k key, w wheel. */
  sig?: string | null;
  netKind?: NetKind | null;
  /** When the visit started, in milliseconds (for spotting several at once). */
  startedMs: number;
}

/** Why a visit is not a person, or null when nothing rules it out. `all` is every visit to the same preview. */
export function scannerReason(v: VisitFacts, all: VisitFacts[]): 'net' | 'relay' | 'burst' | 'fast' | 'early' | null {
  if (v.netKind === 'hosting') return 'net';
  if (v.netKind === 'relay' && !(v.device === 'p' && v.sig === 't')) return 'relay';
  // Several opening at once: three or more within five minutes, or another one within three seconds.
  const near = all.filter((o) => o !== v && Math.abs(o.startedMs - v.startedMs) <= 300_000).length;
  const twin = all.some((o) => o !== v && Math.abs(o.startedMs - v.startedMs) <= 3_000);
  if (near >= 2 || twin) return 'burst';
  // To the bottom of a long page in a few seconds is not reading.
  if (v.depth >= 90 && v.secs <= 8) return 'fast';
  // Within minutes of the email going out, on a computer, and gone in under half a minute: the mail system checking the link.
  if (v.afterSend != null && v.afterSend <= 240 && v.device !== 'p' && v.secs < 30) return 'early';
  return null;
}

export const SCAN_WORDS: Record<string, string> = {
  net: 'came from a security or hosting network', relay: 'came through a relay network on a computer', burst: 'several opened at the same moment',
  fast: 'reached the bottom faster than anyone reads', early: 'opened and left within minutes of the email going out',
};

/** For the page-open counter: does this open look like a machine, going only by the network and the browser it says it is? */
export function openIsScanner(net: Net, ua: string): boolean {
  if (net.kind === 'hosting') return true;
  if (net.kind === 'relay' && !/iphone|ipad|android|mobile/i.test(ua)) return true;
  return false;
}
