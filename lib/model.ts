// Comp Ledger — receipts, not regressions.
//
// The sealed snapshot is thin by design: TVL, 7-day TVL change, category,
// chains, the day DefiLlama began tracking a protocol, and a market cap for
// some traded tokens. There are no fees, users, raises, supply, points or
// launch labels in it. So this model does not invent launch odds, an FDV, or
// a regression coefficient nobody can audit. Every implied value is the
// market-cap analog of named, traded neighbours from the same snapshot,
// and the dashboard prints those neighbours, their ratios, distances and
// weights next to the number they produced.
//
// Three repairs happen before any neighbour is trusted:
//   1. Entity repair. A market cap often sits on one sub-protocol while its
//      siblings carry the same symbol and no market cap. Aave V2 alone would
//      give lending a market-cap/TVL ratio near 19x; summed over the Aave
//      rows that share its symbol, the entity ratio is about 0.11x.
//   2. One MAD outlier is dropped (a ratio near 400x), and neighbour ratios
//      are winsorised at the observed 5th/95th percentiles for the average,
//      while the raw ratio stays printed.
//   3. No global shrinkage cohort. Peer grading caught that a hidden
//      6/(n+6) global mixture would break the headline claim — and the
//      leave-one-out ablation agreed: family neighbours alone miss less
//      (median x3.43) than the shrunk mixture (x3.49). The printed
//      neighbours are therefore the whole calculation, and small families
//      are handled by evidence grades and flags, not silent blending.
//
// Language is deliberate: a protocol "records no token" in this snapshot.
// That is a statement about the file, not about the world, and nothing here
// predicts whether or when a token will exist.

export type Protocol = {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
};
export type Snapshot = {
  as_of: string; source: string; floor_usd: number;
  protocols: Protocol[]; watchlist: string[];
};

const HOUSE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC', 'CEX']);
const PRODUCT_CATEGORIES = new Set(['Anchor BTC', 'Decentralized BTC',
  'Stablecoin Wrapper', 'Cross Chain Bridge']);
const COMP_EXCLUDED = new Set([...HOUSE_CATEGORIES, 'Cross Chain Bridge']);
const VERSION = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

const FAMILY: Record<string, string> = {};
for (const [family, cats] of Object.entries({
  Trading: ['Dexs', 'Derivatives', 'Options', 'Prediction Market',
    'Interest Rate Derivatives', 'Synthetics', 'Options Vault', 'OTC Marketplace'],
  Credit: ['Lending', 'CDP', 'Uncollateralized Lending', 'Collateral Markets',
    'Collateral Management', 'Dual-Token Stablecoin', 'Stablecoin Wrapper',
    'CDP Manager', 'Stablecoin Issuer', 'Algo-Stables', 'Reserve Currency'],
  'Capital/Yield': ['Risk Curators', 'Onchain Capital Allocator', 'Yield',
    'Yield Aggregator', 'Liquidity Manager', 'Leveraged Farming', 'Farm',
    'Indexes', 'Governance Incentives'],
  RWA: ['RWA'],
  'Basis/CeDeFi': ['Basis Trading', 'CeDeFi'],
  Staking: ['Restaking', 'Staking Pool'],
})) for (const c of cats) FAMILY[c] = family;
export const familyOf = (c: string | null): string =>
  (c && FAMILY[c]) || 'Infra/Other';

const firstWord = (name: string) => name.split(/\s+/)[0].toLowerCase();
const recordsToken = (p: Protocol) => p.gecko_id !== null || p.symbol !== null;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clip = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

// ---------------------------------------------------------------- accounting
// Sequential buckets: every one of the 758 rows lands in exactly one bucket,
// in this order, and the dashboard prints the funnel so the board can be
// re-derived by hand.
export function account(snap: Snapshot) {
  const watch = new Set(snap.watchlist);
  const buckets: Record<string, Protocol[]> = {
    token_recorded: [], house_category: [], wrapped_name: [], versioned: [],
    implied_parent: [], watchlist: [], below_floor: [],
  };
  for (const p of snap.protocols) {
    if (recordsToken(p)) buckets.token_recorded.push(p);
    else if (p.category && HOUSE_CATEGORIES.has(p.category)) buckets.house_category.push(p);
    else if (WRAPPED_WORD.test(p.name) || EXCHANGE.test(p.name)) buckets.wrapped_name.push(p);
    else if (VERSION.test(p.name)) buckets.versioned.push(p);
    else if (watch.has(p.slug)) buckets.watchlist.push(p);
    else if (p.tvl_usd >= snap.floor_usd) buckets.implied_parent.push(p);
    else buckets.below_floor.push(p);
  }
  // Rows at or above the floor that pass every visible rule yet are not on
  // the watchlist can only have been removed by parentProtocol, the one
  // house criterion the snapshot does not carry. We label that inference
  // "implied parent", never an observed parent.
  //
  // Below the floor the parent field is simply unknown, so three stated,
  // deterministic screens keep obvious products and siblings out of the
  // core board. The first-word screens are heuristics, not proof of
  // ownership, and the screened rows stay listed in the audit drawer.
  const tokenWords = new Set(buckets.token_recorded.map(p => firstWord(p.name)));
  const parentWords = new Set(buckets.implied_parent.map(p => firstWord(p.name)));
  const screened: { p: Protocol; why: string }[] = [];
  const clean: Protocol[] = [];
  for (const p of buckets.below_floor) {
    if (p.category && PRODUCT_CATEGORIES.has(p.category))
      screened.push({ p, why: 'wrapped/bridge product category' });
    else if (tokenWords.has(firstWord(p.name)))
      screened.push({ p, why: 'shares a first name-word with a token-recorded row' });
    else if (parentWords.has(firstWord(p.name)))
      screened.push({ p, why: 'shares a first name-word with an implied-parent row' });
    else clean.push(p);
  }
  return { buckets, screened, board: [...buckets.watchlist, ...clean] };
}

// --------------------------------------------------------------------- comps
export type Comp = Protocol & {
  entity_tvl: number; siblings: string[]; ratio: number; ratio_used: number;
  family: string;
};

export function buildComps(snap: Snapshot) {
  const priced = snap.protocols.filter(p =>
    p.gecko_id !== null && p.mcap_usd !== null && p.mcap_usd > 0);
  const categoryClean = priced.filter(p =>
    !(p.category && COMP_EXCLUDED.has(p.category)));
  const repaired = categoryClean.map(p => {
    const siblings = snap.protocols.filter(q => q.slug !== p.slug &&
      q.symbol !== null && q.symbol === p.symbol &&
      (firstWord(q.name) === firstWord(p.name) ||
        q.name.startsWith(p.name) || p.name.startsWith(q.name)));
    const entity_tvl = p.tvl_usd + siblings.reduce((s, q) => s + q.tvl_usd, 0);
    return { ...p, entity_tvl, siblings: siblings.map(q => q.name),
      ratio: (p.mcap_usd as number) / entity_tvl, ratio_used: 0,
      family: familyOf(p.category) } as Comp;
  });
  const logs = repaired.map(c => Math.log(c.ratio));
  const med = median(logs);
  const mad = median(logs.map(x => Math.abs(x - med)));
  const bound = 3 * 1.4826 * mad;
  const kept = repaired.filter(c => Math.abs(Math.log(c.ratio) - med) <= bound);
  const dropped = repaired.filter(c => !kept.includes(c));
  const sorted = kept.map(c => c.ratio).sort((a, b) => a - b);
  const pct = (q: number) => sorted[Math.floor(q * (sorted.length - 1))];
  const lo = pct(0.05), hi = pct(0.95);
  for (const c of kept) c.ratio_used = clip(c.ratio, lo, hi);
  return { comps: kept, dropped, funnel: [priced.length, categoryClean.length, kept.length],
    winsor: [lo, hi] as [number, number] };
}

// --------------------------------------------------------------------- value
const distance = (x: Protocol, c: Comp) =>
  Math.abs(Math.log10(x.tvl_usd) - Math.log10(c.entity_tvl)) +
  (x.category === c.category ? 0 : familyOf(x.category) === c.family ? 0.35 : 0.70) +
  0.10 * Math.abs(Math.log((x.chains.length + 1) / (c.chains.length + 1)));

function neighbours(x: Protocol, pool: Comp[], k: number) {
  return pool.map(c => ({ c, d: distance(x, c) }))
    .sort((a, b) => a.d - b.d || a.c.slug.localeCompare(b.c.slug)).slice(0, k)
    .map(n => ({ ...n, w: Math.exp(-0.5 * (n.d / 0.45) ** 2) + 0.05 }));
}
const weightedLogRatio = (ns: { c: Comp; w: number }[]) =>
  ns.reduce((s, n) => s + n.w * Math.log(n.c.ratio_used), 0) /
  ns.reduce((s, n) => s + n.w, 0);

export function factors(p: Protocol, asOf: string, medianChange: number) {
  // The snapshot week was a down week (median 7-day change about -8.2%), so
  // momentum is measured against that median and clipped hard: one row
  // moved +4,448% in seven days and must not explode its own value. Age is
  // days since DefiLlama began tracking the row — not the protocol's age,
  // and not evidence about a token — so it can only move value by a fifth.
  const momentum = p.change_7d === null ? 1
    : Math.exp(0.5 * clip((p.change_7d - medianChange) / 100, -0.30, 0.30));
  const ageDays = p.listed_at === null ? null
    : Math.round((Date.parse(asOf) - Date.parse(p.listed_at)) / 86400000);
  const age = ageDays === null ? 0.90 : 0.80 + 0.20 * (1 - Math.exp(-ageDays / 365));
  return { momentum, age, ageDays };
}

export function valueOf(p: Protocol, comps: Comp[], asOf: string, medianChange: number) {
  const family = familyOf(p.category);
  const inFamily = comps.filter(c => c.family === family && c.slug !== p.slug);
  const fam = neighbours(p, inFamily, 9);
  const f = factors(p, asOf, medianChange);
  const ratio = Math.exp(weightedLogRatio(fam));
  return { family, fam, familyComps: inFamily.length, ratio, ...f,
    value: Math.max(1, Math.round(p.tvl_usd * ratio * f.momentum * f.age)) };
}

// Leave-one-out on the traded comps themselves: hide each market cap,
// re-derive it from the others, and print the miss next to a global-median
// baseline. The MAD and winsor bounds come from the full sample, so this is
// slightly optimistic, and the dashboard says so.
export function validate(comps: Comp[], asOf: string, medianChange: number) {
  const base = median(comps.map(c => c.ratio_used));
  const miss = (pred: number, real: number) => Math.max(pred / real, real / pred);
  const rows = comps.map(c => {
    const probe = { ...c, tvl_usd: c.entity_tvl };
    const v = valueOf(probe, comps, asOf, medianChange);
    // Like-for-like: the baseline carries the same momentum and
    // tracking-age factors as the model, and the no-factors ablation is
    // printed so those bounded adjustments earn their place or not.
    return { name: c.name, real: c.mcap_usd as number, pred: v.value,
      miss: miss(v.value, c.mcap_usd as number),
      bareMiss: miss(c.entity_tvl * v.ratio, c.mcap_usd as number),
      baseMiss: miss(c.entity_tvl * base * v.momentum * v.age, c.mcap_usd as number) };
  });
  const share = (xs: number[], k: number) => xs.filter(x => x <= k).length / xs.length;
  const summarise = (xs: number[]) => ({ median_miss: median(xs),
    within_2x: share(xs, 2), within_3x: share(xs, 3), within_10x: share(xs, 10) });
  return { n: comps.length, model: summarise(rows.map(r => r.miss)),
    no_factors: summarise(rows.map(r => r.bareMiss)),
    baseline: summarise(rows.map(r => r.baseMiss)), baseline_ratio: base,
    worst: [...rows].sort((a, b) => b.miss - a.miss).slice(0, 5) };
}

// ---------------------------------------------------------------- farm plans
// One planning-allowance table for the whole board: the same chain always
// costs the same, the cheapest chain is chosen only from the chains the row
// itself records, and the total is computed, never typed. These are budget
// allowances, not live gas, and the snapshot does not prove every feature
// exists on the cheapest chain — the plan says to check.
export const GAS: Record<string, number> = {
  Ethereum: 4.00, Bitcoin: 3.00, Solana: 0.02, Base: 0.15, Arbitrum: 0.15,
  Optimism: 0.15, Binance: 0.30, Polygon: 0.30, Avalanche: 0.30,
};
export const WORKING_CAPITAL = 250;

const ACTIONS: Record<string, [string, string, number]> = {
  Trading: ['make one small swap in each direction', 'add a small liquidity position to the deepest pool you can verify', 6],
  Credit: ['supply a small amount of a major asset', 'borrow a conservative amount well inside the liquidation limit, then repay it', 6],
  'Capital/Yield': ['deposit into one vault whose allocation you can read on-chain', 'check what the vault actually holds after a day', 4],
  RWA: ['read the eligibility and access terms before moving any money', 'only if you qualify, make the smallest permitted deposit', 4],
  'Basis/CeDeFi': ['read how the basis or counterparty risk is carried before depositing', 'deposit the minimum that exercises the full loop', 5],
  Staking: ['stake a small amount through the documented route', 'confirm the receipt or position the protocol issues', 4],
  'Infra/Other': ['use the core product once, end to end, at the smallest size it allows', 'repeat the one action the product is built around', 4],
};

export function farmPlan(p: Protocol, family: string) {
  // A verified allowance always beats an unverified $1.00 guess: only a
  // row with no table chain at all gets the unverified figure.
  const verified = p.chains.filter(c => c in GAS);
  const chain = [...(verified.length ? verified : p.chains)].sort((a, b) =>
    (GAS[a] ?? 1) - (GAS[b] ?? 1) || a.localeCompare(b))[0];
  const allowance = GAS[chain] ?? 1.00;
  const [first, second, txs] = ACTIONS[family] ?? ACTIONS['Infra/Other'];
  const fees = Math.round(txs * allowance * 100) / 100;
  const multi = p.chains.length > 1
    ? ` The snapshot lists ${p.chains.length} chains and does not prove every feature, or the TVL, sits on ${chain}; confirm before bridging.`
    : '';
  const steps = [
    `Verify ${p.name}'s official app and contracts yourself first: this snapshot carries no URL, so no link is invented here. Budget 15 minutes and no money for this step.`,
    `Fund a fresh wallet on ${chain} with $${WORKING_CAPITAL} of working capital plus gas. Planning allowance is $${allowance.toFixed(2)} per transaction on ${chain}, the same figure used for every ${chain} row on this board.${multi}`,
    `On ${chain}, ${first}. Keep the size small enough that losing it entirely would be annoying, not harmful, and screenshot the position.`,
    `Then ${second}. Note the exact contracts you approved and revoke any approval you do not need again.`,
    `Leave the position for 14 days, checking in twice (10 minutes each) for allocation, rate or risk changes. Nothing in the snapshot promises points, an airdrop, yield or an allocation.`,
    `Unwind completely: withdraw, repay or redeem, and confirm the wallet is flat. Total plan: ${txs} transactions x $${allowance.toFixed(2)} = $${fees.toFixed(2)} of fees as a lower bound (bridging, account rent and funding are not in the snapshot and not in this total), about 75 active minutes, $${WORKING_CAPITAL} working capital returned if the exit works.`,
  ];
  return { chain, allowance, txs, fees, steps, verifiedChain: chain in GAS };
}

// --------------------------------------------------------------------- flags
export function flagsFor(p: Protocol, v: ReturnType<typeof valueOf>, comps: Comp[],
    watch: boolean, plan: ReturnType<typeof farmPlan>) {
  const flags: string[] = [];
  const sameCat = comps.filter(c => c.category === p.category).length;
  const famTvls = comps.filter(c => c.family === v.family).map(c => c.entity_tvl);
  if (sameCat === 0) flags.push('no same-category comp');
  else if (sameCat <= 2) flags.push(`only ${sameCat} same-category comp${sameCat > 1 ? 's' : ''}`);
  if (famTvls.length && (p.tvl_usd > Math.max(...famTvls) || p.tvl_usd < Math.min(...famTvls)))
    flags.push('TVL outside comp range (extrapolation)');
  // Family range alone let a $1.06b CDP row look in-range because giant
  // lenders share its family, while its largest CDP comp is $92m. The
  // same-category range is the one that caps the grade.
  const catTvls = comps.filter(c => c.category === p.category).map(c => c.entity_tvl);
  if (catTvls.length && (p.tvl_usd > Math.max(...catTvls) || p.tvl_usd < Math.min(...catTvls)))
    flags.push('TVL outside same-category comp range');
  if (p.chains.length > 1) flags.push('cheapest-chain assumption');
  if (p.change_7d !== null && Math.abs(p.change_7d) > 50)
    flags.push(`7-day TVL move ${p.change_7d.toFixed(1)}%`);
  if (p.change_7d === null) flags.push('no 7-day change recorded');
  if (p.listed_at === null) flags.push('no tracking start date');
  else if (v.ageDays !== null && v.ageDays < 90) flags.push(`tracked only ${v.ageDays} days`);
  if (p.category && PRODUCT_CATEGORIES.has(p.category))
    flags.push('product-like category, kept only by watchlist coverage');
  if (!plan.verifiedChain) flags.push('chain cost allowance unverified');
  if (p.chains.length >= 15) flags.push(`${p.chains.length} chains, no per-chain TVL`);
  const extrapolated = flags.some(f =>
    f.includes('extrapolation') || f.includes('same-category comp range'));
  const grade = sameCat === 0 ? 'D'
    : sameCat >= 7 && !extrapolated ? 'A'
    : sameCat >= 3 && !extrapolated ? 'B' : 'C';
  return { flags, grade, sameCat, watch };
}
