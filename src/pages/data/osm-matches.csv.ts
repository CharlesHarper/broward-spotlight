import type { APIRoute } from 'astro';
import { env } from '../../lib/util';

/**
 * Which Broward Spotlight listings were matched to which OpenStreetMap places, and the details taken from them.
 * Offered under the ODbL, as OpenStreetMap's license asks of databases built with its data.
 */
export const GET: APIRoute = async ({ locals }) => {
  const e = env(locals);
  const { results } = await e.DB.prepare(`SELECT slug, name, city, osm_id, website_source, website, phone, hours FROM businesses WHERE osm_id IS NOT NULL AND status = 'active' ORDER BY id`)
    .all<{ slug: string; name: string; city: string | null; osm_id: string; website_source: string | null; website: string | null; phone: string | null; hours: string | null }>();
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, '; ')}"`;
  const site = e.SITE_URL.replace(/\/$/, '');
  const lines = [
    '# Broward Spotlight listings matched to OpenStreetMap places. Contains information from OpenStreetMap, © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0: https://opendatacommons.org/licenses/odbl/',
    ['listing_url', 'name', 'city', 'osm_place', 'website_from_osm', 'phone', 'hours'].join(','),
    ...results.map((r) => [q(`${site}/business/${r.slug}`), q(r.name), q(r.city), q(`https://www.openstreetmap.org/${r.osm_id}`), q(r.website_source === 'osm' ? r.website : ''), q(r.phone), q(r.hours)].join(',')),
  ];
  return new Response(lines.join('\n') + '\n', { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'inline; filename="osm-matches.csv"', 'cache-control': 'public, max-age=86400' } });
};
