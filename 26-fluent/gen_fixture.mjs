#!/usr/bin/env node
// Deterministic fixture generator for 26-fluent benchmark (Mozilla Project Fluent FTL 1.0).
// Format: <ftl_source>\0<call_lines>
// Each call line: msg_id|attr|name|count|tier|os

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ftlLines = [
  "### Application Localization Resource (en-US)",
  "-brand-name = Aurora",
  "-brand-short = Aurora",
  "-product-tier = { $tier ->",
  "    [pro] Aurora Pro",
  "    [team] Aurora Team",
  "   *[free] Aurora Free",
  "}",
  "",
  "# Welcome and account messages",
  "welcome-banner = Welcome to { -brand-name }, { $name }!",
  "    .tooltip = Signed in as { $name } on { -brand-short }",
  "    .aria-label = Account header for { $name }",
  "",
  "inbox-status = { $count ->",
  "    [0] No unread notifications for { $name }.",
  "    [one] { $name } has { $count } unread notification.",
  "   *[other] { $name } has { $count } unread notifications.",
  "}",
  "",
  "plan-summary =",
  "    Current workspace plan: { $tier ->",
  "        [pro] { -product-tier(tier: \"pro\") }",
  "        [team] { -product-tier(tier: \"team\") }",
  "       *[free] { -product-tier(tier: \"free\") }",
  "    }.",
  "    Active seats allocated: { $count }.",
  "    .badge = { $tier ->",
  "        [pro] PRO",
  "        [team] TEAM",
  "       *[free] FREE",
  "    }",
  "",
  "sync-platform = { $os ->",
  "    [linux] Syncing { -brand-name } configuration on Linux.",
  "    [macos] Syncing { -brand-name } preferences on macOS.",
  "   *[windows] Syncing { -brand-name } settings on Windows.",
  "}",
  "",
  "quota-alert = { $count ->",
  "    [one] Warning: { $count } file remaining in { -product-tier(tier: \"pro\") } quota.",
  "   *[other] Warning: { $count } files remaining in { -product-tier(tier: \"team\") } quota.",
  "}",
  "",
];

// Generate 80 additional realistic UI messages with plurals, attributes, multiline text, and term refs
for (let i = 0; i < 80; i++) {
  const kind = i % 4;
  if (kind === 0) {
    ftlLines.push(
      `# Section ${i}`,
      `item-msg-${i} = Item #${i} assigned to { $name } in { -brand-name }`,
      `    .hint = Open item #${i} details for { $name }`,
      ""
    );
  } else if (kind === 1) {
    ftlLines.push(
      `plural-msg-${i} = { $count ->`,
      `    [one] Task #${i}: { $count } build completed for { $name }.`,
      `   *[other] Task #${i}: { $count } builds completed for { $name }.`,
      `}`,
      ""
    );
  } else if (kind === 2) {
    ftlLines.push(
      `multi-msg-${i} =`,
      `    Deployment #${i} targeting { $os }.`,
      `    Owner: { $name } ({ -product-tier(tier: "${i % 3 === 0 ? "pro" : i % 3 === 1 ? "team" : "free"}") }).`,
      `    .title = Deploy #${i} ({ $os })`,
      ""
    );
  } else {
    ftlLines.push(
      `nested-msg-${i} = { welcome-banner } [{ $count ->`,
      `    [0] idle`,
      `    [one] 1 active job`,
      `   *[other] { $count } active jobs`,
      `}]`,
      ""
    );
  }
}

const ftlSource = ftlLines.join("\n");

const names = ["Alice", "Bruno", "Carla", "Diego", "Elena", "Fabio", "Gabi", "Hugo"];
const tiers = ["free", "pro", "team"];
const oses = ["linux", "macos", "windows"];
const counts = [0, 1, 2, 5, 11, 21, 42, 100];

const calls = [];
for (let i = 0; i < 240; i++) {
  const name = names[i % names.length];
  const tier = tiers[i % tiers.length];
  const os = oses[i % oses.length];
  const count = counts[i % counts.length];
  const mod = i % 10;
  let id = "";
  let attr = "";
  if (mod === 0) { id = "welcome-banner"; attr = ""; }
  else if (mod === 1) { id = "welcome-banner"; attr = "tooltip"; }
  else if (mod === 2) { id = "inbox-status"; attr = ""; }
  else if (mod === 3) { id = "plan-summary"; attr = ""; }
  else if (mod === 4) { id = "plan-summary"; attr = "badge"; }
  else if (mod === 5) { id = "sync-platform"; attr = ""; }
  else if (mod === 6) { id = "quota-alert"; attr = ""; }
  else if (mod === 7) {
    const k = (i % 20) * 4;
    id = `item-msg-${k}`;
    attr = (i & 1) === 0 ? "" : "hint";
  } else if (mod === 8) {
    const k = (i % 20) * 4 + 1;
    id = `plural-msg-${k}`;
    attr = "";
  } else {
    const k = (i % 20) * 4 + 2;
    id = `multi-msg-${k}`;
    attr = (i % 3 === 0) ? "title" : "";
  }
  calls.push(`${id}|${attr}|${name}|${count}|${tier}|${os}`);
}

const payload = `${ftlSource}\0${calls.join("\n")}`;
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, Buffer.from(payload, "utf8"));
console.log(
  `wrote ${outPath}: ${Buffer.byteLength(payload, "utf8")} bytes (ftl=${Buffer.byteLength(ftlSource, "utf8")} B, ${calls.length} format calls)`
);
