// Shared by the tool pages: runs at build time for the first paint and again in the
// browser when a field changes, so the static HTML and the live table always agree.
import raw from '../data/prices.json';

export interface Tier {
  over: number;
  input: number;
  cached: number;
  output: number;
}
export interface Model {
  id: string;
  provider: string;
  name: string;
  input: number;
  cached: number;
  output: number;
  tier?: Tier;
  tokenizer?: 'new' | 'old';
  note?: string;
}
export interface Provider {
  id: string;
  name: string;
  source: string;
  checked: string;
  state: 'current' | 'older';
  note: string;
}
export interface Prices {
  updated: string;
  unit: string;
  providers: Provider[];
  models: Model[];
}

export const prices = raw as unknown as Prices;

export const esc = (s: string): string =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

export function money(n: number): string {
  if (n > 0 && n < 0.0001) return '<$0.0001';
  if (n >= 1000) return '$' + Math.round(n).toLocaleString('en-US');
  if (n >= 1) return '$' + n.toFixed(2);
  if (n >= 0.01) return '$' + n.toFixed(3);
  return '$' + n.toFixed(4);
}

/** Price per 1M tokens, with at least two decimals unless the value is whole. */
export function trim(n: number): string {
  const s = String(+n.toFixed(3));
  if (!s.includes('.')) return s;
  return s.split('.')[1].length < 2 ? s + '0' : s;
}

export const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');

export const providerName = (id: string): string => prices.providers.find((p) => p.id === id)?.name ?? id;

/** Long-context rates replace the base rates once a prompt passes the model's threshold. */
export function priceFor(m: Model, inputTokens: number): Tier | Model {
  return m.tier && inputTokens > m.tier.over ? m.tier : m;
}

/* ---------------------------------------------------------------- cost calculator */

export interface CostState {
  req: number;
  inp: number;
  out: number;
  cache: number; // percent of input read from cache, 0-100
  batch: boolean;
  providers: string[];
}

export const ALL_PROVIDERS = prices.providers.map((p) => p.id);

export const PRESETS: Record<string, Omit<CostState, 'providers'>> = {
  chatbot: { req: 50000, inp: 1500, out: 300, cache: 40, batch: false },
  rag: { req: 20000, inp: 6000, out: 400, cache: 0, batch: false },
  agent: { req: 3000, inp: 120000, out: 10000, cache: 85, batch: false },
  batch: { req: 200000, inp: 3000, out: 250, cache: 0, batch: true }
};

export const DEFAULT_COST: CostState = { ...PRESETS.chatbot, providers: ALL_PROVIDERS };

export function costTable(s: CostState): { big: string; sub: string; rows: string } {
  const share = Math.min(100, Math.max(0, s.cache)) / 100;
  const rows = prices.models
    .filter((m) => s.providers.includes(m.provider))
    .map((m) => {
      const p = priceFor(m, s.inp);
      const cached = s.inp * share;
      const fresh = s.inp - cached;
      let per = (fresh * p.input + cached * p.cached + s.out * p.output) / 1e6;
      if (s.batch) per *= 0.5;
      return { m, p, per, month: per * s.req, long: p !== m };
    })
    .sort((a, b) => a.month - b.month);

  if (!rows.length) {
    return { big: 'No provider selected', sub: 'Turn on at least one provider above.', rows: '<tr><td colspan="5">No rows to show.</td></tr>' };
  }
  const lo = rows[0];
  const hi = rows[rows.length - 1];
  const big = `${money(lo.month)} to ${money(hi.month)} a month`;
  const sub =
    `Lowest is ${lo.m.name} (${providerName(lo.m.provider)}); highest is ${hi.m.name}. ` +
    `${rows.length} models, ${s.req.toLocaleString('en-US')} requests, ${s.inp.toLocaleString('en-US')} tokens in and ` +
    `${s.out.toLocaleString('en-US')} out each${s.batch ? ', batch pricing' : ''}.`;

  const html = rows
    .map((r) => {
      const w = hi.month > 0 ? Math.max(2, (r.month / hi.month) * 100) : 0;
      const ratio = lo.month > 0 ? r.month / lo.month : null;
      const vs = ratio === null ? '&ndash;' : ratio < 1.05 ? '1&times;' : ratio.toFixed(ratio < 10 ? 1 : 0) + '&times;';
      return (
        `<tr><td><span class="t-nm">${esc(r.m.name)}</span>` +
        (r.month === lo.month ? '<span class="t-tag t-tag--low">Lowest</span>' : '') +
        (r.long ? '<span class="t-tag">Long-context rate</span>' : '') +
        `<span class="t-sub">${esc(providerName(r.m.provider))}${r.m.note ? ' · ' + esc(r.m.note) : ''}</span></td>` +
        `<td class="t-num">$${trim(r.p.input)} / $${trim(r.p.output)}</td>` +
        `<td class="t-num">${money(r.per)}</td>` +
        `<td class="t-num">${money(r.month)}<div class="t-bar"><i style="width:${w.toFixed(1)}%"></i></div></td>` +
        `<td class="t-num">${vs}</td></tr>`
      );
    })
    .join('');
  return { big, sub, rows: html };
}

/* ---------------------------------------------------------------- token estimator */

export type TextKind = 'prose' | 'code' | 'latin' | 'cjk';
export const CHARS_PER_TOKEN: Record<TextKind, number> = { prose: 4, code: 3.2, latin: 3, cjk: 1.6 };

export interface TokenState {
  text: string;
  kind: TextKind;
  sends: number;
}

export const SAMPLE_TEXT =
  'Report what you checked and what you could not. Lead with the outcome. The person acts on your report, so a claim they cannot tell ' +
  'apart from a guess is a risk to them, even when it happens to be right. Open with the result in one or two sentences, say how you know, ' +
  'and put limits that change what the person gets before the details.';

export const DEFAULT_TOKENS: TokenState = { text: SAMPLE_TEXT, kind: 'prose', sends: 10000 };

export function tokenTable(s: TokenState): { chars: string; words: string; tok: string; range: string; rows: string } {
  const chars = Array.from(s.text).length;
  const words = (s.text.trim().match(/\S+/g) || []).length;
  const base = chars / (CHARS_PER_TOKEN[s.kind] || 4);
  const rows = prices.models
    .map((m) => {
      const est = base * (m.tokenizer === 'new' ? 1.3 : 1);
      const per = (est * priceFor(m, est).input) / 1e6;
      return { m, est, per, total: per * s.sends };
    })
    .sort((a, b) => a.total - b.total)
    .map(
      (r) =>
        `<tr><td><span class="t-nm">${esc(r.m.name)}</span><span class="t-sub">${esc(providerName(r.m.provider))}${
          r.m.tokenizer === 'new' ? ' · +30% tokens' : ''
        }</span></td><td class="t-num">${fmt(r.est)}</td><td class="t-num">${money(r.per)}</td><td class="t-num">${money(r.total)}</td></tr>`
    )
    .join('');
  return { chars: fmt(chars), words: fmt(words), tok: fmt(base), range: `${fmt(base * 0.85)}–${fmt(base * 1.25)}`, rows };
}

/* ---------------------------------------------------------------- machine-readable twin */

export function pricesMarkdown(): string {
  const names = Object.fromEntries(prices.providers.map((p) => [p.id, p.name]));
  let md = `# Model prices\n\nUSD per 1M tokens. Standard processing. Updated ${prices.updated}.\n\n`;
  for (const p of prices.providers) {
    md += `- ${p.name}: checked ${p.checked} (${p.state}). Source: ${p.source}. ${p.note}\n`;
  }
  md +=
    '\nCost per request = (uncached input * input price + cached input * cached price + output * output price) / 1,000,000. ' +
    "If input tokens exceed a model's long-context threshold its `tier` prices replace the base prices. Batch halves every price. " +
    'Excluded: cache writes, cache storage, search and tool fees, fast modes, data residency surcharges.\n\n';
  md += '| Provider | Model | Input | Cached input | Output | Long-context rates | Note |\n|---|---|---|---|---|---|---|\n';
  for (const m of prices.models) {
    const t = m.tier;
    const tt = t ? `over ${t.over.toLocaleString('en-US')} input tokens: ${t.input} / ${t.cached} / ${t.output}` : '';
    md += `| ${names[m.provider]} | ${m.name} | ${m.input} | ${m.cached} | ${m.output} | ${tt} | ${m.note ?? ''} |\n`;
  }
  md += '\nMachine-readable version: https://buzzwin.com/prices.json\n';
  return md;
}
