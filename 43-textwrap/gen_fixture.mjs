#!/usr/bin/env node
// Deterministic fixture generator for 43-textwrap benchmark.
// Emits 60 realistic paragraphs separated by \0 (~72-80 KiB total):
//   - i % 4 === 0 (15): Pure printable ASCII English technical prose with rich
//                       hyphenated compounds and occasional long identifiers
//                       (exercises OptimalFit SMAWK + HyphenSplitter and Blood's
//                       zero-Word-alloc FirstFit ASCII fast path).
//   - i % 4 === 1 (15): Brazilian Portuguese UTF-8 technical prose with Latin-1
//                       accents and hyphenated compounds (exercises Unicode
//                       display_width + HyphenSplitter + SMAWK).
//   - i % 4 === 2 (15): Bilingual CLI/telemetry reports with ANSI CSI color codes
//                       (\x1b[32m...\x1b[0m, etc.), UTF-8 accents, and hyphens
//                       (exercises ANSI escape skipping + Unicode width + SMAWK).
//   - i % 4 === 3 (15): Multi-line indented technical runbooks/docstrings (4/6/8
//                       space indents + whitespace-only separator lines "    ",
//                       no empty "" lines) for dedent + indent + wrap parity.
//
// Zero Math.random(), zero timestamps: byte-for-byte deterministic.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Deterministic 32-bit PRNG (Mulberry32) with fixed seed for deterministic variety.
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(arr, rng) {
  return arr[Math.floor(rng() * arr.length)];
}

const enSubsystems = [
  "storage-engine", "query-planner", "edge-router", "replication-log",
  "telemetry-collector", "cache-coordinator", "shard-rebalancer", "index-compactor",
  "stream-processor", "consensus-broker", "snapshot-manager", "batch-scheduler",
];

const enAdjectives = [
  "lock-free", "zero-copy", "cache-coherent", "single-threaded",
  "memory-mapped", "write-ahead", "read-modify-write", "cross-platform",
  "high-throughput", "end-to-end", "back-pressure", "load-balanced",
  "time-series", "out-of-order", "fine-grained", "low-latency",
  "fault-tolerant", "user-space", "kernel-bypass", "point-in-time",
  "multi-tenant", "hot-standby", "state-of-the-art", "non-blocking",
];

const enRegions = [
  "sa-east-1", "us-east-1", "eu-west-1", "ap-northeast-1",
  "us-west-2", "eu-central-1", "sa-west-2", "ca-central-1",
];

const enLongSymbols = [
  "observability_telemetry_pipeline_coordinator_v2",
  "deterministic_snapshot_checkpoint_verifier_v4",
  "replicated_write_ahead_segment_compactor_v3",
  "distributed_rate_limiter_sliding_window_v1",
  "consensus_heartbeat_quorum_reconciler_v5",
];

function makeAsciiEnParagraph(i, rng) {
  const sub = enSubsystems[i % enSubsystems.length];
  const reg = enRegions[i % enRegions.length];
  const adj1 = pick(enAdjectives, rng);
  const adj2 = pick(enAdjectives, rng);
  const adj3 = pick(enAdjectives, rng);
  const adj4 = pick(enAdjectives, rng);
  const adj5 = pick(enAdjectives, rng);
  const adj6 = pick(enAdjectives, rng);
  const sym = enLongSymbols[i % enLongSymbols.length];
  const shardId = 100 + i * 7;
  const p99Ms = 4 + (i % 19);
  const batchSz = 64 + (i % 8) * 32;
  const workers = 4 + (i % 12);

  const sentences = [
    `During production rollout #${i + 1} in region ${reg}, the ${sub} migrated its primary ingestion loop to a ${adj1} ring buffer with ${adj2} framing and strict ${adj3} guarantees across ${workers} pinned worker lanes.`,
    `Each incoming request batch of ${batchSz} records traverses the ${adj4} decoder without heap fragmentation while preserving byte-exact wire compatibility for downstream replay and offline auditing.`,
    `Under sustained burst pressure on shard-${shardId}, tail latency remained below ${p99Ms}ms because the ${adj5} eviction policy bounded queue growth before socket buffers could saturate the uplink.`,
    `Operators inspecting ${sym} verified that checkpoint barriers flush in linear time, avoiding stop-the-world stalls even when concurrent compaction merges twelve cold segments at once.`,
    `When a secondary replica reconnects after a brief network partition, the ${adj6} catch-up protocol streams only missing delta frames, checks every 64-bit digest, and resumes steady-state forwarding with zero dropped events.`,
    `Post-deploy telemetry confirmed that CPU utilization dropped by ${12 + (i % 17)} percent, memory headroom expanded steadily, and every smoke-test assertion passed across both native Linux and freestanding WebAssembly targets.`,
  ];

  // Add slight deterministic per-paragraph tail variation so each paragraph is distinct.
  if (i % 8 === 0) {
    sentences.push(
      `Additional regression notes for build-${2026 + i} document how the ${pick(enAdjectives, rng)} fallback path handles malformed frames without leaking descriptors or stalling adjacent tenants.`
    );
  }
  return sentences.join(" ");
}

const ptModulos = [
  "motor-de-busca", "roteador-de-borda", "coletor-de-métricas", "validador-de-esquemas",
  "agendador-de-filas", "compactador-de-índices", "serviço-de-autenticação", "replicador-de-eventos",
  "analisador-léxico", "gestor-de-sessões", "orquestrador-de-lotes", "controlador-de-cota",
];

const ptCompostos = [
  "pré-alocado", "pós-compilação", "auto-escalável", "micro-serviço",
  "sub-milissegundo", "contra-pressão", "multi-região", "re-indexação",
  "ultra-rápida", "custo-benefício", "ponto-a-ponto", "alta-disponibilidade",
  "baixo-acoplamento", "tempo-real", "pré-validação", "pós-implantação",
];

const ptCidades = [
  "São-Paulo", "Campinas", "Curitiba", "Florianópolis",
  "Belo-Horizonte", "Porto-Alegre", "Brasília", "Recife",
];

function makePtBrParagraph(i, rng) {
  const mod = ptModulos[i % ptModulos.length];
  const cid = ptCidades[i % ptCidades.length];
  const c1 = pick(ptCompostos, rng);
  const c2 = pick(ptCompostos, rng);
  const c3 = pick(ptCompostos, rng);
  const c4 = pick(ptCompostos, rng);
  const c5 = pick(ptCompostos, rng);
  const c6 = pick(ptCompostos, rng);
  const versao = `2.${10 + (i % 9)}.${i % 7}`;
  const conexoes = 1200 + i * 85;
  const taxa = 94 + (i % 6);

  const sentences = [
    `Na revisão técnica ${versao} implantada no polo de ${cid}, o ${mod} passou a operar com buffer ${c1} e estratégia ${c2} para reduzir a latência média de leitura e garantir consistência forte nas páginas críticas.`,
    `A análise de desempenho apontou que a ${c3} contínua eliminou picos de alocação de memória durante horários de maior tráfego, mantendo ${conexoes} conexões simultâneas sem degradação perceptível na fila de saída.`,
    `Cada módulo responsável pela validação síncrona e assíncrona registra métricas de execução com precisão de microssegundos, facilitando a detecção rápida de regressões logo após a etapa de compilação e publicação.`,
    `Em cenários de falha parcial da rede, o mecanismo de ${c4} preserva a integridade do cálculo de índices e evita reenvios duplicados, garantindo operação ${c5} com excelente ${c6} para toda a operação.`,
    `Durante a auditoria semanal de configuração e proteção de dados, a equipe conferiu a sequência de eventos, a eficiência da compactação em disco e o índice de acerto de cache, que alcançou ${taxa} por cento estável.`,
    `As próximas entregas incluem expansão da cobertura de testes determinísticos, verificação automática de orçamento por consulta e documentação detalhada das decisões arquiteturais do repositório principal.`,
  ];

  if (i % 8 === 1) {
    sentences.push(
      `Observação complementar da rodada ${i + 1}: todas as referências de código, tabelas de diagnóstico e relatórios de latência foram conferidos sem divergência entre o ambiente de homologação e a produção.`
    );
  }
  return sentences.join(" ");
}

const ansiStatuses = [
  "\x1b[32mPASS\x1b[0m",
  "\x1b[32mOK\x1b[0m",
  "\x1b[33mWARN\x1b[0m",
  "\x1b[36mINFO\x1b[0m",
  "\x1b[1;34mSYNC\x1b[0m",
];

const ansiMetrics = [
  "\x1b[32mzero-copy\x1b[0m",
  "\x1b[36mlatência\x1b[0m",
  "\x1b[33mcontra-pressão\x1b[0m",
  "\x1b[1;34mre-indexação\x1b[0m",
  "\x1b[32malta-disponibilidade\x1b[0m",
  "\x1b[35mlock-free\x1b[0m",
  "\x1b[36mwrite-ahead\x1b[0m",
  "\x1b[31mfail-over\x1b[0m",
];

function makeAnsiReportParagraph(i, rng) {
  const st1 = pick(ansiStatuses, rng);
  const st2 = pick(ansiStatuses, rng);
  const m1 = pick(ansiMetrics, rng);
  const m2 = pick(ansiMetrics, rng);
  const m3 = pick(ansiMetrics, rng);
  const reg = enRegions[i % enRegions.length];
  const sub = enSubsystems[i % enSubsystems.length];
  const adj = pick(enAdjectives, rng);
  const ptc = pick(ptCompostos, rng);
  const p50 = (1.1 + (i % 9) * 0.3).toFixed(1);
  const p99 = (6.4 + (i % 13) * 0.7).toFixed(1);
  const rssMb = 48 + (i % 11) * 6;

  const sentences = [
    `[${st1}] Relatório CLI #${i + 1} (${reg}/${sub}): pipeline ${m1} concluiu a verificação ${ptc} com p50 em \x1b[32m${p50}ms\x1b[0m e p99 em \x1b[33m${p99}ms\x1b[0m sob carga sintética contínua.`,
    `The terminal diagnostic renderer tracks ${m2} counters alongside \x1b[1;34mUTF-8\x1b[0m column widths so colored badges never distort right-margin alignment or break ${adj} line wrapping across narrow consoles.`,
    `Durante o ensaio de ${m3} no nó primário, o consumo de memória residente ficou limitado a \x1b[36m${rssMb}MB\x1b[0m enquanto o validador confirmou \x1b[32m100%\x1b[0m de paridade nas saídas geradas.`,
    `[${st2}] Audit trail for cycle-${300 + i * 5}: every escape sequence (\x1b[32mgreen\x1b[0m, \x1b[33mamber\x1b[0m, \x1b[31mred\x1b[0m, \x1b[36mcyan\x1b[0m) occupies zero display columns while preserving byte-exact terminal styling.`,
    `Em resumo operacional, os alertas de saturação permaneceram zerados, a replicação entre zonas concluiu dentro da janela prevista e a telemetria de borda segue estável para a próxima janela de observação.`,
  ];

  return sentences.join(" ");
}

function makeIndentedBlockParagraph(i, rng) {
  const sub = enSubsystems[i % enSubsystems.length];
  const mod = ptModulos[i % ptModulos.length];
  const reg = enRegions[i % enRegions.length];
  const adj1 = pick(enAdjectives, rng);
  const adj2 = pick(enAdjectives, rng);
  const ptc1 = pick(ptCompostos, rng);
  const ptc2 = pick(ptCompostos, rng);
  const m1 = pick(ansiMetrics, rng);
  const port = 7000 + i * 11;
  const budget = 1000 + (i % 6) * 500;

  // Common leading indent: 4 spaces. Inner nested items use 6 or 8 spaces.
  // Separator line is "    " (whitespace-only, NOT empty "") so:
  //   - dedent strips common 4-space prefix AND collapses "    " to ""
  //   - indent(dedented, "    ") keeps blank line "" without trailing spaces
  //   - fill with initial_indent="> " / subsequent_indent="  " has 100% parity
  //     between Rust wrap.rs and Blood lib.blood (no empty-line divergence!).
  const lines = [
    `    Runbook #${i + 1}: ${sub} (${reg}) — especificação técnica`,
    `      Objetivo: manter operação ${ptc1} com leitura ${adj1} na porta ${port}.`,
    `      Módulo associado: ${mod} com estratégia ${ptc2} e orçamento de ${budget} linhas.`,
    `        - Verificação 1: validar integridade dos pacotes ${adj2} antes da compactação final.`,
    `        - Verificação 2: monitorar ${m1} em tempo de execução e registrar p50/p99 por rota.`,
    `        - Verificação 3: conferir paridade binária entre compilação nativa e alvo WebAssembly.`,
    `    `,
    `    Notas de implantação e diagnóstico rápido:`,
    `      1. Confirmar que o snapshot anterior foi arquivado sem erros de checksum ou truncamento.`,
    `      2. Executar a bateria de testes determinísticos com largura de coluna fixa e códigos ANSI.`,
    `        a) Garantir preservação de acentos UTF-8 (configuração, latência, validação, memória).`,
    `        b) Garantir divisão correta em termos hifenizados como end-to-end e pré-alocado.`,
    `      3. Validar recuperação automática após desconexão breve da réplica secundária.`,
    `    `,
    `    Critério de aprovação: zero regressões de latência, zero falhas de paridade e consumo`,
    `      estável de memória durante toda a janela de observação da entrega #${i + 1}.`,
  ];

  return lines.join("\n");
}

// Per-paragraph deterministic salts chosen so every single paragraph has a
// strictly unique Knuth-Plass OptimalFit minimum-cost solution (0 tie-breaking
// ambiguity across any compliant SMAWK/DP implementation).
const TIE_FREE_SALTS = {
  1: 2,
  9: 2,
  10: 1,
  17: 1,
  29: 2,
  41: 1,
  45: 1,
  53: 2,
};

const paragraphs = [];
for (let i = 0; i < 60; i++) {
  const salt = TIE_FREE_SALTS[i] ?? 0;
  const seed = (0x4374_7877 ^ Math.imul(i + 1, 0x9e37_79b1) ^ Math.imul(salt, 0x85eb_ca6b)) >>> 0;
  const rng = makeRng(seed);
  const kind = i % 4;
  if (kind === 0) {
    paragraphs.push(makeAsciiEnParagraph(i, rng));
  } else if (kind === 1) {
    paragraphs.push(makePtBrParagraph(i, rng));
  } else if (kind === 2) {
    paragraphs.push(makeAnsiReportParagraph(i, rng));
  } else {
    paragraphs.push(makeIndentedBlockParagraph(i, rng));
  }
}

const payload = Buffer.from(paragraphs.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(`wrote ${outPath}: ${payload.length} bytes (${paragraphs.length} paragraphs)`);
