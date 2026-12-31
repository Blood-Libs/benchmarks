#!/usr/bin/env node
// Deterministic fixture generator for 52-sexpr-edn benchmark.
// Emits 2 blocks separated by \x00\x00:
//   Block 1: 30 realistic Scheme/Lisp R7RS S-Expressions separated by \x00 (~35 KB)
//   Block 2: 30 realistic Clojure EDN documents separated by \x00 (~35 KB)
//
// Parity invariants (Blood sexpr_edn vs Rust lexpr 0.3.0 + edn-rs 0.19.0):
//   - S-Expr block: uses only `;` comments, `#t`/`#f`/`#nil`, `#:kw` octothorpe
//     keywords, `#(...)` vectors, `#u8(...)` bytevectors, dotted pairs `(a . b)`,
//     quote shorthands, R6RS/R7RS chars/string escapes, radix ints, and exact dyadic
//     IEEE-754 floats (no `#|...|#`, `#;`, `#true`, `|...|`, or 128-bit ints).
//   - EDN block: uses maps (non-alphabetical keys), vectors, lists, sets (scrambled
//     order), unqualified & namespaced keywords/symbols, standard EDN string escapes
//     (\n \r \t \\ \"), chars (\a \Z \newline \tab \space \return), i64 integers,
//     exact dyadic floats, booleans, nil, `#_` / `#_ #_` discards, `;` comments,
//     commas, and spaced `#tag val` tagged elements (no N/M suffixes or \uXXXX).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const regions = ["ap-northeast-1", "eu-central-1", "eu-west-1", "sa-east-1", "us-east-1", "us-west-2"];
const tiers = ["canary", "edge", "primary", "replica", "staging", "standby"];
const codecs = ["csexp", "edn", "json", "msgpack", "sexpr", "zstd"];
const stages = ["lex", "parse", "resolve", "typecheck", "lower", "optimize", "emit"];
const roles = ["admin", "auditor", "builder", "deployer", "observer", "operator", "reader", "writer"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function hex2(n) {
  return (n & 0xff).toString(16).padStart(2, "0");
}

function dyadic(num, denomPow2) {
  // Exact IEEE-754 binary fraction: num / 2^denomPow2 (denomPow2 in 1..4)
  const s = String(num / (1 << denomPow2));
  return s.includes(".") ? s : s + ".0";
}

// --- Block 1: S-Expressions (R7RS / lexpr-rs compatible) ---

function makeSexprModule(i) {
  const reg = regions[i % regions.length];
  const stA = stages[i % stages.length];
  const stB = stages[(i + 2) % stages.length];
  const stC = stages[(i + 4) % stages.length];
  const budget = 1024 + i * 64;
  const negOff = -(17 + i * 11);
  const w1 = dyadic(3 + (i % 13), 3); // multiple of 0.125
  const w2 = dyadic(-5 - (i % 9), 2); // multiple of 0.25
  const ch = String.fromCharCode(65 + (i % 26));
  const b0 = (i * 13 + 7) & 0xff;
  const b1 = (i * 29 + 19) & 0xff;
  const b2 = (i * 47 + 31) & 0xff;
  const b3 = (i * 71 + 53) & 0xff;
  const maskHex = ((0x1a00 + i * 0x17) >>> 0).toString(16).toUpperCase();
  const modeOct = (0o600 + ((i % 7) << 3) + (i % 5)).toString(8);

  return `; Scheme compiler pass specification #${i} (${reg})
(define-module (compiler pass-${pad2(i)} ${stA})
  #:version (1 ${i % 9} ${10 + i})
  #:region "${reg}"
  #:enabled #t
  #:experimental #f
  #:fallback #nil
  ; Pass metadata alist with dotted pairs
  (define pass-meta
    '((id . ${1000 + i * 7})
      (stage . ${stA})
      (next . ${stB})
      (target . ${stC})
      (mask . #x${maskHex})
      (perm . #o${modeOct})
      (bits . #b10110101)
      (offset . ${negOff})
      (weight . ${w1})
      (bias . ${w2})
      (marker . #\\${ch})
      (newline-sep . #\\newline)
      (tab-sep . #\\tab)
      (lambda-ch . #\\x03bb)
      (header . #u8(83 88 ${b0} ${b1} ${b2} ${b3} 0 255))
      (banner . "pass-${pad2(i)}\\t\\"ok\\"\\n\\\\${reg}\\\\sym=\\x03bb;")))
  ; Vector of IR rewrite rules
  (define rewrite-rules
    #((rule #:name "fold-const-${i}"
            #:cost ${dyadic(1 + (i % 7), 4)}
            #:pure #t
            #:pattern \`(add ,lhs ,rhs ,@rest)
            #:guard (and (number? lhs) (<= lhs ${budget}) (>= rhs ${negOff})))
      (rule #:name "elide-dead-${i}"
            #:cost ${dyadic(5 + (i % 11), 3)}
            #:pure #f
            #:pattern \`(begin ,@stmts ,tail)
            #:guard (not (null? stmts)))
      (rule #:name "inline-call-${i}"
            #:cost 2.5e-1
            #:pure #t
            #:pattern '(call fn . args)
            #:guard (<= (length args) ${4 + (i % 5)}))))
  ; Entry procedure with nested let* and cond
  (define (run-pass ctx node limit)
    (let* ([depth (car ctx)]
           [flags (cdr ctx)]
           [acc #(${i} ${i + 1} ${i + 2} ${dyadic(9 + i, 3)})])
      (cond
        [(<= limit 0) (cons 'halted node)]
        [(pair? node)
         (let ((head (car node))
               (tail (cdr node)))
           (list 'transformed head tail acc pass-meta rewrite-rules))]
        [else (list 'leaf node depth flags #t #f #nil ())])))
)
`;
}

function makeSexprPolicy(i) {
  const reg = regions[(i + 1) % regions.length];
  const tier = tiers[i % tiers.length];
  const codec = codecs[i % codecs.length];
  const port = 8080 + i * 10;
  const retries = 1 + (i % 5);
  const timeout = dyadic(4 + (i % 12), 3);
  const jitter = dyadic(1 + (i % 7), 4);
  const threshold = dyadic(-3 - (i % 11), 2);
  const sig0 = (i * 17 + 3) & 0xff;
  const sig1 = (i * 31 + 11) & 0xff;
  const sig2 = (i * 59 + 23) & 0xff;
  const sig3 = (i * 83 + 41) & 0xff;

  return `; Service routing policy #${i} (${tier} / ${reg})
(policy
  #:id "pol-${pad2(i)}"
  #:tier '${tier}
  #:region "${reg}"
  #:codec #:raw-${codec}
  #:active #t
  #:drain #f
  #:owner #nil
  ; Endpoint bindings (bracket lists & dotted pairs)
  (endpoints
    [("0.0.0.0" . ${port})
     ("127.0.0.1" . ${port + 1})
     ("metrics.internal" ${port + 2} . #:readonly)])
  ; Protocol signature & feature flags
  (security
    #:tls #t
    #:alpn #("h2" "http/1.1" "grpc")
    #:hmac-prefix #u8(16 32 48 ${sig0} ${sig1} ${sig2} ${sig3} 127 254)
    #:cipher-mask #x${((0x0f00 + i * 0x25) >>> 0).toString(16).toUpperCase()}
    #:notes "tls\\tstrict\\npath=\\"/etc/certs/${reg}.pem\\"\\\\v${i}")
  ; Vector of route entries
  (routes
    #((route #:path "/healthz"
             #:method 'GET
             #:timeout-s 0.5
             #:retries 0
             #:auth #nil
             #:headers (("x-probe" . "ok") ("x-tier" . "${tier}")))
      (route #:path "/v1/orders/${pad2(i)}"
             #:method 'POST
             #:timeout-s ${timeout}
             #:retries ${retries}
             #:auth #:mtls
             #:headers (("x-region" . "${reg}") ("x-codec" . "${codec}")))
      (route #:path "/v1/stream/${pad2(i)}"
             #:method 'GET
             #:timeout-s 1.5e2
             #:retries ${retries + 1}
             #:auth #:jwt
             #:headers (("x-jitter" . "${jitter}") ("x-note" . "line1\\r\\nline2")))))
  ; Rate-limit thresholds and circuit breaker
  (limits
    (burst . ${256 + i * 32})
    (floor . ${-50 - i * 4})
    (backoff-s . ${jitter})
    (error-budget . ${threshold})
    (delim-char . #\\space)
    (extra . ()))
)
`;
}

function makeSexprQueryPlan(i) {
  const reg = regions[(i + 2) % regions.length];
  const codec = codecs[(i + 3) % codecs.length];
  const rows = 10000 + i * 750;
  const cost = dyadic(17 + i * 3, 3);
  const sel = dyadic(1 + (i % 15), 4);
  const ch = String.fromCharCode(97 + (i % 26));

  return `; Query execution plan IR #${i}
(plan
  #:query-id ${50000 + i * 19}
  #:dialect 'r7rs-sql
  #:region "${reg}"
  #:estimated-rows ${rows}
  #:estimated-cost ${cost}
  #:selectivity ${sel}
  #:cached ${(i % 2 === 0) ? "#t" : "#f"}
  #:parent #nil
  ; Source span dotted pairs
  (spans
    ((line . ${10 + i}) (col . ${4 + (i % 20)}))
    ((line . ${25 + i}) (col . ${8 + (i % 16)})))
  ; Nested matrix vector + empty containers
  (histograms
    #(#(0 ${12 + i} ${24 + i * 2} ${dyadic(3 + (i % 5), 2)})
      #(${-8 - i} 0 0.0 ${dyadic(11 + (i % 7), 3)})
      #()))
  ; Bloom filter bytes
  (bloom #u8(${(i * 3 + 1) & 0xff} ${(i * 5 + 9) & 0xff} ${(i * 7 + 17) & 0xff} ${(i * 11 + 33) & 0xff} 64 128 192 255))
  ; Relational operator tree
  (root
    (project (id tenant-id total-cents created-at)
      (sort ((total-cents . desc) (id . asc))
        (limit ${100 + (i % 5) * 50}
          (filter (and (>= total-cents ${500 + i * 25})
                       (<= selectivity ${sel})
                       (not (eq? status 'archived))
                       (string-contains? note "q-${pad2(i)}\\t\\"filter\\"\\n\\\\${codec}"))
            (hash-join #:kind 'inner
                       #:keys '(tenant-id . id)
                       (scan #:table "orders_${pad2(i)}" #:partitions #(${i % 4} ${(i + 1) % 4} ${(i + 2) % 4}))
                       (scan #:table "tenants" #:partitions #())))))))
  ; Trailing chars & empty list check
  (chars #(#\\${ch} #\\space #\\return #\\tab #\\newline))
  (empty-meta ())
)
`;
}

// --- Block 2: Clojure EDN (edn-format/edn & edn-rs 0.19.0 compatible) ---

function makeEdnCluster(i) {
  const reg = regions[i % regions.length];
  const tier = tiers[i % tiers.length];
  const codec = codecs[i % codecs.length];
  const r0 = roles[i % roles.length];
  const r1 = roles[(i + 2) % roles.length];
  const r2 = roles[(i + 5) % roles.length];
  const port = 9000 + i * 12;
  const cpu = dyadic(4 + (i % 12), 2);
  const ratio = dyadic(1 + (i % 7), 3);
  const drift = dyadic(-3 - (i % 9), 3);
  const ch = String.fromCharCode(65 + (i % 26));
  const day = pad2(1 + (i % 28));
  const hr = pad2(i % 24);

  return `; EDN cluster deployment manifest #${i} (${reg})
#_ {:obsolete-schema true :version 0}
#ops/Cluster {
  :cluster/id "cls-${pad2(i)}",
  :cluster/uuid #uuid "af6d8699-f442-4dfd-8b26-37d8054318${hex2(i)}",
  :cluster/deployed-at #inst "2026-12-${day}T${hr}:30:00Z",
  :active ${(i % 3 !== 0) ? "true" : "false"},
  :maintenance false,
  :drain-reason nil,
  :tier :${tier},
  :region "${reg}",
  #_ #_ :deprecated-flag :removed-value
  ; Network & capacity settings
  :net/bind {:host "0.0.0.0" :port ${port} :admin-port ${port + 1} :tls? true},
  :capacity/limits {
    :cpu-cores ${cpu}
    :mem-mib ${2048 + i * 256}
    :offset-ms ${-12 - i * 3}
    :load-ratio ${ratio}
    :clock-drift ${drift}
    :scale-factor 2.5e-1
  },
  ; Scrambled set order to exercise canonical set sorting
  :security/roles #{:${r2} :${r0} :${r1} "svc-${pad2(i)}" ${10 + i}},
  :codec/pipeline [:${codec} #_ :legacy-gzip :lz4 :raw],
  :notes "manifest-${pad2(i)}\\n\\t\\"region=${reg}\\"\\\\tier=${tier}\\r",
  :delimiters [\\newline \\tab \\space \\${ch}],
  ; Symbolic policy rules (lists + symbols)
  :policy/rules [
    (when (>= metrics/cpu ${cpu}) (ops/scale-up :replicas ${2 + (i % 4)}))
    (when (clojure.core/every? healthy? nodes) (ops/mark-ready "${reg}"))
    (eval/combine + - * / ${i} ${-i - 1})
  ],
  :nodes [
    {:node/id "n-${pad2(i)}-a" :node/zone "${reg}a" :node/weight ${dyadic(3 + (i % 5), 2)} :node/ready true}
    {:node/id "n-${pad2(i)}-b" :node/zone "${reg}b" :node/weight ${dyadic(5 + (i % 7), 3)} :node/ready false}
  ]
}
`;
}

function makeEdnTransaction(i) {
  const reg = regions[(i + 2) % regions.length];
  const tier = tiers[(i + 1) % tiers.length];
  const r0 = roles[(i + 1) % roles.length];
  const r1 = roles[(i + 4) % roles.length];
  const txId = 700000 + i * 131;
  const score = dyadic(9 + (i % 15), 3);
  const delta = dyadic(-7 - (i % 11), 4);
  const ch = String.fromCharCode(97 + (i % 26));
  const day = pad2(1 + ((i + 5) % 28));

  return `; Datomic-style EDN schema and transaction #${i}
{
  :tx/id ${txId},
  :tx/instant #inst "2026-11-${day}T14:${pad2(i)}:00Z",
  :tx/correlation #uuid "7a6b6722-0221-4280-865e-ad41060d53${hex2(i + 40)}",
  :tx/source :service/ledger,
  :tx/committed true,
  :tx/rollback-token nil,
  ; Plain ASCII string-keyed HTTP headers map
  :tx/headers {
    "x-region" "${reg}",
    "x-tier" "${tier}",
    "x-trace" "tr-${pad2(i)}-${txId}",
    "x-agent" "ledger/2.0"
  },
  ; Heterogeneous set in non-canonical order
  :tx/tags #{:audit "v2-${tier}" ${42 + i} core/verify :${r1} :${r0}},
  ; Discard inside vector
  :tx/entities [
    {:db/id ${100 + i * 10} :user/email "u${i}@example.test" :user/score ${score} :user/active true :user/note "ok\\t\\"tx\\"\\n\\\\${i}"}
    #_ {:db/id -999 :user/email "discarded@example.test" :user/active false}
    {:db/id ${101 + i * 10} :order/total ${1500 + i * 45} :order/delta ${delta} :order/rate 1.5e2 :order/char \\${ch}}
    {:db/id ${102 + i * 10} :event/kind :billing/settled :event/retries ${i % 6} :event/sep \\return :event/empty nil}
  ],
  ; Datalog-like query clauses
  :tx/queries (
    (find ?e ?score
      (where [?e :user/score ?score]
             [?e :user/active true]
             (not= ?e ${-1 - i})
             (>= ?score ${score})))
    (pull ?e [:db/id :user/email :user/score])
  )
}
`;
}

function makeEdnPipeline(i) {
  const reg = regions[(i + 3) % regions.length];
  const st0 = stages[i % stages.length];
  const st1 = stages[(i + 1) % stages.length];
  const st2 = stages[(i + 3) % stages.length];
  const p50 = dyadic(5 + (i % 9), 3);
  const p95 = dyadic(19 + (i % 13), 2);
  const p99 = dyadic(45 + (i % 17), 2);
  const errRate = dyadic(1 + (i % 7), 4);
  const day = pad2(1 + ((i + 11) % 28));

  return `; Analytics pipeline EDN configuration #${i}
{
  :pipeline/name "pipe-${pad2(i)}-${st0}",
  :pipeline/version ${1 + (i % 8)},
  :pipeline/region "${reg}",
  :pipeline/enabled true,
  :pipeline/paused false,
  :pipeline/cursor nil,
  ; Symbol-keyed quantiles map (non-alphabetical)
  :pipeline/quantiles {
    p99 ${p99},
    avg ${p50},
    p95 ${p95},
    err ${errRate}
  },
  ; Nested tagged snapshot with chained discard
  :pipeline/snapshot #metrics/Snapshot {
    :ts #inst "2026-10-${day}T08:${pad2(i * 2 % 60)}:00Z"
    :samples ${4096 + i * 128}
    :dropped ${-i}
    #_ #_ :stale-bucket 0
    :buckets [0.0 0.125 0.25 0.5 1.0 2.5 5.0]
  },
  ; Stages vector with inline discard
  :pipeline/stages [
    {:stage/id :${st0} :stage/batch ${64 + i * 8} :stage/parallel ${2 + (i % 4)}}
    #_ {:stage/id :obsolete :stage/batch 1}
    {:stage/id :${st1} :stage/batch ${128 + i * 4} :stage/parallel ${1 + (i % 3)}}
    {:stage/id :${st2} :stage/batch 32 :stage/parallel 1}
  ],
  :pipeline/flags #{:metrics :trace :compress :${st2} :${st0}},
  :pipeline/exprs (
    (filter (fn [x] (> x 0.0)) stream/in)
    (map stats/normalize stream/in)
    (reduce + 0 [1 -2 3 -4 ${i}])
  ),
  :pipeline/escape-check "stage=\\"${st0}\\"\\tline2\\n\\\\end",
  :pipeline/empties {:empty-map {} :empty-vec [] :empty-list () :empty-set #{}}
}
`;
}

const sexprDocs = [];
for (let i = 0; i < 30; i++) {
  const m = i % 3;
  const doc = m === 0 ? makeSexprModule(i) : (m === 1 ? makeSexprPolicy(i) : makeSexprQueryPlan(i));
  if (doc.includes("\0")) {
    throw new Error(`S-Expr doc #${i} contains NUL byte`);
  }
  sexprDocs.push(doc);
}

const ednDocs = [];
for (let i = 0; i < 30; i++) {
  const m = i % 3;
  const doc = m === 0 ? makeEdnCluster(i) : (m === 1 ? makeEdnTransaction(i) : makeEdnPipeline(i));
  if (doc.includes("\0")) {
    throw new Error(`EDN doc #${i} contains NUL byte`);
  }
  ednDocs.push(doc);
}

const block1 = Buffer.from(sexprDocs.join("\0"), "utf8");
const block2 = Buffer.from(ednDocs.join("\0"), "utf8");
const sep = Buffer.from([0, 0]);
const payload = Buffer.concat([block1, sep, block2]);

const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes ` +
  `(block1: ${block1.length} bytes / ${sexprDocs.length} S-Exprs, ` +
  `block2: ${block2.length} bytes / ${ednDocs.length} EDN docs)`
);
