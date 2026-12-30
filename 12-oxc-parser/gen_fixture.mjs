#!/usr/bin/env node
// Deterministic generator for 12-oxc-parser benchmark fixture (~200 KB valid TSX + ES2024).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function buildBlock(i) {
  const limit = (i % 7) + 4;
  const minScore = (i % 5) + 1;
  const syncCap = (i % 4) + 3;
  const ver = i + 1;
  const factor = `${1 + (i % 3)}.${(i % 9) + 1}`;
  return [
    `import { createStore_${i}, formatMetric_${i} as fmt_${i} } from './runtime/mod_${i}';`,
    `import type { StoreConfig_${i}, MetricEntry_${i} } from './types/mod_${i}';`,
    `interface ItemRecord_${i} {`,
    `  readonly id: string;`,
    `  label: string;`,
    `  score: number;`,
    `  tags?: readonly string[];`,
    `  meta: Record<string, number | boolean>;`,
    `}`,
    `type StatusKind_${i} = 'idle' | 'loading' | 'ready' | 'error';`,
    `type MappedFlags_${i}<T extends object> = {`,
    `  readonly [K in keyof T]?: T[K] extends number ? number : string;`,
    `};`,
    `export interface PanelProps_${i} {`,
    `  title: string;`,
    `  items: readonly ItemRecord_${i}[];`,
    `  status: StatusKind_${i};`,
    `  onSelect?: (id: string, index: number) => void;`,
    `}`,
    `export type PanelState_${i} = {`,
    `  active: boolean;`,
    `  count: number;`,
    `  label: \`panel_\${number}\`;`,
    `  flags: MappedFlags_${i}<ItemRecord_${i}>;`,
    `  extra?: MetricEntry_${i};`,
    `};`,
    `class DataController_${i} {`,
    `  #cache: Map<string, ItemRecord_${i}> = new Map();`,
    `  readonly prefix: string;`,
    `  static version: number = ${ver};`,
    `  constructor(prefix: string) {`,
    `    this.prefix = prefix;`,
    `  }`,
    `  get size(): number {`,
    `    return this.#cache.size;`,
    `  }`,
    `  async sync(entries: readonly ItemRecord_${i}[], limit: number = ${limit}): Promise<number> {`,
    `    let total = 0;`,
    `    for (const { id, score, tags = [] } of entries) {`,
    `      const nextScore = (score ?? 0) + tags.length;`,
    `      this.#cache.set(\`\${this.prefix}:\${id}\`, {`,
    `        id,`,
    `        label: \`item-\${id}\`,`,
    `        score: nextScore,`,
    `        tags,`,
    `        meta: { rank: total, active: true },`,
    `      });`,
    `      total += 1;`,
    `      if (total >= limit) {`,
    `        break;`,
    `      }`,
    `    }`,
    `    return total;`,
    `  }`,
    `}`,
    `async function computeSummary_${i}<T extends ItemRecord_${i}>(rows: readonly T[], factor: number): Promise<{ total: number; top: string }> {`,
    `  const list = [...rows];`,
    `  let acc = 0;`,
    `  for (const row of list) {`,
    `    const val = await Promise.resolve(row.score * factor);`,
    `    acc += val;`,
    `  }`,
    `  const first = list[0]?.label ?? 'empty';`,
    `  return { total: acc, top: \`\${first}:\${list.length}\` };`,
    `}`,
    `const PanelView_${i} = ({ title, items, status, onSelect }: PanelProps_${i}): JSX.Element => {`,
    `  const filtered = items.filter((it) => it.score >= ${minScore});`,
    `  const badge = status === 'ready' ? 'ok' : 'wait';`,
    `  return (`,
    `    <section className="panel-box" data-testid="panel-${i}" data-status={badge}>`,
    `      <header>`,
    `        <h2>{title}</h2>`,
    `        <span>{\`\${filtered.length} rows\`}</span>`,
    `      </header>`,
    `      <ul>`,
    `        {filtered.map((item, idx) => (`,
    `          <li key={item.id} onClick={() => onSelect?.(item.id, idx)}>`,
    `            <strong>{item.label}</strong>`,
    `            <em>{item.score}</em>`,
    `          </li>`,
    `        ))}`,
    `      </ul>`,
    `      <>{filtered.length === 0 ? <div className="empty" /> : null}</>`,
    `    </section>`,
    `  );`,
    `};`,
    `export const runPipeline_${i} = async (cfg: StoreConfig_${i}, input: readonly ItemRecord_${i}[]): Promise<PanelState_${i}> => {`,
    `  const ctrl = new DataController_${i}(cfg.namespace ?? 'ns_${i}');`,
    `  const count = await ctrl.sync(input, ${syncCap});`,
    `  const summary = await computeSummary_${i}(input, ${factor});`,
    `  const tag = fmt_${i}(summary.total, summary.top);`,
    `  return {`,
    `    active: count > 0 && tag.length > 0,`,
    `    count,`,
    `    label: \`panel_\${count}\` as \`panel_\${number}\`,`,
    `    flags: { score: count },`,
    `  };`,
    `};`,
    `export { PanelView_${i}, DataController_${i} };`,
    `enum ModeFlag_${i} {`,
    `  Off = 0,`,
    `  Fast = 1,`,
    `  Strict = 2,`,
    `}`,
    `createStore_${i}(PanelView_${i}, ModeFlag_${i}.Fast);`,
  ].join('\n');
}

const BLOCKS = 62;
const parts = [];
for (let i = 0; i < BLOCKS; i++) {
  parts.push(buildBlock(i));
}
const source = parts.join('\n\n') + '\n';
const buf = Buffer.from(source, 'utf8');
writeFileSync(OUT_PATH, buf);

const sha = createHash('sha256').update(buf).digest('hex');
console.log(`12-oxc-parser fixture written: ${buf.length} bytes (${BLOCKS} modules, ${BLOCKS * 14} top-level stmts), sha256=${sha}`);
