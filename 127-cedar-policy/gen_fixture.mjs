#!/usr/bin/env node
// Deterministic fixture generator and independent AWS Cedar v4 authorization oracle
// for benchmark 127-cedar-policy.
//
// Binary container layout (`fixture.bin`):
//   magic:    [u8; 4] = "CDR4"
//   version:  u32 LE  = 1
//   pol_len:  u32 LE  (UTF-8 Cedar PolicySet source length)
//   ent_len:  u32 LE  (UTF-8 Cedar JSON Entities array length)
//   req_cnt:  u32 LE  = 200
//   policies: [u8; pol_len]
//   entities: [u8; ent_len]
//   requests[0..req_cnt]:
//     p_len: u16 LE, principal_uid_utf8: [u8; p_len]
//     a_len: u16 LE, action_uid_utf8:    [u8; a_len]
//     r_len: u16 LE, resource_uid_utf8:  [u8; r_len]
//     c_len: u32 LE, context_json_utf8:  [u8; c_len]

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG (zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}
function nextRange(max) {
  return nextU32() % max;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping hash (exact HARNESS.md specification)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}
function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h, b.length), b);
}

// ---------------------------------------------------------------------------
// 1. PolicySet: 24 realistic AWS Cedar v4 policies (17 permit + 7 forbid)
// ---------------------------------------------------------------------------
const POLICIES_TEXT = `// AWS Cedar v4 realistic multi-tenant RBAC + ABAC policy set (24 policies)
@id("owner-full")
permit(
  principal is User,
  action,
  resource
)
when {
  resource has owner &&
  principal == resource.owner &&
  principal.active
}
unless {
  resource.archived
};

@id("viewer-public-read")
permit(
  principal is User in Role::"viewer",
  action in Action::"read_ops",
  resource is Document in Folder::"public"
)
when {
  resource.public && principal.active
};

@id("eng-docs-read")
permit(
  principal is User in Group::"eng",
  action in [Action::"view", Action::"list"],
  resource is Document in Folder::"eng_docs"
)
when {
  principal.clearance >= resource.sensitivity
};

@id("eng-docs-write")
permit(
  principal is User in Group::"eng",
  action in Action::"write_ops",
  resource is Document in Folder::"eng_docs"
)
when {
  principal.mfa && principal.clearance >= resource.sensitivity + 1
}
unless {
  resource.archived
};

@id("finance-budget-approve")
permit(
  principal is User in Group::"finance",
  action == Action::"approve",
  resource is Document in Folder::"fin_reports"
)
when {
  resource.cost.lessThanOrEqual(principal.spend_limit) &&
  context.amount.lessThan(decimal("2500.00"))
};

@id("editor-shared-photos")
permit(
  principal is User in Role::"editor",
  action in [Action::"view", Action::"edit", Action::"create"],
  resource is Photo in Folder::"shared_media"
)
when {
  principal.skills.containsAny(["media", "cloud"]) && !principal.suspended
};

@id("admin-acme-corp-net")
permit(
  principal is User in Role::"admin",
  action in Action::"admin_ops",
  resource in Account::"acme"
)
when {
  context.src_ip.isInRange(ip("10.0.0.0/8"), ip("2001:db8::/32")) &&
  principal.mfa
};

@id("sec-audit-all")
permit(
  principal is User in Group::"security",
  action in Action::"read_ops",
  resource
)
when {
  principal has meta.tier &&
  principal.meta.tier >= 2 &&
  context.src_ip.isInRange(principal.office_net)
};

@id("corp-email-view")
permit(
  principal is User,
  action == Action::"view",
  resource is Photo
)
when {
  principal.email like "*@corp.example" &&
  resource.tags.contains("public") &&
  !resource.tags.isEmpty()
};

@id("ops-sandbox-write")
permit(
  principal is User in Group::"ops",
  action in Action::"write_ops",
  resource in Account::"sandbox"
)
when {
  principal.skills.containsAll(["cloud", "ops"]) &&
  context.risk_score * 2 + 10 <= 100
};

@id("exec-export")
permit(
  principal is User in Group::"exec",
  action == Action::"export",
  resource is Document
)
when {
  principal.mfa &&
  context.src_ip.isIpv4() &&
  !context.src_ip.isMulticast() &&
  resource.classification != "secret"
};

@id("contractor-limited")
permit(
  principal is User in Group::"contractors",
  action == Action::"view",
  resource in Folder::"public"
)
when {
  principal.email like "*@partner.ext" &&
  context.amount.lessThanOrEqual(decimal("100.00"))
};

@id("high-clearance-internal")
permit(
  principal is User,
  action in Action::"read_ops",
  resource is Document
)
when {
  principal.clearance >= 4 &&
  resource.classification == "internal" &&
  principal.active
};

@id("lead-special-doc")
permit(
  principal == User::"u00",
  action in [Action::"view", Action::"edit", Action::"export"],
  resource == Document::"doc00"
);

@id("ipv6-corp-read")
permit(
  principal is User in Role::"editor",
  action == Action::"view",
  resource in Account::"beta"
)
when {
  context.src_ip.isIpv6() &&
  context.src_ip.isInRange(ip("2001:db8::/32"))
};

@id("low-risk-list")
permit(
  principal is User,
  action == Action::"list",
  resource in Account::"acme"
)
when {
  if context.emergency then principal.clearance >= 3 else context.risk_score < 30
};

@id("multi-tag-match")
permit(
  principal is User,
  action == Action::"view",
  resource is Document
)
when {
  resource has tags &&
  resource.tags.contains("approved") &&
  (principal.dept == "eng" || principal.dept == "finance")
};

@id("forbid-suspended")
forbid(
  principal is User,
  action,
  resource
)
when {
  principal.suspended
};

@id("forbid-inactive")
forbid(
  principal is User,
  action,
  resource
)
unless {
  principal.active
};

@id("forbid-blocked-cidr")
forbid(
  principal,
  action,
  resource
)
when {
  context.src_ip.isInRange(ip("198.51.100.0/24")) ||
  context.src_ip.isLoopback()
};

@id("forbid-pii-export-no-mfa")
forbid(
  principal is User,
  action == Action::"export",
  resource is Document
)
when {
  resource.tags.contains("pii")
}
unless {
  principal.mfa && principal.clearance >= 4
};

@id("forbid-contractors-secret")
forbid(
  principal is User in Group::"contractors",
  action,
  resource is Document
)
when {
  resource.classification == "secret" || resource.sensitivity >= 4
};

@id("forbid-delete-archived")
forbid(
  principal,
  action == Action::"delete",
  resource
)
when {
  resource.archived && resource.cost.greaterThan(decimal("500.00"))
};

@id("forbid-high-risk-write-ticket")
forbid(
  principal is User,
  action in Action::"write_ops",
  resource in Account::"acme"
)
when {
  context.risk_score >= 85 && context.override_code != "APPROVED"
};
`;

// ---------------------------------------------------------------------------
// 2. Entity Store: 80 entities across multi-level hierarchies
// ---------------------------------------------------------------------------
function makeEntity(type, id, attrs, parents) {
  return {
    uid: { type, id },
    attrs,
    parents: parents.map(([pt, pid]) => ({ type: pt, id: pid })),
  };
}

const entities = [];

// 3 Roles
for (const r of ["viewer", "editor", "admin"]) {
  entities.push(makeEntity("Role", r, {}, []));
}

// 6 Groups -> Roles
const groupDefs = [
  ["eng", [["Role", "editor"], ["Role", "viewer"]]],
  ["finance", [["Role", "editor"], ["Role", "viewer"]]],
  ["ops", [["Role", "admin"], ["Role", "editor"]]],
  ["contractors", [["Role", "viewer"]]],
  ["security", [["Role", "admin"], ["Role", "viewer"]]],
  ["exec", [["Role", "admin"]]],
];
for (const [gid, parents] of groupDefs) {
  entities.push(makeEntity("Group", gid, {}, parents));
}

// 24 Users -> Groups
const depts = ["eng", "finance", "ops", "legal"];
const skillPool = ["cloud", "ops", "media", "sec", "rust", "data"];
const officeNets = ["10.10.0.0/16", "10.20.0.0/16", "2001:db8:1::/48"];
const regions = ["us-east", "eu-west", "sa-east"];
const spendLimits = ["250.00", "750.50", "1500.00", "3000.25", "5000.00"];

const userIds = [];
for (let i = 0; i < 24; i++) {
  const uid = `u${String(i).padStart(2, "0")}`;
  userIds.push(uid);
  const g1 = groupDefs[i % groupDefs.length][0];
  const parents = [["Group", g1]];
  if (i % 4 === 0) {
    const g2 = groupDefs[(i + 2) % groupDefs.length][0];
    if (g2 !== g1) parents.push(["Group", g2]);
  }
  const isContractor = g1 === "contractors";
  const email = isContractor ? `${uid}@partner.ext` : `${uid}@corp.example`;
  const skills = [];
  const sc = 1 + (nextU32() % 3);
  for (let k = 0; k < sc; k++) {
    const sk = skillPool[(i + k * 2 + nextRange(3)) % skillPool.length];
    if (!skills.includes(sk)) skills.push(sk);
  }
  if (g1 === "ops") {
    if (!skills.includes("cloud")) skills.push("cloud");
    if (!skills.includes("ops")) skills.push("ops");
  }
  const attrs = {
    clearance: 1 + (i % 5),
    dept: g1 === "eng" || g1 === "finance" || g1 === "ops" ? g1 : depts[i % depts.length],
    active: i % 9 !== 8,
    mfa: i % 3 !== 2,
    suspended: i % 11 === 10,
    email,
    skills,
    spend_limit: { __extn: { fn: "decimal", arg: spendLimits[i % spendLimits.length] } },
    office_net: { __extn: { fn: "ip", arg: officeNets[i % officeNets.length] } },
    meta: { tier: 1 + (i % 3), region: regions[i % regions.length] },
  };
  entities.push(makeEntity("User", uid, attrs, parents));
}

// 3 Accounts
for (const [aid, plan, frozen] of [
  ["acme", "enterprise", false],
  ["beta", "pro", false],
  ["sandbox", "free", false],
]) {
  entities.push(makeEntity("Account", aid, { plan, frozen }, []));
}

// 6 Folders -> Accounts
const folderDefs = [
  ["public", [["Account", "acme"]]],
  ["eng_docs", [["Account", "acme"]]],
  ["fin_reports", [["Account", "acme"]]],
  ["hr_private", [["Account", "beta"]]],
  ["shared_media", [["Account", "beta"]]],
  ["archive", [["Account", "sandbox"]]],
];
for (const [fid, parents] of folderDefs) {
  entities.push(makeEntity("Folder", fid, {}, parents));
}

// 16 Documents -> Folders
const classifications = ["public", "internal", "confidential", "secret"];
const docTagPool = ["public", "pii", "finance", "draft", "approved", "internal"];
const costs = ["0.00", "45.25", "199.99", "620.00", "1450.75", "3200.50"];
const docIds = [];
for (let i = 0; i < 16; i++) {
  const did = `doc${String(i).padStart(2, "0")}`;
  docIds.push(did);
  const f1 = folderDefs[i % folderDefs.length][0];
  const parents = [["Folder", f1]];
  if (i % 5 === 0 && f1 !== "public") parents.push(["Folder", "public"]);
  const tags = [];
  const tc = 1 + (i % 3);
  for (let k = 0; k < tc; k++) {
    const tg = docTagPool[(i + k * 2) % docTagPool.length];
    if (!tags.includes(tg)) tags.push(tg);
  }
  const attrs = {
    owner: { __entity: { type: "User", id: userIds[i % userIds.length] } },
    sensitivity: 1 + (i % 5),
    public: f1 === "public" || i % 4 === 0,
    archived: i % 6 === 5,
    tags,
    cost: { __extn: { fn: "decimal", arg: costs[i % costs.length] } },
    classification: classifications[i % classifications.length],
  };
  entities.push(makeEntity("Document", did, attrs, parents));
}

// 12 Photos -> Folders
const photoIds = [];
for (let i = 0; i < 12; i++) {
  const pid = `pic${String(i).padStart(2, "0")}`;
  photoIds.push(pid);
  const f1 = i % 2 === 0 ? "shared_media" : i % 3 === 0 ? "public" : "archive";
  const tags = i % 2 === 0 ? ["public", "media"] : i % 5 === 0 ? [] : ["internal"];
  const attrs = {
    owner: { __entity: { type: "User", id: userIds[(i + 5) % userIds.length] } },
    sensitivity: 1 + (i % 3),
    public: i % 2 === 0,
    archived: i % 5 === 4,
    tags,
    cost: { __extn: { fn: "decimal", arg: costs[(i + 1) % costs.length] } },
    classification: i % 2 === 0 ? "public" : "internal",
  };
  entities.push(makeEntity("Photo", pid, attrs, [["Folder", f1]]));
}

// 10 Actions (3 action groups + 7 leaf actions)
const actionGroups = ["read_ops", "write_ops", "admin_ops"];
for (const ag of actionGroups) {
  entities.push(makeEntity("Action", ag, {}, []));
}
const leafActions = [
  ["view", [["Action", "read_ops"]]],
  ["list", [["Action", "read_ops"]]],
  ["edit", [["Action", "write_ops"]]],
  ["create", [["Action", "write_ops"]]],
  ["delete", [["Action", "write_ops"], ["Action", "admin_ops"]]],
  ["export", [["Action", "read_ops"], ["Action", "admin_ops"]]],
  ["approve", [["Action", "admin_ops"]]],
];
for (const [aid, parents] of leafActions) {
  entities.push(makeEntity("Action", aid, {}, parents));
}

if (entities.length !== 80) {
  throw new Error(`Expected 80 entities, got ${entities.length}`);
}

const ENTITIES_JSON = JSON.stringify(entities);

// ---------------------------------------------------------------------------
// 3. 200 Authorization Requests
// ---------------------------------------------------------------------------
const ipPool = [
  "10.10.5.42",
  "10.20.8.19",
  "10.99.1.7",
  "2001:db8:1::42",
  "2001:db8:2::99",
  "198.51.100.77", // blocked CIDR (policy19)
  "127.0.0.1",     // loopback (policy19)
  "203.0.113.55",  // public non-corp IP
  "224.0.0.5",     // multicast
];
const amountPool = ["25.00", "99.99", "250.50", "1200.00", "2499.99", "4500.00"];
const allResources = [
  ...docIds.map((id) => ({ type: "Document", id })),
  ...photoIds.map((id) => ({ type: "Photo", id })),
];
const leafActionIds = leafActions.map(([id]) => id);

const requests = [];
for (let i = 0; i < 200; i++) {
  const uid = userIds[nextRange(userIds.length)];
  const act = leafActionIds[nextRange(leafActionIds.length)];
  const res = allResources[nextRange(allResources.length)];
  const srcIp = ipPool[nextRange(ipPool.length)];
  const amount = amountPool[nextRange(amountPool.length)];
  const riskScore = nextRange(100);
  const emergency = nextRange(5) === 0;
  const ctx = {
    src_ip: { __extn: { fn: "ip", arg: srcIp } },
    amount: { __extn: { fn: "decimal", arg: amount } },
    risk_score: riskScore,
    emergency,
  };
  // Include override_code on half the high-risk requests so the other half exercises skip-on-error (policy23)!
  if (i % 2 === 0) {
    ctx.override_code = i % 4 === 0 ? "APPROVED" : "PENDING";
  }
  requests.push({
    principal: { type: "User", id: uid },
    action: { type: "Action", id: act },
    resource: res,
    context: ctx,
    principalStr: `User::"${uid}"`,
    actionStr: `Action::"${act}"`,
    resourceStr: `${res.type}::"${res.id}"`,
    contextJson: JSON.stringify(ctx),
  });
}

// ---------------------------------------------------------------------------
// 4. Independent JS Oracle for Exact Cedar v4 Authorization Verification
// ---------------------------------------------------------------------------
const eKey = (t, id) => `${t}::"${id}"`;
const entityMap = new Map();
for (const e of entities) {
  entityMap.set(eKey(e.uid.type, e.uid.id), e);
}

// Transitive closure BFS oracle
const ancestorsMap = new Map();
for (const [k] of entityMap) {
  const visited = new Set([k]);
  const q = [k];
  while (q.length > 0) {
    const cur = q.shift();
    const ent = entityMap.get(cur);
    if (!ent) continue;
    for (const p of ent.parents) {
      const pk = eKey(p.type, p.id);
      if (!visited.has(pk)) {
        visited.add(pk);
        q.push(pk);
      }
    }
  }
  ancestorsMap.set(k, visited);
}

function isIn(childType, childId, ancType, ancId) {
  const ck = eKey(childType, childId);
  const ak = eKey(ancType, ancId);
  if (ck === ak) return true;
  const set = ancestorsMap.get(ck);
  return set ? set.has(ak) : false;
}

function parseDec(s) {
  const neg = s.startsWith("-");
  const body = neg ? s.slice(1) : s;
  const [a, b] = body.split(".");
  const scaled = BigInt(a) * 10000n + BigInt(b.padEnd(4, "0"));
  return neg ? -scaled : scaled;
}

function parseIp(s) {
  const [addr, pfxStr] = s.includes("/") ? s.split("/") : [s, null];
  if (addr.includes(":")) {
    const pfx = pfxStr === null ? 128 : Number(pfxStr);
    const parts = addr.split("::");
    const left = parts[0] ? parts[0].split(":").map((x) => parseInt(x, 16)) : [];
    const right = parts.length > 1 && parts[1] ? parts[1].split(":").map((x) => parseInt(x, 16)) : [];
    const zeros = new Array(8 - left.length - right.length).fill(0);
    const segs = [...left, ...zeros, ...right];
    let v = 0n;
    for (const sg of segs) v = (v << 16n) | BigInt(sg);
    return { v6: true, val: v, pfx };
  } else {
    const pfx = pfxStr === null ? 32 : Number(pfxStr);
    const octs = addr.split(".").map((x) => Number(x));
    const v =
      (BigInt(octs[0]) << 24n) |
      (BigInt(octs[1]) << 16n) |
      (BigInt(octs[2]) << 8n) |
      BigInt(octs[3]);
    return { v6: false, val: v, pfx };
  }
}

function ipInRange(child, parent) {
  if (child.v6 !== parent.v6) return false;
  const bits = child.v6 ? 128n : 32n;
  const allOnes = (1n << bits) - 1n;
  const netmask = (p) => (p === 0 ? 0n : (allOnes << (bits - BigInt(p))) & allOnes);
  const cm = netmask(child.pfx);
  const pm = netmask(parent.pfx);
  const cNet = child.val & cm;
  const pNet = parent.val & pm;
  const cBc = child.val | (~cm & allOnes);
  const pBc = parent.val | (~pm & allOnes);
  return pNet <= cNet && cBc <= pBc;
}

function ipIsLoopback(ip) {
  if (!ip.v6) return ((ip.val >> 24n) & 0xffn) === 127n && ip.pfx >= 8;
  return ip.val === 1n && ip.pfx === 128;
}

function ipIsMulticast(ip) {
  if (!ip.v6) return ((ip.val >> 28n) & 0xfn) === 0xen && ip.pfx >= 4;
  return ((ip.val >> 120n) & 0xffn) === 0xffn && ip.pfx >= 8;
}

const IP_10_8 = parseIp("10.0.0.0/8");
const IP_2001_32 = parseIp("2001:db8::/32");
const IP_BLOCKED = parseIp("198.51.100.0/24");

function evalOracle(req) {
  const pEnt = entityMap.get(eKey(req.principal.type, req.principal.id));
  const rEnt = entityMap.get(eKey(req.resource.type, req.resource.id));
  const p = pEnt.attrs;
  const r = rEnt.attrs;
  const c = req.context;
  const pType = req.principal.type;
  const pId = req.principal.id;
  const aId = req.action.id;
  const rType = req.resource.type;
  const rId = req.resource.id;
  const srcIp = parseIp(c.src_ip.__extn.arg);
  const amount = parseDec(c.amount.__extn.arg);
  const rCost = parseDec(r.cost.__extn.arg);
  const pSpend = parseDec(p.spend_limit.__extn.arg);
  const pOffice = parseIp(p.office_net.__extn.arg);

  const permits = [];
  const forbids = [];
  let errorCount = 0;

  // policy0 (permit): owner-full
  if (pType === "User") {
    if ("owner" in r && r.owner.__entity.type === pType && r.owner.__entity.id === pId && p.active && !r.archived) {
      permits.push("policy0");
    }
  }
  // policy1 (permit): viewer-public-read
  if (
    pType === "User" &&
    isIn(pType, pId, "Role", "viewer") &&
    isIn("Action", aId, "Action", "read_ops") &&
    rType === "Document" &&
    isIn(rType, rId, "Folder", "public")
  ) {
    if (r.public && p.active) permits.push("policy1");
  }
  // policy2 (permit): eng-docs-read
  if (
    pType === "User" &&
    isIn(pType, pId, "Group", "eng") &&
    (isIn("Action", aId, "Action", "view") || isIn("Action", aId, "Action", "list")) &&
    rType === "Document" &&
    isIn(rType, rId, "Folder", "eng_docs")
  ) {
    if (p.clearance >= r.sensitivity) permits.push("policy2");
  }
  // policy3 (permit): eng-docs-write
  if (
    pType === "User" &&
    isIn(pType, pId, "Group", "eng") &&
    isIn("Action", aId, "Action", "write_ops") &&
    rType === "Document" &&
    isIn(rType, rId, "Folder", "eng_docs")
  ) {
    if (p.mfa && p.clearance >= r.sensitivity + 1 && !r.archived) permits.push("policy3");
  }
  // policy4 (permit): finance-budget-approve
  if (
    pType === "User" &&
    isIn(pType, pId, "Group", "finance") &&
    aId === "approve" &&
    rType === "Document" &&
    isIn(rType, rId, "Folder", "fin_reports")
  ) {
    if (rCost <= pSpend && amount < parseDec("2500.00")) permits.push("policy4");
  }
  // policy5 (permit): editor-shared-photos
  if (
    pType === "User" &&
    isIn(pType, pId, "Role", "editor") &&
    (isIn("Action", aId, "Action", "view") ||
      isIn("Action", aId, "Action", "edit") ||
      isIn("Action", aId, "Action", "create")) &&
    rType === "Photo" &&
    isIn(rType, rId, "Folder", "shared_media")
  ) {
    if ((p.skills.includes("media") || p.skills.includes("cloud")) && !p.suspended) permits.push("policy5");
  }
  // policy6 (permit): admin-acme-corp-net
  if (
    pType === "User" &&
    isIn(pType, pId, "Role", "admin") &&
    isIn("Action", aId, "Action", "admin_ops") &&
    isIn(rType, rId, "Account", "acme")
  ) {
    if ((ipInRange(srcIp, IP_10_8) || ipInRange(srcIp, IP_2001_32)) && p.mfa) permits.push("policy6");
  }
  // policy7 (permit): sec-audit-all
  if (pType === "User" && isIn(pType, pId, "Group", "security") && isIn("Action", aId, "Action", "read_ops")) {
    if (p.meta && "tier" in p.meta && p.meta.tier >= 2 && ipInRange(srcIp, pOffice)) permits.push("policy7");
  }
  // policy8 (permit): corp-email-view
  if (pType === "User" && aId === "view" && rType === "Photo") {
    if (p.email.endsWith("@corp.example") && r.tags.includes("public") && r.tags.length > 0) permits.push("policy8");
  }
  // policy9 (permit): ops-sandbox-write
  if (
    pType === "User" &&
    isIn(pType, pId, "Group", "ops") &&
    isIn("Action", aId, "Action", "write_ops") &&
    isIn(rType, rId, "Account", "sandbox")
  ) {
    if (p.skills.includes("cloud") && p.skills.includes("ops") && c.risk_score * 2 + 10 <= 100) {
      permits.push("policy9");
    }
  }
  // policy10 (permit): exec-export
  if (pType === "User" && isIn(pType, pId, "Group", "exec") && aId === "export" && rType === "Document") {
    if (p.mfa && !srcIp.v6 && !ipIsMulticast(srcIp) && r.classification !== "secret") permits.push("policy10");
  }
  // policy11 (permit): contractor-limited
  if (
    pType === "User" &&
    isIn(pType, pId, "Group", "contractors") &&
    aId === "view" &&
    isIn(rType, rId, "Folder", "public")
  ) {
    if (p.email.endsWith("@partner.ext") && amount <= parseDec("100.00")) permits.push("policy11");
  }
  // policy12 (permit): high-clearance-internal
  if (pType === "User" && isIn("Action", aId, "Action", "read_ops") && rType === "Document") {
    if (p.clearance >= 4 && r.classification === "internal" && p.active) permits.push("policy12");
  }
  // policy13 (permit): lead-special-doc
  if (
    pType === "User" &&
    pId === "u00" &&
    (isIn("Action", aId, "Action", "view") ||
      isIn("Action", aId, "Action", "edit") ||
      isIn("Action", aId, "Action", "export")) &&
    rType === "Document" &&
    rId === "doc00"
  ) {
    permits.push("policy13");
  }
  // policy14 (permit): ipv6-corp-read
  if (pType === "User" && isIn(pType, pId, "Role", "editor") && aId === "view" && isIn(rType, rId, "Account", "beta")) {
    if (srcIp.v6 && ipInRange(srcIp, IP_2001_32)) permits.push("policy14");
  }
  // policy15 (permit): low-risk-list
  if (pType === "User" && aId === "list" && isIn(rType, rId, "Account", "acme")) {
    if (c.emergency ? p.clearance >= 3 : c.risk_score < 30) permits.push("policy15");
  }
  // policy16 (permit): multi-tag-match
  if (pType === "User" && aId === "view" && rType === "Document") {
    if ("tags" in r && r.tags.includes("approved") && (p.dept === "eng" || p.dept === "finance")) {
      permits.push("policy16");
    }
  }

  // policy17 (forbid): suspended
  if (pType === "User" && p.suspended) forbids.push("policy17");
  // policy18 (forbid): inactive
  if (pType === "User" && !p.active) forbids.push("policy18");
  // policy19 (forbid): blocked CIDR or loopback
  if (ipInRange(srcIp, IP_BLOCKED) || ipIsLoopback(srcIp)) forbids.push("policy19");
  // policy20 (forbid): pii export no mfa
  if (pType === "User" && aId === "export" && rType === "Document") {
    if (r.tags.includes("pii") && !(p.mfa && p.clearance >= 4)) forbids.push("policy20");
  }
  // policy21 (forbid): contractors secret
  if (pType === "User" && isIn(pType, pId, "Group", "contractors") && rType === "Document") {
    if (r.classification === "secret" || r.sensitivity >= 4) forbids.push("policy21");
  }
  // policy22 (forbid): delete archived high cost
  if (aId === "delete") {
    if (r.archived && rCost > parseDec("500.00")) forbids.push("policy22");
  }
  // policy23 (forbid): high-risk write ticket (skip-on-error when override_code missing!)
  if (pType === "User" && isIn("Action", aId, "Action", "write_ops") && isIn(rType, rId, "Account", "acme")) {
    if (c.risk_score >= 85) {
      if (!("override_code" in c)) {
        errorCount += 1;
      } else if (c.override_code !== "APPROVED") {
        forbids.push("policy23");
      }
    }
  }

  if (forbids.length > 0) {
    forbids.sort();
    return { allow: false, determining: forbids, errors: errorCount };
  }
  if (permits.length > 0) {
    permits.sort();
    return { allow: true, determining: permits, errors: errorCount };
  }
  return { allow: false, determining: [], errors: errorCount };
}

// Compute FNV-1a oracle checksum
let h = FNV_OFFSET;
h = mix(h, 24);
h = mix(h, entities.length);

let allowCount = 0;
let denyForbidCount = 0;
let denyDefaultCount = 0;
let multiDetCount = 0;
let totalErrors = 0;

for (const req of requests) {
  const res = evalOracle(req);
  if (res.allow) allowCount++;
  else if (res.determining.length > 0) denyForbidCount++;
  else denyDefaultCount++;
  if (res.determining.length >= 2) multiDetCount++;
  totalErrors += res.errors;

  h = mix(h, res.allow ? 1 : 0);
  h = mix(h, res.determining.length);
  for (const pid of res.determining) {
    h = foldStr(h, pid);
  }
  h = mix(h, res.errors);
}
h = mix(h, requests.length);

// ---------------------------------------------------------------------------
// 5. Serialize `fixture.bin`
// ---------------------------------------------------------------------------
const polBuf = Buffer.from(POLICIES_TEXT, "utf8");
const entBuf = Buffer.from(ENTITIES_JSON, "utf8");

const chunks = [];
const hdr = Buffer.alloc(20);
hdr.write("CDR4", 0, 4, "ascii");
hdr.writeUInt32LE(1, 4);
hdr.writeUInt32LE(polBuf.length, 8);
hdr.writeUInt32LE(entBuf.length, 12);
hdr.writeUInt32LE(requests.length, 16);
chunks.push(hdr, polBuf, entBuf);

for (const req of requests) {
  const pb = Buffer.from(req.principalStr, "utf8");
  const ab = Buffer.from(req.actionStr, "utf8");
  const rb = Buffer.from(req.resourceStr, "utf8");
  const cb = Buffer.from(req.contextJson, "utf8");
  const lenBuf = Buffer.alloc(10);
  lenBuf.writeUInt16LE(pb.length, 0);
  lenBuf.writeUInt16LE(ab.length, 2);
  lenBuf.writeUInt16LE(rb.length, 4);
  lenBuf.writeUInt32LE(cb.length, 6);
  chunks.push(lenBuf, pb, ab, rb, cb);
}

const outBuf = Buffer.concat(chunks);
writeFileSync(OUT_PATH, outBuf);
const sha256 = createHash("sha256").update(outBuf).digest("hex");

console.log(`fixture.bin: ${outBuf.length} bytes`);
console.log(`  policies: ${polBuf.length} B (24 policies)`);
console.log(`  entities: ${entBuf.length} B (${entities.length} entities)`);
console.log(`  requests: ${requests.length}`);
console.log(
  `  oracle summary: allow=${allowCount} deny_forbid=${denyForbidCount} deny_default=${denyDefaultCount} multi_determining=${multiDetCount} total_errors=${totalErrors}`
);
console.log(`SHA-256:  ${sha256}`);
console.log(`ORACLE_FNV1A_HEX: 0x${h.toString(16).padStart(16, "0")}`);
console.log(`ORACLE_FNV1A_DEC: ${h.toString(10)}`);
