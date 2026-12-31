#!/usr/bin/env node
// Deterministic fixture generator for 31-ron benchmark.
// Emits 40 realistic RON documents separated by \0 (~75 KiB total), alternating
// between service cluster configs and 3D/ECS scene graphs.
//
// Parity invariant: all struct fields and map entries are emitted in strictly
// alphabetical ASCII key order so Rust `ron::Value::Map` (BTreeMap) and Blood
// `ron.Value` (insertion-ordered Vec) traverse entries in identical order.
// Floats are exact multiples of 0.125 and integers fit in signed i64.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const regions = ["ap-northeast-1", "eu-west-1", "sa-east-1", "us-east-1"];
const modes = ["Active", "Canary", "Drain", "Standby"];
const shaders = ["PbrMetallic", "Unlit", "VolumetricFog", "WaterSurface"];
const tagsPool = ["alpha", "beta", "canary", "edge", "gpu", "mesh", "prod", "static"];

function hex(n) {
  return "0x" + (n >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

function makeServiceDoc(i) {
  const region = regions[i % regions.length];
  const mode = modes[i % modes.length];
  const basePort = 8000 + i * 16;
  const weight = (1 + (i % 7) * 0.25).toFixed(2);
  const timeout = (0.5 + (i % 5) * 0.375).toFixed(3);
  const flagMask = hex(0xFF00_0000 | (i * 0x0101));
  const optBackup = i % 2 === 0
    ? `Some(BackupPolicy(compress: true, retention_days: ${14 + (i % 16)}, schedule: "0 3 * * *"))`
    : "None";
  const optFallback = i % 3 === 0 ? "None" : `Some(${mode})`;
  const t1 = tagsPool[i % tagsPool.length];
  const t2 = tagsPool[(i + 3) % tagsPool.length];
  const ch = String.fromCharCode(65 + (i % 26));
  const magicByte = String(i % 9);

  return `// Service topology config #${i} (${region})
/* Nested /* block comment */ metadata for rollout #${i} */
ServiceConfig(
    active: ${i % 4 !== 0},
    backup: ${optBackup},
    bind: ("0.0.0.0", ${basePort}, ${basePort + 1}),
    cluster_id: "edge-${String(i).padStart(2, "0")}",
    fallback_mode: ${optFallback},
    flags: (${flagMask}, 0o755, 0b1010_0101, ${-1000 - i * 13}),
    grade: '${ch}',
    headers: {
        "x-cluster": "edge-${String(i).padStart(2, "0")}",
        "x-note": "line1\\n\\"quoted\\"\\\\path",
        "x-raw": r#"raw "path" \\cluster\\${i}"#,
        "x-region": "${region}",
    },
    magic: b"RON\\x01\\x02#${magicByte}",
    mode: ${mode},
    routes: [
        Route(
            auth: None,
            cache_ttl: 0,
            method: "GET",
            path: "/healthz",
            retries: 0,
            timeout_s: 0.5,
        ),
        Route(
            auth: Some("jwt"),
            cache_ttl: 300,
            method: "GET",
            path: "/api/v1/items",
            retries: 3,
            timeout_s: ${timeout},
        ),
        Route(
            auth: Some("mtls"),
            cache_ttl: 0,
            method: "POST",
            path: "/api/v1/orders",
            retries: 2,
            timeout_s: ${weight},
        ),
    ],
    tags: ["${t1}", "${t2}", "${region}"],
    telemetry: (
        enabled: true,
        interval_s: ${15 + (i % 4) * 5},
        sample_rate: 0.25,
    ),
    workers: [
        Worker(batch: 256, concurrency: 8, name: "ingest", weight: 1.5),
        Worker(batch: 128, concurrency: 4, name: "index", weight: 0.75),
        Worker(batch: 64, concurrency: 2, name: "notify", weight: 0.125),
    ],
)
`;
}

function makeSceneDoc(i) {
  const shader = shaders[i % shaders.length];
  const entities = [];
  for (let e = 0; e < 4; e++) {
    const px = ((i * 3 + e * 5) % 40 - 20) * 0.25;
    const py = ((i + e * 7) % 24 - 12) * 0.125;
    const pz = ((i * 2 + e * 3) % 32 - 16) * 0.5;
    const parent = e === 0 ? "None" : `Some(${e - 1})`;
    entities.push(`        Entity(
            components: {
                "material": Material(
                    albedo: (${((e * 60 + 35) % 256)}, ${((i * 19 + 40) % 256)}, ${((e * 41 + 90) % 256)}, 255),
                    metallic: ${(e % 4) * 0.25},
                    roughness: ${(1 + (e % 3)) * 0.25},
                    shader: ${shader},
                ),
                "transform": Transform(
                    position: Vec3(${px}, ${py}, ${pz}),
                    rotation: (0.0, 0.25, -0.5, 1.0),
                    scale: Vec3(1.0, 1.0, 1.0),
                ),
            },
            id: ${i * 100 + e},
            label: "ent_${i}_${e}",
            parent: ${parent},
            visible: ${(i + e) % 5 !== 0},
        )`);
  }

  return `// 3D ECS Scene graph #${i}
/* Scene /* nested comment */ export */
Scene(
    ambient: Color(32, 48, 64),
    camera: Perspective(
        far: 1024.0,
        fov_deg: 60.5,
        near: 0.125,
    ),
    entities: [
${entities.join(",\n")},
    ],
    layers: {
        "physics": 0b0011_1100,
        "render": 0x0000_00FF,
        "shadow": 0o077,
    },
    lights: [
        DirectionalLight(color: (255, 244, 214), intensity: 2.5, shadows: true),
        PointLight(color: (180, 210, 255), intensity: 1.25, radius: 16.5),
    ],
    name: "scene_${String(i).padStart(2, "0")}",
    seed: ${100000 + i * 997},
    skybox: Some(r#"assets\\sky\\day_${i}.hdr"#),
    version: (1, 4, ${i % 10}),
)
`;
}

const docs = [];
for (let i = 0; i < 40; i++) {
  docs.push(i % 2 === 0 ? makeServiceDoc(i) : makeSceneDoc(i));
}

const payload = Buffer.from(docs.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(`wrote ${outPath}: ${payload.length} bytes (${docs.length} RON documents)`);
