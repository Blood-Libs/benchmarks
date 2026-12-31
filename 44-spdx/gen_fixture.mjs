#!/usr/bin/env node
// Deterministic fixture generator for 44-spdx benchmark.
// Emits 320 realistic SPDX license expressions (newline-delimited) sampled from real-world
// SBOM / Cargo / npm / Linux ecosystems:
//   - simple permissive, weak-copyleft, and strong-copyleft SPDX identifiers
//   - dual/triple OR, conjunctive AND, mixed precedence without parens, deep nested parens
//   - WITH exceptions (LLVM-exception, Classpath-exception-2.0, GCC-exception-3.1, Linux-syscall-note)
//   - DocumentRef / LicenseRef / AdditionRef custom refs
//   - postfix '+' on non-GNU licenses
//   - ~16 realistic invalid expressions to exercise parse-error paths identically in Blood & Rust.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const basePool = [
  // Single permissive (accepted)
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Zlib",
  "CC0-1.0",
  "Unlicense",
  // Single non-accepted (valid SPDX, not in permissive allowlist)
  "MPL-2.0",
  "GPL-2.0-only",
  "GPL-2.0-or-later",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "LGPL-2.1-only",
  "LGPL-2.1-or-later",
  "LGPL-3.0-or-later",
  "AGPL-3.0-only",
  "BSL-1.0",
  "0BSD",
  "EPL-2.0",
  // Common Rust/JS dual & triple expressions
  "MIT OR Apache-2.0",
  "Apache-2.0 OR MIT",
  "MIT OR Apache-2.0 OR Zlib",
  "BSD-3-Clause OR MIT OR Apache-2.0",
  "Unlicense OR MIT",
  "CC0-1.0 OR MIT OR Apache-2.0",
  "Apache-2.0 OR BSL-1.0",
  "MIT OR ISC",
  "BSD-2-Clause OR Apache-2.0",
  // Conjunctive AND expressions (some accepted, some rejected)
  "MIT AND BSD-3-Clause",
  "Apache-2.0 AND MIT AND ISC",
  "BSD-2-Clause AND Zlib AND CC0-1.0",
  "GPL-2.0-or-later AND BSD-3-Clause",
  "MPL-2.0 AND MIT",
  "MIT AND Apache-2.0 AND Unlicense",
  "ISC AND 0BSD",
  // Mixed precedence & parenthesized expressions
  "MPL-2.0 OR (MIT AND ISC)",
  "(MPL-2.0 OR LGPL-2.1-or-later) AND MIT",
  "MIT OR GPL-3.0-only AND BSD-2-Clause",
  "(MIT OR GPL-3.0-only) AND BSD-2-Clause",
  "((MIT OR ISC) AND (Apache-2.0 OR BSD-3-Clause))",
  "(MIT AND BSD-2-Clause) OR (Apache-2.0 AND Zlib) OR (Unlicense AND CC0-1.0)",
  "(((MIT OR ISC) AND (Apache-2.0 OR BSD-3-Clause)) AND Zlib)",
  "(MPL-2.0 AND LGPL-2.1-or-later) OR (MIT AND (ISC OR BSD-2-Clause))",
  "(GPL-2.0-or-later OR AGPL-3.0-only) AND (BSD-3-Clause OR Zlib)",
  "Apache-2.0 AND (MIT OR (BSD-2-Clause AND ISC))",
  // WITH exceptions
  "(Apache-2.0 WITH LLVM-exception) OR MIT",
  "Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT",
  "(Apache-2.0 WITH LLVM-exception) AND MIT",
  "Apache-2.0 WITH LLVM-exception AND Unlicense",
  "GPL-2.0-only WITH Classpath-exception-2.0",
  "GPL-3.0-or-later WITH GCC-exception-3.1 OR BSD-3-Clause",
  "GPL-2.0-or-later WITH Linux-syscall-note OR BSD-2-Clause",
  "((Apache-2.0 WITH LLVM-exception OR Apache-2.0) AND (MIT OR ISC)) OR BSD-3-Clause",
  // DocumentRef / LicenseRef / AdditionRef
  "DocumentRef-foo:LicenseRef-bar",
  "DocumentRef-spdx-tool-1.2:LicenseRef-MIT-Style-2 OR MIT",
  "LicenseRef-Proprietary OR (Apache-2.0 AND ISC)",
  "DocumentRef-sbom:LicenseRef-Vendor-1 AND BSD-3-Clause",
  "MIT WITH AdditionRef-Custom-Notice OR ISC",
  "DocumentRef-corp:LicenseRef-Internal-2 OR (BSD-2-Clause AND Zlib)",
  // Non-GNU postfix '+'
  "BSD-3-Clause+",
  "MIT+ OR Apache-2.0",
  "Apache-2.0+ AND BSD-2-Clause",
  "Zlib+ OR GPL-3.0-only",
];

const invalidPool = [
  "MIT OR NOPE",
  "Apache-2.0 AND",
  "(MIT OR ISC",
  "MIT WITH UnknownException",
  "AND MIT",
  "MIT OR OR ISC",
  "GPL-2.0-only+",
  "MIT ISC",
];

const lines = [];
const total = 320;
let invalidIdx = 0;

for (let i = 0; i < total; i++) {
  if (i % 20 === 19) {
    lines.push(invalidPool[invalidIdx % invalidPool.length]);
    invalidIdx++;
    continue;
  }

  const base = basePool[i % basePool.length];
  if (i < basePool.length) {
    lines.push(base);
  } else if (i % 7 === 0) {
    // Wrap in realistic SBOM outer parens / compound clauses
    lines.push(`(${base}) OR (ISC AND Zlib)`);
  } else if (i % 7 === 3) {
    lines.push(`(${base}) AND (MIT OR Apache-2.0)`);
  } else if (i % 7 === 5) {
    lines.push(`DocumentRef-pkg-${i}:LicenseRef-custom-${i % 13} OR (${base})`);
  } else {
    lines.push(base);
  }
}

const payload = Buffer.from(lines.join("\n") + "\n", "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (${lines.length} SPDX expressions, ${invalidIdx} invalid)`
);
