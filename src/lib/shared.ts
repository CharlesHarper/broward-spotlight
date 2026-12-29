// Shared constants and helpers. The importer worker imports this file too.

export const CATEGORIES: { slug: string; label: string; blurb: string }[] = [
  { slug: 'restaurants', label: 'Restaurants & food', blurb: 'Restaurants, cafés, bars that serve food and caterers, with state inspection history.' },
  { slug: 'food-trucks', label: 'Food trucks', blurb: 'Licensed mobile food vehicles that operate in Broward.' },
  { slug: 'auto', label: 'Auto services', blurb: 'Repair, tint, detailing, wraps, tires and car washes.' },
  { slug: 'home-services', label: 'Home services', blurb: 'Roofers, plumbers, HVAC, electricians, pool and lawn care.' },
  { slug: 'beauty', label: 'Beauty & barber', blurb: 'Salons, barbershops, nails, lashes and spas.' },
  { slug: 'health', label: 'Health & wellness', blurb: 'Clinics, dentists, chiropractors, therapy and med spas.' },
  { slug: 'fitness', label: 'Fitness', blurb: 'Gyms, studios, trainers and martial arts.' },
  { slug: 'professional', label: 'Professional services', blurb: 'Law, accounting, insurance, marketing and consulting.' },
  { slug: 'retail', label: 'Shops & retail', blurb: 'Boutiques, specialty stores and local makers.' },
  { slug: 'real-estate', label: 'Real estate', blurb: 'Agents, brokerages, property management and title.' },
  { slug: 'pets', label: 'Pets', blurb: 'Vets, groomers, boarding and pet supply.' },
  { slug: 'events', label: 'Events & venues', blurb: 'Venues, DJs, photographers, rentals and planners.' },
  { slug: 'education', label: 'Education & childcare', blurb: 'Tutoring, daycare, schools and classes.' },
  { slug: 'hotels', label: 'Hotels & lodging', blurb: 'Hotels, motels and inns.' },
  { slug: 'other', label: 'Other local businesses', blurb: 'Everything else that serves Broward customers.' },
];
export const categoryLabel = (slug: string) => CATEGORIES.find((c) => c.slug === slug)?.label ?? 'Local business';

export const CITY_NAMES: Record<string, string> = {
  'coconut-creek': 'Coconut Creek', 'cooper-city': 'Cooper City', 'coral-springs': 'Coral Springs', 'dania-beach': 'Dania Beach',
  davie: 'Davie', 'deerfield-beach': 'Deerfield Beach', 'fort-lauderdale': 'Fort Lauderdale', 'hallandale-beach': 'Hallandale Beach',
  'hillsboro-beach': 'Hillsboro Beach', hollywood: 'Hollywood', 'lauderdale-by-the-sea': 'Lauderdale-By-The-Sea', 'lauderdale-lakes': 'Lauderdale Lakes',
  lauderhill: 'Lauderhill', 'lazy-lake': 'Lazy Lake', 'lighthouse-point': 'Lighthouse Point', margate: 'Margate', miramar: 'Miramar',
  'north-lauderdale': 'North Lauderdale', 'oakland-park': 'Oakland Park', parkland: 'Parkland', 'pembroke-park': 'Pembroke Park',
  'pembroke-pines': 'Pembroke Pines', plantation: 'Plantation', 'pompano-beach': 'Pompano Beach', 'sea-ranch-lakes': 'Sea Ranch Lakes',
  'southwest-ranches': 'Southwest Ranches', sunrise: 'Sunrise', tamarac: 'Tamarac', 'west-park': 'West Park', weston: 'Weston',
  'wilton-manors': 'Wilton Manors', 'unincorporated-broward': 'Unincorporated Broward',
};

// Spellings that show up in state records, mapped to the city slug.
const CITY_ALIASES: Record<string, string> = {
  'FT LAUDERDALE': 'fort-lauderdale', 'FT. LAUDERDALE': 'fort-lauderdale', 'FORT LAUDERDALE': 'fort-lauderdale',
  'LAUDERDALE BY THE SEA': 'lauderdale-by-the-sea', 'LAUD BY THE SEA': 'lauderdale-by-the-sea', 'LAUDERDALE-BY-THE-SEA': 'lauderdale-by-the-sea',
  'N LAUDERDALE': 'north-lauderdale', 'NORTH LAUDERDALE': 'north-lauderdale', 'HALLANDALE': 'hallandale-beach',
  'POMPANO BCH': 'pompano-beach', 'POMPANO': 'pompano-beach', 'DEERFIELD BCH': 'deerfield-beach', 'DEERFIELD': 'deerfield-beach',
  'DANIA': 'dania-beach', 'PEMBROKE PNES': 'pembroke-pines', 'SW RANCHES': 'southwest-ranches', 'LIGHTHOUSE PT': 'lighthouse-point',
  'CORAL SPGS': 'coral-springs', 'OAKLAND PK': 'oakland-park', 'LAUDERDALE-BY-THE-SE': 'lauderdale-by-the-sea',
  BMSD: 'unincorporated-broward', 'COUNTY REGIONAL FACILITY': 'unincorporated-broward', UNINCORPORATED: 'unincorporated-broward', 'BROWARD COUNTY': 'unincorporated-broward',
};

export function slugify(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Map a city as written in a record to a known Broward city. Unknown cities keep their own slug. */
export function normalizeCity(raw: string | null | undefined): { name: string; slug: string } | null {
  if (!raw) return null;
  const up = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!up) return null;
  const alias = CITY_ALIASES[up];
  if (alias) return { slug: alias, name: CITY_NAMES[alias] };
  const s = slugify(up);
  if (CITY_NAMES[s]) return { slug: s, name: CITY_NAMES[s] };
  return { slug: s, name: titleCase(up) };
}

const KEEP_UPPER = new Set(['LLC', 'INC', 'II', 'III', 'IV', 'USA', 'BBQ', 'NY', 'FL', 'USA', 'KFC', 'IHOP', 'TGI', 'CVS', 'DBA', 'PA', 'LLP', 'CPA', 'MD', 'DDS', 'SW', 'NW', 'NE', 'SE', 'N', 'S', 'E', 'W']);
export function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split(/(\s+|-|\/)/)
    .map((w) => {
      const up = w.toUpperCase().replace(/[^A-Z]/g, '');
      if (KEEP_UPPER.has(up) && up.length > 0 && w.replace(/[^a-z]/gi, '').length === up.length) return w.toUpperCase();
      if (/^\d+(st|nd|rd|th)$/i.test(w)) return w.toLowerCase(); // 1st, 64th
      if (/\d/.test(w) && /[a-z]/i.test(w)) return w.toUpperCase(); // A1A, I95
      if (/^mc[a-z]/.test(w)) return 'Mc' + w.charAt(2).toUpperCase() + w.slice(3);
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join('')
    .replace(/'S\b/g, "'s");
}

export type Tone = 'ok' | 'warn' | 'alert' | 'neutral';
/**
 * The COLOUR of an inspection's badge, and nothing else. Never count with it: a recheck that lets a closed business
 * reopen is shown amber (a reminder that the place was just closed) but it is a passed inspection. Every number the site
 * publishes is counted with `inspectionOutcome` / `outcomeSql` below.
 */
export function dispositionTone(disposition: string | null | undefined): Tone {
  const d = (disposition ?? '').toUpperCase();
  if (!d) return 'neutral';
  if (d.includes('EMERGENCY ORDER')) {
    if (d.includes('NOT COMPLIED')) return 'alert';
    if (d.includes('COMPLIED')) return 'warn';
    return 'alert';
  }
  if (d.includes('NOT COMPLIED')) return 'warn';
  if (d.includes('WARNING') || d.includes('ADMINISTRATIVE COMPLAINT') || d.includes('TIME EXTENSION') || d.includes('CALLBACK') || d.includes('CALL BACK')) {
    if (d.includes('COMPLIED') && !d.includes('NOT COMPLIED')) return 'ok';
    return 'warn';
  }
  if (d.includes('NO FURTHER ACTION') || d.includes('COMPLIED')) return 'ok';
  return 'neutral';
}

/**
 * How an inspection visit ENDED. This is the one definition behind every statistic on the site (city pages, the county
 * and monthly reports, the weekly email, social posts), so the numbers can't drift apart or follow a badge colour.
 *   passed   nothing left outstanding: no further action, or every problem fixed on the follow-up visit. That includes
 *            the recheck that lets a business reopen after a closure ("Emergency Order Callback Complied").
 *   flagged  something still outstanding: a warning, more time given, not fixed yet, a state case recommended.
 *   closed   the business was closed by state order when the visit ended (ordered closed, or still closed at a recheck).
 *   unknown  no result on record, or wording that isn't recognised (counted in totals, in none of the three above). In the
 *            records on Dec 29, 2026 that was 5 visits of about 3,000: "Administrative determination recommended" and
 *            "Assigned to Inspector". /api/admin/outcomecheck lists any new ones.
 * `outcomeSql` is the same rule for the database; the test suite checks the two agree on every wording the state uses.
 */
export type Outcome = 'passed' | 'flagged' | 'closed' | 'unknown';
export function inspectionOutcome(disposition: string | null | undefined): Outcome {
  const d = (disposition ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!d) return 'unknown';
  const notComplied = d.includes('NOT COMPLIED');
  const complied = d.includes('COMPLIED') && !notComplied;
  if (d.includes('EMERGENCY ORDER') || d.includes('EMERGENCY CLOSURE')) return complied ? 'passed' : 'closed';
  if (notComplied) return 'flagged';
  if (d.includes('WARNING') || d.includes('ADMINISTRATIVE COMPLAINT') || d.includes('TIME EXTENSION') || d.includes('CALLBACK') || d.includes('CALL BACK')) return complied ? 'passed' : 'flagged';
  if (d.includes('NO FURTHER ACTION') || complied) return 'passed';
  return 'unknown';
}
/** `inspectionOutcome` as a SQL expression over a disposition column. Use it in SELECT, WHERE and GROUP BY. */
export const outcomeSql = (col = 'disposition') => {
  const u = `UPPER(COALESCE(${col}, ''))`;
  const complied = `(${u} LIKE '%COMPLIED%' AND ${u} NOT LIKE '%NOT COMPLIED%')`;
  return `(CASE WHEN TRIM(${u}) = '' THEN 'unknown'
    WHEN ${u} LIKE '%EMERGENCY ORDER%' OR ${u} LIKE '%EMERGENCY CLOSURE%' THEN CASE WHEN ${complied} THEN 'passed' ELSE 'closed' END
    WHEN ${u} LIKE '%NOT COMPLIED%' THEN 'flagged'
    WHEN ${u} LIKE '%WARNING%' OR ${u} LIKE '%ADMINISTRATIVE COMPLAINT%' OR ${u} LIKE '%TIME EXTENSION%' OR ${u} LIKE '%CALLBACK%' OR ${u} LIKE '%CALL BACK%' THEN CASE WHEN ${complied} THEN 'passed' ELSE 'flagged' END
    WHEN ${u} LIKE '%NO FURTHER ACTION%' OR ${complied} THEN 'passed'
    ELSE 'unknown' END)`;
};
export interface OutcomeCounts { total: number; passed: number; flagged: number; closed: number; unknown: number }
/** Adds up rows of `SELECT <outcomeSql> AS outcome, COUNT(*) AS n ... GROUP BY outcome`. `closed` here counts VISITS that ended with the business closed, not businesses. */
export function countOutcomes(rows: readonly unknown[]): OutcomeCounts {
  const c: OutcomeCounts = { total: 0, passed: 0, flagged: 0, closed: 0, unknown: 0 };
  for (const r of rows as { outcome: string | null; n: number }[]) {
    const n = Number(r.n) || 0;
    const k = (r.outcome === 'passed' || r.outcome === 'flagged' || r.outcome === 'closed' ? r.outcome : 'unknown') as Outcome;
    c[k] += n; c.total += n;
  }
  return c;
}
/** Share of visits that passed, as a whole percent of ALL visits in the period; null when there were none. */
export const passRate = (c: OutcomeCounts): number | null => (c.total ? Math.round((c.passed / c.total) * 100) : null);

/**
 * Plain-English meaning of a state inspection result. `short` is a few words for badges,
 * `long` one or two sentences for the listing page. The state's own wording is always shown alongside.
 */
/**
 * SQL test for "the state ordered this business closed on this visit" (not a recheck of an earlier closure).
 * Matches plainDisposition()'s "Ordered closed". Count DISTINCT business_id with it to get how many businesses were closed.
 */
export const closedSql = (col = 'disposition') => `((UPPER(${col}) LIKE '%EMERGENCY ORDER%' OR UPPER(${col}) LIKE '%EMERGENCY CLOSURE%') AND UPPER(${col}) NOT LIKE '%COMPLIED%' AND UPPER(${col}) NOT LIKE '%EXTENSION%')`;

/**
 * "Spotless": a clean FIRST visit. A routine inspection that ended "Inspection Completed - No Further Action" with zero
 * violations. A recheck that found earlier violations fixed ("Call Back - Complied") is also filed as type "Routine" with
 * zero violations, and is NOT spotless. Every page, badge, email and social post uses these two, so they can't drift apart.
 */
export const SPOTLESS_SQL = (a: string) =>
  `(COALESCE(${a}.total_violations, -1) = 0 AND UPPER(COALESCE(${a}.type, '')) LIKE 'ROUTINE%' AND UPPER(COALESCE(${a}.disposition, '')) LIKE '%NO FURTHER ACTION%')`;
export const isSpotless = (i: { total_violations?: number | string | null; type?: string | null; disposition?: string | null } | null | undefined) =>
  !!i && i.total_violations !== null && i.total_violations !== undefined && Number(i.total_violations) === 0
  && /^ROUTINE/i.test(i.type ?? '') && /NO FURTHER ACTION/i.test(i.disposition ?? '');

export function plainDisposition(disposition: string | null | undefined): { short: string; long: string } | null {
  const d = (disposition ?? '').toUpperCase().replace(/\s+/g, ' ');
  if (!d) return null;
  const eo = d.includes('EMERGENCY ORDER') || d.includes('EMERGENCY CLOSURE');
  const cb = d.includes('CALLBACK') || d.includes('CALL BACK');
  if (eo && d.includes('NOT COMPLIED')) return { short: 'Still closed after recheck', long: 'This was a follow-up visit after the state ordered the business closed. The problems were not fixed yet, so the closure stayed in place.' };
  if (eo && d.includes('COMPLIED')) return { short: 'Fixed and allowed to reopen', long: 'This was a follow-up visit after the state ordered the business closed. The inspector found the problems fixed, so it could reopen.' };
  if (eo && (d.includes('EXTENSION'))) return { short: 'Closure recheck: more time given', long: 'This was a follow-up visit after the state ordered the business closed. The inspector gave the business more time to finish the fixes.' };
  if (eo) return { short: 'Ordered closed', long: 'The inspector found problems serious enough to close the business on the spot until they were fixed and it passed a follow-up visit.' };
  if (cb && d.includes('NOT COMPLIED')) return { short: 'Recheck: not fixed yet', long: 'This was a follow-up visit to check earlier violations. Some were still not fixed.' };
  if (cb && (d.includes('ADMIN') || d.includes('COMPLAINT'))) return { short: 'Recheck: state case recommended', long: 'This was a follow-up visit to check earlier violations. Some were still not fixed, so the inspector recommended a formal state case (an "administrative complaint"), which can lead to a fine.' };
  if (cb && d.includes('EXTENSION')) return { short: 'Recheck: more time given', long: 'This was a follow-up visit to check earlier violations. The inspector gave the business more time to finish the fixes.' };
  if (cb && d.includes('COMPLIED')) return { short: 'Recheck: all fixed', long: 'This was a follow-up visit to check earlier violations. Everything had been fixed.' };
  if (d.includes('ADMIN') && d.includes('COMPLAINT')) return { short: 'State case recommended', long: 'The inspector recommended a formal state case (an "administrative complaint"), which can lead to a fine.' };
  if (d.includes('WARNING')) return { short: 'Warning, fixes due', long: 'The inspector found violations and gave the business a deadline to fix them. A follow-up visit (a "call-back") checks the fixes.' };
  if (d.includes('EXTENSION')) return { short: 'More time given', long: 'The inspector gave the business more time to fix earlier violations.' };
  if (d.includes('NO FURTHER ACTION')) return { short: 'Passed', long: 'The inspection is finished and no follow-up is needed. Any small issues were minor or fixed on the spot.' };
  if (d.includes('CLOSED') || d.includes('OUT OF BUSINESS')) return { short: 'Location closed', long: 'The inspector found the location closed or no longer operating.' };
  return null;
}

/** What each DBPR inspection type means. */
export function plainInspectionType(type: string | null | undefined): string | null {
  const t = (type ?? '').toUpperCase();
  if (t.includes('CALL')) return 'Follow-up visit';
  if (t.includes('COMPLAINT')) return 'After a public complaint';
  if (t.includes('LICENS')) return 'New license check';
  if (t.includes('ROUTINE')) return 'Routine visit';
  return null;
}

/**
 * DBPR rank codes on the food service license file. Only codes we are sure of get a friendly label;
 * everything else shows as "Food service establishment". The importer logs every code it sees in
 * import_runs.note so this list can be extended after the first run.
 */
export const DBPR_RANKS: Record<string, { category: string; subtype: string }> = {
  MFDV: { category: 'food-trucks', subtype: 'Mobile food vehicle' },
  SEAT: { category: 'restaurants', subtype: 'Restaurant with seating' },
  NOST: { category: 'restaurants', subtype: 'Take-out and counter service' },
  CATR: { category: 'restaurants', subtype: 'Caterer' },
  HTDG: { category: 'food-trucks', subtype: 'Hot dog cart' },
  TEMP: { category: 'events', subtype: 'Temporary event food service' },
  VEND: { category: 'restaurants', subtype: 'Food vending' },
};
export function dbprRank(rank: string | null | undefined) {
  return DBPR_RANKS[(rank ?? '').trim().toUpperCase()] ?? { category: 'restaurants', subtype: 'Food service establishment' };
}

/**
 * Broward County Local Business Tax categories mapped to site categories.
 * null = not a customer-facing business we list (vacation rental homes, apartments, vending machines).
 */
const BTR_SKIP = /SINGLE RESORT DWELLING|VACATION RENTAL|APARTMENTS AND ROOMING|MERCHANDISE MACH|AMUSEMENT MACHINES|COIN LAUNDRY MACHINES|CEMETERY|WHOLESALE PETROLEUM|PERMANENT EXHIBIT/;
const BTR_RULES: [RegExp, string][] = [
  [/LUNCH WAGON|STORE ON WHEELS/, 'food-trucks'],
  [/RESTAURANT|FOOD\/BEVERAGE|TAKE OUT FOOD|CATERING|BAKERY|LUNCH COUNTER|CAFETERIA|COMMISSARY/, 'restaurants'],
  [/GARAGE\/AUTO|AUTOPAINT|CAR DETAIL|AUTOMOTIVE|WINDOW TINT|TOWING/, 'auto'],
  [/CONTRACT|CONTRACTR|CTR$|LAWN|LANDSCAPE|TREE TRIM|PEST CONTROL|CLEANING|JANITORIAL|LOCKSMITH|CABINET SHOP|LP GAS/, 'home-services'],
  [/BARBER|BEAUTY|TATTOO|PIERCING/, 'beauty'],
  [/PHYSICIAN|CLINIC|HOSPITAL|DENTIST|MASSAGE|PHYSICAL THERAP|PSYCHOLOGIST|PHD RELATED|PHARMACY|DISPENSARY/, 'health'],
  [/HEALTH CLUB|SPORT SCHOOL|MARTIAL ARTS|DANCE & INSTRUCTION/, 'fitness'],
  [/CHILD CARE|NURSERIES/, 'education'],
  [/REAL ESTATE/, 'real-estate'],
  [/HOTEL|MOTEL/, 'hotels'],
  [/DANCING AND\/OR ENTERTAINMENT|THEATRES|PRIVATE CLUB|POOL\/BILLI/, 'events'],
  [/CLOTHING|SHOE RETAIL|FURNITURE|APPLIANC|JEWELRY|EYEGLASSES|FLORIST|PAWNBROKER|FLEA M|ITINERANT/, 'retail'],
  [/OFFICE\/SALES|BUSINESS\/FINANCIAL|CONSULTANT|ATTORNEY|INSURANCE|C P A|ENGINEER|ARCHITECT|ADVERTISING|MARKETING|MORTGAGE|LOANS|STOCKBROKER|BANKS|SAVINGS & LOAN|TITLE\/COLLECTION|TRAVEL AGENCY|WRITERS|PUBLISHER/, 'professional'],
];
/** Occupation descriptions that override the county's category (checked first). */
const OCC_OVERRIDES: [RegExp, string][] = [
  [/\b(PET|DOG|CAT)S?\b.*GROOM|\bGROOM.*\b(PET|DOG)S?\b|PET SALON|\bVETERIN/, 'pets'],
  [/ADJUST(ER|OR)/, 'professional'],
  [/CARPET/, 'home-services'],
  [/\b(HAIR|BODY)\b.*\bWRAP|\bBRAID/, 'beauty'],
];
const OCC_RULES: [RegExp, string][] = [
  [/FOOD TRUCK|MOBILE FOOD/, 'food-trucks'],
  [/RESTAURANT|CAFE|PIZZ|GRILL|DELI|BAKERY|CATER|COFFEE|JUICE|SMOOTHIE/, 'restaurants'],
  [/\bAUTOS?\b|AUTOMOTIVE|AUTOMOBILE|CAR WASH|\bDETAIL|\bTIRES?\b|\bTINT|VEHICLE WRAP|CAR WRAP|VINYL WRAP|TOWING|MECHANIC|COLLISION/, 'auto'],
  [/\bPETS?\b|VETERIN|\bGROOM|KENNEL|\bDOGS?\b/, 'pets'],
  [/SALON|BARBER|NAIL|LASH|BROW|SPA|BEAUTY|COSMET|WAX|MAKEUP|HAIR/, 'beauty'],
  [/ROOF|PLUMB|ELECTRIC|HVAC|AIR COND|PAINT|POOL|LAWN|LANDSCAP|PEST|CLEAN|HANDYMAN|PRESSURE|REMODEL|FLOOR|FENCE|SCREEN|GUTTER|MOVING/, 'home-services'],
  [/DOCTOR|MEDICAL|CLINIC|CHIRO|DENT|THERAP|PHARM|NURS|HEALTH|ACUPUNC|OPTOM/, 'health'],
  [/GYM|FITNESS|YOGA|PILATES|PERSONAL TRAIN|MARTIAL|BOXING|CROSSFIT/, 'fitness'],
  [/SCHOOL|TUTOR|CHILD|DAY ?CARE|LEARNING|ACADEMY|LESSON/, 'education'],
  [/\bEVENTS?\b|\bDJ\b|PHOTO|VIDEO|WEDDING|PARTY|BALLOON/, 'events'],
  [/LAW|ATTORNEY|ACCOUNT|TAX PREP|BOOKKEEP|INSUR|CONSULT|MARKETING|REAL ESTATE/, 'professional'],
  [/RETAIL|STORE|SHOP|BOUTIQUE|SALES/, 'retail'],
];
export function btrCategory(category: string | null | undefined, occupation: string | null | undefined): string | null {
  const c = (category ?? '').toUpperCase();
  const o = (occupation ?? '').toUpperCase();
  if (BTR_SKIP.test(c)) return null;
  if (/VACATION RENTAL|RESORT DWELLING/.test(o)) return null;
  for (const [re, slug] of OCC_OVERRIDES) if (re.test(o)) return slug;
  for (const [re, slug] of BTR_RULES) if (re.test(c)) return slug;
  for (const [re, slug] of OCC_RULES) if (re.test(o)) return slug;
  return 'other';
}
/** Categories where the street address is usually a storefront. Others show city and ZIP only until the owner confirms. */
export const STOREFRONT_CATEGORIES = new Set(['restaurants', 'auto', 'beauty', 'health', 'fitness', 'retail', 'hotels', 'pets', 'education']);

export function cleanBizName(raw: string): string {
  return titleCase(raw.replace(/[,.]?\s+(L\.?L\.?C\.?|INC\.?|CORP\.?|CORPORATION|CO\.?|P\.?A\.?|LLP|PLLC|LTD\.?)$/i, '').trim());
}
