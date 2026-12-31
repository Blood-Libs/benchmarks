#!/usr/bin/env node
// Deterministic fixture generator for 40-casbin benchmark.
// Emits 3 \0-delimited UTF-8 sections:
//   0: PERM RBAC-with-domains model (.conf)
//   1: Policy CSV (~120 `p` rules + 64 `g` role/domain hierarchy links across 4 domains, 3 levels deep)
//   2: 200 authorization requests (`sub,dom,obj,act`, one per line) mixing direct allows,
//      2-level and 3-level inherited allows, unauthorized action/object denies, and cross-domain denies.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const modelConf = `[request_definition]
r = sub, dom, obj, act

[policy_definition]
p = sub, dom, obj, act

[role_definition]
g = _, _, _

[policy_effect]
e = some(where (p.eft == allow))

[matchers]
m = g(r.sub, p.sub, r.dom) && r.dom == p.dom && r.obj == p.obj && r.act == p.act
`;

const domains = ["tenant_alpha", "tenant_beta", "tenant_gamma", "tenant_delta"];
const resources = [
  "/api/orders",
  "/api/invoices",
  "/api/users",
  "/api/deployments",
  "/api/reports",
  "/api/secrets",
  "/api/webhooks",
  "/api/audit",
];
const actions = ["read", "write", "approve", "delete", "deploy", "export"];

const policyLines = [];

// ~120 `p` rules (30 per domain across 4 domains = 120 policies)
for (const dom of domains) {
  const domPolicies = [
    // Level 1 base roles
    ["viewer", "/api/orders", "read"],
    ["viewer", "/api/reports", "read"],
    ["viewer", "/api/users", "read"],
    ["viewer", "/api/audit", "read"],
    ["viewer", "/api/webhooks", "read"],
    ["editor", "/api/orders", "write"],
    ["editor", "/api/reports", "write"],
    ["editor", "/api/reports", "export"],
    ["editor", "/api/webhooks", "write"],
    ["editor", "/api/users", "write"],
    ["billing", "/api/invoices", "read"],
    ["billing", "/api/invoices", "write"],
    ["billing", "/api/reports", "export"],
    ["billing", "/api/orders", "read"],
    ["ops", "/api/deployments", "read"],
    ["ops", "/api/deployments", "deploy"],
    ["ops", "/api/webhooks", "write"],
    ["ops", "/api/audit", "read"],
    // Level 2 lead roles
    ["lead", "/api/orders", "approve"],
    ["lead", "/api/orders", "delete"],
    ["lead", "/api/reports", "delete"],
    ["lead", "/api/users", "approve"],
    ["finance_lead", "/api/invoices", "approve"],
    ["finance_lead", "/api/invoices", "export"],
    ["finance_lead", "/api/audit", "export"],
    ["sre_lead", "/api/deployments", "approve"],
    ["sre_lead", "/api/deployments", "delete"],
    ["sre_lead", "/api/secrets", "read"],
    // Level 3 admin role
    ["admin", "/api/secrets", "write"],
    ["admin", "/api/users", "delete"],
  ];
  for (const [role, obj, act] of domPolicies) {
    policyLines.push(`p, ${role}, ${dom}, ${obj}, ${act}`);
  }
}

// 3-level role hierarchy per domain: 7 * 4 = 28 `g` edges
for (const dom of domains) {
  policyLines.push(`g, editor, viewer, ${dom}`);
  policyLines.push(`g, lead, editor, ${dom}`);
  policyLines.push(`g, finance_lead, billing, ${dom}`);
  policyLines.push(`g, sre_lead, ops, ${dom}`);
  policyLines.push(`g, admin, lead, ${dom}`);
  policyLines.push(`g, admin, finance_lead, ${dom}`);
  policyLines.push(`g, admin, sre_lead, ${dom}`);
}

// 36 user -> role assignments across the 4 domains (total g = 28 + 36 = 64)
const assignableRoles = ["viewer", "editor", "billing", "ops", "lead", "finance_lead", "sre_lead", "admin"];
for (let u = 0; u < 36; u++) {
  const user = `user_${String(u).padStart(2, "0")}`;
  const dom = domains[u % domains.length];
  const role = assignableRoles[u % assignableRoles.length];
  policyLines.push(`g, ${user}, ${role}, ${dom}`);
}

const policyCsv = policyLines.join("\n") + "\n";

// 200 realistic enforcement requests (sub,dom,obj,act)
const reqLines = [];
for (let i = 0; i < 200; i++) {
  let sub;
  let dom;
  let obj;
  let act;

  if (i % 10 === 9) {
    // Unknown / guest subject (deny)
    sub = `guest_${i}`;
    dom = domains[i % domains.length];
    obj = resources[i % resources.length];
    act = actions[i % actions.length];
  } else if (i % 5 === 4) {
    // Cross-domain probe: user assigned to domains[u % 4] probing a different domain (deny)
    const u = (i * 7) % 36;
    sub = `user_${String(u).padStart(2, "0")}`;
    dom = domains[(u + 1 + (i % 3)) % domains.length];
    obj = resources[(i * 3) % resources.length];
    act = actions[(i * 5) % actions.length];
  } else if (i % 4 === 0) {
    // Deep hierarchy allow probes (admins/leads checking inherited level-1/2/3 perms in their own domain)
    const u = ((i / 4) | 0) % 9 * 4 + (i % 4); // hits various roles including admin (7,15,23,31) & leads
    const uid = (u * 3 + 7) % 36;
    sub = `user_${String(uid).padStart(2, "0")}`;
    dom = domains[uid % domains.length];
    obj = resources[(i * 5) % resources.length];
    act = actions[i % 3 === 0 ? 0 : (i * 2) % actions.length];
  } else {
    // General in-domain mix of allow & deny
    const u = (i * 11 + 3) % 36;
    sub = `user_${String(u).padStart(2, "0")}`;
    dom = domains[u % domains.length];
    obj = resources[(i * 3 + 1) % resources.length];
    act = actions[(i * 5 + 2) % actions.length];
  }

  reqLines.push(`${sub},${dom},${obj},${act}`);
}

const reqsCsv = reqLines.join("\n") + "\n";
const payload = `${modelConf}\0${policyCsv}\0${reqsCsv}`;
const outBuf = Buffer.from(payload, "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, outBuf);
console.log(
  `wrote ${outPath}: ${outBuf.length} bytes (p=120, g=64, reqs=${reqLines.length})`
);
