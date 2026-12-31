#!/usr/bin/env node
// Deterministic fixture generator for 48-rego benchmark (OPA Rego v1 RBAC + ABAC evaluation).
// Layout of `fixture.bin` (parts separated by `\x00`):
//   part 0: realistic Rego v1 authorization policy (`package authz`)
//   part 1: base JSON `data` document (users, group_roles, role_permissions, restricted_tags, sensitive_prefixes)
//   parts 2..81: 80 varied JSON `input` authorization requests covering allow/deny,
//                direct + group + on-call + owner roles, tenant isolation, clearance levels,
//                blocked tags, sensitive paths + MFA + client agent checks, and suspended/unknown users.
//
// Zero Math.random(), zero timestamps — 100% deterministic SHA-256.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const POLICY = `package authz
import rego.v1

default allow := false

norm_action := lower(input.action)
norm_env := lower(input.resource.env)

# Direct roles assigned to the user
user_roles contains role if {
    some role in data.users[input.user].roles
}

# Roles inherited via group membership
user_roles contains role if {
    some grp in data.users[input.user].groups
    some role in data.group_roles[grp]
}

# Elevated on-call responder role for SRE engineers on /ops/ paths
user_roles contains "oncall_responder" if {
    input.oncall == true
    data.users[input.user].department == "sre"
    startswith(input.resource.path, "/ops/")
}

# Partial set of roles that actually grant the requested (action, path, env)
matched_roles contains role if {
    some role in user_roles
    some perm in data.role_permissions[role]
    perm.action == norm_action
    startswith(input.resource.path, perm.path_prefix)
    norm_env in perm.envs
}

# Resource owners may read/update their own non-archived resources
matched_roles contains "resource_owner" if {
    input.resource.owner == input.user
    norm_action in ["read", "update"]
    not input.resource.archived
}

# Normalized resource tag set (set comprehension)
norm_tags := {lower(t) | some t in input.resource.tags}

# Restricted tags attached to the target resource (array comprehension)
blocked_tags := [tag |
    some tag in norm_tags
    tag in data.restricted_tags
]

sensitive_path if {
    some prefix in data.sensitive_prefixes
    startswith(input.resource.path, prefix)
}

has_clearance if {
    user := data.users[input.user]
    user.clearance >= input.resource.classification
}

tenant_ok if {
    user := data.users[input.user]
    user.tenant == input.resource.tenant
}

tenant_ok if {
    "superadmin" in matched_roles
}

tag_policy_ok if {
    count(blocked_tags) == 0
}

tag_policy_ok if {
    "security_auditor" in matched_roles
    norm_action == "read"
}

# Standard non-sensitive path grant
allow if {
    data.users[input.user].suspended == false
    count(matched_roles) > 0
    tenant_ok
    has_clearance
    tag_policy_ok
    not sensitive_path
}

# Sensitive path requires verified MFA and corporate CLI agent
allow if {
    data.users[input.user].suspended == false
    count(matched_roles) > 0
    tenant_ok
    has_clearance
    tag_policy_ok
    sensitive_path
    input.mfa_verified == true
    contains(lower(input.client_agent), "corp-cli/")
}
`;

const DATA = {
  users: {
    alice: {
      tenant: "acme",
      department: "platform",
      clearance: 4,
      suspended: false,
      roles: ["superadmin", "platform_admin"],
      groups: ["eng-core", "sec-review"],
    },
    bob: {
      tenant: "acme",
      department: "backend",
      clearance: 3,
      suspended: false,
      roles: ["developer"],
      groups: ["eng-core", "payments"],
    },
    carol: {
      tenant: "acme",
      department: "sre",
      clearance: 4,
      suspended: false,
      roles: ["sre_operator"],
      groups: ["ops-oncall"],
    },
    dave: {
      tenant: "acme",
      department: "security",
      clearance: 5,
      suspended: false,
      roles: ["security_auditor"],
      groups: ["sec-review"],
    },
    eve: {
      tenant: "acme",
      department: "finance",
      clearance: 2,
      suspended: false,
      roles: ["billing_analyst"],
      groups: ["fin-readers"],
    },
    frank: {
      tenant: "globex",
      department: "backend",
      clearance: 3,
      suspended: false,
      roles: ["developer"],
      groups: ["eng-core"],
    },
    grace: {
      tenant: "globex",
      department: "sre",
      clearance: 4,
      suspended: false,
      roles: ["sre_operator"],
      groups: ["ops-oncall", "sec-review"],
    },
    heidi: {
      tenant: "acme",
      department: "support",
      clearance: 1,
      suspended: true,
      roles: ["support_viewer"],
      groups: ["fin-readers"],
    },
    ivan: {
      tenant: "initech",
      department: "platform",
      clearance: 3,
      suspended: false,
      roles: ["developer", "release_manager"],
      groups: ["eng-core"],
    },
    judy: {
      tenant: "acme",
      department: "analytics",
      clearance: 2,
      suspended: false,
      roles: ["analyst"],
      groups: ["fin-readers"],
    },
  },
  group_roles: {
    "eng-core": ["repo_reader", "ci_runner"],
    "sec-review": ["security_auditor"],
    "payments": ["billing_reader"],
    "ops-oncall": ["metrics_admin"],
    "fin-readers": ["report_viewer"],
  },
  role_permissions: {
    superadmin: [
      { action: "read", path_prefix: "/", envs: ["dev", "staging", "prod"] },
      { action: "write", path_prefix: "/", envs: ["dev", "staging", "prod"] },
      { action: "update", path_prefix: "/", envs: ["dev", "staging", "prod"] },
      { action: "delete", path_prefix: "/", envs: ["dev", "staging", "prod"] },
    ],
    platform_admin: [
      { action: "read", path_prefix: "/api/", envs: ["dev", "staging", "prod"] },
      { action: "write", path_prefix: "/api/", envs: ["dev", "staging", "prod"] },
      { action: "delete", path_prefix: "/api/v1/services/", envs: ["dev", "staging"] },
    ],
    developer: [
      { action: "read", path_prefix: "/api/v1/", envs: ["dev", "staging", "prod"] },
      { action: "write", path_prefix: "/api/v1/apps/", envs: ["dev", "staging"] },
      { action: "update", path_prefix: "/api/v1/apps/", envs: ["dev", "staging"] },
    ],
    sre_operator: [
      { action: "read", path_prefix: "/ops/", envs: ["dev", "staging", "prod"] },
      { action: "update", path_prefix: "/ops/clusters/", envs: ["staging", "prod"] },
      { action: "read", path_prefix: "/api/v1/metrics/", envs: ["staging", "prod"] },
    ],
    oncall_responder: [
      { action: "write", path_prefix: "/ops/incidents/", envs: ["prod", "staging"] },
      { action: "delete", path_prefix: "/ops/pods/", envs: ["prod", "staging"] },
    ],
    security_auditor: [
      { action: "read", path_prefix: "/api/", envs: ["dev", "staging", "prod"] },
      { action: "read", path_prefix: "/ops/", envs: ["dev", "staging", "prod"] },
      { action: "read", path_prefix: "/admin/", envs: ["prod"] },
    ],
    billing_analyst: [
      { action: "read", path_prefix: "/api/v1/billing/", envs: ["staging", "prod"] },
      { action: "update", path_prefix: "/api/v1/billing/drafts/", envs: ["staging"] },
    ],
    billing_reader: [
      { action: "read", path_prefix: "/api/v1/billing/", envs: ["dev", "staging", "prod"] },
    ],
    repo_reader: [
      { action: "read", path_prefix: "/api/v1/apps/", envs: ["dev", "staging", "prod"] },
    ],
    ci_runner: [
      { action: "write", path_prefix: "/api/v1/builds/", envs: ["dev", "staging"] },
    ],
    metrics_admin: [
      { action: "read", path_prefix: "/ops/metrics/", envs: ["dev", "staging", "prod"] },
      { action: "update", path_prefix: "/ops/metrics/", envs: ["staging", "prod"] },
    ],
    report_viewer: [
      { action: "read", path_prefix: "/api/v1/reports/", envs: ["staging", "prod"] },
    ],
    release_manager: [
      { action: "write", path_prefix: "/api/v1/releases/", envs: ["staging", "prod"] },
      { action: "update", path_prefix: "/api/v1/releases/", envs: ["staging", "prod"] },
    ],
    support_viewer: [
      { action: "read", path_prefix: "/api/v1/tickets/", envs: ["prod"] },
    ],
    analyst: [
      { action: "read", path_prefix: "/api/v1/analytics/", envs: ["staging", "prod"] },
    ],
  },
  restricted_tags: ["pii", "pci-dss", "export-controlled", "quarantine"],
  sensitive_prefixes: ["/admin/", "/ops/incidents/", "/api/v1/billing/"],
};

const USERS = [
  "alice",
  "bob",
  "carol",
  "dave",
  "eve",
  "frank",
  "grace",
  "heidi",
  "ivan",
  "judy",
  "ghost_unknown",
];
const TENANTS = ["acme", "globex", "initech"];
const ACTIONS = ["READ", "read", "write", "UPDATE", "delete"];
const ENVS = ["dev", "STAGING", "prod"];
const PATHS = [
  "/api/v1/apps/orders",
  "/api/v1/builds/pipeline-42",
  "/api/v1/billing/invoices",
  "/api/v1/billing/drafts/q4",
  "/api/v1/reports/monthly",
  "/api/v1/releases/v2",
  "/api/v1/analytics/funnel",
  "/api/v1/services/gateway",
  "/ops/clusters/sa-east-1",
  "/ops/incidents/inc-901",
  "/ops/metrics/latency",
  "/ops/pods/worker-7",
  "/admin/keys/rotate",
];
const USER_SCENARIOS = [
  { user: "alice", paths: ["/api/v1/apps/orders", "/api/v1/services/gateway", "/admin/keys/rotate", "/ops/incidents/inc-901"], actions: ["read", "write", "UPDATE", "delete"] },
  { user: "bob", paths: ["/api/v1/apps/orders", "/api/v1/builds/pipeline-42", "/api/v1/billing/invoices", "/api/v1/reports/monthly"], actions: ["READ", "write", "update", "delete"] },
  { user: "carol", paths: ["/ops/clusters/sa-east-1", "/ops/incidents/inc-901", "/ops/metrics/latency", "/ops/pods/worker-7"], actions: ["read", "UPDATE", "write", "delete"] },
  { user: "dave", paths: ["/api/v1/billing/invoices", "/ops/metrics/latency", "/admin/keys/rotate", "/api/v1/apps/orders"], actions: ["read", "READ", "write"] },
  { user: "eve", paths: ["/api/v1/billing/invoices", "/api/v1/billing/drafts/q4", "/api/v1/reports/monthly"], actions: ["read", "update", "write"] },
  { user: "frank", paths: ["/api/v1/apps/orders", "/api/v1/builds/pipeline-42", "/api/v1/services/gateway"], actions: ["READ", "write", "update"] },
  { user: "grace", paths: ["/ops/clusters/sa-east-1", "/ops/incidents/inc-901", "/ops/metrics/latency", "/admin/keys/rotate"], actions: ["read", "update", "write", "delete"] },
  { user: "heidi", paths: ["/api/v1/tickets/t-101", "/api/v1/reports/monthly"], actions: ["read", "update"] },
  { user: "ivan", paths: ["/api/v1/releases/v2", "/api/v1/apps/orders", "/api/v1/builds/pipeline-42"], actions: ["read", "write", "UPDATE"] },
  { user: "judy", paths: ["/api/v1/analytics/funnel", "/api/v1/reports/monthly", "/api/v1/apps/orders"], actions: ["read", "READ", "update"] },
  { user: "ghost_unknown", paths: ["/api/v1/apps/orders", "/admin/keys/rotate"], actions: ["read", "write"] },
];
const TAG_SETS = [
  ["public", "service"],
  ["internal", "tier-1"],
  ["telemetry", "tier-2"],
  ["PII", "customer"],
  ["finance", "PCI-DSS"],
  ["service", "Quarantine"],
  [],
];
const AGENTS = [
  "Corp-CLI/2.4.1 (linux)",
  "corp-cli/3.0.0 (darwin)",
  "Corp-CLI/2.9.0 (win64)",
  "Mozilla/5.0 browser",
  "curl/8.7.1",
];

const INPUTS = [];
for (let i = 0; i < 80; i++) {
  const sc = USER_SCENARIOS[(i * 3 + Math.floor(i / 10)) % USER_SCENARIOS.length];
  const user = sc.user;
  const userRec = DATA.users[user];
  const tenant = i % 7 === 0 ? TENANTS[(i + 1) % TENANTS.length] : (userRec?.tenant ?? "acme");
  const action = sc.actions[(i * 5 + 1) % sc.actions.length];
  const env = ENVS[(i * 4 + 1) % ENVS.length];
  const resPath = sc.paths[(i * 7 + 2) % sc.paths.length];
  const owner = i % 5 === 0 ? user : USERS[(i + 2) % (USERS.length - 1)];
  const archived = i % 8 === 0;
  const classification = 1 + ((i * 2 + 1) % 5);
  const tags = TAG_SETS[(i * 3) % TAG_SETS.length];
  const mfa = i % 3 !== 2;
  const oncall = i % 2 === 0;
  const agent = AGENTS[(i * 2 + 1) % AGENTS.length];

  INPUTS.push(
    JSON.stringify({
      user,
      action,
      oncall,
      mfa_verified: mfa,
      client_agent: agent,
      resource: {
        tenant,
        env,
        path: resPath,
        owner,
        archived,
        classification,
        tags,
      },
    })
  );
}

const parts = [POLICY, JSON.stringify(DATA), ...INPUTS];
const payload = Buffer.from(parts.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (1 Rego v1 policy + 1 data doc + ${INPUTS.length} inputs)`
);
