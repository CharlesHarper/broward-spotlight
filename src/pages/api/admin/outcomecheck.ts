import type { APIRoute } from 'astro';
import { env } from '../../../lib/util';
import { inspectionOutcome, outcomeSql, countOutcomes, passRate } from '../../../lib/shared';

/**
 * Read-only audit of how inspections are counted. For every result wording in the state's records it shows how many
 * visits carry it, the badge colour, and the outcome it is counted as, and flags any wording where the database rule
 * and the code rule disagree (there should be none). It also gives the pass rate for the last 90 days the old way (by
 * green badges) next to the way the site counts now (by outcome), county-wide and for each city, so the size of the
 * Dec 29, 2026 correction can be seen.
 */
export const GET: APIRoute = async ({ locals }) => {
  const db = env(locals).DB;
  const out = outcomeSql('i.disposition');
  const [food, lodging, cities] = await db.batch([
    db.prepare(`SELECT i.disposition, i.tone, ${out} AS outcome, COUNT(*) AS n, SUM(i.date >= date('now', '-90 days')) AS n90 FROM inspections i GROUP BY i.disposition, i.tone ORDER BY n DESC`),
    db.prepare(`SELECT i.disposition, i.tone, ${out} AS outcome, COUNT(*) AS n, SUM(i.date >= date('now', '-90 days')) AS n90 FROM lodging_inspections i GROUP BY i.disposition, i.tone ORDER BY n DESC`),
    db.prepare(`SELECT b.city_slug AS city, ${out} AS outcome, COUNT(*) AS n, SUM(i.tone = 'ok') AS green FROM inspections i JOIN businesses b ON b.id = i.business_id
      WHERE i.date >= date('now', '-90 days') AND b.city_slug IS NOT NULL GROUP BY b.city_slug, outcome`),
  ]).catch(async () => [
    await db.prepare(`SELECT i.disposition, i.tone, ${out} AS outcome, COUNT(*) AS n, SUM(i.date >= date('now', '-90 days')) AS n90 FROM inspections i GROUP BY i.disposition, i.tone ORDER BY n DESC`).all(),
    { results: [] },
    await db.prepare(`SELECT b.city_slug AS city, ${out} AS outcome, COUNT(*) AS n, SUM(i.tone = 'ok') AS green FROM inspections i JOIN businesses b ON b.id = i.business_id
      WHERE i.date >= date('now', '-90 days') AND b.city_slug IS NOT NULL GROUP BY b.city_slug, outcome`).all(),
  ]);
  type W = { disposition: string | null; tone: string | null; outcome: string; n: number; n90: number };
  const wordings = (rows: unknown[]) => (rows as W[]).map((r) => ({ wording: r.disposition, visits: r.n, last_90_days: r.n90, badge: r.tone, counted_as: r.outcome, code_agrees: inspectionOutcome(r.disposition) === r.outcome }));
  const f = wordings(food.results), l = wordings(lodging.results);
  const by: Record<string, { rows: { outcome: string; n: number }[]; green: number }> = {};
  for (const r of cities.results as { city: string; outcome: string; n: number; green: number }[]) { const c = (by[r.city] ??= { rows: [], green: 0 }); c.rows.push(r); c.green += Number(r.green) || 0; }
  const cityRows = Object.entries(by).map(([city, v]) => { const c = countOutcomes(v.rows); return { city, visits: c.total, passed: c.passed, warnings: c.flagged, closed_visits: c.closed, no_result: c.unknown, pass_rate_now: passRate(c), pass_rate_by_green_badge: c.total ? Math.round((v.green / c.total) * 100) : null, reopening_passes_moved: c.passed - v.green }; })
    .sort((a, b) => b.visits - a.visits);
  const all = countOutcomes(cityRows.map((r) => [{ outcome: 'passed', n: r.passed }, { outcome: 'flagged', n: r.warnings }, { outcome: 'closed', n: r.closed_visits }, { outcome: 'unknown', n: r.no_result }]).flat());
  const green = Object.values(by).reduce((a, v) => a + v.green, 0);
  return Response.json({
    rule_disagreements: [...f, ...l].filter((w) => !w.code_agrees).length,
    unrecognised_wordings: [...f, ...l].filter((w) => w.counted_as === 'unknown' && w.wording).map((w) => ({ wording: w.wording, visits: w.visits })),
    county_last_90_days: { visits: all.total, passed: all.passed, warnings: all.flagged, closed_visits: all.closed, no_result: all.unknown, pass_rate_now: passRate(all), pass_rate_by_green_badge: all.total ? Math.round((green / all.total) * 100) : null, reopening_passes_moved: all.passed - green },
    cities_last_90_days: cityRows,
    food_wordings: f, lodging_wordings: l,
  }, { headers: { 'cache-control': 'no-store' } });
};
