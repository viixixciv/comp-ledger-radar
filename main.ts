// Comp Ledger entrypoint. Reads the sealed snapshot, derives the board
// from named traded neighbours (lib/model.ts), and writes board.json,
// data.js, the static dashboard, the screenshots and — last — the dossier.
// Deterministic: no clock, no randomness, every sort has a slug tie-break,
// so two runs write the same bytes.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync,
  statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import { account, buildComps, farmPlan, flagsFor, validate, valueOf,
  GAS, WORKING_CAPITAL, type Snapshot } from './lib/model.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const inputArg = flag('--input') ?? '/input';
const inputFile = existsSync(inputArg) && statSync(inputArg).isDirectory()
  ? join(inputArg, 'snapshot.json') : inputArg;
const out = flag('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(out, { recursive: true });

const snap = JSON.parse(readFileSync(inputFile, 'utf8')) as Snapshot;
const watch = new Set(snap.watchlist);
const changes = snap.protocols.map(p => p.change_7d).filter((x): x is number => x !== null)
  .sort((a, b) => a - b);
const medianChange = changes.length % 2
  ? changes[changes.length >> 1]
  : (changes[changes.length / 2 - 1] + changes[changes.length / 2]) / 2;

const { buckets, screened, board: candidates } = account(snap);
const { comps, dropped, funnel, winsor } = buildComps(snap);
const round = (x: number, k = 4) => Math.round(x * 10 ** k) / 10 ** k;

const valued = candidates.map(p => {
  const v = valueOf(p, comps, snap.as_of, medianChange);
  const plan = farmPlan(p, v.family);
  const f = flagsFor(p, v, comps, watch.has(p.slug), plan);
  const ratios = v.fam.map(n => n.c.ratio).sort((a, b) => a - b);
  const q = (t: number) => ratios.length ? ratios[Math.floor(t * (ratios.length - 1))] : null;
  return { p, v, plan, f, iqr: [q(0.25), q(0.75)] as (number | null)[] };
}).sort((a, b) => b.v.value - a.v.value || a.p.slug.localeCompare(b.p.slug));

// Action is a budgeting label, not a launch claim: act first where the
// analog value is large AND the neighbours actually support it. A big
// number on grade-D evidence is a thing to verify, not to fund.
// Act is a budget label, so its gate is strict: grade A/B, a verified
// chain allowance, at least 90 tracked days, and no material flag (the
// cheapest-chain assumption is disclosed on every multi-chain row and is
// the only flag Act tolerates). Grade C/D is Verify however large the
// number — a big analog on one comp is a thing to check, not to fund.
const actionOf = (r: typeof valued[number]) =>
  (r.f.grade === 'A' || r.f.grade === 'B') && r.v.value >= 8_000_000 &&
    r.plan.verifiedChain && (r.v.ageDays ?? 0) >= 90 &&
    !r.f.flags.some(x => x !== 'cheapest-chain assumption') ? 'Act'
  : (r.f.grade === 'A' || r.f.grade === 'B') && r.v.value >= 4_000_000 ? 'Watch' : 'Verify';

const rows = valued.map((r, i) => ({
  slug: r.p.slug,
  name: r.p.name,
  rank: i + 1,
  implied_value_usd: r.v.value,
  farm_steps: r.plan.steps,
  category: r.p.category,
  family: r.v.family,
  chains: r.p.chains,
  tvl_usd: r.p.tvl_usd,
  change_7d: r.p.change_7d,
  listed_at: r.p.listed_at,
  tracked_days: r.v.ageDays,
  watchlist: watch.has(r.p.slug),
  token_status: 'records no token',
  evidence_grade: r.f.grade,
  same_category_comps: r.f.sameCat,
  action: actionOf(r),
  flags: r.f.flags,
  model: {
    ratio_used: round(r.v.ratio, 6),
    momentum_factor: round(r.v.momentum),
    tracking_age_factor: round(r.v.age),
    family_comps: r.v.familyComps,
    farthest_neighbour_distance: round(Math.max(...r.v.fam.map(n => n.d)), 2),
    neighbour_ratio_iqr: r.iqr.map(x => x === null ? null : round(x, 6)),
    arithmetic: `TVL ${r.p.tvl_usd} x neighbour ratio ${round(r.v.ratio, 6)} x momentum ${round(r.v.momentum)} x tracking-age ${round(r.v.age)}`,
    neighbours: r.v.fam.map(n => ({
      name: n.c.name, symbol: n.c.symbol, category: n.c.category,
      entity_tvl_usd: n.c.entity_tvl, mcap_usd: n.c.mcap_usd,
      ratio_raw: round(n.c.ratio, 6), ratio_used: round(n.c.ratio_used, 6),
      distance: round(n.d, 3), weight: round(n.w, 3),
      siblings_summed: n.c.siblings,
    })),
  },
  plan: { chain: r.plan.chain, allowance_per_tx_usd: r.plan.allowance,
    transactions: r.plan.txs, fees_usd: r.plan.fees,
    working_capital_usd: WORKING_CAPITAL, active_minutes: 75, hold_days: 14 },
}));

// Gate checks we can run ourselves, before writing anything.
const problems: string[] = [];
if (rows.length < 100) problems.push(`only ${rows.length} rows`);
if (new Set(rows.map(r => r.slug)).size !== rows.length) problems.push('duplicate slug');
for (const s of snap.watchlist)
  if (!rows.some(r => r.slug === s)) problems.push(`watchlist missing ${s}`);
rows.forEach((r, i) => {
  if (r.rank !== i + 1) problems.push(`rank gap at ${r.slug}`);
  if (i && rows[i - 1].implied_value_usd < r.implied_value_usd) problems.push('value rises');
  if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0) problems.push(`bad value ${r.slug}`);
  if (r.farm_steps.length < 3 || r.farm_steps.length > 12) problems.push(`steps ${r.slug}`);
  for (const s of r.farm_steps)
    if (s.trim().length < 20 || s.trim().length > 600) problems.push(`step length ${r.slug}`);
});
const accounted = Object.values(buckets).reduce((s, b) => s + b.length, 0);
if (accounted !== snap.protocols.length) problems.push(`accounting ${accounted}`);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }

const ledger = {
  as_of: snap.as_of, source: snap.source, floor_usd: snap.floor_usd,
  total: snap.protocols.length, watchlist_total: snap.watchlist.length,
  median_change_7d: round(medianChange, 4),
  buckets: Object.fromEntries(Object.entries(buckets).map(([k, b]) => [k, b.length])),
  screened: screened.map(s => ({ name: s.p.name, slug: s.p.slug,
    category: s.p.category, tvl_usd: s.p.tvl_usd, why: s.why })),
  implied_parent_rows: buckets.implied_parent.map(p => p.name),
  comp_funnel: funnel, winsor: winsor.map(x => round(x, 6)),
  dropped_outliers: dropped.map(c => ({ name: c.name, ratio: round(c.ratio, 2),
    tvl_usd: c.entity_tvl, mcap_usd: c.mcap_usd })),
  entity_repairs: comps.filter(c => c.siblings.length).map(c => ({
    name: c.name, row_tvl: c.tvl_usd, entity_tvl: c.entity_tvl,
    siblings: c.siblings, ratio_row: round((c.mcap_usd as number) / c.tvl_usd, 3),
    ratio_entity: round(c.ratio, 4) })),
  validation: validate(comps, snap.as_of, medianChange),
  gas: GAS, working_capital: WORKING_CAPITAL,
  comps: comps.map(c => ({ name: c.name, symbol: c.symbol, category: c.category,
    family: c.family, entity_tvl: c.entity_tvl, mcap_usd: c.mcap_usd,
    ratio: round(c.ratio, 6), ratio_used: round(c.ratio_used, 6) }))
    .sort((a, b) => b.entity_tvl - a.entity_tvl),
  traded: buckets.token_recorded.length,
};

writeFileSync(join(out, 'board.json'), JSON.stringify({ rows }, null, 1) + '\n');
writeFileSync(join(out, 'data.js'),
  `window.RADAR=${JSON.stringify({ rows, ledger })};\n`);

for (const dir of ['dashboard', 'screenshots']) {
  mkdirSync(join(out, dir), { recursive: true });
  for (const name of readdirSync(join(here, dir)).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(here, dir, name);
    if (statSync(src).isFile()) copyFileSync(src, join(out, dir, name));
  }
}
const shots = readdirSync(join(out, 'screenshots')).filter(n => !n.startsWith('.'));
if (shots.length < 3) { console.error(`only ${shots.length} screenshots`); process.exit(1); }

writeFileSync(join(out, 'dossier.json'), buildDossier(out, {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
}));
console.log(`rows=${rows.length} watchlist=${rows.filter(r => r.watchlist).length}` +
  ` comps=${comps.length} accounted=${accounted}/${snap.protocols.length}` +
  ` act=${rows.filter(r => r.action === 'Act').length}` +
  ` watch=${rows.filter(r => r.action === 'Watch').length}` +
  ` grades=${['A', 'B', 'C', 'D'].map(g => g + rows.filter(r => r.evidence_grade === g).length).join('/')}`);
